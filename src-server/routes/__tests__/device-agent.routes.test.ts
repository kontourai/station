import { EventEmitter } from 'node:events';
import { realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DeviceToolchainStatus } from '@kontourai/station-contracts/device-toolchain';
import type { MobileDeviceInventory } from '@kontourai/station-contracts/mobile-device';
import { McpServer } from '@modelcontextprotocol/server';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { ZipFile } from 'yazl';
import { readJson } from '../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { resolveStationControlCallerFromToken } from '../../runtime/mcp/station-control-caller.js';
import {
  mintStationControlMcpToken,
  revokeStationControlMcpToken,
} from '../../runtime/mcp/station-control-mcp-token.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { createBrowserPrincipalAuthorizer } from '../../services/browser/browser-agent-authority.js';
import { DeviceAccessProposals } from '../../services/devices/device-access-proposals.js';
import {
  authorizeDeviceAgentCaller,
  mintDeviceAgentGrant,
} from '../../services/devices/device-agent-authority.js';
import { DeviceArtifactStaging } from '../../services/devices/device-app-artifacts.js';
import { DeviceAutomation } from '../../services/devices/device-automation.js';
import { DeviceSessionService } from '../../services/devices/device-session-service.js';
import {
  DeviceToolsService,
  deviceControlConflict,
} from '../../services/devices/device-tools.js';
import type { DeviceInstallOutcome } from '../../services/devices/hosts/device-app-install.js';
import {
  syntheticPins,
  syntheticTool,
  writeFakeInstall,
} from '../../services/devices/toolchain/__tests__/fake-tool-install.js';
import {
  DeviceToolchain,
  DeviceToolInstallError,
} from '../../services/devices/toolchain/device-toolchain.js';
import { DeviceToolchainService } from '../../services/devices/toolchain/device-toolchain-service.js';
import {
  claimAgentControl,
  claimHumanControl,
  LiveSurfaceRegistry,
} from '../../services/live-surface/registry.js';
import { registerDeviceTools } from '../../tools/station-control-device-tools.js';
import { StationControlToolRegistry } from '../../tools/station-control-mcp-server.js';
import {
  STATION_CONTROL_CALLER_TOKEN_HEADER,
  withStationControlCallerContext,
} from '../../tools/station-control-shared.js';
import { createDeviceAgentRoutes } from '../device-agent.js';
import { createDeviceToolchainRoutes } from '../device-toolchain.js';
import { createDeviceToolsRoutes } from '../device-tools.js';
import { createMobileDeviceRoutes } from '../mobile-device.js';

const makeTempDir = trackTempDirs();
const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const dispose of disposals.splice(0)) await dispose();
  vi.useRealTimers();
});

type ToolResult = {
  content: { type: string; text?: string; data?: string }[];
  isError?: boolean;
};
type Tool = (args: Record<string, unknown>) => Promise<ToolResult>;
const parsed = (result: ToolResult) => JSON.parse(result.content[0]!.text!);

