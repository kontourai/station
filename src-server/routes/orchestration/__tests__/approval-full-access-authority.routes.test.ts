/**
 * #2436, owner decision (2026-09-23): putting a session, or an Agent's
 * default, at full access (approval posture `never`) needs the operator in
 * person or a device holding `approval:full-access`, which the operator
 * grants by promotion. Any operate device may still tighten to Ask or Auto,
 * or pick Default.
 *
 * Everything real except the engine: the Station's own security service
 * pairs the devices and stores the grant, the runtime auth boundary stamps
 * the principal and scope, the orchestration and Agent routes decide, and
 * the real `OrchestrationService` records (or does not record) the decision.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PAIRING_SCOPE_APPROVAL_FULL_ACCESS,
  PAIRING_SCOPE_PRESETS,
  type PairingScopePreset,
  pairingScopePresetString,
} from '@kontourai/station-contracts/environment-security';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { testUsesOwnerIds } from '../../../__test-utils__/station-owner.js';
import { keyedTurnRequest } from '../../../__test-utils__/turn-admission-fixture.js';
import { AgentConfigNotFoundError } from '../../../domain/config-loader-agents.js';
import { configureRuntimeHttp } from '../../../runtime/bootstrap/runtime-http.js';
import { bindFullAccessRefusalIdentity } from '../../../security/full-access-refusal.js';
import { installManagedApprovalCeiling } from '../../../security/managed-approval-ceiling.js';
import { FileDelegationAttemptClaimStore } from '../../../services/orchestration/delegation-attempt-claim-store.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../../utils/internal-api-token.js';
import { createLogger } from '../../../utils/logger.js';
import { createAgentRoutes } from '../../agents/agents.js';
import { createOrchestrationRoutes } from '../orchestration.js';

const roots: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

const THREAD = 'full-access-thread';
// The test's user stands for the Station's owner.
testUsesOwnerIds('operator');

async function fixture(
  options: {
    stationDefault?: string;
    stationDefaultFails?: boolean;
    /** A name an earlier release stored, shown as stored (#5774). */
    storedDeviceName?: string;
  } = {},
) {
  vi.stubEnv('STATION_HOSTED_TENANT_REGISTRY_FILE', undefined);
  const root = mkdtempSync(join(tmpdir(), 'station-full-access-grant-'));
  roots.push(root);
  const security = new EnvironmentSecurityService({
    homeDir: join(root, 'home'),
  });
  const operator = await security.initialize();

  const pair = (name: string, preset: PairingScopePreset = 'standard') => {
    const offer = security.devicePairing.createOffer({
      endpoint: 'https://station.example.test',
      scope: pairingScopePresetString(preset),
    });
    const requested = security.devicePairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: name,
    });
    security.devicePairing.confirmRequest(
      requested.requestId,
      {
        kind: 'presented-credential',
      },
      undefined,
      { matchNumber: requested.matchNumber, mayDeny: true },
    );
    return security.devicePairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: requested.requestId,
    });
  };

  const store = new EventStore(join(root, 'orchestration.sqlite'));
  const eventBus = new EventBus();
  const engine = new GateTestAdapter();
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(engine),
    eventBus,
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  cleanups.push(async () => {
    await service.shutdown();
    store.close();
  });
  await service.dispatch(
    {
      type: 'startSession',
      input: { threadId: THREAD, provider: 'claude' },
    },
    { userId: 'operator' },
  );
  // Owned by the routes' caller, as an engine records it: a session with no
  // recorded owner accepts no one's command.
  engine.events.push({
    eventId: `${THREAD}-owner`,
    provider: 'claude',
    threadId: THREAD,
    createdAt: new Date().toISOString(),
    method: 'session.started',
    sessionId: THREAD,
    metadata: { userId: 'operator' },
  } as never);
  await vi.waitFor(() =>
    expect(store.findSessionOwnerUserId(THREAD)).toBe('operator'),
  );

  // An Agent store whose `builder` Agent starts at `previousDefault`.
  let previousDefault: string | undefined;
  const agentService = {
    getAgent: vi.fn(async () => ({
      name: 'Builder',
      execution: previousDefault ? { approvalMode: previousDefault } : {},
    })),
    createAgent: vi.fn(async (body: Record<string, unknown>) => ({
      slug: 'builder',
      spec: body,
    })),
    updateAgent: vi.fn(
      async (_slug: string, body: Record<string, unknown>) => body,
    ),
  };

  const app = new Hono();
  configureRuntimeHttp({
    app: app as never,
    logger: createLogger({ name: 'full-access-grant-test', level: 'error' }),
    eventBus: { emit() {} } as unknown as EventBus,
    security: {
      verifyCredential: (candidate, request) =>
        request !== undefined &&
        security.authorizeCredential(candidate, request),
      recognizeCredential: (candidate) => security.verifyCredential(candidate),
      resolveGrantedScope: (candidate) =>
        security.resolveGrantedScope(candidate),
      resolveCredentialAuthority: (candidate) =>
        security.verifyOperatorCredential(candidate)
          ? 'operator-credential'
          : security.identifyDevice(candidate)
            ? 'device-credential'
            : undefined,
      resolveCredentialDeviceId: (candidate) =>
        security.identifyDevice(candidate)?.id,
      resolveCredentialLocality: (candidate) =>
        security.credentialLocality(candidate),
      resolveCredentialMintKind: (candidate) =>
        security.credentialMintKind(candidate),
      allowedOrigins: [],
    },
  });
  // The runtime composition's binding (#1796): the refusal names this
  // Station and the paired device from the security service's own records.
  app.use('*', async (c, next) => {
    bindFullAccessRefusalIdentity(c.req.raw, {
      environmentId: () => security.devicePairing.environmentId(),
      deviceName: (deviceId) =>
        options.storedDeviceName ??
        security.devicePairing
          .listDevices()
          .find((device) => device.id === deviceId)?.name,
    });
    await next();
  });
  // A send that got past the gate would reach these; the refusals below
  // assert they never do.
  const executeForegroundMessage = vi.fn(async () => {
    throw new Error('the send was not refused');
  });
  const continueForegroundMessage = vi.fn(async () => {
    throw new Error('the continue was not refused');
  });
  app.route(
    '/api/orchestration',
    createOrchestrationRoutes(service, {
      delegationAttemptClaimStore: new FileDelegationAttemptClaimStore(root),
      eventBus,
      logger: { debug: vi.fn() },
      getUserId: () => 'operator',
      executeForegroundMessage,
      continueForegroundMessage,
    } as never),
  );
  app.route(
    '/api/agents',
    createAgentRoutes(
      agentService as never,
      { listSkills: () => [] } as never,
      (async (operation: (begin: () => void) => Promise<unknown>) =>
        operation(() => undefined)) as never,
      () => undefined,
      undefined,
      undefined,
      undefined,
      async () => {
        if (options.stationDefaultFails)
          throw new Error('app config unreadable');
        return options.stationDefault;
      },
    ),
  );

  const post = async (
    credential: string,
    path: string,
    body: unknown,
    method = 'POST',
  ) => {
    const res = await app.request(path, {
      method,
      headers: {
        Authorization: `Bearer ${credential}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(
        path.includes('/orchestration/chat') ||
          path.includes('/orchestration/delegations')
          ? keyedTurnRequest(body)
          : body,
      ),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  // Each decision is made having seen every decision so far.
  const latestSequence = () => {
    const sequences = store
      .listEvents(THREAD)
      .filter((row) => row.payload.method === 'session.approval-mode-set')
      .map((row) => row.globalSequence);
    return sequences.length > 0 ? Math.max(...sequences) : null;
  };
  const internal = async (
    agent: boolean,
    path: string,
    body: unknown,
    method = 'POST',
  ) => {
    const [init, env] = internalRequestInit(agent, {
      method,
      body: JSON.stringify(
        path.includes('/orchestration/chat') ||
          path.includes('/orchestration/delegations')
          ? keyedTurnRequest(body)
          : body,
      ),
    });
    const res = await app.request(path, init, env as never);
    return { status: res.status, body: (await res.json()) as any };
  };
  const decide = (credential: string, approvalMode: string) =>
    post(credential, '/api/orchestration/commands', {
      type: 'setApprovalMode',
      threadId: THREAD,
      approvalMode,
      basedOnSequence: latestSequence(),
    });
  const recorded = () =>
    store
      .listEvents(THREAD)
      .filter((row) => row.payload.method === 'session.approval-mode-set')
      .map((row) => (row.payload as { approvalMode: string }).approvalMode);
  const grant = (deviceId: string, on: boolean, preset: PairingScopePreset) =>
    security.devicePairing.setDeviceScope(
      deviceId,
      [
        ...PAIRING_SCOPE_PRESETS[preset],
        ...(on ? [PAIRING_SCOPE_APPROVAL_FULL_ACCESS] : []),
      ],
      { kind: 'presented-credential' },
    );
  const setPreviousDefault = (mode: string | undefined) => {
    previousDefault = mode;
  };

  return {
    operator,
    pair,
    post,
    internal,
    latestSequence,
    decide,
    recorded,
    grant,
    agentService,
    setPreviousDefault,
    executeForegroundMessage,
    continueForegroundMessage,
  };
}

/**
 * Station's own internal principal: the per-boot token, the `local` caller
 * marker and a direct loopback socket. An agent's station-control tool calls
 * arrive this way, with the tool's origin marker; any holder of the token can
 * omit that marker, so it only ever restricts (#2436 review, #2493 review F1).
 * The operator's UI does not: its proxy hop is marked `remote` and carries
 * the browser's own credential.
 */
function internalRequestInit(agent: boolean, init: RequestInit) {
  return [
    {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        [INTERNAL_PROXY_CALLER_HEADER]: 'local',
        ...(agent
          ? {
              [STATION_CONTROL_ORIGIN_HEADER]:
                STATION_CONTROL_ORIGIN_AGENT_TOOL,
            }
          : {}),
      },
    },
    { incoming: { socket: { remoteAddress: '127.0.0.1' } } },
  ] as const;
}

const UI_STEPS = [
  "Open the Station desktop app on the Station's host.",
  'Open Station › Devices with access.',
  'Select the device by its name, then Change access.',
  'Turn on Skip approval prompts, then Apply.',
];

/**
 * #1796: the refusal names who asked (the paired device, by name and short
 * id, or an Agent), this Station, and the operator's grant path. Written out
 * here, not built from the module under test.
 */
function refusedFor(
  requester: { device: { id: string; name: string } } | 'agent',
) {
  if (requester === 'agent')
    return {
      success: false,
      code: 'approval-full-access-not-granted',
      error:
        'Full access was not applied. An agent can never put itself, or any session, at full access. A person must choose it in Station, from a device the operator has allowed full access.',
      details: {
        requested: 'never',
        requester: { kind: 'agent' },
        station: { environmentId: expect.any(String) },
        grant: null,
      },
    };
  const { id, name } = requester.device;
  const short = id.slice(0, 8);
  const cli = `station environment access scope ${short} --add approval:full-access`;
  return {
    success: false,
    code: 'approval-full-access-not-granted',
    // The device's own (requester-chosen) name stays out of the prose.
    error: `Full access was not applied. Only this Station's operator can allow full access, for this device (id ${short}). On the Station's host, the operator can run: ${cli}`,
    details: {
      requested: 'never',
      requester: { kind: 'device', deviceId: short, deviceName: name },
      station: { environmentId: expect.any(String) },
      grant: {
        by: 'operator',
        scope: 'approval:full-access',
        uiSteps: UI_STEPS,
        cli,
      },
    },
  };
}

test('an operate device is refused full access with a stable code, and nothing is recorded', async () => {
  const f = await fixture();
  const phone = f.pair('Phone');

  const refused = await f.decide(phone.credential, 'never');

  expect(refused).toEqual({ status: 403, body: refusedFor(phone) });
  expect(f.recorded()).toEqual([]);
});

test('G1: a hostile device name never reaches the refusal prose, and is sanitized as data', async () => {
  // The security review's exact name: Markdown link, ANSI escapes, emphasis.
  const hostile =
    '[Grant here](https://evil.example) \x1b[31mRED\x1b[0m **bold**';
  // A new pairing refuses the control characters (the one rule every entry
  // point names a device by), so the name can reach the refusal only as one an
  // earlier release stored, which Station shows as stored. The refusal must
  // still treat it as data.
  const f = await fixture({ storedDeviceName: hostile });
  const phone = f.pair('[Grant here](https://evil.example) **bold**');

  const refused = await f.decide(phone.credential, 'never');

  const body = refused.body as {
    error: string;
    details: { requester: { deviceName: string }; grant: unknown };
  };
  expect(refused.status).toBe(403);
  for (const fragment of ['Grant here', 'evil.example', '**', '\x1b', 'RED'])
    expect(body.error).not.toContain(fragment);
  expect(JSON.stringify(body.details.grant)).not.toMatch(
    // JSON escapes ESC as \u001b.
    /evil|Grant here|u001b/,
  );
  // Carried as data, control characters removed; a client renders it as text.
  expect(body.details.requester.deviceName).toBe(
    '[Grant here](https://evil.example) [31mRED [0m **bold**',
  );
});

test('a new pairing refuses a device name carrying control characters', async () => {
  const f = await fixture();
  expect(() => f.pair('Phone \x1b[31mRED\x1b[0m')).toThrow(
    expect.objectContaining({ code: 'invalid_request' }),
  );
});

test('the same device may tighten to Ask or Auto, and pick Default', async () => {
  const f = await fixture();
  const phone = f.pair('Phone');

  for (const mode of ['ask', 'auto', 'connection-default']) {
    expect((await f.decide(phone.credential, mode)).status).toBe(200);
  }
  expect(f.recorded()).toEqual(['ask', 'auto', 'connection-default']);
});

test('a pick without its compare-and-set basis is refused, never recorded unconditionally', async () => {
  const f = await fixture();
  const bare = await f.post(
    f.operator.credential,
    '/api/orchestration/commands',
    {
      type: 'setApprovalMode',
      threadId: THREAD,
      approvalMode: 'ask',
    },
  );
  expect(bare.status).toBe(400);
  const carried = await f.post(
    f.operator.credential,
    '/api/orchestration/chat',
    {
      message: 'go',
      target: { agent: 'claude' },
      setApprovalMode: 'ask',
    },
  );
  expect(carried.status).toBe(400);
  const continued = await f.post(
    f.operator.credential,
    `/api/orchestration/chat/${THREAD}/continue`,
    { message: 'go', setApprovalMode: 'ask' },
  );
  expect(continued.status).toBe(400);
  expect(f.recorded()).toEqual([]);
  expect(f.executeForegroundMessage).not.toHaveBeenCalled();
  expect(f.continueForegroundMessage).not.toHaveBeenCalled();
});

test.each(['bypassPermissions', 'full-access', 'yolo'])(
  "#2569: an ACP agent's own full-access mode %s needs the same grant as never",
  async (mode) => {
    const f = await fixture();
    const phone = f.pair('Phone');
    const chat = await f.post(phone.credential, '/api/orchestration/chat', {
      message: 'go',
      target: { agent: 'opencode', model: { options: { mode } } },
    });
    expect(chat).toEqual({ status: 403, body: refusedFor(phone) });
    const continued = await f.post(
      phone.credential,
      `/api/orchestration/chat/${THREAD}/continue`,
      { message: 'go', model: { options: { mode } } },
    );
    expect(continued).toEqual({ status: 403, body: refusedFor(phone) });
    expect(f.executeForegroundMessage).not.toHaveBeenCalled();
    expect(f.continueForegroundMessage).not.toHaveBeenCalled();

    // An ordinary advertised mode needs nothing, and the operator is not
    // refused a full-access one (the fixture's executor then throws).
    await f.post(phone.credential, '/api/orchestration/chat', {
      message: 'go',
      target: { agent: 'opencode', model: { options: { mode: 'plan' } } },
    });
    await f.post(f.operator.credential, '/api/orchestration/chat', {
      message: 'go',
      target: { agent: 'opencode', model: { options: { mode } } },
    });
    expect(f.executeForegroundMessage).toHaveBeenCalledTimes(2);
  },
);

test('the operator in person needs no grant', async () => {
  const f = await fixture();
  expect((await f.decide(f.operator.credential, 'never')).status).toBe(200);
  expect(f.recorded()).toEqual(['never']);
});

test('the operator grants it once per device, and revoking takes it away', async () => {
  const f = await fixture();
  const phone = f.pair('Phone');
  const tablet = f.pair('Tablet');

  f.grant(phone.device.id, true, 'standard');
  expect((await f.decide(phone.credential, 'never')).status).toBe(200);
  // One device's grant is not another's.
  expect((await f.decide(tablet.credential, 'never')).status).toBe(403);

  f.grant(phone.device.id, false, 'standard');
  expect((await f.decide(phone.credential, 'never')).body.code).toBe(
    'approval-full-access-not-granted',
  );
  expect(f.recorded()).toEqual(['never']);
});

test('a send that carries full access, or asks for it on the options, is refused before anything runs', async () => {
  const f = await fixture();
  const phone = f.pair('Phone');

  const carried = await f.post(phone.credential, '/api/orchestration/chat', {
    message: 'go',
    target: { agent: 'claude' },
    setApprovalMode: 'never',
    setApprovalModeBasedOn: null,
  });
  expect(carried).toEqual({ status: 403, body: refusedFor(phone) });

  const onOptions = await f.post(phone.credential, '/api/orchestration/chat', {
    message: 'go',
    target: { agent: 'claude', model: { options: { approvalMode: 'never' } } },
  });
  expect(onOptions).toEqual({ status: 403, body: refusedFor(phone) });

  const continued = await f.post(
    phone.credential,
    `/api/orchestration/chat/${THREAD}/continue`,
    { message: 'go', model: { options: { approvalMode: 'never' } } },
  );
  expect(continued).toEqual({ status: 403, body: refusedFor(phone) });
  expect(f.executeForegroundMessage).not.toHaveBeenCalled();
  expect(f.continueForegroundMessage).not.toHaveBeenCalled();
});

test("a delegation device cannot set an Agent's default to full access; the operator can", async () => {
  const f = await fixture();
  const delegate = f.pair('Delegate', 'delegation');
  const body = {
    name: 'Builder',
    prompt: 'Build.',
    execution: { approvalMode: 'never' },
  };

  expect(await f.post(delegate.credential, '/api/agents', body)).toEqual({
    status: 403,
    body: refusedFor(delegate),
  });
  expect(
    await f.post(delegate.credential, '/api/agents/builder', body, 'PUT'),
  ).toEqual({ status: 403, body: refusedFor(delegate) });
  expect(f.agentService.createAgent).not.toHaveBeenCalled();
  expect(f.agentService.updateAgent).not.toHaveBeenCalled();

  expect(
    (await f.post(f.operator.credential, '/api/agents', body)).status,
  ).toBeLessThan(300);
  expect(f.agentService.createAgent).toHaveBeenCalledTimes(1);
});

test('a delegation device may set a stricter default, and may edit an Agent whose full-access default already stands', async () => {
  const f = await fixture();
  const delegate = f.pair('Delegate', 'delegation');

  expect(
    (
      await f.post(delegate.credential, '/api/agents', {
        name: 'Careful',
        prompt: 'Care.',
        execution: { approvalMode: 'ask' },
      })
    ).status,
  ).toBeLessThan(300);

  // The operator already set it; resending the whole execution block with
  // another edit does not raise anything.
  f.setPreviousDefault('never');
  expect(
    (
      await f.post(
        delegate.credential,
        '/api/agents/builder',
        { description: 'Now documented', execution: { approvalMode: 'never' } },
        'PUT',
      )
    ).status,
  ).toBeLessThan(300);
});

test('a device the operator granted may set an Agent default to full access', async () => {
  const f = await fixture();
  const delegate = f.pair('Delegate', 'delegation');
  f.grant(delegate.device.id, true, 'delegation');
  expect(
    (
      await f.post(delegate.credential, '/api/agents', {
        name: 'Builder',
        prompt: 'Build.',
        execution: { approvalMode: 'never' },
      })
    ).status,
  ).toBeLessThan(300);
});

test("an agent's station-control call, marked or not, cannot record full access or save it as an Agent default", async () => {
  const f = await fixture();
  const command = () => ({
    type: 'setApprovalMode',
    threadId: THREAD,
    approvalMode: 'never',
    basedOnSequence: f.latestSequence(),
  });

  expect(
    await f.internal(true, '/api/orchestration/commands', command()),
  ).toEqual({ status: 403, body: refusedFor('agent') });
  expect(
    await f.internal(
      true,
      '/api/agents/builder',
      { execution: { approvalMode: 'never' } },
      'PUT',
    ),
  ).toEqual({ status: 403, body: refusedFor('agent') });
  expect(f.recorded()).toEqual([]);
  expect(f.agentService.updateAgent).not.toHaveBeenCalled();

  // #2493 review F1: the marker only restricts. Without it the request is
  // still Station's internal principal, which any holder of the per-boot
  // token (an agent's tool among them) can present; the operator's UI
  // reaches Station through the proxy with its own credential instead.
  expect(
    await f.internal(false, '/api/orchestration/commands', command()),
  ).toEqual({ status: 403, body: refusedFor('agent') });
  expect(
    await f.internal(
      false,
      '/api/agents/builder',
      { execution: { approvalMode: 'never' } },
      'PUT',
    ),
  ).toEqual({ status: 403, body: refusedFor('agent') });
  expect(f.recorded()).toEqual([]);
  expect(f.agentService.updateAgent).not.toHaveBeenCalled();
});

/**
 * #2377 slice C1: an Agent with no default of its own falls through to the
 * Station's. Leaving it there when the Station default is `never` raises the
 * Agent to full access as surely as saving `never`.
 */
test('clearing an Agent default over a Station default of never needs the grant; tightening and unrelated edits do not', async () => {
  const f = await fixture({ stationDefault: 'never' });
  const delegate = f.pair('Delegate', 'delegation');
  f.setPreviousDefault('ask');

  // Clearing it (an execution block without a default, or null) is refused.
  for (const execution of [{}, null]) {
    expect(
      await f.post(
        delegate.credential,
        '/api/agents/builder',
        { execution },
        'PUT',
      ),
    ).toEqual({ status: 403, body: refusedFor(delegate) });
  }
  // So is creating an Agent that has no default of its own.
  expect(
    await f.post(delegate.credential, '/api/agents', {
      name: 'Builder',
      prompt: 'Build.',
    }),
  ).toEqual({ status: 403, body: refusedFor(delegate) });
  expect(f.agentService.updateAgent).not.toHaveBeenCalled();
  expect(f.agentService.createAgent).not.toHaveBeenCalled();

  // Keeping Ask, or an edit that does not touch execution, is not a raise.
  expect(
    (
      await f.post(
        delegate.credential,
        '/api/agents/builder',
        { execution: { approvalMode: 'ask' } },
        'PUT',
      )
    ).status,
  ).toBeLessThan(300);
  expect(
    (
      await f.post(
        delegate.credential,
        '/api/agents/builder',
        { description: 'Now documented' },
        'PUT',
      )
    ).status,
  ).toBeLessThan(300);

  // An Agent already at the Station's never stays editable.
  f.setPreviousDefault(undefined);
  expect(
    (
      await f.post(
        delegate.credential,
        '/api/agents/builder',
        { description: 'Again', execution: {} },
        'PUT',
      )
    ).status,
  ).toBeLessThan(300);

  // The operator, and a granted device, may clear it.
  f.setPreviousDefault('ask');
  expect(
    (
      await f.post(
        f.operator.credential,
        '/api/agents/builder',
        { execution: {} },
        'PUT',
      )
    ).status,
  ).toBeLessThan(300);
  f.grant(delegate.device.id, true, 'delegation');
  expect(
    (
      await f.post(
        delegate.credential,
        '/api/agents/builder',
        { execution: {} },
        'PUT',
      )
    ).status,
  ).toBeLessThan(300);
});

test('with a Station default short of never, clearing an Agent default needs nothing', async () => {
  const f = await fixture({ stationDefault: 'ask' });
  const delegate = f.pair('Delegate', 'delegation');
  f.setPreviousDefault('auto');
  expect(
    (
      await f.post(
        delegate.credential,
        '/api/agents/builder',
        { execution: {} },
        'PUT',
      )
    ).status,
  ).toBeLessThan(300);
  expect(
    (
      await f.post(delegate.credential, '/api/agents', {
        name: 'Builder',
        prompt: 'Build.',
      })
    ).status,
  ).toBeLessThan(300);
});

/**
 * #2377 slice C1 delta review (G1, G2): an Agent write that falls through to
 * the Station default fails closed when either side cannot be read.
 */
test('an Agent that cannot be read, or does not exist, is no evidence of an earlier never: clearing it is a raise', async () => {
  const f = await fixture({ stationDefault: 'never' });
  const delegate = f.pair('Delegate', 'delegation');
  f.agentService.getAgent.mockRejectedValueOnce(new Error('EACCES'));
  expect(
    await f.post(
      delegate.credential,
      '/api/agents/builder',
      { execution: {} },
      'PUT',
    ),
  ).toEqual({ status: 403, body: refusedFor(delegate) });
  // A PUT on a slug with no Agent is a create, held to the create rule.
  f.agentService.getAgent.mockRejectedValueOnce(
    new AgentConfigNotFoundError('ghost', '/nowhere/agent.json'),
  );
  expect(
    await f.post(
      delegate.credential,
      '/api/agents/ghost',
      { execution: {} },
      'PUT',
    ),
  ).toEqual({ status: 403, body: refusedFor(delegate) });
  expect(f.agentService.updateAgent).not.toHaveBeenCalled();
});

test('a Station default that cannot be read counts as never', async () => {
  const f = await fixture({ stationDefaultFails: true });
  const delegate = f.pair('Delegate', 'delegation');
  f.setPreviousDefault('ask');
  expect(
    await f.post(
      delegate.credential,
      '/api/agents/builder',
      { execution: {} },
      'PUT',
    ),
  ).toEqual({ status: 403, body: refusedFor(delegate) });
  // A concrete default of the Agent's own needs no Station read to decide.
  expect(
    (
      await f.post(
        delegate.credential,
        '/api/agents/builder',
        { execution: { approvalMode: 'ask' } },
        'PUT',
      )
    ).status,
  ).toBeLessThan(300);
});

/**
 * #4518: under a managed ceiling below full access, the Agent default rule is
 * about the Agent's OWN default: writing an explicit `never` is refused even
 * where the inherited Station default is already `never`, and clearing to an
 * inherited `never` is allowed, because an inherited default is lowered to
 * the ceiling where it applies.
 */
test('under a managed ceiling, an explicit Agent never is refused whatever it inherits, and clearing to an inherited never is allowed', async () => {
  const f = await fixture({ stationDefault: 'never' });
  installManagedApprovalCeiling({
    summary: {
      organization: 'Acme',
      supportUrl: null,
      lockedSettings: [],
      limits: { maxApprovalMode: 'auto' },
    },
  });
  try {
    // No default of its own, inheriting a stored Station `never`.
    f.setPreviousDefault(undefined);
    const refused = await f.post(
      f.operator.credential,
      '/api/agents/builder',
      { execution: { approvalMode: 'never' } },
      'PUT',
    );
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('managed-policy-approval-ceiling');
    const created = await f.post(f.operator.credential, '/api/agents', {
      name: 'Builder',
      prompt: 'Build.',
      execution: { approvalMode: 'never' },
    });
    expect(created.status).toBe(403);
    expect(created.body.code).toBe('managed-policy-approval-ceiling');
    expect(f.agentService.updateAgent).not.toHaveBeenCalled();
    expect(f.agentService.createAgent).not.toHaveBeenCalled();

    // Clearing an Agent's own `auto` falls back to the inherited `never`,
    // which the resolver lowers: allowed, for a device without any grant too.
    const delegate = f.pair('Delegate', 'delegation');
    f.setPreviousDefault('auto');
    for (const execution of [{}, null]) {
      expect(
        (
          await f.post(
            delegate.credential,
            '/api/agents/builder',
            { execution },
            'PUT',
          )
        ).status,
      ).toBeLessThan(300);
    }
    // So is creating an Agent with no default of its own.
    expect(
      (
        await f.post(delegate.credential, '/api/agents', {
          name: 'Builder',
          prompt: 'Build.',
        })
      ).status,
    ).toBeLessThan(300);

    // An Agent `never` saved before the policy stays resendable.
    f.setPreviousDefault('never');
    expect(
      (
        await f.post(
          f.operator.credential,
          '/api/agents/builder',
          { description: 'Edited', execution: { approvalMode: 'never' } },
          'PUT',
        )
      ).status,
    ).toBeLessThan(300);
  } finally {
    installManagedApprovalCeiling(null);
  }
});
