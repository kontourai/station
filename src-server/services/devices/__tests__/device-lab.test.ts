import { randomUUID } from 'node:crypto';
import { cpSync } from 'node:fs';
import { join } from 'node:path';
import type {
  DeviceLabAccount,
  DeviceLabCommand,
} from '@kontourai/station-contracts/mobile-device';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ToolServerCredentialStore } from '../../plugins/tool-server-credential-store.js';
import {
  type Allocation,
  DeviceLab,
  type LabActor,
  type LabDriver,
} from '../device-lab.js';
import * as keychain from '../device-lab-keyring.js';
import { appiumScreen, remoteLab } from '../device-lab-providers.js';

const temp = trackTempDirs();
const labs: DeviceLab[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await Promise.all(labs.splice(0).map((l) => l.dispose()));
});
const operator = { operator: true, project: null };
const a = { operator: false, project: 'alpha' };
const b = { operator: false, project: 'beta' };
const local: DeviceLabAccount = {
  provider: 'local',
  label: 'Phone',
  platform: 'ios',
  model: 'Phone',
  dailyMinutes: 30,
  username: '',
  secret: '',
  app: '',
};
const lease = (): Allocation => ({
  id: randomUUID(),
  state: 'starting',
  project: 'alpha',
  expiresAt: Date.now() + 300000,
});
function open(home: string, driver: LabDriver, enabled = () => true) {
  const lab = new DeviceLab(home, enabled, driver, () => true);
  labs.push(lab);
  return lab;
}
async function setup() {
  const home = temp('device-lab-');
  let enabled = true;
  const driver = {
    create: vi.fn(async () => randomUUID()),
    release: vi.fn(async () => {}),
    watching: vi.fn(async () => false),
  };
  const lab = open(home, driver, () => enabled);
  const run = (actor: LabActor, c: DeviceLabCommand) =>
    lab.run(actor, c, () => true);
  await run(operator, {
    kind: 'policy',
    provider: 'local',
    enabled: true,
    gateway: '',
  });
  await run(operator, { kind: 'connect', owner: 'operator', account: local });
  const slot = lab.view(operator, []).slots[0]!.id;
  for (const actor of [a, b])
    await run(
      { ...actor, operator: true },
      { kind: 'grant', slot, enabled: true },
    );
  const reserve = {
    kind: 'reserve',
    slot,
    minutes: 15,
    confirmCharge: false,
  } as const;
  return {
    driver,
    home,
    lab,
    slot,
    run,
    reserve,
    disable: () => {
      enabled = false;
    },
  };
}
test('one winner, a FIFO claim without automatic start, a new identity and stale return protection', async () => {
  const { run, slot, lab, driver, reserve } = await setup();
  const race = await Promise.allSettled([run(a, reserve), run(b, reserve)]);
  expect(race.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
  const first = lab.grants('alpha')[0]!;
  expect(first.deviceId).toBeTruthy();
  expect(lab.grants('beta')).toEqual([]);
  expect(lab.view(b, []).slots[0]?.reservation).toBeUndefined();
  const reservation = lab.view(a, []).slots[0]!.reservation!.id;
  await run(b, { kind: 'queue', slot });
  await run(a, { kind: 'return', slot, reservation });
  expect(driver.release).toHaveBeenCalledOnce();
  expect(lab.grants('alpha')).toEqual([]);
  expect(driver.create).toHaveBeenCalledOnce();
  await expect(run(a, reserve)).rejects.toThrow('busy');
  await run(b, reserve);
  expect(lab.grants('beta')[0]?.deviceId).not.toBe(first.deviceId);
  await expect(
    run(operator, { kind: 'return', slot, reservation }),
  ).rejects.toThrow('denied');
  expect(driver.release).toHaveBeenCalledOnce();
  await run({ ...b, operator: true }, { kind: 'grant', enabled: false, slot });
  expect(lab.grants('beta')).toEqual([]);
  await expect(run(a, reserve)).rejects.toThrow('limit');
});
test('revoking the first claim starts a fresh two-minute window for the next Project', async () => {
  const { run, slot, lab, reserve } = await setup();
  const c = { operator: false, project: 'gamma' };
  const d = { operator: false, project: 'delta' };
  for (const actor of [c, d])
    await run(
      { ...actor, operator: true },
      { kind: 'grant', slot, enabled: true },
    );
  await run(a, reserve);
  for (const actor of [b, c, d]) await run(actor, { kind: 'queue', slot });
  const reservation = lab.view(a, []).slots[0]!.reservation!.id;
  await run(a, { kind: 'return', slot, reservation });
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 90_000);
  await run({ ...b, operator: true }, { kind: 'grant', slot, enabled: false });
  clock.mockReturnValue(now + 121_000);
  await expect(run(d, reserve)).rejects.toThrow('busy');
  clock.mockReturnValue(now + 211_000);
  await expect(run(c, reserve)).rejects.toThrow('busy');
  await run(d, reserve);
  expect(lab.grants('delta')).toHaveLength(1);
});

