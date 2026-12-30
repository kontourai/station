/**
 * #3568: who may still send a chat message a held follow-up recorded, through
 * the real security service: a paired device or a personal access token, by
 * id, live and holding the scope the live `POST /api/orchestration/chat`
 * route requires.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type { AccountDirectory } from '../../identity/account-directory.js';
import { DevicePairingService } from '../device-pairing-service.js';
import { EnvironmentSecurityService } from '../environment-security-service.js';

const STANDARD = 'orchestration:read orchestration:operate terminal:operate';
const makeTempDir = trackTempDirs();

async function station(
  homeDir = makeTempDir('station-may-send-'),
  ownLogin: string | undefined = 'me@example.test',
) {
  let clock = Date.UTC(2026, 9, 20);
  const security = new EnvironmentSecurityService({
    homeDir,
    now: () => clock,
  });
  await security.initialize();
  if (ownLogin) security.devicePairing.ownLoginRead(ownLogin);
  return {
    homeDir,
    security,
    now: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

/**
 * A local-account directory whose answers the test sets: `signedOutAt` is
 * the last "sign out everywhere", as Station's own accounts record it.
 */
function accounts() {
  const state = { disabled: false, signedOutAt: 0 };
  const directory: AccountDirectory = {
    issuer: 'urn:station:local-accounts:test',
    standing: (subject, since) => {
      if (subject !== 'dana') return 'unknown';
      return !state.disabled &&
        (since === undefined || since > state.signedOutAt)
        ? 'current'
        : 'disabled';
    },
    list: () => [],
  };
  return { directory, state };
}

/** A device paired to an account, the way an account approval records it. */
function pairAccountDevice(
  pairing: DevicePairingService,
  issuer: string,
  subject = 'dana',
) {
  const offer = pairing.createOffer({
    endpoint: 'https://station.example.test',
    scope: STANDARD,
  });
  const request = pairing.requestPairing({
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: 'Dana laptop',
    requesterPosition: 'off-box',
    source: 'pairing-code',
    accountCandidate: { issuer, subject, displayName: subject },
    accountCandidateSessionId: `session-${subject}`,
  });
  pairing.confirmRequest(
    request.requestId,
    { kind: 'presented-credential' },
    { principalId: 'human:local:operator', kind: 'account' },
    { matchNumber: request.matchNumber, mayDeny: true },
  );
  return pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: request.requestId,
  });
}

function pair(pairing: DevicePairingService, login: string, scope: string) {
  const offer = pairing.createOffer({
    endpoint: 'https://station.example.test',
    scope,
  });
  const request = pairing.requestPairing({
    requesterPosition: 'off-box',
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: `${login} phone`,
    source: 'tailnet',
    requester: { provider: 'tailscale-serve', login },
  });
  pairing.confirmRequest(
    request.requestId,
    { kind: 'presented-credential' },
    {
      principalId: humanPrincipal('tailscale-serve', login, login).id,
      kind: 'verified-ingress',
    },
    { matchNumber: request.matchNumber, mayDeny: true },
  );
  return pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: request.requestId,
  });
}

/** The owner's own phone, by a code shown on this computer. */
function pairByCode(pairing: DevicePairingService) {
  const offer = pairing.createOffer({
    endpoint: 'https://station.example.test',
    scope: STANDARD,
  });
  const request = pairing.requestPairing({
    requesterPosition: 'off-box',
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: 'Owner phone',
  });
  pairing.confirmRequest(
    request.requestId,
    { kind: 'presented-credential' },
    undefined,
    { matchNumber: request.matchNumber, mayDeny: true },
  );
  return pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: request.requestId,
  }).device.id;
}

