import { PAIRING_SCOPE_TERMINAL_OPERATE } from '@kontourai/station-contracts';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { requiredPairingScope } from '../../security/pairing-route-scopes.js';
import { DeviceLab } from '../../services/devices/device-lab.js';
import { DeviceShareStore } from '../../services/devices/device-shares.js';
import {
  createDeviceToolchainRoutes,
  type DeviceToolchainRoutesDeps,
} from '../device-toolchain.js';

const make = trackTempDirs();
const labs: DeviceLab[] = [];
afterEach(async () => {
  await Promise.all(labs.splice(0).map((l) => l.dispose()));
});
const secret = 'test-only-never-return';
const account = {
  provider: 'browserstack',
  platform: 'android',
  label: 'Beta test',
  model: 'Pixel',
  username: 'test',
  secret,
  app: 'bs://test',
  dailyMinutes: 30,
};
function setup() {
  const home = make('lab-routes-');
  let enabled = false;
  const shares = new DeviceShareStore(home);
  const driver = {
    create: vi.fn(async () => 'remote-session'),
    release: vi.fn(async () => {}),
  };
  const lab = new DeviceLab(
    home,
    () => enabled,
    driver,
    () => true,
  );
  labs.push(lab);
  const app = createDeviceToolchainRoutes({
    service: {} as DeviceToolchainRoutesDeps['service'],
    lab,
    shares,
    isRequestPrincipalCurrent: () => true,
    listProjects: () =>
      ['alpha', 'beta'].map((slug) => ({ id: `id-${slug}`, slug })),
    access: {
      shares,
      resolveProject: (slug) =>
        ['alpha', 'beta'].includes(slug) ? { id: `id-${slug}` } : undefined,
      authorizeOperator: async (r) => r.headers.get('actor') === 'operator',
      authorizeProject: async (r, id) =>
        r.headers.get('actor') === `admin-${id}`
          ? { kind: 'project-admin', principalId: 'admin' }
          : undefined,
    },
  });
  const request = (actor: string, slug: string, body?: unknown) =>
    app.request(
      slug ? `/toolchain/lab?projectSlug=${slug}` : '/toolchain/lab',
      {
        headers: { actor },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      },
    );
  return {
    request,
    enable: () => {
      enabled = true;
    },
    driver,
    shares,
  };
}
test('disabled, undelegated and out-of-scope Project routes refuse before any allocation', async () => {
  const { request, enable, driver } = setup();
  expect(
    requiredPairingScope('POST', '/api/mobile-devices/toolchain/lab'),
  ).toBe(PAIRING_SCOPE_TERMINAL_OPERATE);
  const disabled = await request('operator', 'alpha');
  expect(disabled.status).toBe(404);
  expect(await disabled.json()).toMatchObject({
    code: 'feature_preview_disabled',
    previewId: 'device-lab',
  });
  enable();
  expect((await request('admin-id-alpha', 'beta')).status).toBe(403);
  expect((await request('viewer', 'alpha')).status).toBe(403);
  expect(
    (
      await request('admin-id-alpha', 'alpha', {
        kind: 'policy',
        provider: 'browserstack',
        enabled: true,
        gateway: '',
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await request('operator', 'alpha', {
        kind: 'connect',
        account,
        owner: 'operator',
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await request('operator', 'alpha', {
        kind: 'connect',
        account: { ...account, endpoint: 'https://other.example' },
        owner: 'operator',
      })
    ).status,
  ).toBe(400);
  expect(driver.create).not.toHaveBeenCalled();
});
test('operator opt-in lets an admin add BYOK with no shares and choose a separately granted operator account', async () => {
  const { request, enable, driver, shares } = setup();
  enable();
  const admin = (body?: unknown) => request('admin-id-alpha', 'alpha', body);
  const op = (body: unknown) => request('operator', 'alpha', body);
  expect(
    (
      await op({
        kind: 'policy',
        provider: 'browserstack',
        enabled: true,
        gateway: '',
      })
    ).status,
  ).toBe(200);
  expect(
    (await admin({ kind: 'connect', owner: 'operator', account })).status,
  ).toBe(403);
  const own = await admin({ kind: 'connect', owner: 'project', account });
  expect(own.status).toBe(200);
  expect(await own.text()).not.toContain(secret);
  const other = await request('admin-id-beta', 'beta');
  expect(await other.json()).toMatchObject({ data: { slots: [] } });
  const shared = await op({
    kind: 'connect',
    owner: 'operator',
    account: { ...account, secret: 'operator-key' },
  });
  const body = (await shared.json()) as {
    data: { slots: { owner: string; id: string }[] };
  };
  const slot = body.data.slots.find((row) => row.owner === 'operator')!.id;
  const reserve = { kind: 'reserve', minutes: 5, slot, confirmCharge: true };
  expect((await admin(reserve)).status).toBe(403);
  expect((await op({ kind: 'grant', slot, enabled: true })).status).toBe(200);
  expect((await admin({ ...reserve, confirmCharge: false })).status).toBe(409);
  expect(driver.create).not.toHaveBeenCalled();
  const answer = await admin(reserve);
  expect(answer.status).toBe(200);
  const text = await answer.text();
  expect(text).not.toContain('operator-key');
  expect(text).not.toContain(secret);
  expect(text).not.toContain('remote-session');
  expect(driver.create).toHaveBeenCalledWith(
    expect.objectContaining({ secret: 'operator-key' }),
    expect.anything(),
    '',
  );
  expect(shares.list('id-alpha')).toEqual([]);
  expect((await op({ kind: 'grant', slot, enabled: false })).status).toBe(200);
  expect(driver.release).toHaveBeenCalledOnce();
  const grant = { kind: 'grant', slot, enabled: true };
  expect((await request('operator', 'beta', grant)).status).toBe(200);
  const beta = await request('admin-id-beta', 'beta', {
    ...reserve,
    minutes: 10,
  });
  expect(await beta.json()).toMatchObject({
    data: {
      slots: [
        {
          remainingMinutes: 15,
          usage: {
            dailyMinutes: 30,
            projects: [{ slug: 'beta', minutes: 10 }],
          },
        },
      ],
    },
  });
  const station = await request('operator', '');
  expect(await station.json()).toMatchObject({
    data: {
      slots: [
        { owner: 'project' },
        {
          usage: {
            dailyMinutes: 30,
            projects: [
              { slug: 'alpha', minutes: 5 },
              { slug: 'beta', minutes: 10 },
            ],
          },
        },
      ],
    },
  });
  expect(await (await admin()).json()).toMatchObject({
    data: { slots: [{ owner: 'project', usage: { projects: [] } }] },
  });
});

test('provider failures cannot include private error details in a reservation response', async () => {
  const { request, enable, driver } = setup();
  enable();
  const op = (body: unknown) => request('operator', 'alpha', body);
  const admin = (body?: unknown) => request('admin-id-alpha', 'alpha', body);
  await op({
    kind: 'policy',
    provider: 'browserstack',
    enabled: true,
    gateway: '',
  });
  const response = await admin({ kind: 'connect', owner: 'project', account });
  const { data } = (await response.json()) as {
    data: { slots: { id: string }[] };
  };
  driver.create.mockRejectedValueOnce(new Error(secret));
  const failed = await admin({
    kind: 'reserve',
    minutes: 5,
    slot: data.slots[0]!.id,
    confirmCharge: true,
  });
  expect(driver.create).toHaveBeenCalledOnce();
  expect(failed.status).toBe(409);
  expect(await failed.json()).toEqual({ success: false, code: 'start' });
  expect(await (await admin()).json()).toMatchObject({
    data: {
      slots: [
        {
          remainingMinutes: 25,
          usage: {
            projects: [{ slug: 'alpha', minutes: 5 }],
          },
        },
      ],
    },
  });
});
test('phone setup accepts only an operator-specified hardware identifier and rejects an emulator or a client endpoint', async () => {
  const { enable, request } = setup();
  enable();
  const op = (body: unknown) => request('operator', 'alpha', body);
  await op({
    kind: 'policy',
    provider: 'physical',
    enabled: true,
    gateway: '',
  });
  const phone = {
    ...account,
    provider: 'physical',
    model: 'TEST1234',
    app: '',
    username: '',
    secret: '',
  };
  const connect = { kind: 'connect', owner: 'operator', account: phone };
  expect(
    (await request('admin-id-alpha', 'alpha', { ...connect, owner: 'project' }))
      .status,
  ).toBe(403);
  for (const fields of [
    { model: 'emulator-5554' },
    { endpoint: 'http://other.example' },
    { secret: 'hidden' },
    { platform: 'ios', model: 'not-a-udid' },
  ]) {
    expect(
      (await op({ ...connect, account: { ...phone, ...fields } })).status,
    ).toBe(400);
  }
  const result = await op(connect);
  expect(result.status).toBe(200);
  expect(await result.text()).not.toContain(phone.model);
});
test('only the reserving Project can open a binary viewer and its cancellation reaches Simlock', async () => {
  const { enable, request } = setup();
  enable();
  const admin = (body: unknown) => request('admin-id-alpha', 'alpha', body);
  await request('operator', 'alpha', {
    kind: 'policy',
    provider: 'simlock',
    enabled: true,
    gateway: 'https://simlock.example',
  });
  const connected = await admin({
    kind: 'connect',
    owner: 'project',
    account: { ...account, provider: 'simlock', username: '', app: '' },
  });
  const slot = (
    (await connected.json()) as { data: { slots: [{ id: string }] } }
  ).data.slots[0].id;
  const reserved = await admin({
    kind: 'reserve',
    slot,
    minutes: 5,
    confirmCharge: true,
  });
  const reservation = (
    (await reserved.json()) as {
      data: { slots: [{ reservation: { id: string } }] };
    }
  ).data.slots[0].reservation.id;
  const cmd = { kind: 'stream', slot, reservation };
  let aborted = false;
  const upstream = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (url, init) => {
      if (String(url).endsWith('remote-session'))
        return Response.json({
          request: {
            id: 'remote-session',
            state: 'granted',
            lease: { id: 'one' },
          },
        });
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
      });
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(Uint8Array.of(0, 0, 0, 1, 7));
          },
        }),
      );
    });
  try {
    expect((await request('admin-id-beta', 'beta', cmd)).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
    const response = await admin(cmd);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const reader = response.body!.getReader();
    expect((await reader.read()).value).toEqual(Uint8Array.of(0, 0, 0, 1, 7));
    await reader.cancel();
    expect(aborted).toBe(true);
  } finally {
    upstream.mockRestore();
  }
});