test('revokes access immediately on disable and quarantines a failed reset until a successful retry', async () => {
  const { run, lab, driver, slot, reserve, disable } = await setup();
  await run(a, reserve);
  const reservation = lab.view(a, []).slots[0]!.reservation!.id;
  driver.release.mockRejectedValueOnce(new Error('offline'));
  disable();
  expect(lab.grants('alpha')).toEqual([]);
  await lab.sweep();
  expect(lab.view(operator, []).slots[0]?.state).toBe('blocked');
  await expect(run(a, { kind: 'retry', slot, reservation })).rejects.toThrow(
    'denied',
  );
  expect(driver.create).toHaveBeenCalledOnce();
});
test('a failed return cannot transfer to the next Project until cleanup succeeds', async () => {
  const { run, lab, driver, slot, reserve } = await setup();
  await run(a, reserve);
  const reservation = lab.view(a, []).slots[0]!.reservation!.id;
  driver.release.mockRejectedValueOnce(new Error('offline'));
  await expect(run(a, { kind: 'return', slot, reservation })).rejects.toThrow(
    'cleanup',
  );
  await expect(run(b, reserve)).rejects.toThrow('busy');
  expect(lab.grants('alpha')).toEqual([]);
  await run(operator, { kind: 'retry', slot, reservation });
  await run(b, reserve);
  expect(lab.grants('beta')).toHaveLength(1);
});
test('a restarted host cleans up the recorded resource without granting or starting another device', async () => {
  const { run, home, driver, reserve } = await setup();
  await run(a, reserve);
  const restored = temp('lab-recovery-');
  cpSync(home, restored, { recursive: true });
  const recovery = open(restored, driver);
  expect(recovery.grants('alpha')).toEqual([]);
  await vi.waitFor(() =>
    expect(recovery.view(operator, []).slots[0]?.state).toBe('available'),
  );
  expect(driver.create).toHaveBeenCalledOnce();
  expect(driver.release).toHaveBeenCalledOnce();
});
test('daily usage accumulates across returns and restart, then resets at UTC midnight', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-12-13T23:59:00Z'));
    const { run, home, driver, reserve, lab, slot } = await setup();
    await run(a, reserve);
    await run(a, {
      kind: 'return',
      slot,
      reservation: lab.view(a, []).slots[0]!.reservation!.id,
    });
    await run(a, { ...reserve, minutes: 10 });
    await lab.dispose();
    const restored = open(home, driver);
    const read = () =>
      restored.view(operator, [{ id: 'alpha', slug: 'renamed' }]).slots[0];
    expect(read()).toMatchObject({
      remainingMinutes: 5,
      usage: { projects: [{ slug: 'renamed', minutes: 25 }] },
    });
    vi.setSystemTime(new Date('2026-12-14T00:00:00Z'));
    expect(read()).toMatchObject({
      remainingMinutes: 30,
      usage: { projects: [] },
    });
    await restored.run(a, reserve, () => true);
    expect(read()).toMatchObject({
      remainingMinutes: 15,
      usage: { projects: [{ slug: 'renamed', minutes: 15 }] },
    });
  } finally {
    vi.useRealTimers();
  }
});
test('unwatched local devices are returned after the idle grace', async () => {
  const { run, lab, driver, reserve } = await setup();
  await run(a, reserve);
  await lab.sweep();
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + 301000);
  await lab.sweep();
  expect(driver.release).toHaveBeenCalledOnce();
  expect(lab.grants('alpha')).toEqual([]);
});
test.each(['browserstack', 'sauce'] as const)(
  '%s creates an Appium session, takes a screenshot, taps and returns it',
  async (provider) => {
    const account = {
      ...local,
      provider,
      username: 'test',
      secret: 'fixture',
      app: provider === 'sauce' ? 'storage:example' : 'bs://example',
    };
    const row = lease();
    const fetch = vi.fn(async (url: string) =>
      Response.json({
        value: url.endsWith('/window/rect')
          ? { width: 400, height: 800 }
          : url.endsWith('/session')
            ? { sessionId: 'session-1' }
            : url.endsWith('/screenshot')
              ? 'iVBORw0KGgoAAA'
              : null,
      }),
    );
    vi.stubGlobal('fetch', fetch);
    row.resource = await remoteLab.create(account, row, '');
    await appiumScreen(account, row, { x: 0.5, y: 0.25 });
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/actions'),
      expect.objectContaining({
        body: expect.stringContaining('"x":200,"y":200'),
      }),
    );
    await remoteLab.release(account, row, '');
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/wd/hub/session',
      '/wd/hub/session/session-1/window/rect',
      '/wd/hub/session/session-1/actions',
      '/wd/hub/session/session-1/screenshot',
      '/wd/hub/session/session-1',
    ]);
    expect(fetch).toHaveBeenLastCalledWith(
      expect.stringContaining(
        provider === 'sauce' ? 'saucelabs.com' : 'browserstack.com',
      ),
      expect.objectContaining({ method: 'DELETE', redirect: 'error' }),
    );
  },
);
test('Simlock requests only virtual devices and verifies removal from the active leases', async () => {
  const account = { ...local, provider: 'simlock' as const, secret: 'fixture' };
  const row = lease();
  const fetch = vi.fn(async (url: string) =>
    Response.json(
      url.endsWith('/leases')
        ? { leases: [] }
        : url.endsWith('lse_1')
          ? { released: true }
          : {
              request: {
                id: 'req_1',
                state: 'granted',
                lease: { id: 'lse_1' },
              },
            },
    ),
  );
  vi.stubGlobal('fetch', fetch);
  row.resource = await remoteLab.create(account, row, 'https://lab.example');
  await remoteLab.release(account, row, 'https://lab.example');
  expect(fetch).toHaveBeenCalledWith(
    'https://lab.example/v1/lease-requests',
    expect.objectContaining({
      body: expect.stringContaining('"physical":false'),
    }),
  );
  expect(fetch).toHaveBeenCalledWith(
    'https://lab.example/v1/leases/lse_1',
    expect.objectContaining({ method: 'DELETE' }),
  );
  expect(fetch).toHaveBeenLastCalledWith(
    'https://lab.example/v1/leases',
    expect.anything(),
  );
});
test('Firebase submits one Robo matrix and verifies cancellation', async () => {
  const account = {
    ...local,
    provider: 'firebase' as const,
    username: 'firebase-test',
    model: 'pixel/34',
    app: 'gs://test/app.apk',
  };
  const row = lease();
  let cancelled = false;
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith(':cancel')) cancelled = true;
    return Response.json({
      testMatrixId: 'matrix-1',
      state: cancelled ? 'CANCELLED' : 'RUNNING',
    });
  });
  vi.stubGlobal('fetch', fetch);
  row.resource = await remoteLab.create(account, row, '');
  await remoteLab.release(account, row, '');
  expect(fetch).toHaveBeenCalledWith(
    expect.stringContaining(`requestId=${row.id}`),
    expect.objectContaining({
      body: expect.stringContaining('androidRoboTest'),
    }),
  );
  expect(cancelled).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(4);
});
test('Device Farm requests a specific device and verifies stop before release', async () => {
  const aws = await import('@aws-sdk/client-device-farm');
  const send = vi.spyOn(aws.DeviceFarmClient.prototype, 'send');
  let stopped = false;
  send.mockImplementation(async (cmd: unknown) => {
    if (cmd instanceof aws.StopRemoteAccessSessionCommand) stopped = true;
    return {
      remoteAccessSession: {
        arn: 'session',
        status: stopped ? 'COMPLETED' : 'RUNNING',
        endpoints: { interactiveEndpoint: 'https://devicefarm.example/view' },
      },
    };
  });
  const row = lease();
  const account = {
    ...local,
    provider: 'aws' as const,
    model: 'device',
    app: 'project',
  };
  row.resource = await remoteLab.create(account, row, '');
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({
        deviceArn: 'device',
        projectArn: 'project',
      }),
    }),
    expect.anything(),
  );
  expect(row.launch).toBe('https://devicefarm.example/view');
  await remoteLab.release(account, row, '');
  expect(stopped).toBe(true);
  expect(row.launch).toBeUndefined();
});

