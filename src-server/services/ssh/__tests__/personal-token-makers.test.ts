/**
 * What becomes of an access token with the device that made it. A token is
 * somebody's script: it ends when the end of its maker is on record, and is
 * never deleted because Station can't tell. Real service, real files.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { PairingScope } from '@kontourai/station-contracts/environment-security';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { PersonalTokenUnavailableError } from '../../access/personal-token-store.js';
import { DevicePairingService } from '../device-pairing-service.js';

const makeTempDir = trackTempDirs();

const LOGIN = 'casey@example.test';
const CASEY = `human:tailscale-serve:${LOGIN}`;
const READ = 'orchestration:read';
const BOTH = 'orchestration:read orchestration:operate';
const DEVICES = 'paired-devices.json';
const MAKERS = 'device-provenance.json';
const OWNERS = 'device-owner-review.json';
const TOKENS = 'personal-tokens.json';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0))
    rmSync(home, { recursive: true, force: true });
});

const file = (home: string, name: string) => join(home, 'security', name);
const open = (homeDir: string) =>
  new DevicePairingService({
    homeDir,
    environmentId: 'token-makers',
    ownerDeviceStanding: true,
  });
/** Whether anybody else ever had access, as the runtime tells the service. */
const alone = (service: DevicePairingService, answer = true) =>
  service.setOwnerWhileAlone({ aloneSoFar: () => answer });

function pairPhone(service: DevicePairingService, name = 'Phone') {
  const offer = service.createOffer({
    endpoint: 'https://station.example.test',
    scope: `${BOTH} terminal:operate`,
  });
  const request = service.requestPairing({
    requesterPosition: 'off-box',
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: name,
    source: 'tailnet',
    requester: { provider: 'tailscale-serve', login: LOGIN },
  });
  service.confirmRequest(
    request.requestId,
    { kind: 'presented-credential' },
    { principalId: CASEY, kind: 'verified-ingress' },
    { matchNumber: request.matchNumber, mayDeny: true },
  );
  return service.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: request.requestId,
  }).device;
}

/** A Station with a phone and a token it made. */
async function station(scope = BOTH) {
  const home = makeTempDir('station-token-makers-');
  mkdirSync(join(home, 'security'), { recursive: true });
  homes.push(home);
  const service = open(home);
  const phone = pairPhone(service);
  const mint = (madeByDevice?: string, name = 'Backup script') =>
    service.mintPersonalToken({
      name,
      binding: phone.principalBinding!,
      ownerPrincipalId: CASEY,
      scope,
      expiresAt: null,
      ...(madeByDevice ? { madeByDevice } : {}),
    });
  const { secret, token } = await mint(phone.id);
  const setScope = (scopes: string) =>
    service.setDeviceScope(
      phone.id,
      scopes.split(' ') as PairingScope[],
      {
        kind: 'presented-credential',
      } as never,
    );
  return { home, service, phone, secret, token, mint, setScope };
}

const stored = (home: string) =>
  JSON.parse(readFileSync(file(home, TOKENS), 'utf8')) as {
    version: number;
    tokens: Record<string, unknown>[];
  };