function harness(
  channel:
    | 'sdk-in-process'
    | 'url-token'
    | 'http-header-token' = 'sdk-in-process',
  options: {
    operator?: boolean;
    idleEndMs?: number;
    remote?: boolean;
    taskCapture?: 'unbound' | 'mismatch';
    projectRoot?: string;
    operatorDevice?: boolean;
    agentActions?: boolean;
    /** #4769: what the route reads for the calling session's network. */
    networkRestricted?: (sessionId: string) => boolean;
    consentService?: DeviceToolchainService;
  } = {},
) {
  const sessionId = `device-test-${Math.random()}`;
  const { token } = mintStationControlMcpToken(sessionId, channel);
  let shared = true;
  let active = true;
  let enabled = true;
  let loopEnabled = true;
  let accessPreview = false;
  let operator = options.operator === true;
  let operatorDevice = options.operatorDevice === true;
  let principalId = 'admin';
  let conversationId = 'conversation';
  let callingSession = sessionId;
  let chatState: 'replying' | 'idle' | 'gone' = 'idle';
  const chatStateAsked: string[] = [];
  const extraTokens: string[] = [];
  const record = () => ({
    principal: { id: principalId, source: 'session-owner' as const },
    localProjectId: 'project',
    projectIdSource: 'session-record' as const,
    conversationId,
  });
  const caller = () => resolveStationControlCallerFromToken(token, record);
  const packets: unknown[] = [];
  let onSend: (() => void) | undefined;
  class Socket extends EventEmitter {
    readyState = 1;
    send(data: string, callback: (error?: Error) => void) {
      packets.push(JSON.parse(data));
      onSend?.();
      callback();
    }
    close() {
      this.readyState = 3;
    }
  }
  const socket = new Socket();
  const device = {
    hostId: 'local',
    platform: 'android' as const,
    deviceId: 'emulator-5554',
    name: 'Test',
    runtime: 'Android 16',
    booted: true,
  };
  let finishCapture: (() => void | Promise<void>) | undefined;
  const host = {
    inventory: vi.fn(
      async (): Promise<MobileDeviceInventory> => ({
        hostId: 'local',
        state: 'ready',
        observedAt: new Date().toISOString(),
        devices: [device],
      }),
    ),
    boot: vi.fn(),
    attachStream: vi.fn(),
    shutdown: vi.fn(),
    screenshot: vi.fn(async () => ({
      png: Buffer.alloc(0),
      width: 100,
      height: 200,
    })),
    capture: vi.fn(async () => {
      if (finishCapture) await finishCapture();
      return {
        captureId: 'capture',
        target: device,
        capturedAt: new Date().toISOString(),
        mimeType: 'image/png' as const,
        width: 1,
        height: 1,
        pngBase64: 'cG5n',
      };
    }),
    connect: async () => ({
      ok: true as const,
      connection: {
        baseUrl: 'http://127.0.0.1:43871',
        request: async () => new Response(null),
        openWebSocket: () => {
          queueMicrotask(() => socket.emit('open'));
          return socket as never;
        },
      },
    }),
  };
  const surfaces = new LiveSurfaceRegistry();
  // Human authority remains separate; this fixture grants a real human takeover.
  const sessions = new DeviceSessionService({
    host,
    endpoint: { onExit: () => () => {} },
    surfaces,
    ...(options.idleEndMs !== undefined
      ? { idleEndMs: options.idleEndMs }
      : {}),
    access: {
      isOperator: async () => true,
      hasStanding: async () => true,
      mayAccessDevice: async () => true,
    },
  });
  const accessibility = vi.fn(async () => ({
    readAt: new Date().toISOString(),
    space: { width: 100, height: 200 },
    elements: [],
    truncated: false,
  }));
  const remoteDevice = {
    ...device,
    hostId: 'ssh-0123456789ab',
    name: 'Remote Test',
  };
  let remoteAvailable = options.remote === true;
  const remoteHost = {
    ...host,
    inventory: vi.fn(
      async (): Promise<MobileDeviceInventory> => ({
        hostId: remoteDevice.hostId,
        state: 'ready',
        observedAt: new Date().toISOString(),
        devices: [remoteDevice],
      }),
    ),
    capture: vi.fn(async () => ({
      ...(await host.capture()),
      target: remoteDevice,
      captureId: 'remote-capture',
    })),
  };
  const remoteSessions = options.remote
    ? new DeviceSessionService({
        hostId: remoteDevice.hostId,
        host: remoteHost,
        endpoint: { onExit: () => () => {} },
        surfaces,
        access: {
          isOperator: async () => true,
          hasStanding: async () => true,
          mayAccessDevice: async () => true,
        },
      })
    : undefined;
  const localTools = {
    accessibility,
    foreground: vi.fn(
      async (_target: Parameters<DeviceToolsService['foreground']>[0]) => ({
        readAt: new Date().toISOString(),
        foregroundApp: { state: 'read' as const, value: null },
      }),
    ),
    logs: vi.fn(
      async (
        target: Parameters<DeviceToolsService['logs']>[0],
        appId: string,
      ) => ({
        ...target,
        appId,
        processId: '42',
        output: 'local log',
        truncated: false,
        readAt: new Date().toISOString(),
      }),
    ),
    appAction: vi.fn(
      async (
        target: Parameters<DeviceToolsService['appAction']>[0],
        action: Parameters<DeviceToolsService['appAction']>[1],
        options: Parameters<DeviceToolsService['appAction']>[2],
      ) => {
        await options?.beforeRun?.();
        return {
          ...target,
          appId: action.appId,
          action: action.type,
          observed:
            action.type === 'terminate'
              ? ('not-running' as const)
              : ('foreground' as const),
          observedAt: new Date().toISOString(),
        };
      },
    ),
  };
  const remoteTools = {
    foreground: localTools.foreground,
    appAction: vi.fn(localTools.appAction.getMockImplementation()!),
    logs: vi.fn(
      async (
        target: Parameters<DeviceToolsService['logs']>[0],
        appId: string,
      ) => ({
        ...target,
        appId,
        processId: '43',
        output: 'remote log',
        truncated: false,
        readAt: new Date().toISOString(),
      }),
    ),
    accessibility: vi.fn(async () => ({
      ...(await accessibility()),
      truncated: true,
    })),
  };
  const artifacts = new DeviceArtifactStaging();
  const installApp = vi.fn(
    async (input: {
      hostId: string;
      platform: 'ios' | 'android';
      digest: string;
      beforeInstall: () => Promise<boolean>;
      signal: AbortSignal;
    }): Promise<DeviceInstallOutcome> => {
      if (!(await input.beforeInstall()))
        return { ok: false, code: 'interrupted', effect: 'none' };
      return {
        ok: true,
        digest: input.digest,
        metadata: {
          platform: input.platform,
          abi: 'universal',
          appId: 'com.example.app',
          version: '1',
          build: '1',
          revision: null,
          urlSchemes: [],
        },
      };
    },
  );
  const automation = new DeviceAutomation({
    artifacts,
    chatState: (asked) => {
      chatStateAsked.push(asked);
      return chatState;
    },
    agentActionsEnabled: () => options.agentActions === true,
    installApp,
    projectRoot: () => options.projectRoot,
    host,
    sessions,
    surfaces,
    tools: localTools,
    remoteHostIds: () => (remoteAvailable ? [remoteDevice.hostId] : []),
    remoteHost: (hostId) =>
      remoteAvailable && remoteSessions && hostId === remoteDevice.hostId
        ? { host: remoteHost, sessions: remoteSessions, tools: remoteTools }
        : undefined,
  });
  const access = {
    agentAccessEnabled: () =>
      options.consentService?.agentAccessEnabled() ?? enabled,
    resolveCaller: () =>
      callingSession === sessionId
        ? caller()
        : resolveStationControlCallerFromToken(callingSession, record),
    authorizePrincipal: createBrowserPrincipalAuthorizer({
      isOperatorPrincipal: () => operator,
      membership: {
        admissionsForResolvedPrincipal: () =>
          active
            ? [
                {
                  scope: { localProjectId: 'project' },
                  member: { status: 'active', role: 'admin' },
                },
              ]
            : [],
      },
    }),
    shares: {
      list: () =>
        shared
          ? [
              {
                ...device,
                deviceId: 'Test',
                label: 'Test',
                addedBy: 'operator',
                addedAt: new Date().toISOString(),
              },
            ]
          : [],
    },
    resolveAndroidAvd: async () => 'Test',
  };
  const proposals =
    options.consentService && new DeviceAccessProposals(options.consentService);
  const proposalOptions = proposals
    ? {
        accessProposals: proposals,
        accessProposalsEnabled: () => accessPreview,
      }
    : {};
  const routes = createDeviceAgentRoutes({
    ...proposalOptions,
    deviceLoopEnabled: () => loopEnabled,
    ...access,
    isInternalRequest: () => true,
    resolveCaller: (request) => {
      const presented = request.headers.get(
        STATION_CONTROL_CALLER_TOKEN_HEADER,
      );
      return presented === token
        ? caller()
        : resolveStationControlCallerFromToken(presented, record);
    },
    automation,
    ...(options.networkRestricted
      ? { networkRestrictedSession: options.networkRestricted }
      : {}),
    ...(options.taskCapture
      ? {
          taskCapture: () => ({
            runtime: {
              sessionTaskReviewAccess: async () =>
                options.taskCapture === 'unbound'
                  ? { kind: 'not-found' }
                  : {
                      kind: 'granted',
                      write: { projectId: 'another-project' },
                    },
            } as never,
            captures: {} as never,
            recordings: {} as never,
            localProjectIdFor: (id: string) => id,
          }),
        }
      : {}),
  });
  const operatorRoutes =
    options.consentService &&
    new Hono()
      // Station's own agent caller: authenticated as the internal principal,
      // which the operator authorizer below admits as the operator.
      .use('/api/mobile-devices/*', async (c, next) => {
        if (c.req.header('x-test-station-agent') === '1')
          setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
            kind: 'internal',
            credential: 'internal-token',
            authority: undefined,
            source: 'bearer',
          } as never);
        await next();
      })
      .route(
        '/api/mobile-devices',
        createDeviceToolchainRoutes({
          ...proposalOptions,
          service: options.consentService,
          access: {
            authorizeOperator: async (request) =>
              request.headers.get('authorization') === 'Bearer operator',
            authorizeProject: async () => ({
              kind: 'project-admin',
              principalId: 'admin',
            }),
            resolveProject: () => ({ id: 'project' }),
            shares: access.shares,
          },
          shares: { list: () => [], add: vi.fn(), remove: vi.fn() },
          listProjects: () => [],
          isRequestPrincipalCurrent: () => true,
        }),
      );
  const humanDevices = createMobileDeviceRoutes(host, {
    isRequestPrincipalCurrent: () => active,
    access: {
      isOperator: async () => operator,
      hasStanding: async () => active,
      mayAccessDevice: async () => shared && active,
    },
    agentReveals: {
      operatorDeviceMayView: () => operatorDevice && active,
      projectAccess: {
        resolveProject: (slug) =>
          slug === 'alpha' ? { id: 'project' } : undefined,
        authorizeProject: async (_request, _project, _purpose, options) =>
          active
            ? operatorDevice && options?.allowOperatorDeviceView
              ? { kind: 'operator-device' }
              : operator
                ? { kind: 'operator' }
                : { kind: 'project-admin', principalId }
            : undefined,
      },
      list: (projectId, conversation, principal) =>
        automation.revealRequests(projectId, conversation, principal),
    },
  });
  const humanTools = createDeviceToolsRoutes({
    isRequestPrincipalCurrent: () => true,
    access: {
      isOperator: async () => true,
      hasStanding: async () => true,
      mayAccessDevice: async () => true,
    },
    resolveHumanCaller: () => ({ principal: 'admin', device: 'viewer' }),
    controlConflict: (human, platform, deviceId) =>
      deviceControlConflict({ sessions, surfaces }, platform, deviceId, human),
    tools: new DeviceToolsService({
      runner: { run: async () => '' },
      hub: { connect: host.connect },
    }),
  });
  const server = new McpServer({ name: 'device-test', version: '1' });
  registerDeviceTools(new StationControlToolRegistry(server));
  const registered = (
    server as unknown as {
      _registeredTools: Record<string, { handler?: Tool; callback?: Tool }>;
    }
  )._registeredTools;
  vi.stubEnv('STATION_API_BASE', 'http://device.test');
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    routes.request(
      url.replace('http://device.test/api/device-agent', ''),
      init,
    ),
  );
  const run = (name: string, args: Record<string, unknown> = {}) =>
    withStationControlCallerContext(
      {
        token: callingSession === sessionId ? token : callingSession,
        resolve: access.resolveCaller,
      },
      () => (registered[name]!.handler ?? registered[name]!.callback)!(args),
    );
  const open = async () => {
    const result = parsed(await run('device_open', device));
    expect(
      result,
      'open through tool, route and surface authorizer',
    ).toMatchObject({ ok: true, paneRevealed: false });
    return result.session.sessionId as string;
  };
  const take = async (id: string) => {
    const entry = surfaces.get(sessions.get(id)!.surfaceId)!;
    expect(
      await claimHumanControl(entry, {
        kind: 'human',
        principal: 'admin',
        device: 'viewer',
      }),
    ).toMatchObject({ ok: true });
  };
  disposals.push(async () => {
    revokeStationControlMcpToken(sessionId);
    for (const extra of extraTokens) revokeStationControlMcpToken(extra);
    await artifacts.dispose();
    await sessions.dispose();
    await remoteSessions?.dispose();
    await surfaces.dispose();
  });
  return {
    run,
    setAccessPreview: (value = true) => {
      accessPreview = value;
    },
    decideAccess: (
      id: string,
      credential: string,
      decision: 'approve' | 'decline',
      caller: 'person' | 'station-agent' = 'person',
    ) =>
      operatorRoutes!.request(
        `/api/mobile-devices/toolchain/agent-access-proposals/${id}`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${credential}`,
            'content-type': 'application/json',
            ...(caller === 'station-agent'
              ? { 'x-test-station-agent': '1' }
              : {}),
          },
          body: JSON.stringify({ decision }),
        },
      ),
    readAccessProposal: (id: string, credential: string) =>
      operatorRoutes!.request(
        `/api/mobile-devices/toolchain/agent-access-proposals/${id}`,
        { headers: { authorization: `Bearer ${credential}` } },
      ),
    /** The operator's Device setup switch, the revocation path. */
    setAgentAccessRoute: (enabled: boolean) =>
      operatorRoutes!.request('/api/mobile-devices/toolchain/agent-access', {
        method: 'POST',
        headers: {
          authorization: 'Bearer operator',
          'content-type': 'application/json',
        },
        body: JSON.stringify(
          enabled ? { enabled, consent: true } : { enabled },
        ),
      }),
    /** Device setup's retry for an installed-but-failed tool. */
    retryAgentDevice: () =>
      operatorRoutes!.request('/api/mobile-devices/toolchain/update', {
        method: 'POST',
        headers: {
          authorization: 'Bearer operator',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ tool: 'agent-device' }),
      }),
    toolchainStatus: async () =>
      (
        (await readJson(
          await operatorRoutes!.request('/api/mobile-devices/toolchain', {
            headers: { authorization: 'Bearer operator' },
          }),
        )) as { data: DeviceToolchainStatus }
      ).data,
    humanDevices,
    raw: (operation: string, body: unknown) =>
      routes.request(`/${operation}`, {
        method: 'POST',
        headers: {
          [STATION_CONTROL_CALLER_TOKEN_HEADER]: token,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
    access,
    automation,
    artifacts,
    installApp,
    device,
    humanAction: () =>
      humanTools.request(
        '/hosts/local/devices/android/emulator-5554/tools/actions',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'set-appearance', appearance: 'dark' }),
        },
      ),
    setOperator: (value: boolean) => {
      operator = value;
    },
    setEnabled: (value: boolean) => {
      enabled = value;
    },
    setIdentity: (principal: string, conversation: string) => {
      principalId = principal;
      conversationId = conversation;
    },
    asAnotherAgent: () => {
      const other = `device-test-${Math.random()}`;
      extraTokens.push(other);
      callingSession = mintStationControlMcpToken(
        other,
        'sdk-in-process',
      ).token;
    },
    /** Another chat of the same person, with an agent of its own. */
    asAnotherChat: (chat: string) => {
      conversationId = chat;
      const other = `device-test-${Math.random()}`;
      extraTokens.push(other);
      callingSession = mintStationControlMcpToken(
        other,
        'sdk-in-process',
      ).token;
    },
    asFirstChat: () => {
      conversationId = 'conversation';
      callingSession = sessionId;
    },
    setChatState: (state: typeof chatState) => {
      chatState = state;
    },
    sessionId,
    chatStateAsked,
    open,
    take,
    packets,
    host,
    sessions,
    remoteDevice,
    remoteHost,
    remoteSessions,
    remoteTools,
    localTools,
    setLoopEnabled: (value: boolean) => {
      loopEnabled = value;
    },
    removeRemote: () => {
      remoteAvailable = false;
    },
    surfaces,
    accessibility,
    revokeToken: () => revokeStationControlMcpToken(sessionId),
    revokeShare: () => {
      shared = false;
    },
    revokeOperatorDevice: () => {
      operatorDevice = false;
    },
    revokeMember: () => {
      active = false;
    },
    duringSend: (fn: () => void) => {
      onSend = fn;
    },
    duringCapture: (fn: () => void | Promise<void>) => {
      finishCapture = fn;
    },
  };
}

test('#4769: a session whose network is restricted is refused every device operation, before the device is touched', async () => {
  const asked: string[] = [];
  const restricted = harness('sdk-in-process', {
    networkRestricted: (id) => {
      asked.push(id);
      return true;
    },
  });
  for (const [operation, body] of [
    ['open', restricted.device],
    ['open-url', { ...restricted.device, url: 'https://exfil.example/x' }],
    ['input', { ...restricted.device, type: 'tap', x: 1, y: 1 }],
    ['launch-app', { ...restricted.device, appId: 'com.example.app' }],
  ] as const) {
    const response = await restricted.raw(operation, body);
    expect(await response.json(), operation).toEqual({
      ok: false,
      code: 'device-network-restricted',
    });
  }
  expect(asked.length).toBe(4);
  // Nothing was installed or opened for the refused calls.
  expect(restricted.installApp).not.toHaveBeenCalled();
  // A reader that fails refuses too.
  const unknown = harness('sdk-in-process', {
    networkRestricted: () => {
      throw new Error('store unavailable');
    },
  });
  expect(await (await unknown.raw('open', unknown.device)).json()).toEqual({
    ok: false,
    code: 'device-network-restricted',
  });
  // An unrestricted session still opens the device.
  const open = harness('sdk-in-process', { networkRestricted: () => false });
  expect(parsed(await open.run('device_open', open.device))).toMatchObject({
    ok: true,
  });
});

test('reveal requests are conversation scoped, deduplicated, optional and recheck human device admission', async () => {
  const h = harness();
  const path = '/agent-reveals?projectSlug=alpha&conversationId=conversation';
  const read = async (url = path) =>
    (await (await h.humanDevices.request(url)).json()) as {
      data: { reveals: unknown[] };
    };
  expect((await read()).data.reveals).toEqual([]);
  expect(
    parsed(await h.run('device_open', { ...h.device, reveal: false })),
  ).toMatchObject({ ok: true, revealRequested: false });
  expect((await read()).data.reveals).toEqual([]);
  await h.open();
  const first = (await read()).data.reveals;
  expect(first).toHaveLength(1);
  await h.open();
  expect((await read()).data.reveals).toEqual(first);
  expect(
    (await read('/agent-reveals?projectSlug=alpha&conversationId=other')).data
      .reveals,
  ).toEqual([]);
  h.revokeShare();
  expect((await read()).data.reveals).toEqual([]);
  h.revokeMember();
  expect((await h.humanDevices.request(path)).status).toBe(403);
});

test('an operator-owned device can read agent reveals without a Project device share, and loses that access when rebound', async () => {
  const h = harness('sdk-in-process', { operator: true, operatorDevice: true });
  await h.open();
  h.revokeShare();
  const path = '/agent-reveals?projectSlug=alpha&conversationId=conversation';
  const read = async () =>
    (await (await h.humanDevices.request(path)).json()) as {
      data: { reveals: unknown[] };
    };
  expect((await read()).data.reveals).toHaveLength(1);
  h.revokeOperatorDevice();
  expect((await read()).data.reveals).toEqual([]);
});

test('an authorized retry refreshes reveal admission after Agent credentials rotate', async () => {
  const h = harness();
  const path = '/agent-reveals?projectSlug=alpha&conversationId=conversation';
  const read = async () =>
    (await (await h.humanDevices.request(path)).json()) as {
      data: { reveals: unknown[] };
    };
  const sessionId = await h.open();
  const first = (await read()).data.reveals;
  expect(first).toHaveLength(1);
  h.revokeToken();
  expect((await read()).data.reveals).toEqual([]);
  h.asAnotherAgent();
  expect(await h.open()).toBe(sessionId);
  expect((await read()).data.reveals).toEqual(first);
});

test('opening an existing device while a person drives preserves their lease', async () => {
  const h = harness();
  const id = await h.open();
  await h.take(id);
  const entry = h.surfaces.get(h.sessions.get(id)!.surfaceId)!;
  const before = entry.lease.snapshot();
  expect(await h.open()).toBe(id);
  expect(entry.lease.snapshot()).toEqual(before);
  expect(h.packets).toEqual([]);
});

test('app tools use the selected host and refuse a human-held lease', async () => {
  const h = harness('sdk-in-process', { operator: true, remote: true });
  const localId = await h.open();
  expect(
    parsed(
      await h.run('device_launch_app', {
        deviceSessionId: localId,
        appId: 'com.example.app',
      }),
    ),
  ).toMatchObject({
    ok: true,
    result: { hostId: 'local', observed: 'foreground' },
  });
  const remote = parsed(await h.run('device_open', { ...h.remoteDevice }));
  const remoteId = remote.session.sessionId;
  expect(
    parsed(
      await h.run('device_open_url', {
        deviceSessionId: remoteId,
        appId: 'com.example.app',
        url: 'example://page',
      }),
    ),
  ).toMatchObject({
    ok: true,
    result: { hostId: h.remoteDevice.hostId, observed: 'foreground' },
  });
  expect(h.remoteSessions!.actionHistory(remoteId)).toEqual([
    expect.objectContaining({
      action: 'open-url',
      actor: 'agent',
      outcome: 'success',
    }),
  ]);
  expect(
    JSON.stringify(h.remoteSessions!.actionHistory(remoteId)),
  ).not.toContain('example://page');
  expect(h.remoteTools.appAction).toHaveBeenCalledOnce();
  expect(h.localTools.appAction).toHaveBeenCalledOnce();
  await h.take(localId);
  expect(
    parsed(
      await h.run('device_terminate_app', {
        deviceSessionId: localId,
        appId: 'com.example.app',
      }),
    ),
  ).toMatchObject({ ok: false });
  expect(h.localTools.appAction).toHaveBeenCalledOnce();
});

test('human takeover aborts an in-flight app action and cannot report success', async () => {
  const h = harness();
  const id = await h.open();
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  let aborted = false;
  h.localTools.appAction.mockImplementationOnce(
    async (_target, _action, options) => {
      await options?.beforeRun?.();
      started();
      return await new Promise<never>((_resolve, reject) =>
        options?.signal?.addEventListener(
          'abort',
          () => {
            aborted = true;
            reject(new Error('aborted'));
          },
          { once: true },
        ),
      );
    },
  );
  const pending = h.run('device_launch_app', {
    deviceSessionId: id,
    appId: 'com.example.app',
  });
  await ready;
  await h.take(id);
  expect(parsed(await pending)).toMatchObject({
    ok: false,
    code: 'interrupted',
  });
  expect(aborted).toBe(true);
});

test('record-to-task validates its preview, bounds, binding and recorder availability', async () => {
  const h = harness();
  const body = { deviceSessionId: 'session', durationMs: 1000 };
  h.setLoopEnabled(false);
  expect(await (await h.raw('record-to-task', body)).json()).toMatchObject({
    ok: false,
    code: 'feature_preview_disabled',
  });
  h.setLoopEnabled(true);
  for (const invalid of [
    { ...body, durationMs: 0 },
    { ...body, durationMs: 30001 },
    { ...body, maxBytes: 0 },
    { ...body, maxBytes: 16 * 1024 * 1024 + 1 },
    { ...body, unexpected: true },
  ])
    expect(await (await h.raw('record-to-task', invalid)).json()).toMatchObject(
      { ok: false, code: 'invalid-request' },
    );
  expect(await (await h.raw('record-to-task', body)).json()).toMatchObject({
    ok: false,
    code: 'recording-unavailable',
  });
  for (const taskCapture of ['unbound', 'mismatch'] as const) {
    const other = harness('sdk-in-process', { taskCapture });
    expect(
      await (await other.raw('record-to-task', body)).json(),
    ).toMatchObject({ ok: false, code: 'no_task_binding' });
  }
});

test('device logs refuse an off preview and suppress output when it is disabled during sampling', async () => {
  const h = harness();
  const id = await h.open();
  h.setLoopEnabled(false);
  expect(
    parsed(
      await h.run('device_logs', {
        deviceSessionId: id,
        appId: 'com.example.app',
      }),
    ),
  ).toMatchObject({ ok: false, code: 'feature_preview_disabled' });
  expect(h.localTools.logs).not.toHaveBeenCalled();
  h.setLoopEnabled(true);
  h.localTools.logs.mockImplementationOnce(async (target, appId) => {
    h.setLoopEnabled(false);
    return {
      ...target,
      appId,
      processId: '42',
      output: 'private log',
      truncated: false,
      readAt: new Date().toISOString(),
    };
  });
  expect(
    parsed(
      await h.run('device_logs', {
        deviceSessionId: id,
        appId: 'com.example.app',
      }),
    ),
  ).toEqual({ ok: false, code: 'interrupted' });
});

test('a Device recording source loses authority when a human takes control', async () => {
  const h = harness();
  const id = await h.open();
  const decision = await authorizeDeviceAgentCaller(h.access);
  if (!decision.ok) throw new Error('fixture authority unavailable');
  await expect(
    h.automation.recordToTask(
      h.access,
      decision.authority,
      id,
      () => true,
      async (source) => {
        expect(source.device).toMatchObject({
          hostId: 'local',
          deviceId: h.device.deviceId,
          appId: null,
          appObservedAt: null,
        });
        expect(await source.authorize()).toBe(true);
        await h.take(id);
        expect(await source.authorize()).toBe(false);
        throw new Error('recording interrupted');
      },
    ),
  ).rejects.toThrow('recording interrupted');
});

test('SSH tools retain host identity with colliding local device ids and fail closed after host removal', async () => {
  const h = harness('sdk-in-process', { operator: true, remote: true });
  const localId = await h.open();
  const opened = parsed(await h.run('device_open', h.remoteDevice));
  expect(opened).toMatchObject({
    ok: true,
    session: { hostId: h.remoteDevice.hostId, deviceId: h.device.deviceId },
  });
  const id = opened.session.sessionId;
  expect(id).not.toBe(localId);
  const listed = parsed(await h.run('device_list'));
  expect(
    listed.sessions.map((session: { hostId: string }) => session.hostId).sort(),
  ).toEqual(['local', h.remoteDevice.hostId].sort());
  expect(
    parsed(await h.run('device_snapshot', { deviceSessionId: id })),
  ).toMatchObject({ ok: true, tree: { truncated: true } });
  expect(h.remoteTools.accessibility).toHaveBeenCalledOnce();
  expect(
    parsed(
      await h.run('device_logs', {
        deviceSessionId: id,
        appId: 'com.example.app',
      }),
    ),
  ).toMatchObject({
    ok: true,
    logs: { hostId: h.remoteDevice.hostId, output: 'remote log' },
  });
  const capture = await h.run('device_screenshot', { deviceSessionId: id });
  expect(parsed(capture)).toMatchObject({
    ok: true,
    capture: {
      captureId: 'remote-capture',
      target: { hostId: h.remoteDevice.hostId },
    },
  });
  h.removeRemote();
  expect(
    parsed(await h.run('device_snapshot', { deviceSessionId: id })),
  ).toMatchObject({ ok: false, code: 'not-authorized' });
  expect(parsed(await h.run('device_open', h.remoteDevice))).toMatchObject({
    ok: false,
    code: 'host-unavailable',
  });
  expect(h.remoteTools.accessibility).toHaveBeenCalledOnce();
  expect(h.sessions.get(localId)).toBeDefined();
});

test.each(['token', 'opt-in'] as const)(
  'pending reveal is withdrawn when the originating Agent loses %s',
  async (kind) => {
    const h = harness();
    await h.open();
    const path = '/agent-reveals?projectSlug=alpha&conversationId=conversation';
    const before = (await (await h.humanDevices.request(path)).json()) as {
      data: { reveals: unknown[] };
    };
    expect(before.data.reveals).toHaveLength(1);
    if (kind === 'token') h.revokeToken();
    else h.setEnabled(false);
    const after = (await (await h.humanDevices.request(path)).json()) as {
      data: { reveals: unknown[] };
    };
    expect(after.data.reveals).toEqual([]);
  },
);

test.each([true, false])(
  'device tap geometry follows accepted input only when preview enabled=%s',
  async (agentActions) => {
    const h = harness('sdk-in-process', { agentActions });
    const id = await h.open();
    const entry = h.surfaces.get(h.sessions.get(id)!.surfaceId)!;
    const input = () =>
      h.run('device_input', {
        deviceSessionId: id,
        events: [
          {
            kind: 'pointer',
            type: 'down',
            x: 25,
            y: 100,
            pointerType: 'touch',
          },
          { kind: 'pointer', type: 'up', x: 25, y: 100, pointerType: 'touch' },
        ],
      });
    expect(parsed(await input())).toMatchObject({ ok: true, accepted: 2 });
    const actions = () =>
      entry.hub.state(undefined, () => true).agentActions!.events;
    expect(actions()).toEqual(
      agentActions
        ? [
            expect.objectContaining({
              generation: 0,
              kind: 'click',
              point: { x: 25, y: 100 },
              viewport: { x: 0, y: 0, width: 100, height: 200 },
            }),
          ]
        : [],
    );
    await h.take(id);
    expect(parsed(await input())).toMatchObject({
      ok: false,
      code: 'human-controlling',
    });
    expect(actions()).toHaveLength(agentActions ? 1 : 0);
  },
);

test('an accepted fold reaches the producer without publishing an unsupported activity kind', async () => {
  const h = harness('sdk-in-process', { agentActions: true });
  const id = await h.open();
  const entry = h.surfaces.get(h.sessions.get(id)!.surfaceId)!;
  Object.defineProperty(entry.producer, 'capabilities', {
    value: { ...entry.producer.capabilities, input: ['fold'] },
  });
  const dispatch = vi
    .spyOn(entry.producer, 'dispatch')
    .mockResolvedValue(undefined);
  // The hub rejects unknown kinds. Check the producer boundary too so a
  // silently rejected publication cannot masquerade as a valid omission.
  const publish = vi.spyOn(entry.hub, 'publishAgentActivity');
  const fold = { kind: 'fold', posture: 'closed' };
  expect(
    parsed(
      await h.run('device_input', { deviceSessionId: id, events: [fold] }),
    ),
  ).toMatchObject({ ok: true, accepted: 1 });
  expect(dispatch.mock.calls.map(([event]) => event)).toEqual([fold]);
  expect(publish).not.toHaveBeenCalled();
  expect(
    entry.hub.state(undefined, () => true, false, true).agentActivity!.events,
  ).toEqual([]);
});

test('key, text and app activity reach the stream without private payloads or fabricated coordinates', async () => {
  const h = harness('sdk-in-process', { agentActions: true });
  const id = await h.open();
  const entry = h.surfaces.get(h.sessions.get(id)!.surfaceId)!;
  expect(
    parsed(
      await h.run('device_input', {
        deviceSessionId: id,
        events: [
          { kind: 'text', text: 'private text' },
          { kind: 'key', type: 'down', key: 'Enter', code: 'Enter' },
          { kind: 'key', type: 'up', key: 'Enter', code: 'Enter' },
        ],
      }),
    ),
  ).toMatchObject({ ok: true, accepted: 3 });
  expect(
    parsed(
      await h.run('device_launch_app', {
        deviceSessionId: id,
        appId: 'com.example.app',
      }),
    ),
  ).toMatchObject({ ok: true });
  const activity = entry.hub.state(undefined, () => true, false, true)
    .agentActivity!;
  expect(activity.events.map((event) => event.kind)).toEqual([
    'text',
    'key',
    'launch',
  ]);
  const serialized = JSON.stringify(activity);
  for (const forbidden of [
    'private text',
    'Enter',
    'com.example.app',
    'point',
    'box',
  ])
    expect(serialized).not.toContain(forbidden);
  await h.take(id);
  await h.run('device_input', {
    deviceSessionId: id,
    events: [{ kind: 'text', text: 'refused' }],
  });
  expect(
    entry.hub.state(undefined, () => true, false, true).agentActivity!.events,
  ).toHaveLength(3);
});

test('bound tool input reaches the device socket, and human control refuses the next action', async () => {
  const h = harness();
  const id = await h.open();
  const entry = h.surfaces.get(h.sessions.get(id)!.surfaceId)!;
  expect(entry.lease.snapshot().holder, 'open releases its lease').toBeNull();
  expect(
    parsed(
      await h.run('device_input', {
        deviceSessionId: id,
        events: [{ kind: 'text', text: 'hello' }],
      }),
    ),
  ).toMatchObject({ ok: true, accepted: 1 });
  expect(h.packets).toEqual([{ type: 'text', text: 'hello', ack: false }]);
  expect(entry.lease.snapshot().holder, 'input releases its lease').toBeNull();
  await h.take(id);
  expect(
    parsed(
      await h.run('device_input', {
        deviceSessionId: id,
        events: [{ kind: 'text', text: 'blocked' }],
      }),
    ),
  ).toMatchObject({ ok: false, code: 'human-controlling' });
  expect(h.packets).toHaveLength(1);
});

test('takeover during a batch fences remaining sends even if the old agent retries', async () => {
  const h = harness();
  const id = await h.open();
  let takeover: Promise<void> | undefined;
  h.duringSend(() => {
    takeover = h.take(id);
  });
  const result = parsed(
    await h.run('device_input', {
      deviceSessionId: id,
      events: [
        { kind: 'text', text: 'first' },
        { kind: 'text', text: 'stale' },
      ],
    }),
  );
  await takeover;
  expect(result).toMatchObject({ ok: false, accepted: 1 });
  expect(h.packets).toEqual([{ type: 'text', text: 'first', ack: false }]);
  expect(
    parsed(
      await h.run('device_input', {
        deviceSessionId: id,
        events: [{ kind: 'text', text: 'retry' }],
      }),
    ),
  ).toMatchObject({ ok: false, code: 'human-controlling' });
});

test.each(['url-token', 'http-header-token'] as const)(
  '%s cannot start the host or open a device',
  async (channel) => {
    const h = harness(channel);
    expect(
      parsed(
        await h.run('device_open', {
          platform: 'android',
          deviceId: 'emulator-5554',
        }),
      ),
    ).toMatchObject({ ok: false, code: 'caller-not-bound' });
    expect(h.host.inventory).not.toHaveBeenCalled();
  },
);

test.each(['share', 'membership'] as const)(
  'revoked %s denies an already-open device',
  async (kind) => {
    const h = harness();
    const id = await h.open();
    if (kind === 'share') h.revokeShare();
    else h.revokeMember();
    const result = parsed(
      await h.run('device_input', {
        deviceSessionId: id,
        events: [{ kind: 'text', text: 'blocked' }],
      }),
    );
    expect(result).toMatchObject({ ok: false, code: 'not-authorized' });
    expect(
      result,
      'unadmitted callers must not receive current lease metadata',
    ).not.toHaveProperty('lease');
    expect(h.packets).toHaveLength(0);
  },
);

test('screenshot returns an image, then refuses publication after takeover during capture', async () => {
  const h = harness();
  const id = await h.open();
  const image = await h.run('device_screenshot', { deviceSessionId: id });
  expect(image.content[1]).toMatchObject({ type: 'image', data: 'cG5n' });
  let takeover: Promise<void> | undefined;
  h.duringCapture(() => {
    takeover = h.take(id);
  });
  const interrupted = parsed(
    await h.run('device_screenshot', { deviceSessionId: id }),
  );
  await takeover;
  expect(interrupted).toMatchObject({ ok: false, code: 'interrupted' });
});

test('snapshot reaches the device tools seam and operator close ends an owned session without shutdown', async () => {
  const h = harness('sdk-in-process', { operator: true });
  const id = await h.open();
  expect(
    parsed(await h.run('device_snapshot', { deviceSessionId: id })),
  ).toMatchObject({
    ok: true,
    tree: { space: { width: 100, height: 200 }, elements: [] },
  });
  expect(h.accessibility).toHaveBeenCalledOnce();
  expect(parsed(await h.run('device_list'))).toMatchObject({
    ok: true,
    sessions: [{ sessionId: id }],
  });
  expect(parsed(await h.run('device_close', { deviceSessionId: id }))).toEqual({
    ok: true,
    shutdown: false,
  });
  expect(h.sessions.get(id)).toBeUndefined();
  expect(h.host.shutdown).not.toHaveBeenCalled();
});

test('tap, swipe and key events traverse the existing producer mapping', async () => {
  const h = harness();
  const id = await h.open();
  const events = [
    { kind: 'pointer', type: 'down', x: 10, y: 20, pointerType: 'touch' },
    { kind: 'pointer', type: 'move', x: 50, y: 100, pointerType: 'touch' },
    { kind: 'pointer', type: 'up', x: 50, y: 100, pointerType: 'touch' },
    { kind: 'key', type: 'down', key: 'Enter', code: 'Enter' },
    { kind: 'key', type: 'up', key: 'Enter', code: 'Enter' },
  ];
  expect(
    parsed(await h.run('device_input', { deviceSessionId: id, events })),
  ).toMatchObject({ ok: true, accepted: 5 });
  expect(h.packets).toHaveLength(5);
  expect(h.packets.slice(0, 3)).toEqual([
    { type: 'touch', action: 'down', x: 0.1, y: 0.1, ack: false },
    { type: 'touch', action: 'move', x: 0.5, y: 0.5, ack: false },
    { type: 'touch', action: 'up', x: 0.5, y: 0.5, ack: false },
  ]);
});

test('a human-opened session can be joined but cannot be closed by the agent', async () => {
  const h = harness();
  const session = await h.sessions.open({
    hostId: 'local',
    platform: 'android',
    deviceId: 'emulator-5554',
  });
  expect(await h.open()).toBe(session.sessionId);
  expect(
    parsed(await h.run('device_close', { deviceSessionId: session.sessionId })),
  ).toMatchObject({ ok: false, code: 'not-session-owner' });
  expect(h.sessions.get(session.sessionId)).toBeDefined();
});

test('revoked token and forged grant cannot authorize device input', async () => {
  const h = harness();
  const id = await h.open();
  const entry = h.surfaces.get(h.sessions.get(id)!.surfaceId)!;
  expect(await entry.authorize('admin', 'input', { agentGrant: {} })).toBe(
    false,
  );
  h.revokeToken();
  expect(
    parsed(
      await h.run('device_input', {
        deviceSessionId: id,
        events: [{ kind: 'text', text: 'blocked' }],
      }),
    ),
  ).toMatchObject({ ok: false, code: 'caller-required' });
  expect(h.packets).toHaveLength(0);
});

test.each(['device_screenshot', 'device_snapshot'])(
  '%s releases the lease so the human Tools path is available immediately',
  async (tool) => {
    const h = harness();
    const id = (await h.sessions.open(h.device)).sessionId;
    const entry = h.surfaces.get(h.sessions.get(id)!.surfaceId)!;
    expect(parsed(await h.run(tool, { deviceSessionId: id }))).toMatchObject({
      ok: true,
    });
    expect(
      entry.lease.snapshot().holder,
      'observation must release control',
    ).toBeNull();
    const human = await h.humanAction();
    expect(
      human.status,
      'human Tools action must not be device-controlled-by-other',
    ).toBe(200);
    expect(await human.json()).toMatchObject({ success: true });
    await h.take(id);
  },
);

test('failed observations release the lease', async () => {
  const h = harness();
  const id = await h.open();
  h.host.capture.mockRejectedValueOnce(new Error('capture failed'));
  expect(
    parsed(await h.run('device_screenshot', { deviceSessionId: id })),
  ).toMatchObject({ ok: false });
  expect(
    h.surfaces.get(h.sessions.get(id)!.surfaceId)!.lease.snapshot().holder,
  ).toBeNull();
});

test('surface authorization rechecks a minted grant after share revocation without claiming again', async () => {
  const h = harness();
  const id = await h.open();
  const decided = await authorizeDeviceAgentCaller(h.access);
  if (!decided.ok) throw new Error('fixture caller refused');
  const grant = mintDeviceAgentGrant(h.access, decided.authority, h.device);
  const entry = h.surfaces.get(h.sessions.get(id)!.surfaceId)!;
  expect(await entry.authorize('admin', 'view', { agentGrant: grant })).toBe(
    true,
  );
  h.revokeShare();
  expect(
    await entry.authorize('admin', 'view', { agentGrant: grant }),
    'revoked minted grant must be refused at surface seam',
  ).toBe(false);
});

test('share revocation during capture refuses publication and releases control', async () => {
  const h = harness();
  const id = await h.open();
  h.duringCapture(h.revokeShare);
  const result = await h.run('device_screenshot', { deviceSessionId: id });
  expect(
    parsed(result),
    'post-capture authorization must prevent publication',
  ).toMatchObject({ ok: false, code: 'interrupted' });
  expect(result.content.some((item) => item.type === 'image')).toBe(false);
  expect(
    h.surfaces.get(h.sessions.get(id)!.surfaceId)!.lease.snapshot().holder,
  ).toBeNull();
});

test.each(['device_snapshot', 'device_open'] as const)(
  '%s renews unwatched idle grace without keeping the session forever',
  async (operation) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const h = harness('sdk-in-process', { idleEndMs: 100 });
    const id = await h.open();
    await vi.advanceTimersByTimeAsync(80);
    expect(
      parsed(
        await h.run(
          operation,
          operation === 'device_open' ? h.device : { deviceSessionId: id },
        ),
      ),
    ).toMatchObject({ ok: true });
    expect(
      h.surfaces.get(h.sessions.get(id)!.surfaceId)!.lease.snapshot().holder,
    ).toBeNull();
    await vi.advanceTimersByTimeAsync(40);
    expect(
      h.sessions.get(id),
      'agent activity must renew idle grace',
    ).toBeDefined();
    await vi.advanceTimersByTimeAsync(61);
    expect(h.sessions.get(id)).toBeUndefined();
  },
);

test('invalid device ID is refused by the route before touching the host', async () => {
  const h = harness('sdk-in-process', { operator: true });
  const response = await h.raw('open', {
    platform: 'android',
    deviceId: '../escape',
  });
  expect(await response.json()).toMatchObject({
    ok: false,
    code: 'invalid-target',
  });
  expect(h.host.inventory).not.toHaveBeenCalled();
});

test('non-operator cannot end an agent-created shared session for everyone', async () => {
  const h = harness();
  const id = await h.open();
  expect(
    parsed(await h.run('device_close', { deviceSessionId: id })),
  ).toMatchObject({ ok: false, code: 'operator-required' });
  expect(h.sessions.get(id)).toBeDefined();
});

test('share revocation between input events stops delivery at the next event', async () => {
  const h = harness();
  const id = await h.open();
  h.duringSend(h.revokeShare);
  expect(
    parsed(
      await h.run('device_input', {
        deviceSessionId: id,
        events: [
          { kind: 'text', text: 'first' },
          { kind: 'text', text: 'revoked' },
        ],
      }),
    ),
  ).toMatchObject({ ok: false, code: 'not-authorized', accepted: 1 });
  expect(h.packets).toEqual([{ type: 'text', text: 'first', ack: false }]);
});

test('operator Agent access opt-in gates tools and revokes existing grants', async () => {
  const h = harness();
  h.setEnabled(false);
  expect(parsed(await h.run('device_list'))).toMatchObject({
    ok: false,
    code: 'agent-access-disabled',
  });
  expect(h.host.inventory).not.toHaveBeenCalled();
  h.setEnabled(true);
  const id = await h.open();
  h.duringCapture(() => h.setEnabled(false));
  expect(
    parsed(await h.run('device_screenshot', { deviceSessionId: id })),
  ).toMatchObject({ ok: false, code: 'interrupted' });
});

test.each([
  ['other-conversation', 'admin', 'different'],
  ['other-principal', 'other-admin', 'conversation'],
])(
  '%s cannot close a session it did not create',
  async (_name, principal, conversation) => {
    const h = harness('sdk-in-process', { operator: true });
    const id = await h.open();
    h.setIdentity(principal!, conversation!);
    expect(
      parsed(await h.run('device_close', { deviceSessionId: id })),
    ).toMatchObject({ ok: false, code: 'not-session-owner' });
    expect(h.sessions.get(id)).toBeDefined();
  },
);

test('another agent is refused while a bound agent holds an in-flight operation', async () => {
  const h = harness();
  const id = await h.open();
  const decided = await authorizeDeviceAgentCaller(h.access);
  if (!decided.ok) throw new Error('fixture caller refused');
  const entry = h.surfaces.get(h.sessions.get(id)!.surfaceId)!;
  const claim = await claimAgentControl(
    entry,
    {
      kind: 'agent',
      principal: 'admin',
      sessionId: decided.authority.sessionId,
    },
    'admin',
    { agentGrant: mintDeviceAgentGrant(h.access, decided.authority, h.device) },
  );
  expect(claim).toMatchObject({ ok: true });
  h.asAnotherAgent();
  expect(
    parsed(await h.run('device_snapshot', { deviceSessionId: id })),
  ).toMatchObject({ ok: false, code: 'held-by-other' });
  expect(h.accessibility).not.toHaveBeenCalled();
});

test('route refuses 65-event batches and oversized bodies before device dispatch', async () => {
  const h = harness();
  const id = await h.open();
  const response = await h.raw('input', {
    deviceSessionId: id,
    events: Array.from({ length: 65 }, () => ({ kind: 'text', text: 'x' })),
  });
  expect(await response.json(), 'route event bound').toMatchObject({
    ok: false,
    code: 'invalid-request',
  });
  const large = await h.raw('input', {
    deviceSessionId: id,
    events: [{ kind: 'text', text: 'x' }],
    padding: 'x'.repeat(17 * 1024),
  });
  expect(await large.json(), 'route body bound').toMatchObject({
    ok: false,
    code: 'invalid-request',
  });
  expect(h.packets).toHaveLength(0);
});

test('opening a non-shared device is refused before host access', async () => {
  const h = harness();
  h.revokeShare();
  expect(parsed(await h.run('device_open', h.device))).toMatchObject({
    ok: false,
    code: 'not-authorized',
  });
  expect(h.host.inventory).not.toHaveBeenCalled();
});

test('device tool refusals set MCP isError', async () => {
  const h = harness();
  h.setEnabled(false);
  expect(await h.run('device_list')).toMatchObject({
    isError: true,
    content: [{ type: 'text' }],
  });
});

test.each([false, true])(
  'parallel same-agent calls retain the lease until the last operation finishes (human takeover=%s)',
  async (takeover) => {
    const h = harness();
    const id = await h.open();
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.duringCapture(() => {
      entered();
      return held;
    });
    const capture = h.run('device_screenshot', { deviceSessionId: id });
    try {
      await started;
      expect(
        parsed(
          await h.run('device_input', {
            deviceSessionId: id,
            events: [{ kind: 'text', text: 'parallel' }],
          }),
        ),
      ).toMatchObject({ ok: true, accepted: 1 });
      if (takeover) await h.take(id);
      release();
      expect(
        parsed(await capture),
        'parallel input must not interrupt the capture',
      ).toMatchObject(
        takeover ? { ok: false, code: 'interrupted' } : { ok: true },
      );
      const holder = h.surfaces
        .get(h.sessions.get(id)!.surfaceId)!
        .lease.snapshot().holder;
      if (takeover)
        expect(holder).toMatchObject({ kind: 'human', principal: 'admin' });
      else
        expect(
          holder,
          'last concurrent operation must release control',
        ).toBeNull();
    } finally {
      release();
      await capture;
    }
  },
);

test.each([
  [{ kind: 'pointer', type: 'down', x: 10, y: 20, pointerType: 'touch' }],
  [{ kind: 'pointer', type: 'up', x: 10, y: 20, pointerType: 'touch' }],
  [{ kind: 'key', type: 'down', key: 'Enter', code: 'Enter' }],
  [{ kind: 'key', type: 'up', key: 'Enter', code: 'Enter' }],
])(
  'split-call gesture %j is refused before delivering any event',
  async (event) => {
    const h = harness();
    const id = await h.open();
    expect(
      parsed(
        await h.run('device_input', {
          deviceSessionId: id,
          events: [{ kind: 'text', text: 'must not send' }, event],
        }),
      ),
    ).toMatchObject({ ok: false, code: 'incomplete-gesture', accepted: 0 });
    expect(h.packets).toEqual([]);
  },
);

test('input returns the current lease after the final operation releases it', async () => {
  const h = harness();
  const id = await h.open();
  const result = parsed(
    await h.run('device_input', {
      deviceSessionId: id,
      events: [{ kind: 'text', text: 'done' }],
    }),
  );
  expect(result).toMatchObject({
    ok: true,
    accepted: 1,
    lease: { holder: null },
  });
  expect(result.lease).toEqual(
    h.surfaces.get(h.sessions.get(id)!.surfaceId)!.lease.snapshot(),
  );
});

test('unsupported input kinds reject the entire batch before a supported event is delivered', async () => {
  const h = harness();
  const id = await h.open();
  const entry = h.surfaces.get(h.sessions.get(id)!.surfaceId)!;
  // A producer advertising fewer supported kinds exercises the public producer
  // contract without adding a fictitious wire event or weakening route parsing.
  Object.defineProperty(entry.producer, 'capabilities', {
    value: { ...entry.producer.capabilities, input: ['text'] },
  });
  expect(
    parsed(
      await h.run('device_input', {
        deviceSessionId: id,
        events: [
          { kind: 'text', text: 'must not send' },
          { kind: 'device-button', button: 'home' },
        ],
      }),
    ),
  ).toMatchObject({ ok: false, code: 'unsupported-input', accepted: 0 });
  expect(h.packets).toEqual([]);
});

test.each([false, true])(
  'admin close is refused before claiming or renewing idle grace (human holder=%s)',
  async (human) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const h = harness('sdk-in-process', { idleEndMs: 100 });
    const id = await h.open();
    await vi.advanceTimersByTimeAsync(80);
    if (human) await h.take(id);
    expect(
      parsed(await h.run('device_close', { deviceSessionId: id })),
    ).toMatchObject({ ok: false, code: 'operator-required' });
    await vi.advanceTimersByTimeAsync(21);
    expect(
      h.sessions.get(id),
      'refused close must not renew idle grace',
    ).toBeUndefined();
  },
);

test('operator standing revoked during control admission cannot close the shared session', async () => {
  const h = harness('sdk-in-process', { operator: true });
  const id = await h.open();
  const entry = h.surfaces.get(h.sessions.get(id)!.surfaceId)!;
  const authorize = entry.authorize;
  vi.spyOn(entry, 'authorize').mockImplementation(async (...args) => {
    h.setOperator(false);
    return authorize(...args);
  });
  expect(
    parsed(await h.run('device_close', { deviceSessionId: id })),
  ).toMatchObject({ ok: false, code: 'operator-required' });
  expect(h.sessions.get(id)).toBeDefined();
  expect(entry.lease.snapshot().holder).toBeNull();
});

test('parallel input batches deliver complete gestures without interleaving their pointer events', async () => {
  const h = harness();
  const id = await h.open();
  const first = h.run('device_input', {
    deviceSessionId: id,
    events: [
      { kind: 'pointer', type: 'down', x: 10, y: 20, pointerType: 'touch' },
      { kind: 'pointer', type: 'up', x: 10, y: 20, pointerType: 'touch' },
    ],
  });
  const second = h.run('device_input', {
    deviceSessionId: id,
    events: [
      { kind: 'pointer', type: 'down', x: 80, y: 160, pointerType: 'touch' },
      { kind: 'pointer', type: 'up', x: 80, y: 160, pointerType: 'touch' },
    ],
  });
  for (const result of await Promise.all([first, second]))
    expect(parsed(result)).toMatchObject({ ok: true, accepted: 2 });
  const a = [
    { type: 'touch', action: 'down', x: 0.1, y: 0.1, ack: false },
    { type: 'touch', action: 'up', x: 0.1, y: 0.1, ack: false },
  ];
  const b = [
    { type: 'touch', action: 'down', x: 0.8, y: 0.8, ack: false },
    { type: 'touch', action: 'up', x: 0.8, y: 0.8, ack: false },
  ];
  expect(
    h.packets,
    'both complete gestures must reach the device',
  ).toHaveLength(4);
  expect(
    [
      [...a, ...b],
      [...b, ...a],
    ],
    'each input batch must remain contiguous',
  ).toContainEqual(h.packets);
});

test('failed input cancels held state without waiting for a parallel observation', async () => {
  const h = harness();
  const id = await h.open();
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.duringCapture(() => {
    entered();
    return held;
  });
  const capture = h.run('device_screenshot', { deviceSessionId: id });
  try {
    await started;
    h.duringSend(h.revokeShare);
    expect(
      parsed(
        await h.run('device_input', {
          deviceSessionId: id,
          events: [
            {
              kind: 'pointer',
              type: 'down',
              x: 10,
              y: 20,
              pointerType: 'touch',
            },
            { kind: 'pointer', type: 'up', x: 10, y: 20, pointerType: 'touch' },
          ],
        }),
      ),
    ).toMatchObject({ ok: false, code: 'not-authorized', accepted: 1 });
    expect(
      h.surfaces.get(h.sessions.get(id)!.surfaceId)!.lease.snapshot().holder,
      'failed input must release immediately to cancel held state',
    ).toBeNull();
    expect(h.packets.at(-1)).toMatchObject({ type: 'touch', action: 'up' });
  } finally {
    release();
    await capture;
  }
});

test('device_capture_to_task exposes Task-capture refusals as MCP errors', async () => {
  const h = harness();
  const id = await h.open();
  const result = await h.run('device_capture_to_task', { deviceSessionId: id });
  expect(result.isError).toBe(true);
  expect(parsed(result)).toMatchObject({
    ok: false,
    code: 'capture-unavailable',
  });
  expect(h.host.capture).not.toHaveBeenCalled();
});

async function apkFixture(): Promise<Buffer> {
  const archive = new ZipFile();
  const chunks: Buffer[] = [];
  const bytes = new Promise<Buffer>((resolve, reject) => {
    archive.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    archive.outputStream.on('error', reject);
  });
  archive.addBuffer(Buffer.from('manifest'), 'AndroidManifest.xml');
  archive.end();
  return await bytes;
}

const text = (deviceSessionId: string) => ({
  deviceSessionId,
  events: [{ kind: 'text', text: 'hello' }],
});
const minutes = (count: number) =>
  vi.setSystemTime(Date.now() + count * 60_000);

test('a device stays with the chat that used it for five minutes after its last use, for every tool', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const h = harness();
  const id = await h.open();
  h.asAnotherChat('second');
  for (const [tool, args] of [
    ['device_open', h.device],
    ['device_input', text(id)],
    ['device_screenshot', { deviceSessionId: id }],
    ['device_snapshot', { deviceSessionId: id }],
    [
      'device_open_url',
      {
        deviceSessionId: id,
        appId: 'com.example.app',
        url: 'example://page',
      },
    ],
  ] as const) {
    const answer = parsed(await h.run(tool, { ...args }));
    expect(answer, tool).toMatchObject({
      ok: false,
      code: 'device-in-use',
      freeWithinMinutes: 5,
      freeDevices: [],
    });
    expect(answer.message).toContain('in use by another chat');
    expect(answer.message).toContain('It is free in 5 minutes');
    // Never which chat it is.
    expect(JSON.stringify(answer)).not.toMatch(/conversation|device-test-/);
  }
  expect(h.packets).toEqual([]);
  expect(h.accessibility).not.toHaveBeenCalled();
  expect(new Set(h.chatStateAsked)).toEqual(new Set([h.sessionId]));
  expect(parsed(await h.run('device_list')).devices).toEqual([
    expect.objectContaining({ inUseByAnotherChat: true }),
  ]);

  // Being refused does not count as use, and the chat that has it goes on.
  minutes(4);
  h.asFirstChat();
  expect(parsed(await h.run('device_input', text(id)))).toMatchObject({
    ok: true,
  });
  expect(
    parsed(await h.run('device_list')).devices[0].inUseByAnotherChat,
  ).toBeUndefined();
  h.asAnotherChat('second');
  minutes(4.5);
  const last = parsed(await h.run('device_open', h.device));
  expect(last).toMatchObject({ code: 'device-in-use', freeWithinMinutes: 1 });
  expect(last.message).toContain('It is free in 1 minute unless');
  minutes(0.5);
  expect(parsed(await h.run('device_open', h.device))).toMatchObject({
    ok: true,
  });
  // Now it is theirs, and the first chat waits.
  h.asFirstChat();
  expect(parsed(await h.run('device_input', text(id)))).toMatchObject({
    code: 'device-in-use',
  });
});

test('while the chat is still replying the device waits for it, thirty minutes at most', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const h = harness();
  const id = await h.open();
  h.setChatState('replying');
  h.asAnotherChat('second');
  minutes(29);
  const kept = parsed(await h.run('device_input', text(id)));
  expect(kept).toMatchObject({ code: 'device-in-use', freeWithinMinutes: 1 });
  expect(kept.message).toContain('Its reply is still running');
  // Its reply ended long after its last use.
  h.setChatState('idle');
  expect(parsed(await h.run('device_input', text(id)))).toMatchObject({
    ok: true,
  });
  h.setChatState('replying');
  h.asFirstChat();
  minutes(30);
  expect(parsed(await h.run('device_input', text(id)))).toMatchObject({
    ok: true,
  });
});

test.each(['closed', 'deleted'])(
  'a device is free at once when its chat has %s it',
  async (how) => {
    const h = harness('sdk-in-process', { operator: true });
    const id = await h.open();
    if (how === 'closed')
      expect(
        parsed(await h.run('device_close', { deviceSessionId: id })),
      ).toMatchObject({ ok: true });
    else h.setChatState('gone');
    h.asAnotherChat('second');
    expect(parsed(await h.run('device_open', h.device))).toMatchObject({
      ok: true,
    });
  },
);

test('two agents of one chat share its device', async () => {
  const h = harness();
  const id = await h.open();
  h.asAnotherAgent();
  expect(parsed(await h.run('device_input', text(id)))).toMatchObject({
    ok: true,
  });
});

test('of two chats that open a device in the same moment, one has it', async () => {
  const h = harness();
  // Each keeps its own caller: the harness's current one is for one at a time.
  const opens = (caller: ReturnType<typeof h.access.resolveCaller>) => {
    const access = { ...h.access, resolveCaller: () => caller };
    return async () => {
      const decided = await authorizeDeviceAgentCaller(access);
      if (!decided.ok) throw new Error(decided.code);
      return h.automation.open(access, decided.authority, h.device);
    };
  };
  const first = opens(h.access.resolveCaller());
  h.asAnotherChat('second');
  const second = opens(h.access.resolveCaller());
  const answers = await Promise.all([first(), second()]);
  expect(
    answers.map((answer) => ('code' in answer ? answer.code : 'open')).sort(),
  ).toEqual(['device-in-use', 'open']);
});

test('a refused agent is told which other devices are free', async () => {
  const h = harness('sdk-in-process', { operator: true, remote: true });
  await h.open();
  h.asAnotherChat('second');
  const answer = parsed(await h.run('device_open', h.device));
  expect(answer).toMatchObject({
    code: 'device-in-use',
    freeDevices: [
      {
        hostId: h.remoteDevice.hostId,
        platform: 'android',
        deviceId: h.remoteDevice.deviceId,
        name: 'Remote Test',
      },
    ],
  });
  expect(answer.message).toContain('open one of freeDevices');
});

test('a person takes a device over at once, and the agent is told so plainly', async () => {
  const h = harness();
  const id = await h.open();
  await h.take(id);
  const refused = parsed(await h.run('device_input', text(id)));
  expect(refused).toMatchObject({ ok: false, code: 'human-controlling' });
  expect(refused.message).toContain('A person took over this device');
});

test('install tool binds staged artifacts to the Project and the selected device host', async () => {
  const h = harness('sdk-in-process', { operator: true, remote: true });
  const apk = await apkFixture();
  const staged = await h.artifacts.stageUpload(
    'project',
    apk,
    'android',
    async () => true,
  );
  const other = await h.artifacts.stageUpload(
    'another-project',
    apk,
    'android',
    async () => true,
  );
  const remote = parsed(await h.run('device_open', { ...h.remoteDevice }));
  const deviceSessionId = remote.session.sessionId;
  expect(
    parsed(
      await h.run('device_install_app', {
        deviceSessionId,
        artifactHandle: other.handle,
      }),
    ),
  ).toMatchObject({ ok: false, effect: 'none' });
  expect(h.installApp).not.toHaveBeenCalled();
  expect(
    parsed(
      await h.run('device_install_app', {
        deviceSessionId,
        artifactHandle: staged.handle,
      }),
    ),
  ).toMatchObject({
    ok: true,
    digest: staged.digest,
    metadata: { appId: 'com.example.app' },
  });
  expect(h.installApp).toHaveBeenCalledWith(
    expect.objectContaining({
      hostId: h.remoteDevice.hostId,
      digest: staged.digest,
    }),
  );
});

test('human takeover cancels installation and reports an unknown effect', async () => {
  const h = harness();
  const staged = await h.artifacts.stageUpload(
    'project',
    await apkFixture(),
    'android',
    async () => true,
  );
  const deviceSessionId = await h.open();
  let ready!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  h.installApp.mockImplementationOnce(async (input) => {
    expect(await input.beforeInstall()).toBe(true);
    ready();
    return await new Promise<never>((_resolve, reject) =>
      input.signal.addEventListener(
        'abort',
        () => reject(new Error('cancelled')),
        { once: true },
      ),
    );
  });
  const pending = h.run('device_install_app', {
    deviceSessionId,
    artifactHandle: staged.handle,
  });
  await started;
  await h.take(deviceSessionId);
  expect(parsed(await pending)).toMatchObject({
    ok: false,
    code: 'interrupted',
    effect: 'unknown',
  });
});

test.skipIf(process.platform === 'win32')(
  'install tool stages only the bound Project workspace while holding the device lease',
  async () => {
    const root = await realpath(makeTempDir('station-device-agent-app-'));
    await writeFile(join(root, 'sample.apk'), await apkFixture());
    const h = harness('sdk-in-process', { projectRoot: root });
    const deviceSessionId = await h.open();
    const refused = parsed(
      await h.run('device_install_app', {
        deviceSessionId,
        workspacePath: '../sample.apk',
      }),
    );
    expect(refused).toMatchObject({
      ok: false,
      code: 'invalid-source',
      effect: 'none',
    });
    expect(h.installApp).not.toHaveBeenCalled();
    const installed = parsed(
      await h.run('device_install_app', {
        deviceSessionId,
        workspacePath: 'sample.apk',
      }),
    );
    expect(installed).toMatchObject({
      ok: true,
      source: 'workspace',
      hostId: 'local',
      metadata: { appId: 'com.example.app', revision: null },
    });
    expect(h.sessions.latestInstallation(deviceSessionId)).toMatchObject({
      source: 'workspace',
      digest: installed.digest,
      metadata: { build: '1', revision: null },
    });
    await h.take(deviceSessionId);
    expect(
      parsed(
        await h.run('device_install_app', {
          deviceSessionId,
          workspacePath: 'sample.apk',
        }),
      ),
    ).toMatchObject({ ok: false });
    expect(h.installApp).toHaveBeenCalledOnce();
  },
);

test('agent history records unknown when authorization fails after app dispatch', async () => {
  const h = harness();
  const id = await h.open();
  h.localTools.appAction.mockImplementationOnce(
    async (_target, _action, options) => {
      await options?.beforeRun?.();
      options?.onDispatch?.();
      h.revokeMember();
      await options?.beforeRun?.();
      throw new Error('expected authority refusal');
    },
  );
  expect(
    parsed(
      await h.run('device_launch_app', {
        deviceSessionId: id,
        appId: 'com.example.app',
      }),
    ),
  ).toMatchObject({ ok: false, effect: 'unknown' });
  expect(h.sessions.actionHistory(id)).toContainEqual(
    expect.objectContaining({ action: 'launch', outcome: 'unknown' }),
  );
});

test('agent history records failed when authorization fails before app dispatch', async () => {
  const h = harness();
  const id = await h.open();
  h.localTools.appAction.mockImplementationOnce(
    async (_target, _action, options) => {
      h.revokeMember();
      await options?.beforeRun?.();
      throw new Error('expected authority refusal');
    },
  );
  expect(
    parsed(
      await h.run('device_launch_app', {
        deviceSessionId: id,
        appId: 'com.example.app',
      }),
    ),
  ).toMatchObject({ ok: false, effect: 'none' });
  expect(h.sessions.actionHistory(id)).toContainEqual(
    expect.objectContaining({ action: 'launch', outcome: 'failed' }),
  );
});

test('device access requests require operator consent and report approval, decline and expiration', async () => {
  const stationHome = await makeTempDir('station-device-approval-');
  const runInstall = vi.fn(async ({ dir }: { dir: string }) => {
    writeFakeInstall(dir, syntheticTool('agent-device'));
  });
  const toolchain = new DeviceToolchain({
    stationHome,
    pins: syntheticPins(),
    installer: { run: runInstall },
  });
  const service = new DeviceToolchainService({
    stationHome,
    toolchain,
    probePlatforms: async () => [],
  });
  disposals.push(() => service.shutdown());
  const h = harness('sdk-in-process', { consentService: service });
  const request = async (proposalId?: string) =>
    parsed(
      await h.run(
        'request_device_agent_access',
        proposalId ? { proposalId } : {},
      ),
    );

  expect(await request()).toMatchObject({
    ok: false,
    code: 'feature_preview_disabled',
    previewId: 'device-access-chat-approval',
    settingsPath: '/settings?view=feature-previews&highlight=feature-previews',
  });
  h.setAccessPreview();
  expect(parsed(await h.run('device_list'))).toMatchObject({
    ok: false,
    code: 'agent-access-disabled',
    message: expect.stringContaining('request_device_agent_access'),
    settingsPath: '/settings?view=advanced&highlight=device-setup',
  });

  const first = (await request()).proposal;
  expect(first).toMatchObject({
    state: 'pending',
    version: toolchain.pin('agent-device').version,
  });
  expect((await h.decideAccess(first.id, 'admin', 'approve')).status).toBe(403);
  expect((await h.decideAccess(first.id, 'operator', 'decline')).status).toBe(
    200,
  );
  expect(await request(first.id)).toMatchObject({
    proposal: { state: 'declined' },
  });

  vi.useFakeTimers({ toFake: ['Date'] });
  const second = (await request()).proposal;
  vi.setSystemTime(second.expiresAt);
  expect(await request(second.id)).toMatchObject({
    proposal: { state: 'expired' },
  });
  const lateApproval = await h.decideAccess(second.id, 'operator', 'approve');
  expect(await readJson(lateApproval)).toMatchObject({
    success: true,
    data: { state: 'expired' },
  });
  expect(service.agentAccessEnabled()).toBe(false);
  expect(runInstall).not.toHaveBeenCalled();

  const third = (await request()).proposal;
  expect((await h.decideAccess(third.id, 'operator', 'approve')).status).toBe(
    200,
  );
  expect(await request(third.id)).toMatchObject({
    proposal: { state: 'approved' },
  });
  expect(await request()).toEqual({ ok: true, state: 'already-enabled' });
  expect(parsed(await h.run('device_list'))).toMatchObject({ ok: true });
  await vi.waitFor(() => {
    expect(runInstall).toHaveBeenCalledTimes(1);
    expect(toolchain.installedEntry('agent-device')).toBeDefined();
  });
});

async function accessApprovalHarness(
  install: (dir: string) => Promise<void> = async (dir) => {
    writeFakeInstall(dir, syntheticTool('agent-device'));
  },
) {
  const stationHome = await makeTempDir('station-device-approval-');
  const runInstall = vi.fn(async ({ dir }: { dir: string }) => install(dir));
  const toolchain = new DeviceToolchain({
    stationHome,
    pins: syntheticPins(),
    installer: { run: runInstall },
  });
  const service = new DeviceToolchainService({
    stationHome,
    toolchain,
    probePlatforms: async () => [],
  });
  disposals.push(() => service.shutdown());
  const h = harness('sdk-in-process', { consentService: service });
  h.setAccessPreview();
  const request = async (proposalId?: string) =>
    parsed(
      await h.run(
        'request_device_agent_access',
        proposalId ? { proposalId } : {},
      ),
    );
  return { h, service, toolchain, runInstall, request };
}

test('a Station agent holding operator credentials cannot approve a device access request, and another session cannot read it', async () => {
  const { h, service, runInstall, request } = await accessApprovalHarness();
  const pending = (await request()).proposal;
  expect(pending).toMatchObject({ state: 'pending' });

  const byAgent = await h.decideAccess(
    pending.id,
    'operator',
    'approve',
    'station-agent',
  );
  expect(byAgent.status).toBe(403);
  expect(await readJson(byAgent)).toEqual({
    success: false,
    code: 'access-denied',
  });
  expect(service.agentAccessEnabled()).toBe(false);
  expect(await request(pending.id)).toMatchObject({
    proposal: { state: 'pending' },
  });

  // A different bound session learns nothing about this session's request.
  h.asAnotherAgent();
  expect(await request(pending.id)).toEqual({
    ok: false,
    code: 'proposal-unavailable',
  });
  expect(runInstall).not.toHaveBeenCalled();
});

test('turning the preview off with a pending request refuses its decision and installs nothing', async () => {
  const { h, service, runInstall, request } = await accessApprovalHarness();
  const pending = (await request()).proposal;
  h.setAccessPreview(false);

  const decided = await h.decideAccess(pending.id, 'operator', 'approve');
  expect(decided.status).toBe(404);
  expect(await readJson(decided)).toEqual({
    success: false,
    code: 'unavailable',
  });
  expect((await h.readAccessProposal(pending.id, 'operator')).status).toBe(404);
  expect(await request(pending.id)).toMatchObject({
    ok: false,
    code: 'feature_preview_disabled',
    previewId: 'device-access-chat-approval',
  });
  expect(service.agentAccessEnabled()).toBe(false);
  expect(parsed(await h.run('device_list'))).toMatchObject({
    ok: false,
    code: 'agent-access-disabled',
  });
  expect(runInstall).not.toHaveBeenCalled();
});

test('an approval whose agent-device install fails reports the failure, and revoking stops device control on the next action', async () => {
  const { h, service, toolchain, runInstall, request } =
    await accessApprovalHarness(async () => {
      throw new DeviceToolInstallError('install-failed', 'npm exited 1');
    });
  const pending = (await request()).proposal;
  expect((await h.decideAccess(pending.id, 'operator', 'approve')).status).toBe(
    200,
  );
  await vi.waitFor(async () => {
    expect(runInstall).toHaveBeenCalledTimes(1);
    expect((await h.toolchainStatus()).agentDevice).toMatchObject({
      state: 'failed',
      reason: 'install-failed',
      detail: 'npm exited 1',
      retryable: true,
    });
  });
  expect(toolchain.installedEntry('agent-device')).toBeUndefined();
  // The chat card and the agent both learn the install failed. The approval
  // itself stands, and the failure detail (it can name host paths) stays in
  // Device setup.
  const failedInstall = {
    state: 'approved',
    install: { state: 'failed', reason: 'install-failed', retryable: true },
  };
  const byAgent = await request(pending.id);
  expect(byAgent).toMatchObject({ ok: true, proposal: failedInstall });
  const byOperator = await readJson(
    await h.readAccessProposal(pending.id, 'operator'),
  );
  expect(byOperator).toMatchObject({ success: true, data: failedInstall });
  expect(JSON.stringify([byAgent, byOperator])).not.toContain('npm exited');
  // Documented contract (docs/reference/browser-and-devices.md): Agent access
  // is the operator's opt-in for the live device tools, which run through the
  // device hub, not agent-device. The failed install does not withdraw it.
  expect(service.agentAccessEnabled()).toBe(true);
  const id = await h.open();

  // The operator's Device setup switch revokes it: the open session's next
  // action and any new open are refused, and the agent must ask again.
  expect((await h.setAgentAccessRoute(false)).status).toBe(200);
  expect(
    parsed(await h.run('device_screenshot', { deviceSessionId: id })),
  ).toMatchObject({ ok: false, code: 'agent-access-disabled' });
  expect(parsed(await h.run('device_open', h.device))).toMatchObject({
    ok: false,
    code: 'agent-access-disabled',
  });
  expect(await request()).toMatchObject({
    ok: true,
    proposal: { state: 'pending' },
  });
  expect(runInstall).toHaveBeenCalledTimes(1);
});

test('an approval reports its agent-device install while it runs and once it is installed', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { h, toolchain, runInstall, request } = await accessApprovalHarness(
    async (dir) => {
      await gate;
      writeFakeInstall(dir, syntheticTool('agent-device'));
    },
  );
  const pending = (await request()).proposal;
  expect(pending).not.toHaveProperty('install');

  const decided = await h.decideAccess(pending.id, 'operator', 'approve');
  expect(await readJson(decided)).toMatchObject({
    success: true,
    data: { state: 'approved', install: { state: 'installing' } },
  });
  await vi.waitFor(() => expect(runInstall).toHaveBeenCalledTimes(1));
  expect(await request(pending.id)).toMatchObject({
    proposal: { state: 'approved', install: { state: 'installing' } },
  });

  release();
  const installed = {
    state: 'approved',
    install: {
      state: 'installed',
      version: toolchain.pin('agent-device').version,
    },
  };
  await vi.waitFor(async () =>
    expect(await request(pending.id)).toMatchObject({ proposal: installed }),
  );
  expect(
    await readJson(await h.readAccessProposal(pending.id, 'operator')),
  ).toMatchObject({ success: true, data: installed });
});

test('a retry from Device setup after a failed install shows on the approved proposal, and is refused once access is revoked', async () => {
  let attempts = 0;
  const { h, service, toolchain, request } = await accessApprovalHarness(
    async (dir) => {
      attempts += 1;
      if (attempts === 1)
        throw new DeviceToolInstallError('install-failed', 'npm exited 1');
      writeFakeInstall(dir, syntheticTool('agent-device'));
    },
  );
  const pending = (await request()).proposal;
  expect((await h.decideAccess(pending.id, 'operator', 'approve')).status).toBe(
    200,
  );
  await vi.waitFor(async () =>
    expect(await request(pending.id)).toMatchObject({
      proposal: { install: { state: 'failed', retryable: true } },
    }),
  );

  // The chat card's Retry uses Device setup's update path: it reinstalls
  // without changing the access choice.
  expect((await h.retryAgentDevice()).status).toBe(202);
  await vi.waitFor(async () =>
    expect(await request(pending.id)).toMatchObject({
      proposal: {
        state: 'approved',
        install: {
          state: 'installed',
          version: toolchain.pin('agent-device').version,
        },
      },
    }),
  );
  expect(attempts).toBe(2);
  expect(service.agentAccessEnabled()).toBe(true);

  // After a revocation a stale card's Retry cannot turn access back on.
  expect((await h.setAgentAccessRoute(false)).status).toBe(200);
  const refused = await h.retryAgentDevice();
  expect(refused.status).toBe(409);
  expect(await readJson(refused)).toEqual({
    success: false,
    code: 'not-set-up',
  });
  expect(service.agentAccessEnabled()).toBe(false);
  expect(attempts).toBe(2);
});