test('a cloud start with an unknown outcome cannot replay or be cleared by a Project admin', async () => {
  const driver = {
    create: vi.fn(async (): Promise<string> => {
      throw new Error('timeout');
    }),
    release: vi.fn(async () => {
      throw new Error('unknown');
    }),
  };
  const lab = open(temp('lab-unknown-'), driver);
  const run = (actor: LabActor, cmd: DeviceLabCommand) =>
    lab.run(actor, cmd, () => true);
  await run(operator, {
    kind: 'policy',
    enabled: true,
    provider: 'browserstack',
    gateway: '',
  });
  await run(a, {
    kind: 'connect',
    owner: 'project',
    account: {
      ...local,
      provider: 'browserstack',
      username: 'test',
      secret: 'fixture',
      app: 'bs://test',
    },
  });
  const slot = lab.view(a, []).slots[0]!.id;
  const start = {
    kind: 'reserve',
    slot,
    minutes: 5,
    confirmCharge: true,
  } as const;
  await expect(run(a, start)).rejects.toThrow('cleanup');
  await expect(run(a, start)).rejects.toThrow('busy');
  const row = lab.view(a, []).slots[0]!;
  expect(row.state).toBe('blocked');
  expect(row.allowReconcile).toBe(false);
  const reconcile = {
    kind: 'reconcile',
    slot,
    reservation: row.reservation!.id,
  } as const;
  await expect(run(a, reconcile)).rejects.toThrow('denied');
  await run(operator, reconcile);
  expect(lab.view(a, []).slots[0]?.state).toBe('available');
  expect(driver.create).toHaveBeenCalledOnce();
});