/** Every write the service has under way is done. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 100));

describe('a token is never deleted for not knowing', () => {
  test('without the list of devices it opens nothing, and works again with it', async () => {
    const { home, secret, token } = await station();
    copyFileSync(file(home, DEVICES), file(home, 'saved'));
    rmSync(file(home, DEVICES));
    const lost = open(home);
    alone(lost);
    await settled();
    expect(lost.verifyCredential(secret)).toBe(false);
    expect(lost.listPersonalTokens()).toEqual([
      expect.objectContaining({
        id: token.id,
        waiting: 'maker-not-found',
        effectiveScope: '',
      }),
    ]);
    expect(stored(home).tokens).toHaveLength(1);

    copyFileSync(file(home, 'saved'), file(home, DEVICES));
    const found = open(home);
    expect(found.verifyCredential(secret)).toBe(true);
    expect(found.listPersonalTokens()[0]).not.toHaveProperty('waiting');
  });

  test.each([
    [
      'broken off half way',
      (whole: string) => whole.slice(0, whole.length / 2),
    ],
    ['empty', () => ''],
    [
      'from another version',
      (whole: string) =>
        JSON.stringify({ ...JSON.parse(whole), version: 9, schemaVersion: 9 }),
    ],
  ])(
    'a file about devices that is %s stops nothing for good',
    async (_how, damage) => {
      for (const name of [DEVICES, MAKERS, OWNERS]) {
        const { home, service, phone, secret } = await station();
        // So that each of the files is there.
        service.recordNamedAsStation(phone.id);
        const whole = readFileSync(file(home, name), 'utf8');
        const before = readFileSync(file(home, TOKENS), 'utf8');
        writeFileSync(file(home, name), damage(whole));
        // Station says so instead of starting without it.
        expect(() => open(home), name).toThrow();
        await settled();
        expect(readFileSync(file(home, TOKENS), 'utf8'), name).toBe(before);

        writeFileSync(file(home, name), whole);
        expect(open(home).verifyCredential(secret), name).toBe(true);
      }
    },
  );

  test('without the file about makers, one made since then waits; the others work', async () => {
    const { home, service, phone, secret } = await station();
    // It was another Station's connection once and is a phone again. What it
    // made before that has ended; what it makes now carries the count.
    const makers = JSON.parse(readFileSync(file(home, MAKERS), 'utf8'));
    writeFileSync(
      file(home, MAKERS),
      JSON.stringify({ ...makers, makerGenerations: { [phone.id]: 1 } }),
      { mode: 0o600 },
    );
    const again = open(home);
    await vi.waitFor(() => expect(stored(home).tokens).toEqual([]));
    expect(again.verifyCredential(secret)).toBe(false);
    const { secret: since } = await again.mintPersonalToken({
      name: 'Since',
      binding: phone.principalBinding!,
      ownerPrincipalId: CASEY,
      scope: READ,
      expiresAt: null,
      madeByDevice: phone.id,
    });
    expect(again.verifyCredential(since)).toBe(true);
    void service;

    copyFileSync(file(home, MAKERS), file(home, 'saved'));
    rmSync(file(home, MAKERS));
    const lost = open(home);
    await settled();
    expect(lost.verifyCredential(since)).toBe(false);
    expect(lost.listPersonalTokens()[0]?.waiting).toBe('maker-not-found');
    copyFileSync(file(home, 'saved'), file(home, MAKERS));
    expect(open(home).verifyCredential(since)).toBe(true);
  });

  test('without the file about owners it goes on', async () => {
    const { home, secret } = await station();
    rmSync(file(home, OWNERS), { force: true });
    const service = open(home);
    await settled();
    expect(service.verifyCredential(secret)).toBe(true);
    expect(stored(home).tokens).toHaveLength(1);
  });

  test('a token file that can’t be read opens nothing and is left as it is', async () => {
    const { home, secret, token } = await station();
    const whole = readFileSync(file(home, TOKENS), 'utf8');
    for (const damaged of [
      whole.slice(0, whole.length / 2),
      JSON.stringify({ ...JSON.parse(whole), version: 9 }),
    ]) {
      writeFileSync(file(home, TOKENS), damaged);
      const service = open(home);
      alone(service);
      expect(service.verifyCredential(secret)).toBe(false);
      await expect(service.revokePersonalToken(token.id)).rejects.toThrow(
        PersonalTokenUnavailableError,
      );
      await settled();
      expect(readFileSync(file(home, TOKENS), 'utf8')).toBe(damaged);
    }
    writeFileSync(file(home, TOKENS), whole);
    expect(open(home).verifyCredential(secret)).toBe(true);
  });

  test('an entry this version can’t read is written back with the others', async () => {
    const { home, phone, secret } = await station();
    const newer = { id: 'from-a-newer-station', kind: 'something else' };
    const record = stored(home);
    writeFileSync(
      file(home, TOKENS),
      JSON.stringify({ ...record, tokens: [newer, ...record.tokens] }),
    );
    const service = open(home);
    await service.mintPersonalToken({
      name: 'Another',
      binding: phone.principalBinding!,
      ownerPrincipalId: CASEY,
      scope: READ,
      expiresAt: null,
    });
    expect(service.verifyCredential(secret)).toBe(true);
    expect(stored(home).tokens).toHaveLength(3);
    expect(stored(home).tokens).toContainEqual(newer);
  });
});

describe('a token ends with its maker', () => {
  test('removed: in the record too, which an older Station reads', async () => {
    const { home, service, phone, secret, mint } = await station();
    const other = pairPhone(service, 'Tablet');
    const { secret: fromOther } = await mint(other.id, 'From the tablet');
    service.revokeDevice(phone.id, 'operator-credential');
    expect(service.verifyCredential(secret)).toBe(false);
    expect(service.verifyCredential(fromOther)).toBe(true);
    await vi.waitFor(() =>
      expect(stored(home).tokens.map(({ name }) => name)).toEqual([
        'From the tablet',
      ]),
    );
  });

  test('removed, and its record deleted before the token’s was', async () => {
    const { home, service, phone } = await station();
    const before = readFileSync(file(home, TOKENS), 'utf8');
    service.revokeDevice(phone.id, 'operator-credential');
    await vi.waitFor(() => expect(stored(home).tokens).toEqual([]));
    service.removeRevokedDevice(phone.id, 'operator-credential');
    // As if the token's record could not be written at the time.
    writeFileSync(file(home, TOKENS), before);
    open(home);
    await vi.waitFor(() => expect(stored(home).tokens).toEqual([]));
  });
});

describe('a narrowed device narrows what it made', () => {
  test('down to what it may still do, at once and for good', async () => {
    const { home, service, secret, setScope } = await station();
    expect(service.identifyDevice(secret)?.scope).toBe(BOTH);
    setScope(READ);
    expect(service.identifyDevice(secret)?.scope).toBe(READ);
    expect(service.listPersonalTokens()[0]?.effectiveScope).toBe(READ);
    // Given back before the record could be written.
    setScope(`${BOTH} terminal:operate`);
    expect(service.identifyDevice(secret)?.scope).toBe(READ);
    await vi.waitFor(() => expect(stored(home).tokens[0]?.scope).toBe(READ));
    expect(open(home).identifyDevice(secret)?.scope).toBe(READ);
  });

  test('a device that may not read any more leaves a token that opens nothing, and stays listed', async () => {
    const { home, service, secret, setScope } = await station();
    setScope('access:approve');
    expect(service.verifyCredential(secret)).toBe(false);
    expect(service.listPersonalTokens()[0]?.waiting).toBe('maker-narrowed');
    await settled();
    expect(stored(home).tokens).toHaveLength(1);
  });

  test('a wider device changes nothing about it', async () => {
    const { home, service, secret, setScope } = await station(READ);
    setScope(`${BOTH} terminal:operate access:approve`);
    await settled();
    expect(service.identifyDevice(secret)?.scope).toBe(READ);
    expect(stored(home).tokens[0]?.scope).toBe(READ);
  });
});

describe('a token from before its maker was kept', () => {
  /** The home as main leaves it: no makers anywhere, no files for them. */
  async function fromMain() {
    const made = await station();
    const { madeByDevice: _maker, ...token } = stored(made.home).tokens[0]!;
    writeFileSync(
      file(made.home, TOKENS),
      JSON.stringify({ version: 1, tokens: [token] }),
    );
    for (const name of [MAKERS, OWNERS])
      rmSync(file(made.home, name), { force: true });
    return made;
  }

  test('is the owner’s if nobody else ever had access, and stays so', async () => {
    const { home, secret } = await fromMain();
    const service = open(home);
    // Until Station has looked, it opens nothing and is not touched.
    expect(service.verifyCredential(secret)).toBe(false);
    alone(service);
    expect(service.verifyCredential(secret)).toBe(true);
    expect(service.identifyDevice(secret)?.scope).toBe(BOTH);
    await vi.waitFor(() =>
      expect(stored(home).tokens[0]).toMatchObject({ settled: 'alone' }),
    );
    // Somebody joins later.
    const later = open(home);
    alone(later, false);
    expect(later.verifyCredential(secret)).toBe(true);
  });

  test('waits for the owner when others had access: kept, it works again', async () => {
    const { home, secret, token } = await fromMain();
    const service = open(home);
    alone(service, false);
    await settled();
    expect(service.verifyCredential(secret)).toBe(false);
    expect(service.listPersonalTokens()).toEqual([
      expect.objectContaining({ id: token.id, waiting: 'maker-not-recorded' }),
    ]);
    expect(stored(home).tokens).toHaveLength(1);

    expect(await service.keepPersonalToken(token.id, 'human:other')).toBe(
      false,
    );
    expect(await service.keepPersonalToken(token.id, CASEY)).toBe(true);
    expect(service.verifyCredential(secret)).toBe(true);
    // Once: there is nothing more to answer.
    expect(await service.keepPersonalToken(token.id, CASEY)).toBe(false);
    expect(open(home).verifyCredential(secret)).toBe(true);
  });

  test('several are kept in one answer, and only those that wait', async () => {
    const { home, token } = await fromMain();
    const [old] = stored(home).tokens;
    writeFileSync(
      file(home, TOKENS),
      JSON.stringify({
        version: 1,
        tokens: [
          old,
          {
            ...old,
            id: 'second',
            credentialHash: Buffer.alloc(32, 1).toString('base64url'),
          },
        ],
      }),
    );
    const service = open(home);
    alone(service, false);
    await settled();
    const working = await service.mintPersonalToken({
      name: 'New',
      binding: old!.binding as never,
      ownerPrincipalId: CASEY,
      scope: BOTH,
      expiresAt: null,
    });
    const waiting = () =>
      service
        .tokensWaitingForOwner()
        .map(({ id }) => id)
        .sort();
    expect(waiting()).toEqual([token.id, 'second'].sort());

    // One at a time; one that works, or that isn't there, is not "kept".
    const keep = (id: string) => service.keepPersonalToken(id, CASEY);
    expect(await keep(token.id)).toBe(true);
    expect(waiting()).toEqual(['second']);
    expect(await keep('second')).toBe(true);
    expect(await keep(working!.token.id)).toBe(false);
    expect(await keep('unknown')).toBe(false);
    expect(waiting()).toEqual([]);
  });

  test('a refused one says why, to who holds its secret only', async () => {
    const { home, secret } = await fromMain();
    const service = open(home);
    alone(service, false);
    expect(service.waitingTokenReason(secret)).toBe('maker-not-recorded');
    expect(service.waitingTokenReason(`${secret}x`)).toBeUndefined();
    alone(service);
    expect(service.waitingTokenReason(secret)).toBeUndefined();
  });

  test('somebody alone on their Station is asked nothing and loses nothing', async () => {
    const { home, secret } = await fromMain();
    const service = open(home);
    alone(service);
    expect(service.tokensWaitingForOwner()).toEqual([]);
    expect(service.verifyCredential(secret)).toBe(true);
    await settled();
    expect(open(home).tokensWaitingForOwner()).toEqual([]);
  });

  test('can be removed instead', async () => {
    const { home, token } = await fromMain();
    const service = open(home);
    alone(service, false);
    expect(await service.revokePersonalToken(token.id, CASEY)).toBe(true);
    expect(stored(home).tokens).toEqual([]);
  });

  test('is not taken for the owner’s because the list of devices is gone', async () => {
    const { home, secret } = await fromMain();
    rmSync(file(home, DEVICES));
    const service = open(home);
    // The other devices stood in that list, so nothing says they were there.
    alone(service);
    expect(service.verifyCredential(secret)).toBe(false);
    // A new device writes a new list, which still knows nothing of them.
    pairPhone(service, 'New phone');
    await vi.waitFor(() =>
      expect(stored(home).tokens[0]).toMatchObject({ askOwner: true }),
    );
    expect(existsSync(file(home, DEVICES))).toBe(true);
    const later = open(home);
    alone(later);
    expect(later.verifyCredential(secret)).toBe(false);
    expect(later.listPersonalTokens()[0]?.waiting).toBe('maker-not-recorded');
  });

  test('one the owner makes in person needs no device behind it', async () => {
    const { home, service, mint } = await station();
    const { secret } = await mint(undefined, 'In person');
    alone(service, false);
    expect(service.verifyCredential(secret)).toBe(true);
    expect(stored(home).tokens).toContainEqual(
      expect.objectContaining({ name: 'In person', settled: 'in-person' }),
    );
  });
});
