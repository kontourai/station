import type {
  ComputerAccessStatus,
  ComputerBinding,
  ComputerWindow,
} from '@kontourai/station-contracts/computer-access';
import { afterEach, describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { ComputerAccessService } from '../../services/computer/computer-access-service.js';
import type { CuaDriverRuntime } from '../../services/computer/cua-driver-runtime.js';
import { LiveSurfaceRegistry } from '../../services/live-surface/registry.js';
import {
  type StationControlCaller,
  stationControlCallerPrincipal,
} from '../../tools/station-control-shared.js';
import { createComputerAccessRoutes } from '../computer-access.js';
import { createComputerAgentRoutes } from '../computer-agent.js';

const makeTempDir = trackTempDirs();

function png() {
  const bytes = Buffer.alloc(24);
  bytes.writeUInt32BE(0x89504e47, 0);
  bytes.write('IHDR', 12, 'ascii');
  bytes.writeUInt32BE(320, 16);
  bytes.writeUInt32BE(200, 20);
  return bytes;
}

let effect = 'confirmed';
const launcher = async (): Promise<CuaDriverRuntime> => ({
  closed: false,
  onClosed: () => {},
  close: async () => {},
  call: async (tool, args) => {
    if (tool === 'list_windows')
      return {
        isError: false,
        text: '',
        structured: {
          windows: [
            { pid: 10, window_id: 20, title: 'Editor', app_name: 'Ed' },
          ],
        },
        images: [],
      };
    if (tool === 'get_window_state')
      return {
        isError: false,
        text: '[1] text field',
        structured: {
          pid: args.pid,
          window_id: args.window_id,
          snapshot_id: 's1',
        },
        images: [{ data: png(), mimeType: 'image/png' }],
      };
    return { isError: false, text: '', structured: { effect }, images: [] };
  },
});

const services: ComputerAccessService[] = [];
afterEach(async () => {
  effect = 'confirmed';
  await Promise.all(services.splice(0).map((service) => service.dispose()));
});

function bound(
  partial: Partial<StationControlCaller> = {},
): StationControlCaller {
  return {
    sessionId: 'session-1',
    assurance: 'bound',
    principal: stationControlCallerPrincipal('operator', 'session-owner'),
    localProjectId: 'project-1',
    projectIdSource: 'session-record',
    conversationId: 'conv-1',
    ...partial,
  } as StationControlCaller;
}

function setup(
  options: { caller?: StationControlCaller | null; restricted?: boolean } = {},
) {
  const service = new ComputerAccessService({
    stationHome: makeTempDir('station-computer-routes-'),
    launcher,
    probeHost: async () => ({
      platform: 'linux',
      blockers: [],
      driver: {
        source: 'path',
        path: '/usr/bin/cua-driver',
        version: '0.79.3',
      },
    }),
    surfaces: new LiveSurfaceRegistry(),
    isOperatorRequest: async () => true,
  });
  services.push(service);
  const caller = options.caller === undefined ? bound() : options.caller;
  const agent = createComputerAgentRoutes({
    service,
    isInternalRequest: (request) => request.headers.get('x-internal') === '1',
    resolveCaller: () => caller,
    isOperatorPrincipal: (id) => id === 'operator',
    networkRestrictedSession: () => options.restricted === true,
  });
  const operator = createComputerAccessRoutes({
    service,
    authorizeOperator: async (request) =>
      request.headers.get('x-operator') === '1',
    isRequestPrincipalCurrent: () => true,
  });
  const callAgent = async (operation: string, body: unknown = {}) =>
    (
      await agent.request(`/${operation}`, {
        method: 'POST',
        headers: { 'x-internal': '1', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    ).json() as Promise<Record<string, unknown>>;
  const callOperator = (path: string, body?: unknown) =>
    operator.request(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'x-operator': '1', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { service, agent, operator, callAgent, callOperator };
}

describe('computer agent routes', () => {
  it('answer 404 to anything but Station’s internal requests', async () => {
    const { agent } = setup();
    const response = await agent.request('/status', {
      method: 'POST',
      body: '{}',
    });
    expect(response.status).toBe(404);
  });

  it('refuse unbound, non-operator and network-restricted callers', async () => {
    expect(
      (
        await setup({
          caller: bound({ assurance: 'token' } as never),
        }).callAgent('status')
      ).code,
    ).toBe('caller-not-bound');
    expect((await setup({ caller: null }).callAgent('status')).code).toBe(
      'caller-required',
    );
    expect(
      (
        await setup({
          caller: bound({
            principal: stationControlCallerPrincipal('member', 'session-owner'),
          }),
        }).callAgent('status')
      ).code,
    ).toBe('operator-only');
    const restricted = setup({ restricted: true });
    await restricted.service.setEnabled(true);
    expect((await restricted.callAgent('status')).code).toBe(
      'computer-network-restricted',
    );
  });

  it('refuse while Computer access is off, naming the Settings path', async () => {
    const response = await setup().callAgent('request', { control: true });
    expect(response).toMatchObject({
      ok: false,
      code: 'computer-access-disabled',
      settingsPath: expect.stringContaining('computer-access'),
    });
  });

  it('run the request → approve → screenshot → act flow and refuse bad batches before sending', async () => {
    const ctx = setup();
    await ctx.service.setEnabled(true);
    const asked = await ctx.callAgent('request', {
      control: true,
      reason: 'edit',
    });
    expect(asked).toMatchObject({ ok: true, state: 'pending' });
    const requestId = (asked.request as { requestId: string }).requestId;
    const approved = (await (
      await ctx.callOperator(`/requests/${requestId}/approve`, {
        pid: 10,
        windowId: '20',
        control: true,
      })
    ).json()) as { binding: ComputerBinding };
    const bindingId = approved.binding.bindingId;
    const shot = await ctx.callAgent('screenshot', {
      bindingId,
      includeTree: true,
    });
    expect(shot).toMatchObject({
      ok: true,
      width: 320,
      height: 200,
      tree: '[1] text field',
      screenshot: { mimeType: 'image/png' },
    });
    expect(
      await ctx.callAgent('act', {
        bindingId,
        actions: [
          { kind: 'click', x: 5, y: 5 },
          { kind: 'key', key: 'return' },
        ],
      }),
    ).toMatchObject({ ok: false, code: 'invalid-request' });
    expect(
      await ctx.callAgent('act', {
        bindingId,
        actions: [{ kind: 'click', x: 5, y: 5 }],
      }),
    ).toMatchObject({ ok: true, completed: 1 });
    effect = 'unverifiable';
    expect(
      await ctx.callAgent('act', {
        bindingId,
        actions: [{ kind: 'click', x: 5, y: 5 }],
      }),
    ).toMatchObject({ ok: false, code: 'outcome-unverified', completed: 1 });
    expect(
      await (
        await ctx.callOperator(`/bindings/${bindingId}/revoke`, {})
      ).json(),
    ).toEqual({ ok: true });
    expect(await ctx.callAgent('screenshot', { bindingId })).toMatchObject({
      ok: false,
      code: 'binding-ended',
    });
  });
});

describe('computer operator routes', () => {
  it('refuse anyone but the operator in person, reads included', async () => {
    const { operator } = setup();
    const refused = await operator.request('/status');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'operator-only' });
    expect((await operator.request('/windows')).status).toBe(403);
  });

  it('turn Computer access on and off with an exact body only', async () => {
    const { callOperator } = setup();
    expect(
      (await callOperator('/settings', { enabled: true, driverPath: '/x' }))
        .status,
    ).toBe(400);
    const on = (await (
      await callOperator('/settings', { enabled: true })
    ).json()) as { status: ComputerAccessStatus };
    expect(on.status.enabled).toBe(true);
    const listed = (await (await callOperator('/windows')).json()) as {
      windows: ComputerWindow[];
    };
    expect(listed.windows).toEqual([
      { pid: 10, windowId: '20', title: 'Editor', app: 'Ed' },
    ]);
  });
});