test('a keychain slot keeps only a reference across restarts, refuses a locked key before debit and deletes it on disconnect', async () => {
  const home = temp('lab-keyring-');
  const token = randomUUID();
  const key = {
    read: vi.fn(async () => token),
    write: vi.fn(async () => {}),
    remove: vi.fn(async () => true),
  };
  const entry = vi.spyOn(keychain, 'labKey').mockResolvedValue(key);
  const driver = {
    create: vi.fn(async () => 'session'),
    release: vi.fn(async () => {}),
  };
  const lab = open(home, driver);
  const account = {
    ...local,
    provider: 'expo' as const,
    secret: token,
    app: randomUUID(),
  };
  await lab.run(
    operator,
    { kind: 'policy', provider: 'expo', enabled: true, gateway: '' },
    () => true,
  );
  await lab.run(
    a,
    { kind: 'connect', account, owner: 'project', storage: 'keyring' },
    () => true,
  );
  const slot = lab.view(a, []).slots[0]!.id;
  expect(entry).toHaveBeenCalledWith(home, slot);
  expect(key.write).toHaveBeenCalledWith(token);
  const disk = new ToolServerCredentialStore(join(home, 'devices', 'lab'));
  expect(disk.get(slot, 'LAB')).not.toContain(token);
  await lab.dispose();
  const restart = open(home, driver);
  const reserve = {
    kind: 'reserve' as const,
    slot,
    minutes: 5,
    confirmCharge: true,
  };
  key.read.mockRejectedValueOnce(new Error('locked'));
  await expect(restart.run(a, reserve, () => true)).rejects.toThrow('keyring');
  expect(driver.create).not.toHaveBeenCalled();
  expect(restart.view(a, []).slots[0]).toMatchObject({
    remainingMinutes: 30,
    storage: 'keyring',
  });
  await restart.run(a, reserve, () => true);
  expect(driver.create).toHaveBeenCalledWith(account, expect.anything(), '');
  expect(disk.get(slot, 'LAB')).not.toContain(token);
  const reservation = restart.view(a, []).slots[0]!.reservation!.id;
  await restart.run(a, { kind: 'return', slot, reservation }, () => true);
  await restart.run(a, { kind: 'disconnect', slot }, () => true);
  expect(key.remove).toHaveBeenCalledOnce();
});
test.each(['ios', 'android'] as const)(
  'physical %s grants require explicit consent and only the named Appium session is ended',
  async (platform) => {
    const account = {
      ...local,
      platform,
      provider: 'physical' as const,
      model: platform === 'ios' ? '00008030-001234567890ABCD' : 'R3ABC1234',
    };
    const lab = open(temp('lab-usb-'), remoteLab);
    const run = (actor: LabActor, cmd: DeviceLabCommand) =>
      lab.run(actor, cmd, () => true);
    await run(operator, {
      kind: 'policy',
      enabled: true,
      provider: 'physical',
      gateway: '',
    });
    await expect(
      run(a, { kind: 'connect', account, owner: 'project' }),
    ).rejects.toThrow('denied');
    const cmd = { kind: 'connect', account, owner: 'operator' } as const;
    await run(operator, cmd);
    await expect(run(operator, cmd)).rejects.toThrow('busy');
    const slot = lab.view(operator, []).slots[0]!.id;
    const grant = { kind: 'grant', slot, enabled: true } as const;
    await expect(run({ ...a, operator: true }, grant)).rejects.toThrow(
      'confirm',
    );
    await run({ ...a, operator: true }, { ...grant, confirmPersistent: true });
    const reserve = {
      kind: 'reserve',
      slot,
      minutes: 5,
      confirmCharge: true,
    } as const;
    await expect(run(a, reserve)).rejects.toThrow('confirm');
    const fetch = vi.fn(async (url: string) =>
      Response.json({
        value: url.endsWith('/session')
          ? { sessionId: 'phone-1', capabilities: { udid: account.model } }
          : url.endsWith('/screenshot')
            ? 'iVBORw0KGgoAAA'
            : null,
      }),
    );
    vi.stubGlobal('fetch', fetch);
    await run(a, { ...reserve, confirmPersistent: true });
    const reservation = lab.view(a, []).slots[0]!.reservation!.id;
    const base = 'http://127.0.0.1:4723/session';
    expect(fetch).toHaveBeenCalledWith(
      base,
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"appium:noReset":true'),
      }),
    );
    await expect(lab.screen(b, slot, reservation)).rejects.toThrow('denied');
    expect(await lab.screen(a, slot, reservation)).toBe('iVBORw0KGgoAAA');
    await run(a, { kind: 'return', slot, reservation });
    expect(fetch).toHaveBeenLastCalledWith(
      `${base}/phone-1`,
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(fetch).toHaveBeenCalledTimes(3);
  },
);
test('Expo start, preview and stop separate account and preview credentials and confirm the session identity', async () => {
  const account = {
    ...local,
    provider: 'expo' as const,
    secret: 'account-key',
    app: randomUUID(),
    model: 'auto',
    platform: 'android' as const,
  };
  const lab = open(temp('lab-expo-'), remoteLab);
  await lab.run(
    operator,
    { kind: 'policy', provider: 'expo', enabled: true, gateway: '' },
    () => true,
  );
  await lab.run(a, { kind: 'connect', owner: 'project', account }, () => true);
  const slot = lab.view(a, []).slots[0]!.id;
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const auth = new Headers(init.headers).get('authorization');
    if (url === 'https://api.expo.dev/graphql') {
      expect(auth).toBe('Bearer account-key');
      const { query, variables } = JSON.parse(String(init.body));
      if (query.includes('mutation Start')) {
        expect(variables.input).toMatchObject({
          platform: 'ANDROID',
          type: 'AGENT_DEVICE',
          appId: account.app,
          maxRunTimeMinutes: 5,
        });
        return Response.json({
          data: {
            deviceRunSession: { createDeviceRunSession: { id: 'run1' } },
          },
        });
      }
      expect(variables.id).toBe('run1');
      if (query.includes('mutation Stop'))
        return Response.json({
          data: {
            deviceRunSession: {
              ensureDeviceRunSessionStopped: { id: 'run1', status: 'STOPPED' },
            },
          },
        });
      return Response.json({
        data: {
          deviceRunSessions: {
            byId: {
              id: 'run1',
              status: 'IN_PROGRESS',
              remoteConfig: {
                previewApiUrl: 'https://preview.example/',
                webPreviewToken: 'preview-key',
              },
            },
          },
        },
      });
    }
    expect(auth).toBe('Bearer preview-key');
    if (url === 'https://preview.example/vendor/serve-emu/api')
      return Response.json({ serial: 'emulator-5554' });
    expect(url).toBe(
      'https://preview.example/vendor/serve-emu/api/screenshot?device=emulator-5554',
    );
    return new Response(Buffer.from('iVBORw0KGgoAAA==', 'base64'));
  });
  vi.stubGlobal('fetch', fetch);
  await lab.run(
    a,
    { kind: 'reserve', slot, minutes: 5, confirmCharge: true },
    () => true,
  );
  const reservation = lab.view(a, []).slots[0]!.reservation!.id;
  expect(await lab.screen(a, slot, reservation)).toBe('iVBORw0KGgoAAA==');
  expect(JSON.stringify(lab.view(a, []))).not.toContain('-key');
  await lab.run(a, { kind: 'return', slot, reservation }, () => true);
  expect(fetch).toHaveBeenCalledTimes(6);
});