describe('deviceMaySendChat (#3568)', () => {
  test('a paired device holding the scope may; once revoked it may not', async () => {
    const { security } = await station();
    const casey = pair(security.devicePairing, 'casey', STANDARD);
    expect(security.deviceMaySendChat(casey.device.id)).toBe(true);
    security.devicePairing.revokeDevice(casey.device.id, 'operator-credential');
    expect(security.deviceMaySendChat(casey.device.id)).toBe(false);
  });

  test('an access stands, waits or has ended by the same question, for a Station and a device; an unanswered login says nothing', async () => {
    const { security } = await station();
    const pairing = security.devicePairing;
    const { device } = pair(pairing, 'sam@example.test', STANDARD);
    const states = () =>
      [`station:${device.id}`, `human:device:${device.id}`].map((id) =>
        security.accessState(id),
      );
    const may = security.deviceMaySendChat(device.id);
    const now = may === null ? 'waits' : 'stands';
    expect(may).not.toBe(false);
    expect(states()).toEqual([now, now]);
    pairing.revokeDevice(device.id, 'operator-credential');
    expect(states()).toEqual(['ended', 'ended']);
    pairing.removeRevokedDevice(device.id, 'operator-credential');
    expect(states()).toEqual(['ended', 'ended']);
    // The list was lost: nobody knows any more who stood on it.
    const lost = vi
      .spyOn(pairing, 'deviceListLost', 'get')
      .mockReturnValue(true);
    expect(states()).toEqual(['waits', 'waits']);
    lost.mockRestore();
    for (const id of [
      'human:local:operator',
      'human:tailscale-serve:sam@example.test',
      'human:deployment:sam',
      'service:scheduler',
    ])
      expect(security.accessState(id), id).toBeUndefined();
  });

  test('what a phone left behind waits while this computer’s own login isn’t known, and then for the answer', async () => {
    const first = await station(undefined, '');
    const phone = pair(
      first.security.devicePairing,
      'sam@example.test',
      STANDARD,
    ).device;
    const byCode = pairByCode(first.security.devicePairing);
    // From before devices were tied to a login.
    const path = join(first.homeDir, 'security', 'paired-devices.json');
    const registry = JSON.parse(readFileSync(path, 'utf8'));
    delete registry.devices.find(({ id }: { id: string }) => id === phone.id)
      .principalBinding;
    writeFileSync(path, JSON.stringify(registry));
    const { security } = await station(first.homeDir, '');
    const pairing = security.devicePairing;
    const may = () => security.deviceMaySendChat(phone.id);
    expect(pairing.ownLogin()).toBeUndefined();
    // The phone itself goes on as before the update.
    expect(pairing.deviceOwner(phone.id)?.kind).toBe('operator');
    expect(may()).toBeNull();
    expect(security.deviceMaySendChat(phone.id, undefined, true)).toBe(true);
    // Also with a damaged list of tokens, which says nothing about a phone.
    const tokens = join(first.homeDir, 'security', 'personal-tokens.json');
    writeFileSync(tokens, '{');
    expect(may()).toBeNull();
    rmSync(tokens);
    // One without a login is nobody's question here.
    expect(security.deviceMaySendChat(byCode)).toBe(true);
    pairing.ownLoginRead('me@example.test');
    expect(may()).toBeNull();
    const access = () => security.accessState(`human:device:${phone.id}`);
    expect(access()).toBe('waits');
    pairing.answerLogin('sam@example.test', 'anothers');
    expect(may()).toBe(false);
    // So what Station queued itself for this phone starts nothing, either.
    expect(access()).toBe('ended');
    pairing.answerLogin('sam@example.test', 'owners');
    expect(may()).toBe(true);
  });

  test('also while this computer’s own login isn’t known, a message of a device or token that is gone is refused and doesn’t wait', async () => {
    const { security, homeDir } = await station(undefined, '');
    const pairing = security.devicePairing;
    const { device } = pair(pairing, 'sam@example.test', STANDARD);
    const mint = async (name: string) =>
      (
        await pairing.mintPersonalToken({
          name,
          binding: device.principalBinding!,
          ownerPrincipalId: 'human:tailscale-serve:sam@example.test',
          scope: 'orchestration:read orchestration:operate',
          expiresAt: null,
        })
      ).token.id;
    const [revoked, kept] = [await mint('revoked'), await mint('kept')];
    const may = (id: string) => security.deviceMaySendChat(id);
    expect([device.id, revoked, kept].map(may)).toEqual([null, null, null]);

    await pairing.revokePersonalToken(revoked);
    expect(may(revoked)).toBe(false);
    // Nobody can say that this token still stands.
    writeFileSync(join(homeDir, 'security', 'personal-tokens.json'), '{');
    expect(may(kept)).toBe(false);
    pairing.revokeDevice(device.id, 'operator-credential');
    expect(may(device.id)).toBe(false);
    pairing.removeRevokedDevice(device.id, 'operator-credential');
    expect(may(device.id)).toBe(false);
  });

  test('without Tailscale on this computer “It’s me” lets it go', async () => {
    const first = await station(undefined, '');
    const { device } = pair(
      first.security.devicePairing,
      'sam@example.test',
      STANDARD,
    );
    // Tied to its login since main's pairing: it waits all the same.
    expect(first.security.devicePairing.deviceOwner(device.id)?.kind).toBe(
      'person',
    );
    expect(first.security.deviceMaySendChat(device.id)).toBeNull();
    first.security.devicePairing.answerLogin('sam@example.test', 'owners');
    expect(first.security.devicePairing.ownLogin()).toBeUndefined();
    expect(first.security.deviceMaySendChat(device.id)).toBe(true);
  });

  test('a device whose grant lacks the route scope may not, including one narrowed after pairing', async () => {
    const { security } = await station();
    const reader = pair(security.devicePairing, 'robin', 'orchestration:read');
    expect(security.deviceMaySendChat(reader.device.id)).toBe(false);

    const casey = pair(security.devicePairing, 'casey', STANDARD);
    expect(security.deviceMaySendChat(casey.device.id)).toBe(true);
    security.devicePairing.setDeviceScope(
      casey.device.id,
      ['orchestration:read'],
      { kind: 'presented-credential' },
    );
    expect(security.deviceMaySendChat(casey.device.id)).toBe(false);
  });

  test('a personal access token holding the scope may, until it is revoked or expires', async () => {
    const { security, advance } = await station();
    const casey = pair(security.devicePairing, 'casey', STANDARD);
    const lasting = await security.devicePairing.mintPersonalToken({
      name: 'script',
      binding: casey.device.principalBinding!,
      ownerPrincipalId: 'human:tailscale-serve:casey',
      scope: 'orchestration:read orchestration:operate',
      expiresAt: null,
    });
    expect(security.deviceMaySendChat(lasting.token.id)).toBe(true);
    await security.devicePairing.revokePersonalToken(lasting.token.id);
    expect(security.deviceMaySendChat(lasting.token.id)).toBe(false);

    const brief = await security.devicePairing.mintPersonalToken({
      name: 'brief',
      binding: casey.device.principalBinding!,
      ownerPrincipalId: 'human:tailscale-serve:casey',
      scope: 'orchestration:read orchestration:operate',
      expiresAt: Date.UTC(2026, 9, 21),
    });
    expect(security.deviceMaySendChat(brief.token.id)).toBe(true);
    advance(2 * 24 * 60 * 60 * 1000);
    expect(security.deviceMaySendChat(brief.token.id)).toBe(false);
  });

  test('a read-only token may not, and an unknown id may not', async () => {
    const { security } = await station();
    const casey = pair(security.devicePairing, 'casey', STANDARD);
    const readOnly = await security.devicePairing.mintPersonalToken({
      name: 'reader',
      binding: casey.device.principalBinding!,
      ownerPrincipalId: 'human:tailscale-serve:casey',
      scope: 'orchestration:read',
      expiresAt: null,
    });
    expect(security.deviceMaySendChat(readOnly.token.id)).toBe(false);
    expect(security.deviceMaySendChat('no-such-credential')).toBe(false);
  });

  test('R3-2: a token whose group cap removes the scope may not, through the token path', async () => {
    // No Station group removes `orchestration:operate` today (Member keeps
    // the standard preset), so the cap is injected here: what is tested is
    // that a token is judged by its capped scope, not its stored one.
    const homeDir = makeTempDir('station-may-send-cap-');
    mkdirSync(join(homeDir, 'security'), { mode: 0o700 });
    let capped = false;
    const pairing = new DevicePairingService({
      homeDir,
      environmentId: '11111111-1111-4111-8111-111111111111',
      capScope: (device) =>
        capped && device.principalBinding ? 'orchestration:read' : device.scope,
    });
    const token = await pairing.mintPersonalToken({
      name: 'script',
      binding: {
        provider: 'tailscale-serve',
        subject: 'casey',
        approvedAt: Date.UTC(2026, 9, 1),
        approvalId: 'approval-casey',
        approvedBy: 'human:local:operator',
      },
      ownerPrincipalId: 'human:tailscale-serve:casey',
      scope: 'orchestration:read orchestration:operate',
      expiresAt: null,
    });
    expect(
      pairing.credentialHoldsScope(token.token.id, 'orchestration:operate'),
    ).toBe(true);
    capped = true;
    expect(
      pairing.credentialHoldsScope(token.token.id, 'orchestration:operate'),
    ).toBe(false);
  });

  test('the access of a login that is somebody else’s has ended with their last device or token, until they connect again', async () => {
    const { security } = await station();
    const pairing = security.devicePairing;
    const login = 'sam@example.test';
    const sam = `human:tailscale-serve:${login}`;
    const phone = pair(pairing, login, STANDARD);
    const reader = pair(pairing, login, 'orchestration:read');
    pair(pairing, 'robin@example.test', STANDARD);
    pairing.ownLoginRead('me@example.test');
    expect(security.accessState(sam)).toBeUndefined();
    pairing.answerLogin(login, 'anothers');
    expect(security.accessState(sam)).toBe('stands');
    // What is left may only read, and somebody else's phone doesn't count.
    pairing.revokeDevice(phone.device.id, 'operator-credential');
    expect(security.accessState(sam)).toBe('ended');
    pairing.revokeDevice(reader.device.id, 'operator-credential');
    for (const { device } of [phone, reader])
      pairing.removeRevokedDevice(device.id, 'operator-credential');
    expect(security.accessState(sam)).toBe('ended');
    // The list was lost: nobody knows any more what they had.
    const lost = vi
      .spyOn(pairing, 'deviceListLost', 'get')
      .mockReturnValue(true);
    expect(security.accessState(sam)).toBe('waits');
    lost.mockRestore();
    const again = pair(pairing, login, STANDARD);
    expect(security.accessState(sam)).toBe('stands');
    const token = await pairing.mintPersonalToken({
      name: 'script',
      binding: again.device.principalBinding!,
      ownerPrincipalId: sam,
      scope: 'orchestration:read orchestration:operate',
      expiresAt: null,
    });
    pairing.revokeDevice(again.device.id, 'operator-credential');
    // As long as the token may still send, so does what Station goes on with.
    const may = security.deviceMaySendChat(token.token.id);
    expect(security.accessState(sam)).toBe(
      may ? 'stands' : may === null ? 'waits' : 'ended',
    );
    await pairing.revokePersonalToken(token.token.id);
    expect(security.accessState(sam)).toBe('ended');
    // It turns out to be the owner's after all: then this isn't asked.
    pairing.answerLogin(login, 'owners');
    expect(security.accessState(sam)).toBeUndefined();
  });

  test('a guest account’s access has ended once its sign-in is disabled, and not before', async () => {
    const { security } = await station();
    const guest = 'human:deployment:dana';
    let disabled = false;
    security.devicePairing.setAccountDirectory({
      issuer: 'urn:test',
      standing: () => (disabled ? 'disabled' : 'current'),
      list: () => [
        { principal: { id: guest }, accountId: 'dana', disabled } as never,
      ],
    });
    // A current account isn't one connection: other rules answer for it.
    expect(security.accessState(guest)).toBeUndefined();
    disabled = true;
    expect(security.accessState(guest)).toBe('ended');
    expect(security.accessState('human:deployment:robin')).toBeUndefined();
    disabled = false;
    expect(security.accessState(guest)).toBeUndefined();
  });

  test('a disabled guest account ends only its own work: a device tied to somebody else’s account keeps its access', async () => {
    const { security } = await station();
    const { directory, state } = accounts();
    const other = 'human:deployment:robin';
    security.devicePairing.setAccountDirectory({
      ...directory,
      standing: (subject, since) =>
        subject === 'robin' ? 'current' : directory.standing(subject, since),
      list: () =>
        ['dana', 'robin'].map((accountId) => ({
          principal: { id: `human:deployment:${accountId}` } as never,
          accountId,
          disabled: accountId === 'dana' && state.disabled,
        })),
    });
    const access = (deviceId: string) =>
      security.accessState(`human:device:${deviceId}`);
    const danas = pairAccountDevice(security.devicePairing, directory.issuer);
    const lent = pairAccountDevice(
      security.devicePairing,
      directory.issuer,
      'robin',
    );
    expect([danas, lent].map(({ device }) => access(device.id))).toEqual([
      'stands',
      'stands',
    ]);
    state.disabled = true;
    // Whatever stands under the account, and under a device tied to it.
    expect(security.accessState('human:deployment:dana')).toBe('ended');
    expect(access(danas.device.id)).toBe('ended');
    // The device they used last, signed in as somebody else, is that person's.
    expect(access(lent.device.id)).toBe('stands');
    expect(security.accessState(other)).toBeUndefined();
  });

  test('R3-2: an account-tied token may not once its account is disabled or signed out after it was made', async () => {
    const { security, now, advance } = await station();
    const { directory, state } = accounts();
    security.devicePairing.setAccountDirectory(directory);
    const mint = () =>
      security.devicePairing.mintPersonalToken({
        name: 'script',
        binding: {
          kind: 'account',
          issuer: directory.issuer,
          subject: 'dana',
          displayName: 'Dana',
          approvedAt: Date.UTC(2026, 9, 1),
          approvalId: 'approval-dana',
          approvedBy: 'human:local:operator',
        },
        ownerPrincipalId: 'human:deployment:dana',
        scope: 'orchestration:read orchestration:operate',
        expiresAt: null,
      });
    const signedOut = await mint();
    advance(1);
    const queuedAt = now();
    expect(security.deviceMaySendChat(signedOut.token.id, queuedAt)).toBe(true);
    advance(1);
    state.signedOutAt = now();
    expect(security.deviceMaySendChat(signedOut.token.id, queuedAt)).toBe(
      false,
    );

    advance(1);
    const disabled = await mint();
    expect(security.deviceMaySendChat(disabled.token.id, now())).toBe(true);
    state.disabled = true;
    expect(security.deviceMaySendChat(disabled.token.id, now())).toBe(false);
  });

  test('R3-3: an account-bound device may not once its account is disabled, or signed out since the message was queued', async () => {
    const { security, now, advance } = await station();
    const { directory, state } = accounts();
    security.devicePairing.setAccountDirectory(directory);
    const dana = pairAccountDevice(security.devicePairing, directory.issuer);
    expect(dana.device.principalBinding).toMatchObject({ kind: 'account' });
    advance(1);
    const queuedAt = now();
    expect(security.deviceMaySendChat(dana.device.id, queuedAt)).toBe(true);
    // Signed out everywhere after it queued: the session that queued it is
    // gone, so it is not sent.
    advance(1);
    state.signedOutAt = now();
    expect(security.deviceMaySendChat(dana.device.id, queuedAt)).toBe(false);
    // Queued after that sign-out (a fresh sign-in): it may.
    advance(1);
    expect(security.deviceMaySendChat(dana.device.id, now())).toBe(true);
    state.disabled = true;
    expect(security.deviceMaySendChat(dana.device.id, now())).toBe(false);
  });

  test('R3-3: an account-bound device may not when no account directory answers for its issuer', async () => {
    const { security, now } = await station();
    const { directory } = accounts();
    security.devicePairing.setAccountDirectory(directory);
    const dana = pairAccountDevice(security.devicePairing, directory.issuer);
    expect(security.deviceMaySendChat(dana.device.id, now())).toBe(true);
    security.devicePairing.setAccountDirectory(undefined);
    expect(security.deviceMaySendChat(dana.device.id, now())).toBe(false);
  });
});