test('Simlock video stays scoped and revoking the grant cancels an in-flight feed', async () => {
  const lab = open(temp('lab-stream-'), {
    create: async () => 'req-1',
    release: async () => {},
  });
  const account = { ...local, provider: 'simlock' as const, secret: 'fixture' };
  await lab.run(
    operator,
    {
      kind: 'policy',
      provider: 'simlock',
      gateway: 'https://pool.example',
      enabled: true,
    },
    () => true,
  );
  await lab.run(
    operator,
    { kind: 'connect', owner: 'operator', account },
    () => true,
  );
  const slot = lab.view(operator, []).slots[0]!.id;
  await lab.run(
    { ...a, operator: true },
    { kind: 'grant', slot, enabled: true },
    () => true,
  );
  await lab.run(
    a,
    { kind: 'reserve', slot, minutes: 5, confirmCharge: true },
    () => true,
  );
  const reservation = lab.view(a, []).slots[0]!.reservation!.id;
  let signal: AbortSignal | undefined;
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('req-1'))
      return Response.json({
        request: { id: 'req-1', state: 'granted', lease: { id: 'lease-1' } },
      });
    expect(url).toBe('https://pool.example/v1/leases/lease-1/stream');
    signal = init.signal!;
    return new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array([1, 2]));
          signal?.addEventListener('abort', () => c.error(new Error('ended')));
        },
      }),
    );
  });
  vi.stubGlobal('fetch', fetch);
  const stream = (actor: LabActor) =>
    lab.stream(
      actor,
      slot,
      reservation,
      new AbortController().signal,
      async () => true,
    );
  await expect(stream(b)).rejects.toThrow('denied');
  expect(fetch).not.toHaveBeenCalled();
  const reader = (await stream(a)).getReader();
  expect((await reader.read()).value).toEqual(new Uint8Array([1, 2]));
  await lab.run(
    { ...a, operator: true },
    { kind: 'grant', slot, enabled: false },
    () => true,
  );
  expect(signal?.aborted).toBe(true);
  await expect(reader.read()).rejects.toThrow();
});

test('moving an idle account to the keychain preserves its grant and refuses access by a grantee', async () => {
  const home = temp('lab-move-');
  const lab = open(home, remoteLab);
  const token = randomUUID();
  const key = {
    read: vi.fn(async () => token),
    write: vi.fn(async () => {}),
    remove: vi.fn(async () => true),
  };
  vi.spyOn(keychain, 'labKey').mockResolvedValue(key);
  const account = {
    ...local,
    provider: 'expo' as const,
    secret: token,
    app: randomUUID(),
  };
  await lab.run(
    operator,
    { kind: 'policy', provider: 'expo', enabled: true, gateway: '' },
    () => true,
  );
  await lab.run(
    operator,
    { kind: 'connect', owner: 'operator', account },
    () => true,
  );
  const slot = lab.view(operator, []).slots[0]!.id;
  await lab.run(
    { ...a, operator: true },
    { kind: 'grant', slot, enabled: true },
    () => true,
  );
  const protect = { kind: 'protect', slot } as const;
  await expect(lab.run(a, protect, () => true)).rejects.toThrow('denied');
  expect(key.write).not.toHaveBeenCalled();
  key.write.mockRejectedValueOnce(new Error('locked'));
  await expect(lab.run(operator, protect, () => true)).rejects.toThrow(
    'keyring',
  );
  const disk = new ToolServerCredentialStore(join(home, 'devices', 'lab'));
  expect(disk.get(slot, 'LAB')).toContain(token);
  await lab.run(operator, protect, () => true);
  expect(key.write).toHaveBeenCalledWith(token);
  expect(disk.get(slot, 'LAB')).not.toContain(token);
  expect(lab.view(a, []).slots[0]).toMatchObject({
    id: slot,
    storage: 'keyring',
    granted: true,
  });
});

test('an Appium identity mismatch ends the newly created session without exposing the wrong phone', async () => {
  const lab = open(temp('lab-mismatch-'), remoteLab);
  const account = {
    ...local,
    provider: 'physical' as const,
    platform: 'android' as const,
    model: 'SERIAL123',
  };
  await lab.run(
    operator,
    { kind: 'policy', provider: 'physical', enabled: true, gateway: '' },
    () => true,
  );
  await lab.run(
    operator,
    { kind: 'connect', account, owner: 'operator' },
    () => true,
  );
  const slot = lab.view(operator, []).slots[0]!.id;
  await lab.run(
    { ...a, operator: true },
    { kind: 'grant', slot, enabled: true, confirmPersistent: true },
    () => true,
  );
  const fetch = vi.fn(async () =>
    Response.json({
      value: {
        sessionId: 'wrong-phone',
        capabilities: { deviceUDID: 'OTHER456' },
      },
    }),
  );
  vi.stubGlobal('fetch', fetch);
  await expect(
    lab.run(
      a,
      {
        kind: 'reserve',
        slot,
        minutes: 5,
        confirmPersistent: true,
        confirmCharge: false,
      },
      () => true,
    ),
  ).rejects.toThrow('start');
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenLastCalledWith(
    'http://127.0.0.1:4723/session/wrong-phone',
    expect.objectContaining({ method: 'DELETE' }),
  );
  expect(lab.view(a, []).slots[0]?.state).toBe('available');
});
