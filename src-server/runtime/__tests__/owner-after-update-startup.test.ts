import { appRequest } from '../../__test-utils__/pinned-host-request.js';
import {
  markPinnedHostRequest,
  runInPinnedHostScope,
} from '../../security/pinned-host-scope.js';
import { DevicePairingService } from '../../services/ssh/device-pairing-service.js';
/**
 * The real `StationRuntime` starting on a home an earlier version left behind:
 * what is the owner's stays theirs, and what isn't known is asked. The routes,
 * the scheduler, device pairing, Project sharing and access tokens are real;
 * host probes, engines and the file watcher are replaced. Only the desktop
 * approval and running reply tests open real listeners.
 */

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { APPLICATION_SESSION_HEADER } from '@kontourai/station-contracts/application-session';
import {
  type DevicePairingCodeRequestResponse,
  type PairedDevice,
  PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
} from '@kontourai/station-contracts/environment-security';
import { LiveSurfaceRecordDecoder } from '@kontourai/station-contracts/live-surface';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import * as fileWrites from '@kontourai/station-shared/fs-windows-compat';
import {
  enrollWithPinnedHost,
  resolvePinnedHost,
} from '@kontourai/station-shared/pinned-host-client';
import { Hono } from 'hono';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest';
import { WebSocket } from 'ws';
import { runEnvironmentCommand } from '../../../packages/cli/src/commands/environment.js';
import { pairingReplies } from '../../../packages/connect/src/__tests__/fixtures/pairing-replies.js';
import { FULL_DEVICE_ACCESS_SCOPE } from '../../../packages/connect/src/core/deviceActivity.js';
import {
  answerDeviceOwner,
  answerSignIn,
  asksWhoseBeforeDeleting,
  checkStationLogin,
  deleteDeviceRecord,
} from '../../../packages/connect/src/core/deviceOwnerRequests.js';
import {
  exchangeDevicePairing,
  requestCurrentStationAccess,
  requestDevicePairing,
} from '../../../packages/connect/src/core/pairingRequests.js';
import {
  getAccountSession,
  runAccountOperation,
} from '../../../packages/sdk/src/client/account-authentication.js';
import {
  authenticatedFetch,
  setClientCredentialResolver,
} from '../../../packages/sdk/src/client/http.js';
import { confirmDevicePairingRequest } from '../../../packages/sdk/src/query-domains/devicePairingRequests.js';
import {
  answerLoginOwner,
  keepStationPersonToken,
} from '../../../packages/sdk/src/query-domains/stationPeople.js';
import {
  ownerOnly,
  signedInOwnerDevice,
} from '../../../tests/helpers/account-replies.js';
import {
  loginApproved,
  loginDenied,
  loginReview,
} from '../../../tests/helpers/login-replies.js';
import { approvalCard } from '../../../tests/helpers/pairing-replies.js';
import { insufficientScope } from '../../../tests/helpers/people-replies.js';
import {
  hiddenProjectReply,
  phoneObservation,
  waitingDeviceReply,
} from '../../../tests/helpers/waiting-device.js';
import { SoftwareAuthenticator } from '../../__test-utils__/software-authenticator.js';
import { SyntheticLiveSurfaceProducer } from '../../__test-utils__/synthetic-live-surface-producer.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../domain/file-storage-adapter.js';
import { ensureStationHomeSchema } from '../../domain/home-schema-gate.js';
import { getOrchestrationDatabasePath } from '../../domain/migrations/003-orchestration-events.js';
import type { MonitoringEmitter } from '../../monitoring/emitter.js';
import { isTerminalOperator } from '../../security/coding-authority.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../security/runtime-request-security.js';
import { PersonalTokenStore } from '../../services/access/personal-token-store.js';
import type { ProviderService } from '../../services/connections/provider-service.js';
import { deploymentAccountPrincipal } from '../../services/identity/deployment-authentication-service.js';
import {
  type LoadedLocalAccounts,
  loadLocalAccounts,
} from '../../services/identity/local-account-runtime.js';
import type { OperatorPasskeyEnrollmentService } from '../../services/identity/operator-passkey-enrollment.js';
import {
  OPERATOR_SESSION_COOKIE,
  type OperatorSessionService,
} from '../../services/identity/operator-sessions.js';
import type { LiveSurfaceRegistry } from '../../services/live-surface/registry.js';
import { engineRunRefusal } from '../../services/orchestration/coding-engine-for-others.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import { SOMEBODY_ELSES_PART_COPY } from '../../services/orchestration/somebody-elses-part.js';
import type { MCPService } from '../../services/plugins/mcp-service.js';
import { ProjectLibraryUploads } from '../../services/projects/project-library-uploads.js';
import { createProjectMembershipRuntime } from '../../services/projects/project-membership-runtime.js';
import type { ProjectService } from '../../services/projects/project-service.js';
import { createSchedulerLedger } from '../../services/scheduling/scheduler-ledger.js';
import type { SchedulerService } from '../../services/scheduling/scheduler-service.js';
import { DeviceProvenanceStore } from '../../services/ssh/device-provenance.js';
import { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import { terminalGatewayFor } from '../../services/terminal/terminal-gateway.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_INGRESS_IDENTITY_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../utils/internal-api-token.js';
import {
  DIRECT_LISTENER_LINK,
  installListenerLink,
  listenDirect,
} from '../bootstrap/supervisor-link.js';
import * as principalChecks from '../routes/request-principal-current.js';
import { createRequestPrincipalChecks } from '../routes/request-principal-current.js';
import type { IAgent, IAgentFramework, ITool } from '../types.js';

type ACPStartup = Parameters<
  typeof import('../bootstrap/runtime-background-tasks.js').startRuntimeACPConnections
>[0];

const seen = vi.hoisted(() => ({
  observeStartup: undefined as ((boot: ACPStartup) => ACPStartup) | undefined,
  app: undefined as Hono | undefined,
  serve: undefined as
    | typeof import('../bootstrap/station-http-server.js').stationHttpServer
    | undefined,
  atListen: undefined as ((app: Hono) => Promise<void>) | undefined,
  /** This computer's own Tailscale login; `undefined`: Tailscale is down. */
  login: undefined as string | undefined,
  loginClockOffset: 0,
  loginReads: 0,
}));

// Advance only the login reader past its retry pause. Tickets, sessions and
// jobs in the same running Station must keep their real deadlines.
vi.mock('../bootstrap/device-owner-migration.js', async (importOriginal) => {
  const migration =
    await importOriginal<
      typeof import('../bootstrap/device-owner-migration.js')
    >();
  const ownLoginReader: typeof migration.ownLoginReader = (
    pairing,
    read,
    now = Date.now,
    timers,
  ) =>
    migration.ownLoginReader(
      pairing,
      read,
      () => now() + seen.loginClockOffset,
      timers,
    );
  return { ...migration, ownLoginReader };
});
vi.mock('../bootstrap/runtime-background-tasks.js', async (original) => {
  const tasks =
    await original<typeof import('../bootstrap/runtime-background-tasks.js')>();
  return {
    ...tasks,
    startRuntimeACPConnections(boot: ACPStartup) {
      tasks.startRuntimeACPConnections(seen.observeStartup?.(boot) ?? boot);
    },
  };
});
vi.mock('chokidar', () => ({
  watch: () => ({
    on() {
      return this;
    },
    close: async () => {},
  }),
}));
vi.mock('../bootstrap/station-http-server.js', () => ({
  stationHttpServer: (
    ...args: Parameters<
      typeof import('../bootstrap/station-http-server.js').stationHttpServer
    >
  ) =>
    seen.serve?.(...args) ?? {
      start: async () => {
        seen.app = new Hono();
        await args[0].configure(seen.app);
        await seen.atListen?.(seen.app);
        return { port: 0 };
      },
      stop: async () => {},
      isRunning: () => true,
    },
}));
vi.mock(
  '../../services/connections/tailscale-serve-exposure.js',
  async (original) => ({
    ...(await original<
      typeof import('../../services/connections/tailscale-serve-exposure.js')
    >()),
    createTailscaleRunner: () => async () => {
      seen.loginReads += 1;
      return seen.login === undefined
        ? { exitCode: 1, stdout: '', stderr: 'Tailscale is stopped.' }
        : {
            exitCode: 0,
            stdout: JSON.stringify({
              Self: { UserID: 1 },
              User: { 1: { LoginName: seen.login } },
            }),
            stderr: '',
          };
    },
  }),
);
vi.mock('../../routes/operations/voice.js', async (original) => ({
  ...(await original<typeof import('../../routes/operations/voice.js')>()),
  attachVoiceWebSocket: () => {},
  pinnedVoiceUpgrade: () => () => undefined,
}));
vi.mock('../../providers/llm/bedrock.js', async (original) => ({
  ...(await original<typeof import('../../providers/llm/bedrock.js')>()),
  checkBedrockCredentials: async () => false,
}));
vi.mock('../bootstrap/runtime-startup.js', async (original) => ({
  ...(await original<typeof import('../bootstrap/runtime-startup.js')>()),
  checkOllamaAvailability: async () => false,
}));
vi.mock('../bootstrap/store-integrity-verification.js', () => ({
  startStoreIntegrityVerification: () => () => {},
}));
vi.mock('../bootstrap/engine-prerequisite-priming.js', () => ({
  primeEnginePrerequisites: async () => {},
}));
vi.mock('../bootstrap/native-engine-adoption.js', async (original) => ({
  ...(await original<
    typeof import('../bootstrap/native-engine-adoption.js')
  >()),
  adoptDetectedNativeEngines: async () => ({ outcomes: {} }),
}));

const { StationRuntime } = await import('../bootstrap/station-runtime.js');

const makeTempDir = trackTempDirs();
let runtime: InstanceType<typeof StationRuntime> | undefined;
beforeEach(() => {
  // Station also opens auxiliary listeners derived from its configured API port.
  installListenerLink({
    ...DIRECT_LISTENER_LINK,
    listen: (_name, server) =>
      listenDirect(server, { port: 0, host: '127.0.0.1' }),
  });
  seen.app = undefined;
  seen.serve = undefined;
  seen.atListen = undefined;
  seen.login = undefined;
  seen.loginClockOffset = 0;
  vi.stubEnv('STATION_PROJECT_SHARING', undefined);
});
afterEach(async () => {
  await runtime?.shutdown();
  installListenerLink(null);
  runtime = undefined;
  vi.unstubAllEnvs();
});

const runtimeServices = () =>
  runtime as unknown as {
    orchestrationService: OrchestrationService;
    schedulerService: { builtin: { adoptOwnersJobs(): void } };
    activeAgents: Map<string, IAgent>;
    agentTools: Map<string, ITool[]>;
    mcpService: MCPService;
    monitoringEmitter: MonitoringEmitter;
    framework: IAgentFramework;
    providerService: ProviderService;
    localAccounts: LoadedLocalAccounts;
    projectService: ProjectService;
    environmentSecurityService: EnvironmentSecurityService;
    operatorPasskeys: OperatorPasskeyEnrollmentService;
    operatorSessions: OperatorSessionService;
  };
const security = () => runtimeServices().environmentSecurityService;

/** From a phone whose record was deleted before Station remembered whose it was. */
const OLD_PHONE = 'human:device:00000000-0000-4000-8000-000000000000';
const BOB = 'human:tailscale-serve:bob@example.test';
const OPERATOR = 'human:local:operator';

/** A home with one automation of that phone; `more` adds what else is in it. */
async function homeWith(
  more: (home: string) => unknown = () => {},
): Promise<string> {
  const home = makeTempDir('station-after-update-');
  await ensureStationHomeSchema(home);
  // Readable by others, as an earlier start may have made it.
  mkdirSync(join(home, 'config'), { recursive: true, mode: 0o755 });
  writeFileSync(
    join(home, 'config', 'app.json'),
    JSON.stringify({
      defaultModel: 'fixture:latest',
      builtinAgentEngineConnectionId: null,
    }),
  );
  const ledger = createSchedulerLedger({ directory: join(home, 'scheduler') });
  ledger.create({
    name: 'from-an-old-phone',
    // Far off, so that nothing runs here: whose it is shows in the list.
    schedule: { kind: 'cron', expr: '0 0 1 1 *', timezone: 'UTC' },
    prompt: 'Report.',
    enabled: true,
    createdAt: '2026-10-01T00:00:00.000Z',
    createdBy: { userId: OLD_PHONE },
  });
  ledger.close();
  mkdirSync(join(home, 'security'), { recursive: true, mode: 0o700 });
  // An earlier start, with a laptop of the owner's. The version before kept no
  // file about whose a device is.
  const security = new EnvironmentSecurityService({ homeDir: home });
  await security.initialize();
  security.devicePairing.mintDeviceSession({
    endpoint: 'https://station.example.test',
    deviceName: 'Laptop',
  });
  for (const name of ['device-owner-review.json', 'device-provenance.json'])
    rmSync(join(home, 'security', name), { force: true });
  await more(home);
  return home;
}

interface EarlierDevice {
  /** The Tailscale login it asked under; without one it used a code. */
  login?: string;
  kind?: 'delegation';
  /** Approved without "Recognize this device as <login>". */
  untied?: true;
  /** Paired to read only, so without the owner's standing. */
  limited?: true;
  clientInstanceId?: string;
}

/** A device that was paired before the update, and is still in use. */
async function paired(
  home: string,
  { login, kind, untied, limited, clientInstanceId }: EarlierDevice,
  remove = false,
) {
  const security = new EnvironmentSecurityService({ homeDir: home });
  const { environmentId } = await security.initialize();
  // Recreate the earlier registry without running today's login review.
  const pairing = new DevicePairingService({ homeDir: home, environmentId });
  const offer = pairing.createOffer({
    endpoint: 'https://station.example.test',
    ...(kind ? { kind } : {}),
    ...(limited ? { scope: 'orchestration:read' } : {}),
  });
  const asks = {
    requesterPosition: 'off-box' as const,
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: 'Earlier device',
    ...(clientInstanceId ? { clientInstanceId } : {}),
  };
  const request = pairing.requestPairing(
    login
      ? {
          ...asks,
          source: 'tailnet',
          requester: { provider: 'tailscale-serve', login },
        }
      : asks,
  );
  pairing.confirmRequest(
    request.requestId,
    { kind: 'presented-credential' },
    login && !untied
      ? { principalId: 'human:local:operator', kind: 'verified-ingress' }
      : undefined,
    { matchNumber: request.matchNumber, mayDeny: true },
  );
  const { device, credential } = pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: request.requestId,
    ...(clientInstanceId ? { clientInstanceId } : {}),
  });
  if (remove) pairing.revokeDevice(device.id, 'operator-credential');
  for (const name of ['device-owner-review.json', 'device-provenance.json'])
    rmSync(join(home, 'security', name), { force: true });
  return { id: device.id, credential };
}

/** One that was removed again before the update. */
const removed = async (home: string, device: EarlierDevice) =>
  (await paired(home, device, true)).id;

/** One more automation, made by `userId`. */
function madeBy(home: string, name: string, userId?: string) {
  const ledger = createSchedulerLedger({ directory: join(home, 'scheduler') });
  ledger.create({
    name,
    schedule: { kind: 'cron', expr: '0 0 1 1 *', timezone: 'UTC' },
    prompt: 'Report.',
    enabled: true,
    createdAt: '2026-10-01T00:00:00.000Z',
    ...(userId ? { createdBy: { userId } } : {}),
  });
  ledger.close();
}

/** A chat that `userId` started. */
function chatOf(home: string, userId: string, prompt?: string) {
  const path = getOrchestrationDatabasePath(home);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const store = new EventStore(path);
  const threadId = prompt ? 'claude:workshop' : `chat-of-${userId}`;
  const createdAt = prompt
    ? new Date().toISOString()
    : '2026-10-01T00:00:00.000Z';
  const base = { provider: 'claude' as const, threadId, createdAt };
  if (prompt)
    store.upsertSession({ ...base, status: 'ready', updatedAt: createdAt });
  store.appendEvent({
    ...base,
    eventId: randomUUID(),
    method: 'session.started',
    sessionId: threadId,
    metadata: { userId, ...(prompt ? { agentSlug: 'claude' } : {}) },
  });
  if (prompt) {
    store.appendEvent({
      ...base,
      eventId: randomUUID(),
      method: 'turn.started',
      turnId: 'owner-turn',
      prompt,
    });
    store.appendEvent({
      ...base,
      eventId: randomUUID(),
      method: 'turn.completed',
      turnId: 'owner-turn',
      outputText: 'Done.',
    });
    expect(store.readSessionByThread(threadId)?.threadId).toBe(threadId);
    expect(store.findSessionOwnerUserId(threadId)).toBe(userId);
  }
  store.close();
}

// Avoid keeping per-boot services and callbacks in the mock registry.
function replaceMethod<T extends object, K extends keyof T>(
  target: T,
  key: K,
  method: T[K],
) {
  const original = Object.getOwnPropertyDescriptor(target, key);
  target[key] = method;
  return () => {
    if (original) Object.defineProperty(target, key, original);
    else Reflect.deleteProperty(target, key);
  };
}

function replaceForTest<T extends object, K extends keyof T>(
  target: T,
  key: K,
  method: T[K],
) {
  onTestFinished(replaceMethod(target, key, method));
}

type AgentFixture =
  | 'fixture'
  | { initialized: () => void; beforeReload: () => Promise<void> };

async function initializeBeforeAgentFixture(
  station: InstanceType<typeof StationRuntime>,
  fixture: AgentFixture,
) {
  // Only a connected ACP startup reloads the default Agent. That reload can
  // remove a fixture installed after initialize() on a home without a model.
  const ready = deferred();
  let decisions = 0;
  let reloads = 0;
  let reloadFinished = false;
  const reload = station.reloadDefaultAgent.bind(station);
  const restore =
    fixture === 'fixture'
      ? undefined
      : replaceMethod(station, 'reloadDefaultAgent', async () => {
          await fixture.beforeReload();
          await reload();
          reloadFinished = true;
        });
  seen.observeStartup = (boot) => ({
    ...boot,
    acpBridge: {
      startAll: (...args) => boot.acpBridge.startAll(...args),
      isConnected() {
        decisions++;
        const connected = fixture !== 'fixture' || boot.acpBridge.isConnected();
        if (!connected) ready.resolve();
        return connected;
      },
    },
    onReady() {
      reloads++;
      const completion = Promise.resolve().then(() => {
        if (!boot.onReady) throw new Error('Missing ACP ready callback');
        return boot.onReady();
      });
      ready.resolve(completion);
      return completion;
    },
    logger: {
      info: (...args) => boot.logger.info(...args),
      debug: (...args) => boot.logger.debug(...args),
      warn(message, details) {
        boot.logger.warn(message, details);
        ready.reject(new Error(message));
      },
    },
  });
  try {
    const initialized = station.initialize().then(() => {
      if (fixture !== 'fixture') fixture.initialized();
    });
    await Promise.all([ready.promise, initialized]);
    expect(decisions).toBe(1);
    expect(reloads).toBe(fixture === 'fixture' ? 0 : 1);
    expect(reloadFinished).toBe(fixture !== 'fixture');
  } finally {
    seen.observeStartup = undefined;
    restore?.();
  }
}

async function start(home: string, agent?: AgentFixture) {
  // As the launcher does: the scheduler finds its home there.
  vi.stubEnv('STATION_HOME', home);
  runtime = new StationRuntime({
    projectHomeDir: home,
    port: 31_143,
    host: '127.0.0.1',
  });
  if (agent) await initializeBeforeAgentFixture(runtime, agent);
  else await runtime.initialize();
  const { credential } = await new EnvironmentSecurityService({
    homeDir: home,
  }).initialize();
  const call = async (
    path: string,
    token = credential,
    body?: object,
    headers: Record<string, string> = {},
  ) => {
    const response = await seen.app!.request(
      path,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      },
      { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
    );
    return {
      status: response.status,
      body: (await response.json().catch(() => undefined)) as any,
    };
  };
  const job = async () => {
    const { status, body } = await call('/scheduler/jobs');
    expect(status, JSON.stringify(body)).toBe(200);
    return (body.data as SchedulerJob[]).find(
      ({ name }) => name === 'from-an-old-phone',
    )!;
  };
  /** Each automation: `runs on`, or why it won't. */
  const outcomes = async () => {
    const { body } = await call('/scheduler/jobs');
    return Object.fromEntries(
      (body.data as SchedulerJob[]).map((item) => {
        // On, and with a next run: anything else would stand still unsaid.
        expect(item.enabled, item.name).toBe(true);
        expect(Boolean(item.nextRun), item.name).toBe(!item.wontRun);
        return [item.name, item.wontRun ?? 'runs on'];
      }),
    );
  };
  /** What Needs you says about automations that stand still. */
  const needsYou = async () => {
    const { status, body } = await call('/api/attention');
    expect(status, JSON.stringify(body)).toBe(200);
    return (body.data.items as { kind: string; body: string }[])
      .filter(({ kind }) => kind === 'automations-held')
      .map((item) => item.body);
  };
  /** The logins Needs you asks about: "Is <login> you?" */
  const questions = async () => {
    const attention = await call('/api/attention');
    // Which status and body came, should it ever not be 200.
    expect(attention.status, JSON.stringify(attention.body)).toBe(200);
    return (
      attention.body.data.items as {
        kind: string;
        source: { login: string };
      }[]
    )
      .filter(({ kind }) => kind === 'login-owner')
      .map(({ source }) => source.login);
  };
  const answer = async (login: string, decision: 'mine' | 'keep') =>
    (await call('/api/pairing/logins/owner', credential, { login, decision }))
      .status;
  /** Whether a device acts as the owner: only they read the automations. */
  const actsAsOwner = async (token: string) =>
    (await call('/scheduler/jobs', token)).status === 200;
  /**
   * Whether the owner can write, stop and rename in a chat on record under
   * `userId`, by the rules those ask; or else what a message is told.
   */
  const ownersChat = (userId: string) => {
    const refusal = engineRunRefusal({
      provider: 'claude',
      askerId: OPERATOR,
      readerId: userId,
    });
    const id = `chat-of-${userId}`;
    const authority = sessionReadAuthorityFromRequest(
      OPERATOR,
      undefined,
      undefined,
    );
    const service = (
      runtime as unknown as { orchestrationService: OrchestrationService }
    ).orchestrationService;
    expect(service.canUserReadSession(id, authority), userId).toBe(true);
    return refusal
      ? refusal.reason
      : service.canUserRenameConversation(id, authority, false) &&
          service.canUserMutateSession(id, OPERATOR, undefined, false);
  };
  /** Ask Tailscale again while Station runs, with or without a reply. */
  const tailscaleOn = async (login: string | undefined) => {
    seen.login = login;
    seen.loginClockOffset += 86_400_000;
    await (
      runtime as unknown as { readOwnLogin: () => Promise<void> }
    ).readOwnLogin();
  };
  return {
    call,
    job,
    credential,
    outcomes,
    needsYou,
    questions,
    answer,
    actsAsOwner,
    ownersChat,
    tailscaleOn,
  };
}

/** Exercise the same HTTP listener the phone reads, on an assigned port. */
async function listenOnLoopback() {
  const { stationHttpServer } = await vi.importActual<
    typeof import('../bootstrap/station-http-server.js')
  >('../bootstrap/station-http-server.js');
  let plain: string;
  seen.serve = (config, ...rest) => {
    const server = stationHttpServer(
      {
        ...config,
        port: 0,
        configure(app) {
          seen.app = app;
          return config.configure(app);
        },
      },
      ...rest,
    );
    return {
      ...server,
      start: async () => {
        const bound = await server.start();
        plain = `http://127.0.0.1:${bound.port}`;
        return bound;
      },
    };
  };
  return () => plain;
}

function deferred() {
  let resolve!: (value: void | PromiseLike<void>) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

test('a failed connected ACP reload prevents fixture installation', async () => {
  const initialized = deferred();
  const failure = new Error('ACP reload rejected');
  await expect(
    start(await homeWith(), {
      initialized: initialized.resolve,
      beforeReload: async () => {
        await initialized.promise;
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
}, 60_000);

test('the first chat waits for a live default Agent reload while the catalog stays readable', async () => {
  const { call, credential } = await start(await homeWith(), 'fixture');
  const inside = runtime as unknown as {
    rebuildDefaultAgent(): Promise<void>;
    pendingAgentReload(): Promise<void> | undefined;
  };
  const waiting = deferred();
  const entered = deferred();
  const release = deferred();
  const pending = inside.pendingAgentReload.bind(inside);
  const pendingSpy = vi
    .spyOn(inside, 'pendingAgentReload')
    .mockImplementation(() => {
      const writer = pending();
      if (writer) waiting.resolve();
      return writer;
    });
  const stream = vi.fn(async () => ({
    fullStream: (async function* () {
      yield { type: 'text-delta', id: 'answer', text: 'Started once' } as const;
      yield { type: 'finish', finishReason: 'stop' } as const;
    })(),
  }));
  const rebuildSpy = vi
    .spyOn(inside, 'rebuildDefaultAgent')
    .mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      runtimeServices().activeAgents.set('default', {
        id: 'default',
        name: 'Station',
        model: { modelId: 'fixture:latest' },
        getMemory: () => null,
        generateText: async () => ({ text: 'Title' }),
        streamText: stream,
      });
    });
  const reload = runtime!.reloadDefaultAgent();
  try {
    await Promise.race([
      entered.promise,
      reload.then(() => {
        throw new Error('Expected the default Agent to be rebuilt');
      }),
    ]);
    const result = call('/api/agents/station/chat', credential, {
      input: 'Hello',
    });
    expect(
      await Promise.race([
        waiting.promise.then(() => 'waiting'),
        result.then(({ status }) => status),
      ]),
    ).toBe('waiting');
    const catalog = await call('/api/agents');
    expect(catalog.status).toBe(200);
    expect(catalog.body.catalogState).toBe('reconciling');
    expect(catalog.body.data).toEqual(
      expect.arrayContaining([expect.objectContaining({ slug: 'station' })]),
    );
    expect(stream).not.toHaveBeenCalled();
    release.resolve();
    await reload;
    expect((await result).status).toBe(200);
    expect(stream).toHaveBeenCalledOnce();
  } finally {
    release.resolve();
    await reload;
    pendingSpy.mockRestore();
    rebuildSpy.mockRestore();
  }
}, 60_000);

const replyCases = (['phone', 'limited', 'token'] as const).flatMap((reader) =>
  (
    ['unchanged', 'somebody else’s', 'removed', 'different host login'] as const
  ).map((change) => [reader, change] as const),
);

describe.each([
  ...replyCases,
  ['token', 'revoked'],
  ['limited', 'renamed'],
  ['token', 'renamed'],
  ['limited', 'narrowed'],
  ['token', 'narrowed'],
  ['phone', 'terminal removed'],
  ['phone', 'check throws'],
  ['phone', 'without guard'],
] as const)(
  'running replies on a %s · %s',
  { timeout: 60_000 },
  (client, change) => {
    const keep = [
      'unchanged',
      'renamed',
      'narrowed',
      'terminal removed',
      'without guard',
    ].includes(change);
    const matrix = replyCases.some(
      ([kind, action]) => client === kind && action === change,
    );
    async function open(agent?: AgentFixture) {
      const home = await homeWith();
      const login = 'phone@example.test';
      const phone = await paired(home, { login, untied: true });
      const origin = await listenOnLoopback();
      const bypass =
        change === 'without guard'
          ? vi
              .spyOn(principalChecks, 'guardOwnerReply')
              .mockImplementation(() => (_c, next) => next())
          : undefined;
      const station = await start(home, agent).finally(() => {
        if (bypass) {
          try {
            expect(bypass).toHaveBeenCalledWith(security(), 'answer');
          } finally {
            bypass.mockRestore();
          }
        }
      });
      const pairing = security().devicePairing;
      const approval = { kind: 'presented-credential' } as const;
      const operate = ['orchestration:read', 'orchestration:operate'] as const;
      if (client === 'limited')
        pairing.setDeviceScope(phone.id, operate, approval);
      expect(pairing.deviceOwner(phone.id)).toEqual({
        kind: 'operator',
        standing: client === 'limited' ? 'narrowed' : 'owner',
      });
      const token =
        client === 'token'
          ? await pairing.mintPersonalToken({
              name: 'Reader',
              ownerPrincipalId: OPERATOR,
              scope: operate.join(' '),
              expiresAt: null,
              madeByDevice: phone.id,
            })
          : undefined;
      const credential = token?.secret ?? phone.credential;
      expect(pairing.verifyCredential(credential)).toBe(true);
      const post = (path: string, body: object) =>
        fetch(origin() + path, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${credential}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(15_000),
        });
      const decide = async () => {
        if (change === 'removed') {
          pairing.revokeDevice(phone.id, 'operator-credential');
          expect(pairing.verifyCredential(credential)).toBe(false);
        }
        if (change === 'somebody else’s' || change === 'different host login') {
          if (change === 'somebody else’s')
            expect(await station.answer(login, 'keep')).toBe(200);
          else await station.tailscaleOn('owner@example.test');
          expect(pairing.deviceOwner(phone.id)?.kind).toBe('unconfirmed');
          if (token) expect(pairing.verifyCredential(credential)).toBe(false);
        }
        if (change === 'revoked') {
          expect(await pairing.revokePersonalToken(token!.token.id)).toBe(true);
          expect(pairing.verifyCredential(credential)).toBe(false);
          expect(pairing.verifyCredential(phone.credential)).toBe(true);
        }
        if (change === 'renamed') {
          if (token) {
            const store = new PersonalTokenStore({
              securityDir: join(home, 'security'),
            });
            await store.edit((row) =>
              row.id === token.token.id ? { ...row, name: 'New name' } : row,
            );
            expect(pairing.listPersonalTokens()[0]?.name).toBe('New name');
          } else
            expect(
              pairing.renameDevice(phone.id, 'New name', approval).name,
            ).toBe('New name');
        }
        if (change === 'narrowed' || change === 'terminal removed') {
          pairing.setDeviceScope(
            phone.id,
            change === 'narrowed' ? ['orchestration:read'] : operate,
            approval,
          );
          const path =
            change === 'narrowed'
              ? '/agents/station/invoke'
              : '/api/terminal/tickets';
          expect(
            (await station.call(path, credential, { input: 'Hello' })).status,
          ).toBe(403);
        }
        if (change === 'check throws') {
          const live = security();
          const identify = live.identifyDevice.bind(live);
          replaceForTest(live, 'identifyDevice', (candidate) => {
            if (candidate === credential)
              throw new Error('Device check unavailable');
            return identify(candidate);
          });
          pairing.setDeviceApprovalAuthority(
            phone.id,
            !pairing.credentialMayApprovePairing(phone.credential),
            approval,
          );
        }
      };
      return { post, decide, phone };
    }

    const streams = matrix ? ['chat', 'integration events'] : ['chat'];
    test.each(streams)('%s', async (kind) => {
      const { post, decide, phone } = await open(
        kind === 'chat' ? 'fixture' : undefined,
      );
      const release = deferred();
      const finished = deferred();
      const { activeAgents, mcpService, monitoringEmitter } = runtimeServices();
      const completions: Parameters<
        typeof monitoringEmitter.emitAgentComplete
      >[] = [];
      let eventReads = 0;
      const pieces = ['before-answer', 'next-piece', 'last-piece'];
      let source: AbortSignal | undefined;
      if (kind === 'chat') {
        const emit =
          monitoringEmitter.emitAgentComplete.bind(monitoringEmitter);
        replaceForTest(monitoringEmitter, 'emitAgentComplete', (...args) => {
          completions.push(args);
          return emit(...args);
        });
        activeAgents.set('default', {
          id: 'default',
          name: 'Station',
          model: { modelId: 'fixture:latest' },
          getMemory: () => null,
          generateText: async () => ({ text: 'Title' }),
          streamText: async (_input, options) => {
            source = options.abortSignal;
            return {
              fullStream: (async function* () {
                for (const text of pieces) {
                  if (text !== pieces[0]) await release.promise;
                  yield { type: 'text-delta', id: 'answer', text };
                }
                yield { type: 'finish', finishReason: 'stop' };
                finished.resolve();
              })(),
            };
          },
        });
      } else {
        replaceForTest(
          mcpService,
          'readMCPEventStream',
          async (_server, _input, publish, signal) => {
            eventReads++;
            source = signal;
            await publish(
              {
                type: 'active',
                cursor: 'start',
                heartbeatMs: 5000,
                truncated: false,
              },
              () => {},
            );
            for (const text of pieces) {
              if (text !== pieces[0]) await release.promise;
              await publish(
                {
                  type: 'event',
                  eventId: text,
                  cursor: text,
                  timestamp: new Date().toISOString(),
                  data: { text },
                },
                () => {},
              );
            }
            finished.resolve();
          },
        );
      }
      const response =
        kind === 'chat'
          ? await post('/api/agents/station/chat', { input: 'Hello' })
          : await post('/integrations/calendar/events/stream', {
              name: 'work.settled',
              cursor: null,
            });
      if (kind === 'integration events' && client !== 'phone' && !response.ok) {
        expect(response.status, await response.text()).toBe(403);
        expect(eventReads).toBe(0);
        return;
      }
      if (!response.ok)
        throw new Error(`${response.status} ${await response.text()}`);
      const reader = response
        .body!.pipeThrough(new TextDecoderStream())
        .getReader();
      try {
        let before = '';
        while (!before.includes('before-answer') || !before.endsWith('\n\n')) {
          const { value, done } = await reader.read();
          if (done) throw new Error(`Missing first piece: ${before}`);
          before += value;
        }
        expect(source?.aborted).toBe(false);
        if (client === 'phone' && change === 'different host login') {
          // The host learning its login must end even a quiet stream. Keep
          // the next piece held until the phone has seen the end.
          const changed = vi.fn();
          const stop = security().devicePairing.onDeviceAccessChanged(changed);
          try {
            await decide();
            const notified = changed.mock.calls.flat();
            const ended = await Promise.race([
              reader.read().then(({ done }) => done),
              delay(1000, false, { ref: false }),
            ]);
            expect({ ended, notified }).toMatchObject({
              ended: true,
              notified: expect.arrayContaining([phone.id]),
            });
          } finally {
            stop();
          }
        } else await decide();
        // A token may be edited independently of any device announcement.
        if (change === 'revoked') {
          expect
            .soft(
              await Promise.race([
                reader.closed.then(() => true),
                delay(1300, false, { ref: false }),
              ]),
            )
            .toBe(true);
        }
        if (change === 'renamed') await delay(1100);
        release.resolve();
        let after = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          after += value;
        }
        if (kind === 'chat' || change === 'unchanged') {
          await finished.promise;
          expect(source?.aborted).toBe(false);
        }
        if (kind === 'chat') {
          // The phone can finish reading before Station settles the turn.
          await vi.waitFor(() =>
            expect(completions).toContainEqual([
              expect.objectContaining({
                reason: 'stop',
                artifacts: [{ type: 'text', content: pieces.join('') }],
              }),
            ]),
          );
        }
        const received = after
          .split('\n')
          .filter((line) => line.startsWith('data: '));
        expect(received, after).toHaveLength(
          keep ? (kind === 'chat' ? 4 : 3) : 0,
        );
        if (keep && kind === 'chat') {
          expect(received).toEqual([
            ...pieces
              .slice(1)
              .map(
                (text) =>
                  `data: ${JSON.stringify({ type: 'text-delta', id: 'answer', text })}`,
              ),
            'data: {"type":"finish","finishReason":"stop"}',
            'data: [DONE]',
          ]);
        } else if (keep) {
          expect(after).toContain('next-piece');
          expect(after).toContain('last-piece');
        } else if (kind === 'integration events')
          expect(source?.aborted).toBe(true);
      } finally {
        release.resolve();
        await reader.cancel();
      }
    });

    if (!matrix && change !== 'revoked') return;

    // Exercise the connected path through the streaming revoke route.
    async function openWithDelayedReload() {
      const initialized = deferred();
      const entered = deferred();
      const release = deferred();
      const opening = open({
        initialized: initialized.resolve,
        beforeReload: () => {
          entered.resolve();
          return release.promise;
        },
      });
      try {
        await Promise.race([
          Promise.all([initialized.promise, entered.promise]),
          opening.then(() => {
            throw new Error('Fixture opened before ACP reload');
          }),
        ]);
        expect(runtimeServices().activeAgents.has('default')).toBe(false);
        expect(runtimeServices().agentTools.has('default')).toBe(false);
      } finally {
        release.resolve();
      }
      return opening;
    }

    test.each([
      ['/agents/station/invoke', { input: 'Hello' }],
      ['/agents/station/invoke/stream', { prompt: 'Hello' }],
      ['/invoke', { prompt: 'Hello' }],
      ['/agents/station/tools/report', {}],
    ] as const)('outstanding reply from %s', async (path, body) => {
      const { post, decide } =
        change === 'revoked' && path === '/agents/station/invoke/stream'
          ? await openWithDelayedReload()
          : await open('fixture');
      const { activeAgents, agentTools, framework } = runtimeServices();
      const started = deferred();
      const release = deferred();
      let completed = 0;
      const result = async () => {
        started.resolve();
        await release.promise;
        completed++;
        return 'completed-answer';
      };
      const agent: IAgent = {
        id: 'default',
        name: 'Station',
        getMemory: () => null,
        generateText: async () => ({ text: await result() }),
        streamText: async () => {
          throw new Error('Unexpected stream');
        },
      };
      activeAgents.set('default', agent);
      agentTools.set('default', [{ name: 'report', execute: result }]);
      if (path === '/invoke') {
        replaceForTest(
          runtimeServices().providerService,
          'listProviderConnections',
          () => [
            {
              id: 'fixture',
              name: 'Fixture',
              type: 'ollama',
              enabled: true,
              capabilities: ['llm'],
              config: { defaultModel: 'fixture:latest' },
            },
          ],
        );
        replaceForTest(framework, 'createModel', async () => ({}));
        replaceForTest(framework, 'createTempAgent', async () => agent);
      }
      const reply = post(path, body);
      try {
        const early = await Promise.race([started.promise, reply]);
        if (early) throw new Error(`${early.status} ${await early.text()}`);
        await decide();
      } finally {
        release.resolve();
      }
      const response = await reply;
      const text = await response.text();
      expect(completed).toBe(1);
      expect(text.match(/completed-answer/g) ?? [], text).toHaveLength(
        change === 'unchanged' ? 1 : 0,
      );
      expect(response.status).toBe(change === 'unchanged' ? 200 : 403);
    });
  },
);

/** What a device waiting to be confirmed reads at an owner's address. */
const WAITING_DEVICE_REFUSAL =
  'This device isn’t confirmed yet. If it’s the Station owner’s, confirm it on the computer Station runs on, in Manage Station › Devices with access.';

describe('Projects on a paired phone', { timeout: 60_000 }, () => {
  test.each(['0', '1'])('with Project sharing set to %s', async (sharing) => {
    const login = 'phone@example.test';
    const phones: Awaited<ReturnType<typeof paired>>[] = [];
    let bob!: (typeof phones)[number];
    let peer!: typeof bob;
    const home = await homeWith(async (path) => {
      for (const limited of [true, undefined] as const)
        phones.push(await paired(path, { login, untied: true, limited }));
      bob = await paired(path, { login: 'bob@example.test' });
      peer = await paired(path, { kind: 'delegation' });
    });
    seen.login = 'owner@example.test';
    vi.stubEnv('STATION_PROJECT_SHARING', sharing);
    const station = await start(home);
    await runtimeServices().projectService.createProject({
      name: 'Notes',
      slug: 'notes',
    });
    const projects = (phone: typeof bob) =>
      station.call('/api/projects', phone.credential);
    expect(await station.answer('bob@example.test', 'keep')).toBe(200);
    expect
      .soft(await projects(bob))
      .toEqual({ status: 200, body: { success: true, data: [] } });
    expect(await station.call('/config/app', bob.credential)).toEqual(
      ownerOnly,
    );
    expect(await projects(peer)).toMatchObject({
      status: 200,
      body: { data: [{ slug: 'notes' }] },
    });
    expect((await station.call('/api/projects', 'unknown')).status).toBe(401);
    for (const phone of phones) {
      const observation = await station.call(
        '/api/auth/authority',
        phone.credential,
      );
      expect(observation).toEqual({
        status: 200,
        body: phoneObservation(`human:device:${phone.id}`, {
          deviceId: phone.id,
          environmentId: security().devicePairing.environmentId(),
          limited: phone === phones[0],
        }),
      });
      expect
        .soft(
          await projects(phone),
          observation.body.grant.grantedScopes.join(','),
        )
        .toEqual(waitingDeviceReply);
      expect(
        await station.call('/api/projects/notes', phone.credential),
      ).toEqual(hiddenProjectReply);
    }
    for (const path of [
      '/api/boot',
      '/api/system/status',
      '/api/branding',
      '/api/models',
      '/config/app',
      '/api/connections',
      '/api/skills',
    ]) {
      expect
        .soft(await station.call(path, phones[1].credential), path)
        .toEqual(waitingDeviceReply);
    }
    expect(await station.answer(login, 'mine')).toBe(200);
    for (const phone of phones) {
      expect(
        (await station.call('/api/auth/authority', phone.credential)).body
          .principal.id,
      ).toBe(OPERATOR);
      expect(await projects(phone)).toMatchObject({
        status: 200,
        body: { data: [{ slug: 'notes' }] },
      });
    }
  });
});

async function earlierGuest(
  path: string,
  projectId = 'p1',
  memberId = BOB,
  status: 'active' | 'revoked' = 'revoked',
) {
  const { environmentId } = JSON.parse(
    readFileSync(join(path, 'security', 'environment.json'), 'utf8'),
  ) as { environmentId: string };
  createProjectMembershipRuntime(
    path,
    environmentId,
    new FileStorageAdapter(path),
  ).close();
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(
    join(path, 'security', 'project-membership.sqlite'),
  );
  try {
    db.prepare(
      "INSERT INTO shared_projects VALUES (?, 'portable', 'team')",
    ).run(projectId);
    db.prepare('INSERT INTO project_members VALUES (?, ?, ?)').run(
      projectId,
      memberId,
      JSON.stringify({
        principal: { id: memberId, kind: 'human', display: 'Bob' },
        role: 'contributor',
        revision: 2,
        grantedBy: { id: OPERATOR, kind: 'human', display: 'Owner' },
        updatedAt: '2026-10-01T00:00:00.000Z',
        status,
      }),
    );
  } finally {
    db.close();
  }
}

function askAs(login: string, scope = 'orchestration:read') {
  const pairing = security().devicePairing;
  const offer = pairing.createOffer({
    endpoint: 'http://localhost:31143',
    scope,
  });
  const proof = { offerId: offer.offerId, proof: offer.challenge };
  const pending = pairing.requestPairing({
    ...proof,
    deviceName: 'Phone · Safari',
    requesterPosition: 'off-box',
    source: 'tailnet',
    requester: { provider: 'tailscale-serve', login },
  });
  return {
    ...pending,
    path: `/api/pairing/requests/${pending.requestId}/confirm`,
    exchange: () =>
      pairing.exchange({ ...proof, requestId: pending.requestId }),
  };
}

describe('Station started on an earlier version’s home', {
  timeout: 60_000,
}, () => {
  test('the first request of an untied phone cannot read an owner message, including after a silent restart', async () => {
    const home = await homeWith();
    const phone = await paired(home, {
      login: 'ben@example.test',
      untied: true,
    });
    const prompt = 'Keep the workshop schedule private.';
    chatOf(home, OPERATOR, prompt);
    chatOf(home, BOB);
    const path = '/api/orchestration/sessions/claude:workshop/events';
    for (const login of ['owner@example.test', undefined]) {
      seen.login = login;
      let checked = false;
      seen.atListen = async (app) => {
        const response = await app.request(
          path,
          { headers: { Authorization: `Bearer ${phone.credential}` } },
          { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
        );
        expect([200, 403, 404]).toContain(response.status);
        expect(await response.text()).not.toContain(prompt);
        expect(security().devicePairing.ownLogin()).toBe('owner@example.test');
        expect(
          security().devicePairing.credentialHasOwnerStanding(phone.credential),
        ).toBe(false);
        checked = true;
      };
      const station = await start(home);
      expect(checked).toBe(true);
      const denied = async () => {
        const result = await station.call(path, phone.credential);
        expect([200, 403, 404]).toContain(result.status);
        expect(JSON.stringify(result.body)).not.toContain(prompt);
        expect(await station.actsAsOwner(phone.credential)).toBe(false);
        const owner = await station.call(path);
        expect(owner.status).toBe(200);
        expect(JSON.stringify(owner.body)).toContain(prompt);
      };
      await denied();
      expect(security().devicePairing.ownLogin()).toBe('owner@example.test');
      await station.tailscaleOn('owner@example.test');
      await denied();
      await runtime!.shutdown();
      runtime = undefined;
    }
  });

  test('somebody always alone goes on as before', async () => {
    const { job } = await start(await homeWith());
    expect(await job()).toMatchObject({
      ownerSince: { how: 'alone', from: OLD_PHONE },
    });
    expect(await job()).not.toHaveProperty('wontRun');
  });

  // Finding 7: whether sharing is on now makes no difference.
  test.skipIf(process.platform === 'win32')(
    'a home copied back readable for everybody loses the owner nothing',
    async () => {
      const home = await homeWith((path) => {
        for (const name of ['config', 'security'])
          for (const entry of readdirSync(join(path, name)).filter((entry) =>
            lstatSync(join(path, name, entry)).isFile(),
          ))
            chmodSync(join(path, name, entry), 0o644);
        chmodSync(join(path, 'security'), 0o755);
      });
      const { job } = await start(home);
      expect(await job()).toMatchObject({ ownerSince: { how: 'alone' } });
      expect(statSync(join(home, 'security')).mode & 0o777).toBe(0o700);
    },
  );

  test.each([['switched off'], ['still on']])(
    'guests of earlier count with Project sharing %s',
    async (sharing) => {
      const home = await homeWith(earlierGuest);
      if (sharing === 'still on') vi.stubEnv('STATION_PROJECT_SHARING', '1');
      const { job } = await start(home);
      expect((await job()).wontRun).toBeDefined();
      expect(await job()).not.toHaveProperty('ownerSince');
    },
  );

  // Finding 8: nobody can say who stood in a list that is gone.
  test('a lost list of devices is not “always alone”, at this start or the next', async () => {
    const home = await homeWith((path) =>
      rmSync(join(path, 'security', 'paired-devices.json')),
    );
    for (const when of ['this start', 'the next']) {
      const { job } = await start(home);
      expect((await job()).wontRun, when).toBeDefined();
      expect(await job(), when).not.toHaveProperty('ownerSince');
      // A new list takes its place.
      (
        runtime as unknown as {
          environmentSecurityService: EnvironmentSecurityService;
        }
      ).environmentSecurityService.devicePairing.mintDeviceSession({
        endpoint: 'https://station.example.test',
        deviceName: `Laptop at ${when}`,
      });
      await runtime!.shutdown();
      runtime = undefined;
    }
  });

  // What the owner made runs on after the update, whatever made it look like
  // somebody else's; where Station can't tell, it says so and asks.
  describe('made by → after the update', () => {
    const LOGIN = 'casey@example.test';
    const CASEY = `human:tailscale-serve:${LOGIN}`;
    const next = async () => {
      await runtime!.shutdown();
      runtime = undefined;
    };

    test('a phone on this computer’s login, removed since → runs on, also when Tailscale is off later', async () => {
      const home = await homeWith(async (path) => {
        await removed(path, { login: LOGIN });
        madeBy(path, 'under-the-login', CASEY);
      });
      for (const login of [LOGIN, undefined]) {
        seen.login = login;
        const { outcomes, needsYou } = await start(home);
        expect(await outcomes(), login ?? 'Tailscale off').toEqual({
          'from-an-old-phone': 'runs on',
          'under-the-login': 'runs on',
        });
        expect(await needsYou()).toEqual([]);
        await next();
      }
    });

    test('a phone without a login, removed since → runs on', async () => {
      const { outcomes, needsYou } = await start(
        await homeWith(async (path) => {
          const id = await removed(path, {});
          madeBy(path, 'on-that-phone', `human:device:${id}`);
        }),
      );
      expect(await outcomes()).toEqual({
        'from-an-old-phone': 'runs on',
        'on-that-phone': 'runs on',
      });
      expect(await needsYou()).toEqual([]);
    });

    test.each([
      [LOGIN, 'runs on', []],
      // Somebody else signed Tailscale in since: that proves nothing.
      [
        'bob@example.test',
        'no-creator',
        [
          // The login's question is still open after Tailscale names Bob.
          'from-an-old-phone, under-the-login. First answer whose this sign-in is; its automations may come back by themselves. Take over the others you want to keep.',
        ],
      ],
    ])(
      'Tailscale gives no answer at the first start → not known, asked again; then %s → %s',
      async (later, then, says) => {
        const home = await homeWith(async (path) => {
          await removed(path, { login: LOGIN });
          madeBy(path, 'under-the-login', CASEY);
        });
        const first = await start(home);
        expect(await first.outcomes()).toEqual({
          'from-an-old-phone': 'no-creator',
          'under-the-login': 'no-creator',
        });
        expect(await first.needsYou()).toEqual([
          'from-an-old-phone, under-the-login. First answer whose this sign-in is; its automations may come back by themselves. Take over the others you want to keep.',
        ]);
        await next();
        seen.login = later;
        const second = await start(home);
        expect(await second.outcomes()).toEqual({
          'from-an-old-phone': then,
          'under-the-login': then,
        });
        expect(await second.needsYou()).toEqual(says);
      },
    );

    test('this computer’s login has changed since → stands still, says so, and can be taken over', async () => {
      seen.login = 'casey@new.example.test';
      const { call, credential, outcomes, needsYou } = await start(
        await homeWith(async (path) => {
          await removed(path, { login: LOGIN });
          madeBy(path, 'under-the-login', CASEY);
        }),
      );
      expect(await outcomes()).toEqual({
        'from-an-old-phone': 'no-creator',
        // Nobody has said whose that login is.
        'under-the-login': 'no-creator',
      });
      expect(await needsYou()).toEqual([
        'from-an-old-phone, under-the-login. First answer whose this sign-in is; its automations may come back by themselves. Take over the others you want to keep.',
      ]);
      const jobs = (await call('/scheduler/jobs')).body.data as SchedulerJob[];
      for (const { name, unattendedPrincipal } of jobs)
        expect(
          (
            await call(`/scheduler/jobs/${name}/take-over`, credential, {
              jobId: unattendedPrincipal!.jobId,
            })
          ).status,
          name,
        ).toBe(200);
      expect(await outcomes()).toEqual({
        'from-an-old-phone': 'runs on',
        'under-the-login': 'runs on',
      });
      expect(await needsYou()).toEqual([]);
    });

    test('always alone, made under this computer’s login without a device Station still knows → runs on, also when Tailscale is off later', async () => {
      const home = await homeWith((path) => {
        madeBy(path, 'under-the-login', CASEY);
        madeBy(path, 'by-the-operator', 'human:local:operator');
        chatOf(path, CASEY);
      });
      for (const login of [LOGIN, undefined]) {
        seen.login = login;
        const { outcomes, needsYou } = await start(home);
        expect(await outcomes(), login ?? 'Tailscale off').toEqual({
          'from-an-old-phone': 'runs on',
          'under-the-login': 'runs on',
          'by-the-operator': 'runs on',
        });
        expect(await needsYou()).toEqual([]);
        await next();
      }
    });

    // The most likely home: no question at all, and everything goes on.
    test.each([[true], [undefined]] as const)(
      'alone, a phone on this computer’s login (untied: %s) and one paired by code → no question, both work, every chat can be written in',
      async (untied) => {
        const phones: { id: string; credential: string }[] = [];
        const home = await homeWith(async (path) => {
          phones.push(
            await paired(path, { login: LOGIN, ...(untied ? { untied } : {}) }),
            await paired(path, {}),
            await paired(path, { login: LOGIN, untied: true, limited: true }),
          );
          madeBy(path, 'under-the-login', CASEY);
          chatOf(path, CASEY);
          for (const { id } of phones) chatOf(path, `human:device:${id}`);
        });
        // Tailscale is off at the second start, which changes nothing.
        for (const login of [LOGIN, undefined]) {
          seen.login = login;
          const station = await start(home);
          expect(await station.questions()).toEqual([]);
          expect(await station.needsYou()).toEqual([]);
          expect(await station.outcomes()).toEqual({
            'from-an-old-phone': 'runs on',
            'under-the-login': 'runs on',
          });
          for (const { credential } of phones.slice(0, 2))
            expect(await station.actsAsOwner(credential)).toBe(true);
          for (const by of [
            CASEY,
            ...phones.map(({ id }) => `human:device:${id}`),
          ])
            expect(station.ownersChat(by), by).toBe(true);
          await next();
        }
      },
    );

    test.each([
      ['tied', { login: LOGIN }],
      ['untied', { login: LOGIN, untied: true }],
      ['removed', { login: LOGIN }],
    ] as const)(
      'Tailscale is off at the start and on a day later, a %s phone → nothing is called somebody else’s, and everything is back without a restart',
      async (which, device) => {
        let phone = { id: '', credential: '' };
        let byCode = { id: '', credential: '' };
        const station = await start(
          await homeWith(async (path) => {
            phone = await paired(path, device, which === 'removed');
            byCode = await paired(path, { limited: true });
            madeBy(path, 'under-the-login', CASEY);
            chatOf(path, CASEY);
          }),
        );
        // Not known yet: it stands still and says so, and nobody is locked out.
        expect(await station.outcomes()).toEqual({
          'from-an-old-phone': 'no-creator',
          'under-the-login': 'no-creator',
        });
        expect(await station.questions()).toEqual([LOGIN]);
        expect(station.ownersChat(CASEY)).toContain('Answer under Needs you');
        if (which === 'untied')
          expect(await station.actsAsOwner(phone.credential)).toBe(true);
        const code = () =>
          security().devicePairing.deviceOwner(byCode.id)?.kind;
        // A login here that may be somebody else's: the limited phone paired by
        // code waits until Tailscale names this computer's own login.
        expect(code()).toBe('unconfirmed');

        await station.tailscaleOn(LOGIN);
        expect(await station.outcomes()).toEqual({
          'from-an-old-phone': 'runs on',
          'under-the-login': 'runs on',
        });
        expect(await station.questions()).toEqual([]);
        expect(station.ownersChat(CASEY)).toBe(true);
        expect(code()).toBe('operator');
        if (which !== 'removed')
          expect(await station.actsAsOwner(phone.credential)).toBe(true);
      },
    );

    test('a second login of the owner’s on two devices → one question, and after “It’s me” everything is back, also after a restart', async () => {
      const OTHER = 'casey@work.example.test';
      const other = `human:tailscale-serve:${OTHER}`;
      let phones: { id: string; credential: string }[] = [];
      const home = await homeWith(async (path) => {
        phones = [
          await paired(path, { login: OTHER }),
          await paired(path, { login: OTHER, untied: true }),
          // Waits because of that login only: it came without one.
          await paired(path, { limited: true }),
        ];
        await paired(path, { login: LOGIN });
        madeBy(path, 'under-the-other', other);
        chatOf(path, other);
        chatOf(path, CASEY);
      });
      seen.login = LOGIN;
      const first = await start(home);
      expect((await first.questions()).sort()).toEqual([LOGIN, OTHER].sort());
      for (const { credential } of phones)
        expect(await first.actsAsOwner(credential)).toBe(false);
      expect(first.ownersChat(other)).toContain('Answer under Needs you');
      // The answer about the other one also settles this computer's own.
      expect(await first.answer(OTHER, 'mine')).toBe(200);
      const back = async (station: typeof first) => {
        expect(await station.questions()).toEqual([]);
        expect(await station.outcomes()).toEqual({
          'from-an-old-phone': 'runs on',
          'under-the-other': 'runs on',
        });
        for (const { credential } of phones.slice(0, 2))
          expect(await station.actsAsOwner(credential)).toBe(true);
        expect(security().devicePairing.deviceOwner(phones[2]!.id)?.kind).toBe(
          'operator',
        );
        for (const by of [other, CASEY])
          expect(station.ownersChat(by), by).toBe(true);
      };
      await back(first);
      await next();
      await back(await start(home));
    });

    test('a guest’s phone approved without the tick → waits, and “Somebody else’s” keeps it out until the answer changes', async () => {
      let guest = { id: '', credential: '' };
      const home = await homeWith(async (path) => {
        guest = await paired(path, {
          login: 'bob@example.test',
          untied: true,
        });
        madeBy(path, 'on-that-phone', `human:device:${guest.id}`);
        chatOf(path, BOB);
      });
      seen.login = LOGIN;
      const station = await start(home);
      expect(await station.questions()).toEqual(['bob@example.test']);
      expect(await station.actsAsOwner(guest.credential)).toBe(false);
      expect((await station.outcomes())['on-that-phone']).toBe('no-creator');

      expect(await station.answer('bob@example.test', 'keep')).toBe(200);
      expect(await station.questions()).toEqual([]);
      expect(await station.actsAsOwner(guest.credential)).toBe(false);
      expect((await station.outcomes())['on-that-phone']).toBe(
        'another-person',
      );
      // Bob's chat leaves the owner's list: it is his.
      expect(
        security().devicePairing.personalConversationOwnerIds(OPERATOR),
      ).not.toContain(BOB);

      // Pressed the wrong button.
      expect(await station.answer('bob@example.test', 'mine')).toBe(200);
      expect(await station.actsAsOwner(guest.credential)).toBe(true);
      expect((await station.outcomes())['on-that-phone']).toBe('runs on');
      expect(station.ownersChat(BOB)).toBe(true);
    });

    test('the owner’s other laptop confirms both devices on a login through one device answer', async () => {
      let laptop!: Awaited<ReturnType<typeof paired>>;
      let phone!: typeof laptop;
      let tablet!: typeof laptop;
      const home = await homeWith(async (path) => {
        laptop = await paired(path, {});
        phone = await paired(path, { login: 'work@example.test' });
        tablet = await paired(path, {
          login: 'work@example.test',
          untied: true,
        });
      });
      seen.login = LOGIN;
      const station = await start(home);
      const inventory = async () => {
        const { status, body } = await station.call(
          '/api/pairing/devices',
          laptop.credential,
        );
        expect(status).toBe(200);
        return body.devices as PairedDevice[];
      };
      const before = await inventory();
      for (const device of [phone, tablet]) {
        expect(before.find(({ id }) => id === device.id)).toMatchObject({
          ownerConfirmation:
            device === phone ? 'self-binding-review' : 'unconfirmed',
          viewerCanAnswerOwner: true,
        });
        expect(await station.actsAsOwner(device.credential)).toBe(false);
      }
      expect(
        (
          await station.call(
            `/api/pairing/devices/${phone.id}/owner`,
            laptop.credential,
            { decision: 'mine' },
          )
        ).status,
      ).toBe(200);
      const after = await inventory();
      for (const device of [phone, tablet]) {
        const listed = after.find(({ id }) => id === device.id);
        expect(listed).toBeDefined();
        expect(listed).not.toHaveProperty('ownerConfirmation');
        expect(await station.actsAsOwner(device.credential)).toBe(true);
      }
    });

    test('nobody but the owner answers: not the phone it is about, and no agent', async () => {
      let guest = { id: '', credential: '' };
      const home = await homeWith(async (path) => {
        guest = await paired(path, {
          login: 'bob@example.test',
          untied: true,
        });
      });
      seen.login = LOGIN;
      const { call, credential, questions } = await start(home);
      const body = { login: 'bob@example.test', decision: 'mine' };
      expect(
        (await call('/api/pairing/logins/owner', guest.credential, body))
          .status,
      ).toBe(403);
      for (const path of [
        '/api/pairing/logins/owner',
        `/api/pairing/devices/${guest.id}/owner`,
      ])
        expect(
          (
            await call(path, credential, body, {
              [STATION_CONTROL_ORIGIN_HEADER]:
                STATION_CONTROL_ORIGIN_AGENT_TOOL,
            })
          ).status,
          path,
        ).toBe(403);
      expect(await questions()).toEqual(['bob@example.test']);
      expect(
        (
          await call('/api/pairing/logins/owner', credential, {
            ...body,
            login: 'nobody@example.test',
          })
        ).status,
      ).toBe(404);
    });

    // Bob only ever came through Tailscale, under his own login: no device, no
    // Project, no account. What he made is the only trace of him.
    test.each([
      ['an automation', 'on'],
      ['a chat', 'on'],
      ['an automation', 'off'],
      ['a chat', 'off'],
    ])(
      'somebody who left only %s under their own login was here, Tailscale %s → what isn’t surely the owner’s stands still, and the owner is asked',
      async (trace, tailscale) => {
        if (tailscale === 'on') seen.login = LOGIN;
        const { outcomes, needsYou, questions } = await start(
          await homeWith((path) => {
            if (trace === 'a chat') chatOf(path, BOB);
            else madeBy(path, 'from-bob', BOB);
            madeBy(path, 'under-the-login', CASEY);
            madeBy(path, 'by-the-operator', 'human:local:operator');
          }),
        );
        const all = await outcomes();
        expect(all['by-the-operator']).toBe('runs on');
        expect(all['from-an-old-phone']).toBe('no-creator');
        // Under this computer's login too: like a device on it, that is only
        // surely the owner's while nobody else was here.
        expect(all['under-the-login']).toBe('no-creator');
        if (trace === 'an automation')
          expect(all['from-bob']).toBe('no-creator');
        const [asks] = await needsYou();
        expect(asks).toContain('from-an-old-phone');
        // Answer the open sign-ins first; the deleted phone's is taken over.
        // One sign-in or two (Bob's too, where he left an automation).
        expect(asks).toMatch(
          /First answer whose (this sign-in is|these sign-ins are); (its|their) automations may come back by themselves\. Take over the others you want to keep\./,
        );
        // One question for each login, the owner's own among them.
        expect((await questions()).sort()).toEqual(['bob@example.test', LOGIN]);
      },
    );
  });

  test.each([
    ['another person’s removed phone', { login: 'bob@example.test' }],
    ['a second Station', { kind: 'delegation' as const }],
  ])('%s still counts, and the owner is asked', async (_, device) => {
    seen.login = 'casey@example.test';
    const { job } = await start(
      await homeWith((path) => removed(path, device)),
    );
    expect((await job()).wontRun).toBe('no-creator');
    expect(await job()).not.toHaveProperty('ownerSince');
  });
});

describe('older phones after an update', { timeout: 60_000 }, () => {
  const OWN = 'owner@example.test';
  const pairing = () => security().devicePairing;
  const restart = async (home: string) => {
    await runtime!.shutdown();
    runtime = undefined;
    return start(home);
  };

  async function waitingHome() {
    const home = await homeWith();
    const own = await paired(home, { login: OWN });
    const phone = await paired(home, { limited: true });
    const id = `human:device:${phone.id}`;
    chatOf(home, id);
    madeBy(home, 'from-phone', id);
    madeBy(home, 'without-creator');
    const store = new PersonalTokenStore({
      securityDir: join(home, 'security'),
    });
    const token = await store.mint(
      {
        name: 'Backup',
        ownerPrincipalId: OPERATOR,
        scope: 'orchestration:read',
        expiresAt: null,
      },
      20,
    );
    if (!token) throw new Error('Could not create an older token');
    return { home, own, phone, id, secret: token.secret };
  }

  type Station = Awaited<ReturnType<typeof start>>;
  type WaitingHome = Awaited<ReturnType<typeof waitingHome>>;

  async function messageRefused(id: string, when: string, said?: string) {
    const service = runtimeServices().orchestrationService;
    const threadId = `chat-of-${id}`;
    const listed = pairing()
      .listDevices()
      .some((device) => `human:device:${device.id}` === id);
    if (listed) {
      const owner = sessionReadAuthorityFromRequest(
        OPERATOR,
        undefined,
        undefined,
      );
      expect(service.canUserReadSession(threadId, owner), when).toBe(true);
      // Stop and delete both use the end-session permission.
      expect(
        service.canUserEndSession(threadId, OPERATOR, undefined, false),
        when,
      ).toBe(true);
    }
    // This observer is downstream of the engine rule and prevents any actual run.
    const admit = vi.fn(() => ({
      allowed: false as const,
      reason: 'Reached turn admission',
    }));
    const unregister = service.registerTurnAdmission(admit);
    try {
      const sent = service.dispatch(
        { type: 'sendTurn', input: { threadId, input: 'Continue' } },
        { userId: OPERATOR },
      );
      await expect.soft(sent, when).rejects.toMatchObject(
        listed
          ? {
              code: 'owner_answers_first',
              message: expect.stringContaining('Answer under Needs you'),
            }
          : { message: said ?? `Session not found: ${threadId}` },
      );
      expect.soft(admit, when).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  }

  async function automation(station: Station, name: string) {
    const { status, body } = await station.call('/scheduler/jobs');
    expect(status).toBe(200);
    const job = (body.data as SchedulerJob[]).find(
      (item) => item.name === name,
    );
    if (!job) throw new Error(`Missing automation ${name}`);
    expect(job.enabled).toBe(true);
    expect(Boolean(job.nextRun)).toBe(!job.wontRun);
    return job;
  }

  async function waiting(scene: WaitingHome) {
    const station = await start(scene.home);
    expect(pairing().ownLogin()).toBeUndefined();
    expect(pairing().deviceOwner(scene.phone.id)?.kind).toBe('unconfirmed');
    expect(pairing().isOperatorOwnedPrincipalId(scene.id)).toBe(false);
    expect((await automation(station, 'from-phone')).wontRun).toBeDefined();
    expect(pairing().waitingTokenReason(scene.secret)).toBe(
      'maker-not-recorded',
    );
    return station;
  }

  async function checkPhone(
    station: Station,
    scene: WaitingHome,
    when: string,
    released: boolean,
  ) {
    const { id, secret } = scene;
    expect
      .soft(pairing().isOperatorOwnedPrincipalId(id), `${when} ownership`)
      .toBe(released);
    if (released) expect(station.ownersChat(id), when).toBe(true);
    else await messageRefused(id, when);
    const job = await automation(station, 'from-phone');
    expect.soft(!job.wontRun, `${when} scheduled`).toBe(released);
    const token = await station.call('/scheduler/jobs', secret);
    expect.soft(token.status, `${when} token`).toBe(released ? 200 : 401);
    if (!released)
      expect
        .soft(token.body.error?.reason, `${when} token reason`)
        .toBe('access_token_waiting');
  }

  async function refused(station: Station, scene: WaitingHome, when: string) {
    expect(pairing().verifyCredential(scene.phone.credential), when).toBe(
      false,
    );
    await checkPhone(station, scene, when, false);
    // Run the scheduler's actual adoption pass now, without waiting a minute.
    const scheduler = runtimeServices().schedulerService.builtin;
    scheduler.adoptOwnersJobs();
    const job = await automation(station, 'from-phone');
    expect.soft(job.createdBy?.userId, `${when} creator`).toBe(scene.id);
    expect.soft(job.ownerSince, `${when} adoption`).toBeUndefined();
    const unknown = await automation(station, 'without-creator');
    expect.soft(unknown.wontRun, `${when} without creator`).toBe('no-creator');
    expect
      .soft(unknown.ownerSince, `${when} adoption without creator`)
      .toBeUndefined();
  }

  test.each(['before', 'after'])(
    'Not mine survives a restart %s the host login arrives and blocks messages in the running session',
    async (when) => {
      const scene = await waitingHome();
      let station = await waiting(scene);
      expect((await automation(station, 'without-creator')).wontRun).toBe(
        'no-creator',
      );
      const review = join(scene.home, 'security', 'device-owner-review.json');
      const unanswered = readFileSync(review);
      pairing().revokeDevice(scene.phone.id, 'operator-credential');
      if (when === 'before') {
        // Older versions wrote the revocation but left the review untouched.
        await runtime!.shutdown();
        runtime = undefined;
        writeFileSync(review, unanswered);
        station = await start(scene.home);
        expect(pairing().ownLogin()).toBeUndefined();
        expect(pairing().isOperatorOwnedPrincipalId(scene.id)).toBe(false);
      }
      await station.tailscaleOn(OWN);
      expect(pairing().ownLogin()).toBe(OWN);
      await refused(station, scene, 'Tailscale answered');
      if (when === 'after') {
        station = await restart(scene.home);
        await refused(station, scene, 'restarted');
      }
      pairing().removeRevokedDevice(scene.phone.id, 'operator-credential');
      await refused(station, scene, 'deleted');
      await refused(
        await restart(scene.home),
        scene,
        'restarted after deletion',
      );
    },
  );

  test.each(['login answer', 'pairing approval', 'no refusal'])(
    'second login resolved by %s',
    async (action) => {
      const scene = await waitingHome();
      const second = 'work@example.test';
      await paired(scene.home, { login: second });
      seen.login = OWN;
      const first = await start(scene.home);
      expect(pairing().ownLogin()).toBe(OWN);
      expect(pairing().whoseLogin(second)).toBe('open');
      expect(pairing().deviceOwner(scene.phone.id)?.kind).toBe('unconfirmed');
      expect((await automation(first, 'without-creator')).wontRun).toBe(
        'no-creator',
      );
      if (action !== 'no refusal')
        pairing().revokeDevice(scene.phone.id, 'operator-credential');
      if (action === 'pairing approval') {
        const pending = askAs(second);
        if (pending.status !== 'pending')
          throw new Error('Expected a number to confirm');
        expect(
          (
            await first.call(pending.path, undefined, {
              matchNumber: pending.matchNumber,
              bindVerifiedIdentity: false,
            })
          ).status,
        ).toBe(200);
        pending.exchange();
      } else expect(await first.answer(second, 'mine')).toBe(200);
      expect(pairing().whoseLogin(second)).toBe('owners');
      if (action === 'no refusal') {
        await checkPhone(first, scene, 'answered', true);
        expect(
          (await automation(first, 'without-creator')).wontRun,
        ).toBeUndefined();
        return;
      }
      await refused(first, scene, 'answered');
      pairing().removeRevokedDevice(scene.phone.id, 'operator-credential');
      await refused(first, scene, 'deleted');
      await refused(await restart(scene.home), scene, 'restarted');
    },
  );

  test.each(['keep', 'open'] as const)(
    'deleting the only automation on a login leaves the answer %s',
    async (answer) => {
      const scene = await waitingHome();
      const login = 'bob@example.test';
      madeBy(scene.home, 'only-trace', BOB);
      const first = await waiting(scene);
      await first.tailscaleOn(OWN);
      expect(await first.questions()).toContain(login);
      if (answer === 'keep')
        expect(await first.answer(login, 'keep')).toBe(200);
      const deleted = await seen.app!.request(
        '/scheduler/jobs/only-trace',
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${first.credential}` },
        },
        { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
      );
      expect(deleted.status, await deleted.text()).toBe(200);
      expect(await first.outcomes()).not.toHaveProperty('only-trace');
      const again = await restart(scene.home);
      const held = async () => {
        expect
          .soft(pairing().deviceOwner(scene.phone.id)?.kind)
          .toBe('unconfirmed');
        expect
          .soft(await again.call('/api/projects', scene.phone.credential))
          .toEqual(waitingDeviceReply);
        expect
          .soft((await automation(again, 'from-phone')).wontRun)
          .toBeDefined();
        expect.soft((await again.job()).wontRun).toBe('no-creator');
        expect
          .soft(pairing().waitingTokenReason(scene.secret))
          .toBe('maker-not-recorded');
        const tokens = new PersonalTokenStore({
          securityDir: join(scene.home, 'security'),
        }).list();
        expect(tokens).toHaveLength(1);
        expect.soft(tokens[0]?.settled).toBeUndefined();
      };
      await held();
      const inventory = await again.call('/api/pairing/devices');
      expect(inventory.status).toBe(200);
      expect
        .soft(inventory.body.loginAnswers)
        .toContainEqual(expect.objectContaining({ login, decision: answer }));
      if (answer === 'open') {
        expect.soft(await again.questions()).toContain(login);
        expect.soft(await again.answer(login, 'keep')).toBe(200);
        await held();
      }
      expect(await again.answer(login, 'mine')).toBe(200);
      await checkPhone(again, scene, 'corrected', true);
      expect((await again.job()).wontRun).toBeUndefined();
    },
  );

  const groupGuest = 'human:account:guest';

  async function stillWaiting(
    scene: WaitingHome,
    station: Station,
    when: string,
  ) {
    expect
      .soft(pairing().deviceOwner(scene.phone.id)?.kind, when)
      .toBe('unconfirmed');
    expect
      .soft(await station.call('/api/projects', scene.phone.credential), when)
      .toEqual(waitingDeviceReply);
    expect
      .soft(pairing().waitingTokenReason(scene.secret), when)
      .toBe('maker-not-recorded');
    expect.soft((await station.job()).wontRun, when).toBe('no-creator');
  }

  test.each(['earlier', 'during this run'])(
    'resetting a group assignment made %s keeps earlier work on hold',
    async (when) => {
      const scene = await waitingHome();
      if (when === 'earlier') {
        const earlier = new EnvironmentSecurityService({ homeDir: scene.home });
        await earlier.initialize();
        await earlier.assignGroup(groupGuest, 'admin');
      }
      const station = await waiting(scene);
      if (when !== 'earlier') await security().assignGroup(groupGuest, 'admin');
      expect(security().groupOf(groupGuest)).toBe('admin');
      await station.tailscaleOn(OWN);
      expect(pairing().deviceOwner(scene.phone.id)?.kind).toBe('unconfirmed');
      await security().assignGroup(groupGuest, 'member');
      expect(security().groupOf(groupGuest)).toBe('member');
      await stillWaiting(scene, station, 'reset to Member');
      await stillWaiting(scene, await restart(scene.home), 'restarted');
    },
  );

  async function deleteSharedProject(
    scene: WaitingHome,
    station: Station,
    projectId: string,
  ) {
    const deleted = await seen.app!.request(
      '/api/projects/team',
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${station.credential}` },
      },
      { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
    );
    expect(await deleted.json()).toMatchObject({
      success: true,
      data: { cleaned: true },
    });
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(
      join(scene.home, 'security', 'project-membership.sqlite'),
      { readOnly: true },
    );
    try {
      expect(
        db
          .prepare('SELECT 1 FROM project_members WHERE project_id=?')
          .get(projectId),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  }

  test.each(['mine', 'keep'] as const)(
    'the last member login of a deleted Project can still be answered %s',
    async (answer) => {
      vi.stubEnv('STATION_PROJECT_SHARING', '1');
      const scene = await waitingHome();
      const station = await waiting(scene);
      const project = await runtimeServices().projectService.createProject({
        name: 'Team',
        slug: 'team',
      });
      // Between settlement and removal, no other trace names this login.
      await earlierGuest(scene.home, project.id, BOB, 'active');
      const login = 'bob@example.test';
      await deleteSharedProject(scene, station, project.id);
      const again = await restart(scene.home);
      await again.tailscaleOn(OWN);
      await stillWaiting(scene, again, 'after deleting the Project');
      expect.soft(await again.questions()).toContain(login);
      expect(await again.answer(login, answer)).toBe(200);
      if (answer === 'mine') {
        expect(pairing().onlyOwnersSoFar()).toBe(true);
        await checkPhone(again, scene, 'answered', true);
        expect((await again.job()).wontRun).toBeUndefined();
      } else {
        expect(pairing().onlyOwnersSoFar()).toBe(false);
        await stillWaiting(scene, again, 'answered');
      }
    },
  );

  test.each(['accepted', 'unused'] as const)(
    'deleting a Project with an %s invitation keeps older work on hold',
    async (state) => {
      vi.stubEnv('STATION_PROJECT_SHARING', '1');
      const scene = await waitingHome();
      const station = await waiting(scene);
      const project = await runtimeServices().projectService.createProject({
        name: 'Team',
        slug: 'team',
      });
      const { DatabaseSync } = await import('node:sqlite');
      const { ProjectMembershipStore } = await import(
        '../../services/projects/project-membership-store.js'
      );
      const db = new DatabaseSync(
        join(scene.home, 'security', 'project-membership.sqlite'),
      );
      const email = 'invitee@example.test';
      const login = 'bob@example.test';
      try {
        const stationId = pairing().environmentId();
        const members = new ProjectMembershipStore(db, stationId);
        const scope = {
          stationId,
          localProjectId: project.id,
          localProjectSlug: 'team',
          portableProjectId: 'prj_shared',
        };
        const owner = {
          id: OPERATOR,
          kind: 'human' as const,
          display: 'Owner',
        };
        members.enable(scope, owner);
        const offer = members.invite(scope, owner, {
          email,
          role: 'contributor',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
        });
        if (state === 'accepted')
          members.accept(
            offer.token,
            { id: BOB, kind: 'human', display: 'Bob' },
            [email],
          );
        expect(
          members.administration(scope, owner).invitations[0]?.status,
        ).toBe(state === 'accepted' ? 'accepted' : 'pending');
      } finally {
        db.close();
      }
      await deleteSharedProject(scene, station, project.id);
      const again = await restart(scene.home);
      await again.tailscaleOn(OWN);
      expect(pairing().loginsHere()).not.toContain(email);
      if (state === 'accepted') {
        expect.soft(await again.questions()).toContain(login);
        expect.soft(await again.answer(login, 'mine')).toBe(200);
      }
      expect.soft(pairing().onlyOwnersSoFar()).toBe(false);
      await stillWaiting(scene, again, state);
    },
  );

  test.each(['on', 'off', 'same run'])(
    'deleting a shared Project with sharing %s keeps earlier work on hold',
    async (sharing) => {
      vi.stubEnv('STATION_PROJECT_SHARING', '1');
      const scene = await waitingHome();
      let station = await waiting(scene);
      const project = await runtimeServices().projectService.createProject({
        name: 'Team',
        slug: 'team',
      });
      await earlierGuest(scene.home, project.id, groupGuest);
      if (sharing !== 'same run') {
        if (sharing === 'off') vi.stubEnv('STATION_PROJECT_SHARING', undefined);
        station = await restart(scene.home);
      }
      await station.tailscaleOn(OWN);
      expect(pairing().deviceOwner(scene.phone.id)?.kind).toBe('unconfirmed');
      await deleteSharedProject(scene, station, project.id);
      await stillWaiting(scene, station, 'Project deleted');
      await stillWaiting(scene, await restart(scene.home), 'restarted');
    },
  );

  test.each(['device', 'second login'])(
    'a group entry for the owner’s own %s does not hold earlier work',
    async (who) => {
      const scene = await waitingHome();
      const laptop = await paired(scene.home, {});
      const station = await waiting(scene);
      const login = 'work@example.test';
      const id =
        who === 'device'
          ? `human:device:${laptop.id}`
          : `human:tailscale-serve:${login}`;
      if (who === 'device')
        expect(pairing().isOperatorOwnedPrincipalId(id)).toBe(true);
      await security().assignGroup(id, 'admin');
      await security().assignGroup(id, 'member');
      await station.tailscaleOn(OWN);
      if (who === 'second login') {
        expect.soft(await station.questions()).toContain(login);
        expect(await station.answer(login, 'mine')).toBe(200);
      }
      expect(pairing().onlyOwnersSoFar()).toBe(true);
      await checkPhone(station, scene, 'owner', true);
      await checkPhone(await restart(scene.home), scene, 'restarted', true);
    },
  );

  test('a Station connected and deleted during this run leaves earlier work on hold', async () => {
    const scene = await waitingHome();
    const station = await waiting(scene);
    const offer = pairing().createOffer({
      endpoint: 'https://station.example.test',
      kind: 'delegation',
    });
    const proof = { offerId: offer.offerId, proof: offer.challenge };
    const pending = pairing().requestPairing({
      ...proof,
      deviceName: 'Second Station',
      requesterPosition: 'off-box',
    });
    pairing().confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    const { device } = pairing().exchange({
      ...proof,
      requestId: pending.requestId,
    });
    expect(device.kind).toBe('delegation');
    pairing().revokeDevice(device.id, 'operator-credential');
    pairing().removeRevokedDevice(device.id, 'operator-credential');
    await station.tailscaleOn(OWN);
    await stillWaiting(scene, station, 'deleted');
    await stillWaiting(scene, await restart(scene.home), 'restarted');
  });

  test('deleting a connected Station leaves the waiting phone and earlier work on hold', async () => {
    const scene = await waitingHome();
    const peer = await paired(scene.home, { kind: 'delegation' });
    const first = await waiting(scene);
    await first.tailscaleOn(OWN);
    expect(pairing().ownLogin()).toBe(OWN);
    expect(pairing().deviceOwner(scene.phone.id)?.kind).toBe('unconfirmed');
    expect((await first.job()).wontRun).toBe('no-creator');
    pairing().revokeDevice(peer.id, 'operator-credential');
    pairing().removeRevokedDevice(peer.id, 'operator-credential');
    const again = await restart(scene.home);
    expect
      .soft(pairing().deviceOwner(scene.phone.id)?.kind)
      .toBe('unconfirmed');
    expect
      .soft(await again.call('/api/projects', scene.phone.credential))
      .toEqual(waitingDeviceReply);
    expect
      .soft(pairing().waitingTokenReason(scene.secret))
      .toBe('maker-not-recorded');
    expect.soft((await again.job()).wontRun).toBe('no-creator');
  });

  test('deleting a second Station keeps a lone owner’s already adopted job running', async () => {
    const home = await homeWith();
    const peer = await paired(home, { kind: 'delegation' });
    madeBy(home, 'without-creator');
    const first = await start(home);
    const before = await automation(first, 'without-creator');
    expect(before.wontRun).toBeUndefined();
    expect(before.ownerSince?.how).toBe('alone');
    pairing().revokeDevice(peer.id, 'operator-credential');
    pairing().removeRevokedDevice(peer.id, 'operator-credential');
    const after = await automation(await restart(home), 'without-creator');
    expect(after.wontRun).toBeUndefined();
    expect(after.ownerSince).toEqual(before.ownerSince);
  });

  test('a lone owner whose login arrives on the second start gets the phone back', async () => {
    const scene = await waitingHome();
    await waiting(scene);
    seen.login = OWN;
    const again = await restart(scene.home);
    expect(pairing().ownLogin()).toBe(OWN);
    expect(pairing().deviceOwner(scene.phone.id)?.kind).toBe('operator');
    await checkPhone(again, scene, 'second start', true);
  });

  test('a job already adopted with nobody tied to a login stays adopted', async () => {
    const home = await homeWith();
    await paired(home, { login: OWN, untied: true });
    const phone = await paired(home, { limited: true });
    madeBy(home, 'without-creator');
    const first = await start(home);
    expect(pairing().deviceOwner(phone.id)?.kind).toBe('unconfirmed');
    // The scheduler already took it over on its first pass. A later refusal
    // does not undo an adoption.
    expect(await automation(first, 'without-creator')).toMatchObject({
      ownerSince: { how: 'alone' },
    });
    pairing().revokeDevice(phone.id, 'operator-credential');
    await first.tailscaleOn(OWN);
    expect(
      (await automation(first, 'without-creator')).wontRun,
    ).toBeUndefined();
  });

  async function deleteGuestChat(home: string) {
    await runtime!.shutdown();
    runtime = undefined;
    const store = new EventStore(getOrchestrationDatabasePath(home));
    try {
      store.deleteThread(`chat-of-${BOB}`);
      expect(store.recordedSessionOwnerIds()).not.toContain(BOB);
    } finally {
      store.close();
    }
    return start(home);
  }

  test.each(['keep', 'mine', 'open'] as const)(
    'a job without a creator follows the answer about a chat login (%s)',
    async (answer) => {
      const login = 'bob@example.test';
      const home = await homeWith((path) => chatOf(path, BOB));
      const first = await start(home);
      expect(await first.questions()).toContain(login);
      if (answer !== 'open')
        expect(await first.answer(login, 'keep')).toBe(200);
      await runtime!.shutdown();
      runtime = undefined;
      // An older job on a home with this answer already recorded. Otherwise
      // the first scheduler pass could have adopted it before the answer.
      madeBy(home, 'without-creator');
      const current = await start(home);
      const check = async (station: Station, when: string) => {
        const job = await automation(station, 'without-creator');
        if (answer === 'open') {
          expect(job.wontRun, when).toBeUndefined();
          expect(job.ownerSince?.how, when).toBe('alone');
        } else {
          expect.soft(job.wontRun, when).toBe('no-creator');
          expect.soft(job.createdBy, when).toBeUndefined();
          expect.soft(job.ownerSince, when).toBeUndefined();
        }
      };
      await check(current, 'chat present');
      const again = await deleteGuestChat(home);
      await check(again, 'chat deleted');
      if (answer === 'mine') {
        expect(await again.answer(login, 'mine')).toBe(200);
        runtimeServices().schedulerService.builtin.adoptOwnersJobs();
        const job = await automation(again, 'without-creator');
        expect(job.wontRun).toBeUndefined();
        expect(job.ownerSince?.how).toBe('alone');
      }
    },
  );

  test.each(['open', 'mine'] as const)(
    'the last chat disappears while its login is %s',
    async (answer) => {
      const scene = await waitingHome();
      chatOf(scene.home, BOB);
      const login = 'bob@example.test';
      const first = await waiting(scene);
      await first.tailscaleOn(OWN);
      expect(await first.questions()).toContain(login);
      if (answer === 'mine') {
        expect(await first.answer(login, 'mine')).toBe(200);
        await checkPhone(first, scene, 'claimed', true);
      }
      const again = await deleteGuestChat(scene.home);
      expect
        .soft(pairing().loginAnswers())
        .toContainEqual(expect.objectContaining({ login, decision: answer }));
      if (answer === 'open') {
        expect.soft(await again.questions()).toContain(login);
        expect
          .soft(await again.call('/api/projects', scene.phone.credential))
          .toEqual(waitingDeviceReply);
        expect.soft((await again.job()).wontRun).toBe('no-creator');
        expect
          .soft(pairing().waitingTokenReason(scene.secret))
          .toBe('maker-not-recorded');
        expect
          .soft(
            new PersonalTokenStore({
              securityDir: join(scene.home, 'security'),
            })
              .list()
              .map((t) => t.settled),
          )
          .toEqual([undefined]);
        expect(await again.answer(login, 'mine')).toBe(200);
        await checkPhone(again, scene, 'claimed', true);
      } else {
        expect(await again.answer(login, 'keep')).toBe(200);
        expect(pairing().whoseLogin(login)).toBe('anothers');
        await checkPhone(again, scene, 'already released', true);
      }
    },
  );

  test('a phone approved under an open login and deleted during the run leaves a question', async () => {
    const scene = await waitingHome();
    const first = await waiting(scene);
    const login = 'bob@example.test';
    const pending = askAs(login);
    if (pending.status !== 'pending')
      throw new Error('Expected a number to confirm');
    pairing().confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      { kind: 'verified-ingress', principalId: OPERATOR },
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    const { device } = pending.exchange();
    expect(pairing().whoseLogin(login)).toBe('open');
    pairing().revokeDevice(device.id, 'operator-credential');
    pairing().removeRevokedDevice(device.id, 'operator-credential');
    await first.tailscaleOn(OWN);
    await runtime!.shutdown();
    runtime = undefined;
    // What the deleted phone set up: its sign-in's answer may bring it back.
    madeBy(scene.home, 'from-bobs-phone', `human:device:${device.id}`);
    const again = await start(scene.home);
    expect.soft(await again.questions()).toContain(login);
    const held = (await again.needsYou()).join(' ');
    expect.soft(held).toContain('from-bobs-phone');
    expect
      .soft(held)
      // Its sign-in's question, beside the waiting phone's.
      .toMatch(/First answer whose [^;]*sign-in[^;]*;/);
    expect
      .soft(await again.call('/api/projects', scene.phone.credential))
      .toEqual(waitingDeviceReply);
    expect.soft((await again.job()).wontRun).toBe('no-creator');
    expect
      .soft(pairing().waitingTokenReason(scene.secret))
      .toBe('maker-not-recorded');
    expect(await again.answer(login, 'mine')).toBe(200);
    await checkPhone(again, scene, 'claimed', true);
  });

  test('a failed review write keeps the login in memory and prevents deleting its device', async () => {
    const scene = await waitingHome();
    const login = 'bob@example.test';
    const guest = await paired(scene.home, { login, untied: true });
    await waiting(scene);
    await runtime!.shutdown();
    runtime = undefined;
    const review = join(scene.home, 'security', 'device-owner-review.json');
    const { seenLogins: _seen, ...earlier } = JSON.parse(
      readFileSync(review, 'utf8'),
    );
    writeFileSync(review, JSON.stringify(earlier));
    const rename = fileWrites.renameFileSyncRetrying;
    let failed = 0;
    const fault = vi
      .spyOn(fileWrites, 'renameFileSyncRetrying')
      .mockImplementation((source, destination, platform) => {
        if (destination === review) {
          failed++;
          throw new Error('Cannot persist the review');
        }
        rename(source, destination, platform);
      });
    try {
      const again = await start(scene.home);
      expect.soft(failed).toBeGreaterThan(0);
      expect
        .soft(pairing().deviceOwner(scene.phone.id)?.kind)
        .toBe('unconfirmed');
      expect
        .soft(pairing().waitingTokenReason(scene.secret))
        .toBe('maker-not-recorded');
      expect.soft((await again.job()).wontRun).toBe('no-creator');
      pairing().revokeDevice(guest.id, 'operator-credential');
      expect
        .soft(() =>
          pairing().removeRevokedDevice(guest.id, 'operator-credential'),
        )
        .toThrow('Cannot persist the review');
      expect
        .soft(
          pairing()
            .listDevices()
            .some((device) => device.id === guest.id),
        )
        .toBe(true);
    } finally {
      fault.mockRestore();
    }
  });

  test('deleting the only phone on a guest login leaves the other phone waiting', async () => {
    const home = await homeWith();
    const login = 'bob@example.test';
    const bob = await paired(home, { login, untied: true });
    const other = await paired(home, { limited: true });
    madeBy(home, 'from-phone', `human:device:${bob.id}`);
    seen.login = OWN;
    const first = await start(home);
    expect(await first.answer(login, 'keep')).toBe(200);
    expect(pairing().whoseLogin(login)).toBe('anothers');
    const held = async (station: Station, when: string) => {
      expect
        .soft(pairing().deviceOwner(other.id)?.kind, when)
        .toBe('unconfirmed');
      expect
        .soft(await station.call('/api/projects', other.credential), when)
        .toEqual(waitingDeviceReply);
      expect
        .soft((await automation(station, 'from-phone')).wontRun, when)
        .toBeDefined();
    };
    await held(first, 'answered');
    pairing().revokeDevice(bob.id, 'operator-credential');
    pairing().removeRevokedDevice(bob.id, 'operator-credential');

    const again = await restart(home);
    await held(again, 'restarted');
    expect(await again.answer(login, 'mine')).toBe(200);
    expect(pairing().deviceOwner(other.id)?.kind).toBe('operator');
    expect((await automation(again, 'from-phone')).wontRun).toBeUndefined();
  });

  test('removing an iPad under the owner’s login does not hold the other phone', async () => {
    const scene = await waitingHome();
    const ipad = await paired(scene.home, {
      login: OWN,
      untied: true,
      limited: true,
    });
    const first = await waiting(scene);
    pairing().revokeDevice(ipad.id, 'operator-credential');
    await first.tailscaleOn(OWN);
    expect(pairing().onlyOwnersSoFar()).toBe(true);
    expect(
      pairing().isOperatorOwnedPrincipalId(`human:device:${ipad.id}`),
    ).toBe(true);
    await checkPhone(first, scene, 'own iPad', true);
  });

  async function replaceWaitingPhone() {
    const scene = await waitingHome();
    const clientInstanceId = randomUUID();
    const old = await paired(scene.home, { limited: true, clientInstanceId });
    const station = await waiting(scene);
    replaceClient(clientInstanceId, old.id);
    return { scene, old, station };
  }

  function replaceClient(clientInstanceId: string, oldId: string) {
    expect(pairing().deviceOwner(oldId)?.kind).toBe('unconfirmed');
    const offer = pairing().createOffer({
      endpoint: 'https://station.example.test',
      scope: 'orchestration:read',
    });
    const proof = {
      offerId: offer.offerId,
      proof: offer.challenge,
      clientInstanceId,
    };
    const pending = pairing().requestPairing({
      ...proof,
      requesterPosition: 'off-box',
      deviceName: 'Replacement',
    });
    pairing().confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    pairing().exchange({ ...proof, requestId: pending.requestId });
    expect(
      pairing()
        .listDevices()
        .find((device) => device.id === oldId)?.revocation,
    ).toMatchObject({ reason: 'same-client-replacement' });
  }

  test('pairing the same client again does not count as a refusal', async () => {
    const { scene, station } = await replaceWaitingPhone();
    await station.tailscaleOn(OWN);
    await checkPhone(station, scene, 'replacement', true);
  });

  async function recoveredAfterDeletion(station: Station, scene: WaitingHome) {
    expect.soft(pairing().onlyOwnersSoFar()).toBe(true);
    expect.soft(pairing().deviceOwner(scene.phone.id)?.kind).toBe('operator');
    expect
      .soft(
        (await station.call('/api/projects', scene.phone.credential)).status,
      )
      .toBe(200);
    expect
      .soft((await automation(station, 'without-creator')).wontRun)
      .toBeUndefined();
    expect
      .soft((await station.call('/scheduler/jobs', scene.secret)).status)
      .toBe(200);
    expect
      .soft((await automation(station, 'from-phone')).wontRun)
      .toBeUndefined();
    expect.soft(station.ownersChat(scene.id)).toBe(true);
  }

  test('deleting a replaced phone lets a lone owner recover the other phone', async () => {
    const { scene, old, station } = await replaceWaitingPhone();
    expect(pairing().unconfirmedDeviceIds()).toContain(old.id);
    pairing().removeRevokedDevice(old.id, 'operator-credential');
    expect.soft(pairing().unconfirmedDeviceIds()).not.toContain(old.id);
    await station.tailscaleOn(OWN);
    await recoveredAfterDeletion(station, scene);
  });

  test('deleting a replaced phone with a second Station connected lets a creatorless job run', async () => {
    const scene = await waitingHome();
    const clientInstanceId = randomUUID();
    const old = await paired(scene.home, { limited: true, clientInstanceId });
    await paired(scene.home, { kind: 'delegation' });
    const station = await waiting(scene);
    await station.tailscaleOn(OWN);
    expect(await station.answer(OWN, 'mine')).toBe(200);
    expect(pairing().otherPeopleSeen()).toBe(true);
    replaceClient(clientInstanceId, old.id);
    pairing().removeRevokedDevice(old.id, 'operator-credential');
    // Give the scheduler a job it could not have adopted before deletion.
    await runtime!.shutdown();
    runtime = undefined;
    madeBy(scene.home, 'from-backup');
    const again = await start(scene.home);
    expect(pairing().onlyOwnersSoFar()).toBe(false);
    expect((await automation(again, 'from-backup')).wontRun).toBeUndefined();
  });

  test('deleting a phone under the first own login lets the second answer settle the other phone', async () => {
    const scene = await waitingHome();
    const phone = await paired(scene.home, {
      login: OWN,
      untied: true,
      limited: true,
    });
    const second = 'work@example.test';
    await paired(scene.home, { login: second });
    const station = await waiting(scene);
    expect(pairing().unconfirmedDeviceIds()).toContain(phone.id);
    await station.tailscaleOn(OWN);
    expect(await station.answer(OWN, 'mine')).toBe(200);
    expect(pairing().whoseLogin(second)).toBe('open');
    expect(pairing().unconfirmedDeviceIds()).toContain(phone.id);
    pairing().revokeDevice(phone.id, 'operator-credential');
    pairing().removeRevokedDevice(phone.id, 'operator-credential');
    expect(
      pairing().isOperatorOwnedPrincipalId(`human:device:${phone.id}`),
    ).toBe(true);
    expect.soft(pairing().unconfirmedDeviceIds()).not.toContain(phone.id);
    expect(await station.answer(second, 'mine')).toBe(200);
    await recoveredAfterDeletion(station, scene);
  });

  test('only the refused replacement holds earlier work after deleting both records', async () => {
    const scene = await waitingHome();
    const clientInstanceId = randomUUID();
    const old = await paired(scene.home, { limited: true, clientInstanceId });
    const replacement = await paired(scene.home, {
      limited: true,
      clientInstanceId,
    });
    const station = await waiting(scene);
    expect(
      pairing()
        .listDevices()
        .find((device) => device.id === old.id)?.revocation,
    ).toMatchObject({ reason: 'same-client-replacement' });
    expect(pairing().deviceOwner(replacement.id)?.kind).toBe('unconfirmed');
    pairing().revokeDevice(replacement.id, 'operator-credential');
    pairing().removeRevokedDevice(old.id, 'operator-credential');
    pairing().removeRevokedDevice(replacement.id, 'operator-credential');
    await station.tailscaleOn(OWN);
    await stillWaiting(scene, station, 'refused replacement');
    // Confirm the other waiting code phone, leaving just the deleted refusal.
    pairing().answerDeviceOwner(scene.phone.id, 'owners');
    expect(pairing().unconfirmedDeviceIds()).toEqual([replacement.id]);
    const again = await restart(scene.home);
    expect(pairing().unconfirmedDeviceIds()).toEqual([replacement.id]);
    expect(pairing().onlyOwnersSoFar()).toBe(false);
    expect(
      pairing().isOperatorOwnedPrincipalId(`human:device:${replacement.id}`),
    ).toBe(false);
    expect((await automation(again, 'without-creator')).wontRun).toBe(
      'no-creator',
    );
    expect(pairing().waitingTokenReason(scene.secret)).toBe(
      'maker-not-recorded',
    );
    expect((await again.job()).wontRun).toBe('no-creator');
  });

  test('a second phone waits after Not mine and can be confirmed separately', async () => {
    const scene = await waitingHome();
    const other = await paired(scene.home, { limited: true });
    const station = await waiting(scene);
    expect(pairing().deviceOwner(other.id)?.kind).toBe('unconfirmed');
    pairing().revokeDevice(scene.phone.id, 'operator-credential');
    await station.tailscaleOn(OWN);
    expect(pairing().ownLogin()).toBe(OWN);
    expect.soft(pairing().deviceOwner(other.id)?.kind).toBe('unconfirmed');
    expect
      .soft(
        (
          await station.call(
            `/api/pairing/devices/${other.id}/owner`,
            undefined,
            { decision: 'mine' },
          )
        ).status,
      )
      .toBe(200);
    expect(pairing().deviceOwner(other.id)?.kind).toBe('operator');
    expect.soft(pairing().isOperatorOwnedPrincipalId(scene.id)).toBe(false);
  });

  test('correcting Not mine restores the other phones but leaves the credential revoked', async () => {
    const scene = await waitingHome();
    const other = await paired(scene.home, { limited: true });
    const station = await waiting(scene);
    pairing().revokeDevice(scene.phone.id, 'operator-credential');
    expect(pairing().deviceOwner(other.id)?.kind).toBe('unconfirmed');
    expect(
      (
        await station.call(
          `/api/pairing/devices/${scene.phone.id}/owner`,
          undefined,
          { decision: 'mine' },
        )
      ).status,
    ).toBe(200);
    await station.tailscaleOn(OWN);
    expect(pairing().onlyOwnersSoFar()).toBe(true);
    expect(pairing().deviceOwner(other.id)?.kind).toBe('operator');
    expect(pairing().verifyCredential(scene.phone.credential)).toBe(false);
    await checkPhone(station, scene, 'corrected', true);
  });

  test('without a refusal the phone, both automations and the old token come back', async () => {
    const scene = await waitingHome();
    const first = await waiting(scene);
    await first.tailscaleOn(OWN);
    const back = async (station: Station) => {
      expect(pairing().deviceOwner(scene.phone.id)?.kind).toBe('operator');
      await checkPhone(station, scene, 'alone', true);
      expect(
        (await automation(station, 'without-creator')).wontRun,
      ).toBeUndefined();
    };
    await back(first);
    await back(await restart(scene.home));
  });

  test('Needs you asks whose the waiting phone is, in place, only of who may answer, once across a restart', async () => {
    const scene = await waitingHome();
    // Two more phones connected with a code: one of the owner's with full
    // access, and one removed again, which can't act and is never asked here.
    const ownCode = await paired(scene.home, {});
    const removedPhone = await paired(scene.home, { limited: true });
    // And readers who may not answer: the owner's limited phone, a connected
    // Station, and a member of a Project (Bob, once his sign-in is his).
    const ownLimited = await paired(scene.home, { limited: true });
    const peer = await paired(scene.home, { kind: 'delegation' });
    const bobs = await paired(scene.home, {
      login: 'bob@example.test',
      untied: true,
    });
    await earlierGuest(scene.home, 'p1', BOB, 'active');
    let station = await waiting(scene);
    pairing().revokeDevice(removedPhone.id, 'operator-credential');
    expect(await station.answer('bob@example.test', 'keep')).toBe(200);
    if (pairing().deviceOwner(ownLimited.id)?.kind === 'unconfirmed') {
      const limited = await station.call(
        `/api/pairing/devices/${ownLimited.id}/owner`,
        station.credential,
        { decision: 'mine' },
      );
      expect(limited.status, JSON.stringify(limited.body)).toBe(200);
    }
    // With full access it went on as the owner's after the update; if this
    // start asks about it after all, the owner answers first.
    if (pairing().deviceOwner(ownCode.id)?.kind === 'unconfirmed') {
      const confirmed = await station.call(
        `/api/pairing/devices/${ownCode.id}/owner`,
        station.credential,
        { decision: 'mine' },
      );
      expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    }
    expect(
      pairing().isOperatorOwnedPrincipalId(`human:device:${ownCode.id}`),
      'the owner’s other phone acts as the owner',
    ).toBe(true);
    // Whose answer may bring them back: the waiting phone's, at least.
    const NOT_YET = 'First answer whose';
    type Item = {
      id: string;
      kind: string;
      title: string;
      body?: string;
      updatedAt: string;
      source: Record<string, unknown>;
      nextToKeep?: { id: string; name: string };
    };
    const read = async (token = station.credential, headers = {}) => {
      const { status, body } = await station.call(
        '/api/attention',
        token,
        undefined,
        headers,
      );
      return {
        status,
        items: (status === 200 ? body.data.items : []) as Item[],
        needsYou: status === 200 ? (body.data.needsYouCount as number) : 0,
      };
    };
    const question = (items: Item[]) =>
      items.filter(({ kind }) => kind === 'device-owner');

    const owner = await read();
    const name = pairing()
      .listDevices()
      .find(({ id }) => id === scene.phone.id)!.name;
    expect(question(owner.items)).toMatchObject([
      {
        id: `device-owner:${scene.phone.id}`,
        title: `Is “${name}” your device?`,
        body: 'Until you confirm it, it can open none of your Projects or chats.',
        source: { deviceId: scene.phone.id, deviceName: name },
        openHref: '/station/devices',
      },
    ]);
    // Its automations: answer first, never only "Take over".
    const held = owner.items.find(({ kind }) => kind === 'automations-held');
    expect(held?.body).toContain(NOT_YET);
    expect(held?.body).toMatch(/First answer whose [^;]*phone/);
    // The owner's answers come in the order they unlock each other.
    const rank: Record<string, number> = {
      'login-owner': 0,
      'device-owner': 1,
      'access-tokens-waiting': 2,
      'automations-held': 2,
    };
    const ranks = owner.items
      .filter(({ kind }) => kind in rank)
      .map(({ kind }) => rank[kind]!);
    expect(ranks).toEqual([...ranks].sort());
    expect(ranks).toContain(1);
    // One token is offered to keep, where its keep route takes the answer.
    expect(
      owner.items.find(({ kind }) => kind === 'access-tokens-waiting'),
    ).toMatchObject({ nextToKeep: { name: 'Backup' } });

    // The same rule as Devices with access, reader by reader: whoever that
    // page lets answer is asked here, and nobody else (the owner's other
    // phone, with the owner's standing, may answer there too).
    for (const [who, token] of [
      ['the owner', station.credential],
      ['the owner’s other phone', ownCode.credential],
    ] as const) {
      const devices = await station.call('/api/pairing/devices', token);
      const devicesPage =
        devices.status === 200 &&
        (
          devices.body.devices as { id: string; viewerCanAnswerOwner?: true }[]
        ).find(({ id }) => id === scene.phone.id)?.viewerCanAnswerOwner ===
          true;
      expect(question((await read(token)).items).length === 1, who).toBe(
        devicesPage,
      );
    }
    const otherPhone = await read(ownCode.credential);
    expect(
      otherPhone.items.some(({ kind }) =>
        ['automations-held', 'access-tokens-waiting'].includes(kind),
      ),
      `the owner’s other phone reads the inbox as the owner: ${JSON.stringify(otherPhone).slice(0, 300)}`,
    ).toBe(true);

    // Nobody else gets the question, the name or the buttons: not the
    // waiting phone itself, not Station's own agent tool with the owner's
    // credential.
    for (const [who, token, headers] of [
      ['the waiting phone', scene.phone.credential, {}],
      ['the owner’s limited phone', ownLimited.credential, {}],
      ['a connected Station', peer.credential, {}],
      ['a member', bobs.credential, {}],
      [
        'the agent tool',
        station.credential,
        { [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL },
      ],
    ] as const) {
      const other = await read(token, headers);
      expect(question(other.items), who).toEqual([]);
      expect(JSON.stringify(other.items), who).not.toContain(scene.phone.id);
      expect(
        other.items.some(({ body }) => body?.includes(NOT_YET)),
        who,
      ).toBe(false);
      expect(
        other.items.some(({ nextToKeep }) => nextToKeep),
        who,
      ).toBe(false);
    }

    // A restart neither moves it nor counts it again.
    station = await restart(scene.home);
    const again = await read();
    expect(question(again.items)).toEqual(question(owner.items));
    expect(again.needsYou).toBe(owner.needsYou);

    // The answer the Inbox sends is the Devices page's own route; with it
    // the question and the "answer first" line go.
    const answered = await station.call(
      `/api/pairing/devices/${scene.phone.id}/owner`,
      station.credential,
      { decision: 'mine' },
    );
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    const after = await read();
    expect(question(after.items)).toEqual([]);
    expect(after.items.some(({ body }) => body?.includes(NOT_YET))).toBe(false);
    // Its question is gone from the count (its automations may go with it).
    expect(after.needsYou).toBeLessThanOrEqual(owner.needsYou - 1);
    expect((await automation(station, 'from-phone')).wontRun).toBeUndefined();
  });

  test('a lone owner keeps jobs from forgotten and previously revoked phones and can delete their own phone', async () => {
    const home = await homeWith();
    const old = await removed(home, { limited: true });
    madeBy(home, 'previously-revoked', `human:device:${old}`);
    const phone = await paired(home, { limited: true });
    const id = `human:device:${phone.id}`;
    madeBy(home, 'never-asked', id);
    const first = await start(home);
    expect(pairing().deviceOwner(phone.id)?.kind).toBe('operator');
    pairing().revokeDevice(phone.id, 'operator-credential');
    pairing().removeRevokedDevice(phone.id, 'operator-credential');
    const kept = async (station: Station) => {
      expect(pairing().onlyOwnersSoFar()).toBe(true);
      expect(pairing().isOperatorOwnedPrincipalId(id)).toBe(true);
      expect(await station.outcomes()).toEqual({
        'from-an-old-phone': 'runs on',
        'previously-revoked': 'runs on',
        'never-asked': 'runs on',
      });
      expect(await station.job()).toMatchObject({
        ownerSince: { how: 'alone', from: OLD_PHONE },
      });
    };
    await kept(first);
    await kept(await restart(home));
  });

  test.each(['earlier guest', 'lost device list'])(
    '%s prevents automatic release',
    async (history) => {
      const scene = await waitingHome();
      if (history === 'earlier guest') await earlierGuest(scene.home);
      else
        new DeviceProvenanceStore(
          join(scene.home, 'security'),
        ).rememberDeviceListLost();
      const first = await waiting(scene);
      await first.tailscaleOn(OWN);
      const held = async (station: Station) => {
        expect(pairing().ownLogin()).toBe(OWN);
        expect(pairing().deviceOwner(scene.phone.id)?.kind).toBe('unconfirmed');
        expect(pairing().isOperatorOwnedPrincipalId(scene.id)).toBe(false);
        expect((await automation(station, 'from-phone')).wontRun).toBeDefined();
        expect(pairing().waitingTokenReason(scene.secret)).toBe(
          'maker-not-recorded',
        );
      };
      await held(first);
      await held(await restart(scene.home));
    },
  );

  test('deleting an untied phone before answering Somebody else’s holds its job and blocks messages in the running session', async () => {
    const home = await homeWith();
    const login = 'bob@example.test';
    const phone = await paired(home, { login, untied: true });
    const id = `human:device:${phone.id}`;
    madeBy(home, 'from-phone', id);
    chatOf(home, id);
    chatOf(home, BOB); // The login still has a question once the device is gone.
    const first = await start(home);
    expect(pairing().ownLogin()).toBeUndefined();
    expect(pairing().whoseLogin(login)).toBe('open');
    pairing().revokeDevice(phone.id, 'operator-credential');
    expect(pairing().isOperatorOwnedPrincipalId(id)).toBe(false);
    expect((await automation(first, 'from-phone')).wontRun).toBe('no-creator');
    const held = async (station: Station, when: string, said?: string) => {
      expect
        .soft(pairing().isOperatorOwnedPrincipalId(id), `${when} ownership`)
        .toBe(false);
      await messageRefused(id, when, said);
      const job = await automation(station, 'from-phone');
      expect.soft(job.wontRun, `${when} held`).toBeDefined();
      expect.soft(job.ownerSince, `${when} adoption`).toBeUndefined();
    };
    await held(first, 'revoked');
    pairing().removeRevokedDevice(phone.id, 'operator-credential');
    await held(first, 'deleted');
    expect(await first.answer(login, 'keep')).toBe(200);
    // What the phone made follows the answer, so now it is known to be Bob's.
    await held(first, 'answered', SOMEBODY_ELSES_PART_COPY);
    await held(await restart(home), 'restarted', SOMEBODY_ELSES_PART_COPY);
  });
});

// While Tailscale gives no answer, a phone paired by code is not taken for the
// owner's once something here came under a login, and the owner's answer
// about that login doesn't change it. The owner who is alone notices nothing.
describe('a limited phone paired by code while Tailscale is silent', {
  timeout: 60_000,
}, () => {
  const BOB_LOGIN = 'bob@example.test';
  const OWN = 'owner@example.test';
  const whose = (device: { id: string }) =>
    security().devicePairing.deviceOwner(device.id)?.kind;

  test('somebody else came under a login here: it waits, also after “Somebody else’s” and a restart, and still when Tailscale answers', async () => {
    let byCode = { id: '', credential: '' };
    const home = await homeWith(async (path) => {
      await paired(path, { login: BOB_LOGIN, untied: true });
      byCode = await paired(path, { limited: true });
    });
    const first = await start(home);
    expect(whose(byCode)).toBe('unconfirmed');
    expect(await first.actsAsOwner(byCode.credential)).toBe(false);
    expect(await first.answer(BOB_LOGIN, 'keep')).toBe(200);
    expect(whose(byCode)).toBe('unconfirmed');

    await runtime?.shutdown();
    runtime = undefined;
    const again = await start(home);
    expect(whose(byCode)).toBe('unconfirmed');
    await again.tailscaleOn(OWN);
    expect(whose(byCode)).toBe('unconfirmed');
  });

  test.each([
    ['without Tailscale', undefined],
    ['with Tailscale', OWN],
  ] as const)(
    'the owner alone, %s and no login here ever: the phone stays theirs without a question',
    async (_case, login) => {
      let byCode = { id: '', credential: '' };
      const home = await homeWith(async (path) => {
        byCode = await paired(path, { limited: true });
      });
      seen.login = login;
      const station = await start(home);
      expect(whose(byCode)).toBe('operator');
      expect(await station.questions()).toEqual([]);
    },
  );
});

// "Somebody else's" for a login: its chats leave the owner's list and stay
// shut to them, whether a device under that login is here, was removed, or
// never was. The owner's own chats and those under a login nobody answered
// stay as they are.
describe('chats under a login answered “Somebody else’s”', {
  timeout: 60_000,
}, () => {
  const OWN = 'owner@example.test';
  const BOB_LOGIN = 'bob@example.test';
  const OPEN_LOGIN = 'casey@example.test';
  const OPEN = `human:tailscale-serve:${OPEN_LOGIN}`;
  const service = () =>
    (runtime as unknown as { orchestrationService: OrchestrationService })
      .orchestrationService;
  const owner = () =>
    sessionReadAuthorityFromRequest(OPERATOR, undefined, undefined);

  test.each([
    ['a device here', 'current'],
    ['a removed device', 'removed'],
    ['no device', 'none'],
  ] as const)(
    'with %s: not in the list, not opened, not stopped, discarded or written in',
    async (_label, device) => {
      const home = await homeWith(async (path) => {
        if (device !== 'none')
          await paired(
            path,
            { login: BOB_LOGIN, untied: true },
            device === 'removed',
          );
        chatOf(path, BOB);
        chatOf(path, OPEN);
        chatOf(path, OPERATOR);
      });
      seen.login = OWN;
      const station = await start(home);
      expect(await station.questions()).toContain(BOB_LOGIN);
      expect(await station.answer(BOB_LOGIN, 'keep')).toBe(200);

      expect(
        security().devicePairing.personalConversationOwnerIds(OPERATOR),
      ).not.toContain(BOB);
      expect(
        security().devicePairing.canSharePersonalConversation(OPERATOR, BOB),
      ).toBe(false);
      const chat = `chat-of-${BOB}`;
      expect(service().canUserReadSession(chat, owner())).toBe(false);
      // Stop, discard and every message, Station's own engine included,
      // ask the right to change the Session.
      expect(
        service().canUserMutateSession(chat, OPERATOR, undefined, false),
      ).toBe(false);
      expect(
        service().conversationWriteAccess(chat, OPERATOR, undefined, false),
      ).toBe('refused');

      // The owner's own chat, and one under a login nobody answered yet.
      expect(station.ownersChat(OPERATOR)).toBe(true);
      expect(station.ownersChat(OPEN)).toContain('Answer under Needs you');
      expect(
        security().devicePairing.personalConversationOwnerIds(OPERATOR),
      ).toContain(OPEN);
    },
  );
});

// The terminal is the owner's: a phone that stops being theirs loses it for
// every keystroke and check from then on, also a terminal it opened before,
// and gets it back once it is theirs again. A command already running in the
// terminal goes on; only the phone's view and keystrokes end.
describe('the terminal of a phone that stops being the owner’s', {
  timeout: 60_000,
}, () => {
  const OWN = 'owner@example.test';
  const BOB_LOGIN = 'bob@example.test';
  /** A request of `device` as the terminal re-reads it, e.g. its ticket's. */
  const terminalOf = (device: { id: string; credential: string }) => {
    const request = new Request('http://station.test/api/terminal/tickets', {
      method: 'POST',
    });
    setRuntimeAuthenticatedRequestPrincipal(request, {
      kind: 'credential',
      credential: device.credential,
      authority: 'device-credential',
      deviceId: device.id,
      deviceKind: 'device',
      source: 'bearer',
    });
    return isTerminalOperator(request, (credential) =>
      security().identifyDevice(credential),
    );
  };

  test('an untied phone under a login answered “Somebody else’s” loses it at once, and “It’s me” gives it back; the owner’s own phone keeps it', async () => {
    let guest = { id: '', credential: '' };
    let mine = { id: '', credential: '' };
    const home = await homeWith(async (path) => {
      guest = await paired(path, { login: BOB_LOGIN, untied: true });
      // The owner's own phone, paired by code with full access.
      mine = await paired(path, {});
    });
    seen.login = OWN;
    const station = await start(home);
    expect(await station.questions()).toContain(BOB_LOGIN);
    expect(terminalOf(mine)).toBe(true);

    expect(await station.answer(BOB_LOGIN, 'keep')).toBe(200);
    expect(terminalOf(guest)).toBe(false);
    expect(terminalOf(mine)).toBe(true);

    expect(await station.answer(BOB_LOGIN, 'mine')).toBe(200);
    expect(terminalOf(guest)).toBe(true);
    expect(terminalOf(mine)).toBe(true);
  });
});

describe('work already open when the owner answers about a login', {
  timeout: 60_000,
}, () => {
  const OWN = 'owner@example.test';
  const OTHER = 'bob@example.test';
  const services = () =>
    runtime as unknown as {
      orchestrationService: OrchestrationService;
      liveSurfaceRegistry: LiveSurfaceRegistry;
      schedulerService: SchedulerService;
      projectService: ProjectService;
      activeAgents: Map<
        string,
        {
          generateText(
            prompt: string,
            options: { signal: AbortSignal },
          ): Promise<{ text: string }>;
        }
      >;
    };
  const request = (path: string, token: string, init?: RequestInit) =>
    seen.app!.request(
      path,
      {
        ...init,
        headers: { authorization: `Bearer ${token}` },
      },
      { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
    );

  async function openHome(learnLater = false, agent?: 'fixture') {
    let guest!: Awaited<ReturnType<typeof paired>>;
    let mine!: typeof guest;
    const home = await homeWith(async (path) => {
      guest = await paired(path, { login: OTHER, untied: true });
      mine = await paired(path, learnLater ? {} : { login: OWN });
      if (learnLater) chatOf(path, OPERATOR, 'A private owner message.');
      madeBy(path, 'owner-report', OPERATOR);
    });
    seen.login = learnLater ? undefined : OWN;
    const station = await start(home, agent);
    if (!learnLater) expect(await station.answer(OTHER, 'mine')).toBe(200);
    for (const device of [guest, mine])
      expect(security().credentialHasOwnerStanding(device.credential)).toBe(
        true,
      );
    const change = async () => {
      if (learnLater) {
        const chat = '/api/orchestration/sessions/claude:workshop/events';
        const read = async (credential: string) =>
          JSON.stringify((await station.call(chat, credential)).body);
        expect(await read(guest.credential)).toContain(
          'A private owner message.',
        );
        expect(
          (await station.call('/api/attention', guest.credential)).status,
        ).toBe(200);
        await station.tailscaleOn(OWN);
        expect(await read(guest.credential)).not.toContain(
          'A private owner message.',
        );
        expect(await read(mine.credential)).toContain(
          'A private owner message.',
        );
      } else expect(await station.answer(OTHER, 'keep')).toBe(200);
      expect(security().credentialHasOwnerStanding(guest.credential)).toBe(
        false,
      );
      expect(security().credentialHasOwnerStanding(mine.credential)).toBe(true);
    };
    return { home, guest, mine, change };
  }

  async function view(token: string, name: string) {
    const surface = `browser:${name}`;
    const producer = new SyntheticLiveSurfaceProducer(surface);
    const registry = services().liveSurfaceRegistry;
    registry.register(producer, { authorize: () => true });
    const response = await request(
      `/api/live-surfaces/${encodeURIComponent(surface)}/frames`,
      token,
    );
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const decoder = new LiveSurfaceRecordDecoder();
    const next = async () => {
      const chunk = await reader.read();
      return chunk.done ? 'ended' : decoder.push(chunk.value)[0]?.kind;
    };
    expect(await next()).toBe('state');
    await registry.get(surface)!.hub.settled();
    const opened = Date.now();
    return {
      async frame() {
        // Cross the route's one-second credential recheck interval.
        await vi.waitFor(
          () => expect(Date.now() - opened).toBeGreaterThan(1000),
          { timeout: 3000 },
        );
        expect(producer.emit()).toBe(true);
        return next();
      },
      close: () => reader.cancel(),
    };
  }

  test('the live picture ends only on the phone under the other login', async () => {
    const { guest, mine, change } = await openHome();
    const first = await view(guest.credential, 'guest');
    const second = await view(mine.credential, 'mine');
    try {
      await change();
      expect(await first.frame()).toBe('ended');
      expect(await second.frame()).toBe('frame');
    } finally {
      await Promise.all([first.close(), second.close()]);
    }
  });

  test('“It’s me” keeps the same live picture open without a reload', async () => {
    let phone!: Awaited<ReturnType<typeof paired>>;
    const station = await start(
      await homeWith(async (path) => {
        phone = await paired(path, { login: OTHER, untied: true });
      }),
    );
    expect(security().credentialHasOwnerStanding(phone.credential)).toBe(true);
    const current = await view(phone.credential, 'own');
    try {
      expect(await station.answer(OTHER, 'mine')).toBe(200);
      expect(await current.frame()).toBe('frame');
    } finally {
      await current.close();
    }
  });

  test.each([false, true])(
    'scheduler events end on that phone and continue on a second device (host answers late %s)',
    async (late) => {
      const { guest, mine, change } = await openHome(late);
      const scheduler = services().schedulerService;
      const events = async (token: string) => {
        const response = await request('/scheduler/events', token);
        expect(response.status).toBe(200);
        return response.body!.getReader();
      };
      const first = await events(guest.credential);
      const second = await events(mine.credential);
      try {
        const send = (marker: string) =>
          scheduler.broadcast({
            provider: 'built-in',
            job: 'owner-report',
            marker,
          });
        send('opening');
        for (const reader of [first, second])
          expect(
            new TextDecoder().decode((await reader.read()).value),
          ).toContain('opening');
        await change();
        send('later');
        expect((await first.read()).done).toBe(true);
        expect(new TextDecoder().decode((await second.read()).value)).toContain(
          'later',
        );
      } finally {
        await Promise.all([first.cancel(), second.cancel()]);
      }
    },
  );

  test.each(['new', 'replacement', 'owner'] as const)(
    'a staged Library upload when the answer changes (%s)',
    async (which) => {
      const { home, guest, mine, change } = await openHome();
      const project = await services().projectService.createProject({
        name: 'Notes',
        slug: 'notes',
      });
      const library = new ProjectLibraryUploads({ homeDir: home });
      const folder = library.folderFor(project.id);
      if (which === 'replacement')
        expect(
          await library.write(project.id, 'note.txt', Buffer.from('original')),
        ).toBeDefined();
      const write = ProjectLibraryUploads.prototype.write;
      let staged = false;
      const spy = vi
        .spyOn(ProjectLibraryUploads.prototype, 'write')
        .mockImplementationOnce(function (
          this: ProjectLibraryUploads,
          id,
          path,
          bytes,
          current,
        ) {
          return write.call(this, id, path, bytes, async () => {
            const temporary =
              existsSync(folder) &&
              readdirSync(folder).find((name) => name.startsWith('.upload-'));
            if (!staged && temporary) {
              expect(readFileSync(join(folder, temporary), 'utf8')).toBe(
                'complete',
              );
              staged = true;
              await change();
            }
            return current!();
          });
        });
      try {
        const response = await request(
          '/api/projects/notes/library/uploads?path=note.txt',
          (which === 'owner' ? mine : guest).credential,
          { method: 'PUT', body: 'complete' },
        );
        const body = await response.json();
        expect(staged, JSON.stringify(body)).toBe(true);
        if (which === 'owner')
          expect(response.status, JSON.stringify(body)).toBe(201);
        else {
          expect(response.status).toBe(403);
          expect(body).toEqual({
            success: false,
            persisted: false,
            code: 'library-access-changed',
            error: 'You no longer have access to this Library.',
          });
        }
        const files = which === 'new' ? [] : ['note.txt'];
        expect(readdirSync(folder)).toEqual(files);
        expect(
          (await library.list(project.id)).uploads.map(
            (file) => file.relativePath,
          ),
        ).toEqual(files);
        if (files.length)
          expect(readFileSync(join(folder, 'note.txt'), 'utf8')).toBe(
            which === 'owner' ? 'complete' : 'original',
          );
      } finally {
        spy.mockRestore();
      }
    },
  );

  test('the owner’s running agent finishes its automation after the answer changes', async () => {
    const { change } = await openHome(false, 'fixture');
    const { activeAgents, schedulerService } = services();
    const prior = activeAgents.get('default');
    let started!: (signal: AbortSignal) => void;
    const agentStarted = new Promise<AbortSignal>((resolve) => {
      started = resolve;
    });
    let finish!: () => void;
    const answerRecorded = new Promise<void>((resolve) => {
      finish = resolve;
    });
    activeAgents.set('default', {
      async generateText(_prompt, { signal }) {
        started(signal);
        await answerRecorded;
        return { text: 'Owner report complete.' };
      },
    });
    try {
      const run = schedulerService.runJob('owner-report');
      try {
        const signal = await Promise.race([agentStarted, run]);
        if ('outcome' in signal) throw new Error(signal.message);
        expect(signal.aborted).toBe(false);
        await change();
        expect(signal.aborted).toBe(false);
      } finally {
        finish();
      }
      expect(await run).toMatchObject({ outcome: 'completed' });
    } finally {
      if (prior) activeAgents.set('default', prior);
      else activeAgents.delete('default');
    }
  });

  test.each([
    ['was one from the start', 'station', true],
    ['was the owner’s device first', 'converted', false],
    ['is more than a name it gives itself', 'named', false],
    ['was removed', 'removed', false],
  ] as const)(
    'what a connection started before Stations had an id of their own is its own only if it stands and %s, also after a restart',
    async (_which, state, own) => {
      let peer!: Awaited<ReturnType<typeof paired>>;
      let other!: Awaited<ReturnType<typeof paired>>;
      const home = await homeWith(async (path) => {
        peer = await paired(
          path,
          state === 'named' ? {} : { kind: 'delegation' },
        );
        other = await paired(path, { kind: 'delegation' });
        chatOf(path, `human:device:${peer.id}`, 'Check the workshop.');
        if (state === 'converted')
          writeFileSync(
            join(path, 'security', 'device-provenance.json'),
            JSON.stringify({
              version: 1,
              devices: {},
              retiredOperatorDevices: [peer.id],
            }),
          );
      });
      const chat = 'claude:workshop';
      const may = (id: string) => {
        const service = services().orchestrationService;
        const scope = sessionReadAuthorityFromRequest(
          `station:${id}`,
          undefined,
          undefined,
        );
        return {
          reads: service.canUserReadSession(chat, scope),
          continues: service.canUserMutateSession(
            chat,
            `station:${id}`,
            undefined,
            false,
          ),
          // A coding engine runs here for the owner and connected Stations only.
          runs:
            engineRunRefusal({
              provider: 'claude',
              askerId: `station:${id}`,
              readerId: `human:device:${peer.id}`,
            }) === undefined,
        };
      };
      for (const again of [false, true]) {
        if (again) {
          await runtime!.shutdown();
          runtime = undefined;
        }
        const station = await start(home);
        if (state === 'removed' && !again)
          security().devicePairing.revokeDevice(peer.id, 'operator-credential');
        if (state === 'named')
          security().devicePairing.recordNamedAsStation(peer.id);
        expect(may(peer.id)).toMatchObject({ reads: own, continues: own });
        // The owner may write in a chat of their own device; whether this
        // Station gets that far is what the two above say.
        if (own || state === 'removed') expect(may(peer.id).runs).toBe(own);
        // Never another connection's, for the engine either, and never the
        // owner's: the older id is no device of theirs.
        expect(may(other.id)).toMatchObject({ reads: false, continues: false });
        if (own) {
          expect(may(other.id).runs).toBe(false);
          const older = `human:device:${peer.id}`;
          expect(security().isOperatorOwnedPrincipalId(older)).toBe(false);
          for (const [askerId, readerId] of [
            [OPERATOR, older],
            [older, OPERATOR],
          ])
            expect(
              engineRunRefusal({ provider: 'claude', askerId, readerId }),
              askerId,
            ).toBeDefined();
        }
        // Read as the owner's device it always was, so not asked here.
        if (state === 'named') continue;
        const listed = await station.call(
          '/api/orchestration/sessions/read-model',
          peer.credential,
        );
        if (state === 'removed') expect(listed.status).toBe(401);
        else {
          expect(listed.status, JSON.stringify(listed.body)).toBe(200);
          expect(JSON.stringify(listed.body.data).includes(chat)).toBe(own);
        }
      }
    },
  );

  test('a connection that may only read reads its older chat, and can neither continue nor stop it; once it is ended it can’t read it either', async () => {
    let peer!: Awaited<ReturnType<typeof paired>>;
    const station = await start(
      await homeWith(async (path) => {
        peer = await paired(path, { kind: 'delegation', limited: true });
        chatOf(path, `human:device:${peer.id}`, 'Check the workshop.');
      }),
    );
    const chat = 'claude:workshop';
    const listed = () =>
      station.call('/api/orchestration/sessions/read-model', peer.credential);
    const before = await listed();
    expect(before.status, JSON.stringify(before.body)).toBe(200);
    expect(JSON.stringify(before.body.data)).toContain(chat);
    const writes = [
      [
        '/api/orchestration/commands',
        { type: 'sendTurn', threadId: chat, input: 'Go on.' },
      ],
      [
        '/api/orchestration/commands',
        { type: 'interruptTurn', threadId: chat },
      ],
      [
        `/api/orchestration/delegations/${chat}/continue`,
        { message: 'Go on.' },
      ],
      [`/api/orchestration/delegations/${chat}/interrupt`, {}],
    ] as const;
    for (const [path, body] of writes) {
      const { status } = await station.call(path, peer.credential, body);
      expect(status, `${path} ${JSON.stringify(body)}`).toBe(403);
    }
    // Ended while this Station runs: at once, without a restart.
    security().devicePairing.revokeDevice(peer.id, 'operator-credential');
    expect((await listed()).status).toBe(401);
    expect(
      services().orchestrationService.canUserReadSession(
        chat,
        sessionReadAuthorityFromRequest(
          `station:${peer.id}`,
          undefined,
          undefined,
        ),
      ),
    ).toBe(false);
  });

  test('another Station keeps its delegated request through the answer', async () => {
    let peer!: Awaited<ReturnType<typeof paired>>;
    const station = await start(
      await homeWith(async (path) => {
        await paired(path, { login: OTHER, untied: true });
        peer = await paired(path, { kind: 'delegation' });
      }),
    );
    const pending = new Request(
      'http://localhost/api/orchestration/sessions/read-model',
      {
        headers: { authorization: `Bearer ${peer.credential}` },
      },
    );
    const { isRequestPrincipalCurrent } = createRequestPrincipalChecks(
      security(),
    );
    const service = services().orchestrationService;
    const list = service.listSessionReadModel.bind(service);
    // The answer comes while the first read is under way; under load the
    // inventory may read again, which is no failure: what counts is that the
    // request stays current through the answer and succeeds.
    let answeredDuringRead = false;
    const read = vi
      .spyOn(service, 'listSessionReadModel')
      .mockImplementation(async (...args) => {
        if (!answeredDuringRead) {
          expect(
            getRuntimeAuthenticatedRequestPrincipal(pending)?.deviceKind,
          ).toBe('delegation');
          expect(isRequestPrincipalCurrent(pending)).toBe(true);
          expect(await station.answer(OTHER, 'keep')).toBe(200);
          answeredDuringRead = true;
        }
        expect(isRequestPrincipalCurrent(pending)).toBe(true);
        return list(...args);
      });
    try {
      const response = await seen.app!.request(pending, undefined, {
        incoming: { socket: { remoteAddress: '127.0.0.1' } },
      } as never);
      expect(answeredDuringRead).toBe(true);
      expect(read).toHaveBeenCalled();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ success: true });
    } finally {
      read.mockRestore();
    }
  });

  test.each([false, true])(
    'the terminal socket closes with 1008 and a fresh ticket says the device isn’t set up as the owner’s (host answers late %s)',
    async (late) => {
      const { guest, change } = await openHome(late);
      const mint = () =>
        request('/api/terminal/tickets', guest.credential, { method: 'POST' });
      const response = await mint();
      expect(response.status).toBe(200);
      const { data } = (await response.json()) as { data: { ticket: string } };
      const gateway = terminalGatewayFor(seen.app!)!;
      const server = createServer();
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      let socket: WebSocket | undefined;
      try {
        const address = server.address();
        if (!address || typeof address === 'string')
          throw new Error('Expected a TCP listener');
        gateway.mount(server, { upgraded: () => undefined });
        socket = new WebSocket(
          `ws://127.0.0.1:${address.port}/api/terminal/socket`,
          ['station.terminal.v1', `station.terminal.ticket.${data.ticket}`],
        );
        await once(socket, 'open');
        const closed = once(socket, 'close');
        await change();
        expect((await closed)[0]).toBe(1008);
        const refusal = await mint();
        expect(refusal.status).toBe(403);
        expect(await refusal.json()).toMatchObject({
          code: 'station_owner_only',
          error: WAITING_DEVICE_REFUSAL,
          details: { deviceWaiting: true },
        });
      } finally {
        socket?.terminate();
        gateway.stop();
        server.close();
      }
    },
  );

  test.each([false, true])(
    'a device waiting to be confirmed reads what helps at every owner address; the owner’s own phone is let through (host answers late %s)',
    async (late) => {
      const { guest, mine, change } = await openHome(late);
      await change();
      for (const [path, init] of [
        ['/scheduler/jobs', {}],
        ['/api/attention', {}],
        ['/api/terminal/tickets', { method: 'POST' }],
      ] as const) {
        const refused = await request(path, guest.credential, init);
        expect(refused.status, path).toBe(403);
        expect(await refused.json(), path).toEqual({
          success: false,
          code: 'station_owner_only',
          error: WAITING_DEVICE_REFUSAL,
          details: { deviceWaiting: true },
        });
      }
      expect((await request('/scheduler/jobs', mine.credential)).status).toBe(
        200,
      );
    },
  );
});

// "Is <login> you?" is answered wherever the owner is: the Station's own
// browser and the owner's phone, not only with the owner's credential. A
// device that isn't the owner's is still refused.
describe('answering whose a login is, from the owner’s own surfaces', {
  timeout: 60_000,
}, () => {
  const OWN = 'owner@example.test';
  const FIRST = 'first@example.test';
  const SECOND = 'second@example.test';

  test.each(['ui-bootstrap', 'local-grant'] as const)(
    '%s can restore this computer’s sign-in and see both answers without restarting',
    async (mintKind) => {
      const home = await homeWith();
      const phone = await paired(home, { login: OWN });
      seen.login = OWN;
      const station = await start(home);
      const { credential } = security().devicePairing.mintDeviceSession({
        endpoint: 'http://localhost:31143',
        deviceName: mintKind,
        locality: 'home-possession',
        mintKind,
      });
      const inventory = () => station.call('/api/pairing/devices', credential);
      const answer = async (decision: 'keep' | 'mine') => {
        const result = await station.call(
          '/api/pairing/logins/owner',
          credential,
          {
            login: OWN,
            decision,
          },
        );
        expect(result.status, JSON.stringify(result.body)).toBe(200);
      };

      expect(await station.actsAsOwner(phone.credential)).toBe(true);
      await answer('keep');
      const refused = await station.call('/scheduler/jobs', phone.credential);
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('station_owner_only');
      const waiting = await inventory();
      await answer('mine');
      expect(await station.actsAsOwner(phone.credential)).toBe(true);
      for (const [response, decision] of [
        [waiting, 'keep'],
        [await inventory(), 'mine'],
      ] as const) {
        expect(response.status).toBe(200);
        expect(response.body.loginAnswers).toMatchObject([
          { login: OWN, decision, ownLogin: true },
        ]);
      }
    },
  );

  test('a phone approved under a sign-in stays for individual removal after the answer changes', async () => {
    const home = await homeWith();
    const laptop = await paired(home, { login: SECOND, untied: true });
    const tablet = await paired(home, { limited: true });
    seen.login = OWN;
    const station = await start(home);
    const pairing = security().devicePairing;
    expect(await station.answer(SECOND, 'mine')).toBe(200);
    expect(await station.actsAsOwner(laptop.credential)).toBe(true);
    const widened = await station.call(
      `/api/pairing/devices/${tablet.id}/scope`,
      laptop.credential,
      {
        scope: ['orchestration:read', 'orchestration:operate'],
        expectedScope: 'orchestration:read',
      },
    );
    expect(widened.status, JSON.stringify(widened.body)).toBe(200);
    const offer = pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    const code = { offerId: offer.offerId, proof: offer.challenge };
    const pending = pairing.requestPairing({
      ...code,
      deviceName: 'New phone',
      requesterPosition: 'off-box',
    });
    const confirmation = await station.call(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      laptop.credential,
      { matchNumber: pending.matchNumber },
    );
    expect(confirmation.status, JSON.stringify(confirmation.body)).toBe(200);
    const phone = pairing.exchange({ ...code, requestId: pending.requestId });
    expect(phone.device.issuedAt).toEqual(expect.any(Number));
    expect(await station.answer(SECOND, 'keep')).toBe(200);
    expect(await station.actsAsOwner(laptop.credential)).toBe(false);
    expect(pairing.verifyCredential(phone.credential)).toBe(true);
    const list = async () => (await station.call('/api/pairing/devices')).body;
    const inventory = await list();
    expect(inventory.devices).toContainEqual(
      expect.objectContaining({
        id: phone.device.id,
        issuedAt: phone.device.issuedAt,
        approvedBy: expect.objectContaining({ deviceId: laptop.id }),
      }),
    );
    const removed = await seen.app!.request(
      `/api/pairing/devices/${phone.device.id}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${station.credential}` },
      },
      { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
    );
    expect(removed.ok).toBe(true);
    expect(inventory.loginAnswers).toContainEqual(
      expect.objectContaining({
        login: SECOND,
        decision: 'keep',
        preparedDeviceIds: expect.arrayContaining([tablet.id, phone.device.id]),
      }),
    );
    expect((await list()).loginAnswers).toContainEqual(
      expect.objectContaining({
        login: SECOND,
        preparedDeviceIds: [tablet.id],
      }),
    );
    expect([401, 403]).toContain(
      (await station.call('/scheduler/jobs', phone.credential)).status,
    );
    expect(pairing.verifyCredential(phone.credential)).toBe(false);
  });

  test('the device list asks for no Tailscale check when the Station has no sign-ins', async () => {
    const station = await start(await homeWith());
    const inventory = await station.call('/api/pairing/devices');
    expect(inventory.status).toBe(200);
    expect(inventory.body.loginAnswers).toEqual([]);
    expect(inventory.body).not.toHaveProperty('stationLogin');
  });

  test('only the owner can check again for this computer’s sign-in when Tailscale starts later', async () => {
    const home = await homeWith();
    const phone = await paired(home, { login: SECOND, untied: true });
    const station = await start(home);
    const list = '/api/pairing/devices';
    const check = list + '?checkOwnLogin=1';
    const before = await station.call(list);
    expect(before.status).toBe(200);
    expect(before.body.stationLogin).toBeNull();
    seen.login = OWN;
    seen.loginClockOffset += 86_400_000;
    const other = await station.call(check, phone.credential);
    expect(other.status).toBe(403);
    expect(other.body).not.toHaveProperty('stationLogin');
    expect(security().devicePairing.ownLogin()).toBeUndefined();
    const result = await station.call(check);
    expect(result.status).toBe(200);
    expect(result.body.stationLogin).toBe(OWN);
    expect((await station.call(list)).body.stationLogin).toBe(OWN);
    expect(result.body.loginAnswers).toEqual([
      expect.objectContaining({ login: SECOND }),
    ]);
  });

  test('checking again while Tailscale is silent leaves the answer open and respects the reader’s pause', async () => {
    const home = await homeWith();
    await paired(home, { login: SECOND, untied: true });
    const station = await start(home);
    const check = '/api/pairing/devices?checkOwnLogin=1';
    const result = await station.call(check);
    expect(result.status).toBe(200);
    expect(result.body.stationLogin).toBeNull();
    seen.login = OWN;
    expect((await station.call(check)).body.stationLogin).toBeNull();
    expect(security().devicePairing.whoseLogin(SECOND)).toBe('open');
  });

  test.each([
    ['ben@example.test', 'keep'],
    ['second@example.test', 'mine'],
  ] as const)(
    'when the computer answers later, what the phone made waits for the answer about %s',
    async (login, decision) => {
      const home = await homeWith();
      const phone = await paired(home, { login, untied: true });
      writeFileSync(
        join(home, 'config', 'feature-previews.json'),
        JSON.stringify({
          'delegation-grants': { enabled: true },
          'autopilot-mode': { enabled: true },
        }),
      );
      const station = await start(home);
      const pairing = security().devicePairing;
      pairing.setDeviceScope(
        phone.id,
        [
          'orchestration:read',
          'orchestration:operate',
          'terminal:operate',
          'approval:full-access',
        ],
        { kind: 'presented-credential' },
      );
      const browser = pairing.mintDeviceSession({
        endpoint: 'http://localhost:31143',
        deviceName: 'Station browser',
        locality: 'home-possession',
        mintKind: 'ui-bootstrap',
      });
      const delegation = (credential: string) =>
        station.call('/config/delegation-grants', credential, {
          access: 'full-access',
          agents: ['codex'],
          models: ['coding-model'],
          projects: ['test-project'],
        });
      const result = await delegation(browser.credential);
      expect(result.status, JSON.stringify(result.body)).toBe(201);
      expect.soft((await delegation(phone.credential)).status).toBe(403);
      expect(
        (await station.call('/config/delegation-grants', phone.credential))
          .status,
      ).toBe(200);
      const autopilot = '/config/autopilot-grants';
      const grant = await station.call(autopilot, phone.credential, {
        scope: { kind: 'user' },
        expiry: { kind: 'duration', seconds: 600 },
      });
      expect(grant.status, JSON.stringify(grant.body)).toBe(201);
      const grantWorks = async () => {
        const entry = (await station.call(autopilot)).body.data.find(
          (row: { id: string }) => row.id === grant.body.data.id,
        );
        expect(entry?.madeByDevice).toEqual({ deviceId: phone.id });
        return entry.endedWithMaker !== true;
      };
      const producer = await station.call(
        '/api/telemetry-producers',
        phone.credential,
        { name: 'report', allowRemote: true },
      );
      expect(producer.status).toBe(201);
      const ingest = async () =>
        (
          await station.call('/v1/agent-events', producer.body.data.token, {
            schema_version: '0.3.0',
            timestamp: String(Date.now()),
            session_id: 'fixture',
            event_id: randomUUID(),
            event_type: 'tool.invoke',
            agent: { name: 'codex', runtime: 'codex', version: '1.0.0' },
          })
        ).status;
      const maker = pairing.deviceMakerFor(phone.id);
      const token = await pairing.mintPersonalToken({
        name: 'Report',
        scope: 'orchestration:read',
        expiresAt: null,
        ownerPrincipalId: OPERATOR,
        madeByDevice: phone.id,
      });
      expect(pairing.verifyCredential(token.secret)).toBe(true);
      expect.soft(await ingest()).toBe(200);
      expect(await grantWorks()).toBe(true);
      expect(await station.actsAsOwner(phone.credential)).toBe(true);
      await station.tailscaleOn(OWN);
      expect(await station.actsAsOwner(phone.credential)).toBe(false);
      expect.soft(pairing.makerStanding(maker)).toBe('unknown');
      expect.soft(pairing.verifyCredential(token.secret)).toBe(false);
      expect
        .soft(pairing.listPersonalTokens()[0])
        .toMatchObject({ waiting: 'maker-unconfirmed', effectiveScope: '' });
      expect
        .soft(await station.call('/scheduler/jobs', token.secret))
        .toMatchObject({
          status: 401,
          body: {
            error: {
              reason: 'access_token_waiting',
              message: expect.stringContaining('device that made it'),
            },
          },
        });
      expect.soft(await ingest()).toBe(401);
      expect.soft(await grantWorks()).toBe(false);
      expect.soft(pairing.deviceMayGiveFullAccess(phone.id)).toBe(false);
      expect(await station.answer(login, decision)).toBe(200);
      const mine = decision === 'mine';
      expect(pairing.makerStanding(maker)).toBe(mine ? 'current' : 'ended');
      expect(pairing.verifyCredential(token.secret)).toBe(mine);
      expect(await ingest()).toBe(mine ? 200 : 401);
      expect.soft(await grantWorks()).toBe(mine);
      expect.soft(pairing.deviceMayGiveFullAccess(phone.id)).toBe(mine);
    },
  );

  test.each([
    ['fresh', OWN],
    ['fresh', SECOND],
    ['fresh', undefined],
    ['existing', OWN],
    ['existing', SECOND],
    ['existing', undefined],
  ] as const)(
    'first phone stays mine without a prior device list (%s home, host login %s)',
    async (homeKind, hostLogin) => {
      const home = makeTempDir('station-first-phone-');
      await ensureStationHomeSchema(home);
      mkdirSync(join(home, 'config'), { recursive: true, mode: 0o700 });
      writeFileSync(
        join(home, 'config', 'app.json'),
        JSON.stringify({
          defaultModel: 'fixture:latest',
          builtinAgentEngineConnectionId: null,
        }),
      );
      if (homeKind === 'existing') {
        // An earlier Station wrote its identity but never paired a device.
        await new EnvironmentSecurityService({ homeDir: home }).initialize();
        rmSync(join(home, 'security', 'device-owner-review.json'));
      }
      expect(existsSync(join(home, 'security', 'environment.json'))).toBe(
        homeKind === 'existing',
      );
      expect(existsSync(join(home, 'security', 'paired-devices.json'))).toBe(
        false,
      );
      const first = await start(home);
      const pairing = security().devicePairing;
      const browser = pairing.mintDeviceSession({
        endpoint: 'http://localhost:31143',
        deviceName: 'Home browser',
        locality: 'home-possession',
        mintKind: 'ui-bootstrap',
      });
      const offer = pairing.createOffer({
        endpoint: 'https://station.example.test',
        scope: 'orchestration:read orchestration:operate terminal:operate',
      });
      const code = { offerId: offer.offerId, proof: offer.challenge };
      const request = pairing.requestPairing({
        ...code,
        deviceName: 'First phone',
        requesterPosition: 'off-box',
        source: 'tailnet',
        requester: { provider: 'tailscale-serve', login: OWN },
      });
      const cards = (
        await first.call('/api/attention', browser.credential)
      ).body.data.items.filter(
        (item: { source?: { requestId?: string } }) =>
          item.source?.requestId === request.requestId,
      );
      expect(cards).toMatchObject([
        {
          deviceOwner: 'ask',
          requesterLogin: OWN,
          viewerCanApprove: true,
        },
      ]);
      expect(
        (
          await first.call(
            `/api/pairing/requests/${request.requestId}/confirm`,
            browser.credential,
            { matchNumber: request.matchNumber, bindVerifiedIdentity: false },
          )
        ).status,
      ).toBe(200);
      const phone = pairing.exchange({ ...code, requestId: request.requestId });
      const check = async (station: typeof first) => {
        expect(await station.actsAsOwner(phone.credential)).toBe(true);
        expect(security().devicePairing.whoseLogin(OWN)).toBe('owners');
        expect(await station.questions()).toEqual([]);
        expect(await station.needsYou()).toEqual([]);
        expect(
          security()
            .devicePairing.listRequests()
            .filter((entry) => entry.status === 'pending'),
        ).toEqual([]);
      };
      await check(first);
      const before = seen.loginReads;
      await first.tailscaleOn(hostLogin);
      expect(seen.loginReads).toBeGreaterThan(before);
      expect(pairing.ownLogin()).toBe(hostLogin);
      await check(first);
      await runtime!.shutdown();
      runtime = undefined;
      seen.login = undefined;
      await check(await start(home));
    },
  );

  test.each(['ui-bootstrap', 'local-grant'] as const)(
    '%s can answer for a limited phone paired by code and the answer survives restart',
    async (mintKind) => {
      const home = await homeWith();
      await paired(home, { login: 'ben@example.test', untied: true });
      const phone = await paired(home, { limited: true });
      const station = await start(home);
      const host = security().devicePairing.mintDeviceSession({
        endpoint: 'http://localhost:31143',
        deviceName: 'Home',
        locality: 'home-possession',
        mintKind,
      });
      const inventory = await station.call(
        '/api/pairing/devices',
        host.credential,
      );
      expect(inventory.body.devices).toContainEqual(
        expect.objectContaining({
          id: phone.id,
          ownerConfirmation: 'unconfirmed',
          viewerCanAnswerOwner: true,
        }),
      );
      expect(
        (
          await station.call(
            `/api/pairing/devices/${phone.id}/owner`,
            host.credential,
            { decision: 'mine' },
          )
        ).status,
      ).toBe(200);
      const check = async (active: typeof station) => {
        expect(security().devicePairing.deviceOwner(phone.id)).toMatchObject({
          kind: 'operator',
          standing: 'narrowed',
        });
        expect(
          (await active.call('/scheduler/jobs', phone.credential)).status,
        ).toBe(200);
      };
      await check(station);
      await runtime!.shutdown();
      runtime = undefined;
      await check(await start(home));
    },
  );

  test('an unanswered phone cannot prepare access while it still works or after the host login arrives', async () => {
    const home = await homeWith();
    const login = 'ben@example.test';
    const ben = await paired(home, { login, untied: true });
    const limited = await paired(home, { login, untied: true });
    const byCode = await paired(home, {});
    const admin = await paired(home, { login: 'bob@example.test' });
    const watch = await paired(home, {
      login: 'bob@example.test',
      limited: true,
    });
    const tablet = await paired(home, { limited: true });
    const manager = await paired(home, { limited: true });
    const station = await start(home);
    const pairing = security().devicePairing;
    const endpoint = 'https://station.example.test';
    const scope = 'orchestration:read';
    const host = (mintKind: 'ui-bootstrap' | 'local-grant') =>
      pairing.mintDeviceSession({
        endpoint,
        deviceName: mintKind,
        locality: 'home-possession',
        mintKind,
      });
    const browser = host('ui-bootstrap');
    const app = host('local-grant');
    const inventory = await station.call(
      '/api/pairing/devices',
      browser.credential,
    );
    expect(inventory.body.loginAnswers).toContainEqual(
      expect.objectContaining({ login, decision: 'open' }),
    );
    expect(inventory.body.stationLogin).toBeNull();
    pairing.setDeviceScope(limited.id, [scope, 'access:approve'], {
      kind: 'presented-credential',
    });
    expect(
      pairing.identifyDevice(limited.credential)?.ownerConfirmation,
    ).toBeUndefined();
    const offer = (credential: string, approval: 'on-request' | 'on-create') =>
      station.call('/api/pairing/offers', credential, {
        endpoint,
        scope,
        approval,
      });
    const widen = (credential: string, id = tablet.id) =>
      station.call(`/api/pairing/devices/${id}/scope`, credential, {
        scope: ['orchestration:read', 'orchestration:operate'],
      });
    const refuse = async (phone: typeof ben, full: boolean) => {
      const pending = pairing.createOffer({ endpoint, scope });
      const request = pairing.requestPairing({
        offerId: pending.offerId,
        proof: pending.challenge,
        deviceName: 'New watch',
        requesterPosition: 'off-box',
      });
      const inbox = await station.call('/api/attention', phone.credential);
      if (inbox.status === 200) {
        const item = inbox.body.data.items.find(
          (item: { source?: { requestId?: string } }) =>
            item.source?.requestId === request.requestId,
        );
        expect.soft(item).toMatchObject({ viewerCanApprove: false });
      } else expect(inbox.status).toBe(403);
      const check = (response: Awaited<ReturnType<typeof station.call>>) => {
        expect.soft(response.status, JSON.stringify(response.body)).toBe(403);
        if (!pairing.ownLogin())
          expect.soft(response.body).toMatchObject({
            error: 'owner_login_unconfirmed',
            message: expect.stringContaining(
              'Answer that under Needs you on Station’s computer',
            ),
          });
      };
      check(
        await station.call(
          `/api/pairing/requests/${request.requestId}/confirm`,
          phone.credential,
          { matchNumber: request.matchNumber },
        ),
      );
      if (full) {
        check(await offer(phone.credential, 'on-request'));
        check(await offer(phone.credential, 'on-create'));
        check(await widen(phone.credential));
      }
      pairing.cancelOffer(pending.offerId);
    };
    expect(await station.actsAsOwner(ben.credential)).toBe(true);
    expect(await station.questions()).toContain(login);
    await refuse(ben, true);
    await refuse(limited, false);
    expect(pairing.whoseLogin(login)).toBe('open');
    await station.tailscaleOn(OWN);
    expect(pairing.ownLogin()).toBe(OWN);
    expect(await station.actsAsOwner(ben.credential)).toBe(false);
    await refuse(ben, true);
    await refuse(limited, false);
    pairing.setDeviceScope(
      app.device.id,
      [scope, 'orchestration:operate', 'access:manage', 'access:devices'],
      { kind: 'presented-credential' },
    );
    for (const { credential } of [browser, app, byCode]) {
      const result = await offer(credential, 'on-request');
      expect(result.status, JSON.stringify(result.body)).toBe(201);
      pairing.cancelOffer(result.body.offerId);
      expect((await widen(credential)).status).toBe(200);
      pairing.setDeviceScope(tablet.id, [scope], {
        kind: 'presented-credential',
      });
    }
    pairing.answerDeviceOwner(manager.id, 'owners');
    pairing.answerLogin('bob@example.test', 'anothers');
    await security().assignGroup(BOB, 'admin');
    for (const device of [manager, admin])
      pairing.setDeviceScope(
        device.id,
        [scope, 'orchestration:operate', 'access:devices'],
        { kind: 'presented-credential' },
      );
    expect((await widen(manager.credential)).status).toBe(200);
    const memberResult = await widen(admin.credential, watch.id);
    // Personal Stations reserve this address for the owner, even for
    // an administrator. The pairing service still admits a tied target.
    expect(memberResult).toMatchObject({
      status: 403,
      body: { code: 'station_owner_only' },
    });
    expect(
      pairing.setDeviceScope(watch.id, [scope, 'orchestration:operate'], {
        kind: 'device-access',
        credential: admin.credential,
      }).id,
    ).toBe(watch.id);
    expect((await widen(admin.credential)).status).toBe(403);
  });

  test.each(['login', 'device', 'approval'])(
    'a phone needs a confirmed sign-in for %s while Tailscale is silent and after it answers',
    async (target) => {
      const ben = 'ben@example.test';
      const home = await homeWith();
      const guest = await paired(home, { login: ben, untied: true });
      const phone = await paired(home, { login: OWN, untied: true });
      const byCode = await paired(home, {});
      const station = await start(home);
      const pairing = security().devicePairing;
      const browser = pairing.mintDeviceSession({
        endpoint: 'http://localhost:31143',
        deviceName: 'Home browser',
        locality: 'home-possession',
        mintKind: 'ui-bootstrap',
      });
      function pendingPhone() {
        const offer = pairing.createOffer({
          endpoint: 'https://station.example.test',
        });
        return pairing.requestPairing({
          offerId: offer.offerId,
          proof: offer.challenge,
          requesterPosition: 'off-box',
          deviceName: 'New phone',
        });
      }
      const pending = pendingPhone();
      const claim = async (credential: string, own = false) => {
        if (target === 'approval') {
          const request = own ? pendingPhone() : pending;
          return station.call(
            `/api/pairing/requests/${request.requestId}/confirm`,
            credential,
            {
              matchNumber: request.matchNumber,
              bindVerifiedIdentity: false,
            },
          );
        }
        if (target === 'login')
          return station.call('/api/pairing/logins/owner', credential, {
            login: own ? OWN : ben,
            decision: 'mine',
          });
        return station.call(
          `/api/pairing/devices/${own ? phone.id : guest.id}/owner`,
          credential,
          { decision: 'mine' },
        );
      };
      const refused = async () => {
        const result = await claim(guest.credential);
        expect(result.status, JSON.stringify(result.body)).toBe(403);
        expect(pairing.whoseLogin(ben)).toBe('open');
        expect(
          pairing
            .listRequests()
            .find((request) => request.requestId === pending.requestId)?.status,
        ).toBe('pending');
      };

      expect(pairing.ownLogin()).toBeUndefined();
      expect(pairing.credentialHasOwnerStanding(guest.credential)).toBe(true);
      expect(pairing.whoseLogin(ben)).toBe('open');
      await refused();
      const app = pairing.mintDeviceSession({
        endpoint: 'http://localhost:31143',
        deviceName: 'Station app',
        locality: 'home-possession',
        mintKind: 'local-grant',
      });
      for (const { credential } of [browser, byCode, app]) {
        const result = await claim(credential, true);
        expect(result.status, JSON.stringify(result.body)).toBe(200);
      }
      expect(pairing.ownLogin()).toBeUndefined();
      await station.tailscaleOn(OWN);
      expect(pairing.ownLogin()).toBe(OWN);
      await refused();
      if (target === 'approval')
        expect(await station.answer(OWN, 'mine')).toBe(200);
      expect(pairing.whoseLogin(OWN)).toBe('owners');
      const confirmed = await claim(phone.credential);
      expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
      if (target !== 'approval') expect(pairing.whoseLogin(ben)).toBe('owners');
    },
  );

  test('the browser on Station’s computer and the owner’s phone answer; a guest’s phone is refused', async () => {
    let phone = { id: '', credential: '' };
    let guest = { id: '', credential: '' };
    const home = await homeWith(async (path) => {
      // The owner's own phone, paired by code with full access.
      phone = await paired(path, {});
      guest = await paired(path, { login: SECOND, untied: true });
      chatOf(path, `human:tailscale-serve:${FIRST}`);
    });
    seen.login = OWN;
    const station = await start(home);
    expect(await station.questions()).toEqual(
      expect.arrayContaining([FIRST, SECOND]),
    );
    const browser = security().devicePairing.mintDeviceSession({
      endpoint: 'https://station.example.test',
      deviceName: 'Home browser',
      locality: 'home-possession',
      mintKind: 'ui-bootstrap',
    });
    const answer = (credential: string, login: string, decision: string) =>
      station.call('/api/pairing/logins/owner', credential, {
        login,
        decision,
      });

    // Somebody else's phone can't answer for the owner.
    expect((await answer(guest.credential, FIRST, 'mine')).status).toBe(403);
    expect(await station.questions()).toContain(FIRST);

    const fromBrowser = await answer(browser.credential, FIRST, 'keep');
    expect(fromBrowser.status, JSON.stringify(fromBrowser.body)).toBe(200);
    const fromPhone = await answer(phone.credential, SECOND, 'mine');
    expect(fromPhone.status, JSON.stringify(fromPhone.body)).toBe(200);
    expect(await station.questions()).toEqual([]);
  });
});

describe('owner answers through the running Station', {
  timeout: 60_000,
}, () => {
  const origin = 'http://localhost:31143';
  const consent = 'https://station.example.test:8443';
  const loginPath = '/api/pairing/logins/owner';
  const devicePath = '/api/pairing/devices/:deviceId/owner';
  const onePath = '/api/pairing/people/:principalId/tokens/:tokenId/keep';
  const takeOverPath = '/scheduler/jobs/:target/take-over';
  // The account provider dispatches this one behind POST /api/account-auth/*.
  const signOutPath = '/api/account-auth/sign-out';

  type Phone = Awaited<ReturnType<typeof paired>>;

  async function operatorCookie(phone: Phone) {
    const device = security().identifyDevice(phone.credential)!;
    expect(device.scope).toBe('orchestration:read');
    const { operatorPasskeys: enrollment, operatorSessions: sessions } =
      runtimeServices();
    const authenticator = new SoftwareAuthenticator();
    const opened = enrollment.createRequest({
      credential: phone.credential,
      deviceLabel: device.name,
      requester: {
        kind: 'paired-device',
        deviceId: device.id,
        pairedAt: device.createdAt,
        scope: device.scope,
      },
    });
    enrollment.confirm(opened.code, device.id);
    const registration = await enrollment.beginRegistration(
      opened.requestId,
      phone.credential,
    );
    await enrollment.finishRegistration(
      opened.requestId,
      phone.credential,
      authenticator.register(registration, { origin: consent }),
      'Owner',
    );
    const { options, ceremonyId } = await sessions.options(
      sessions.renderNonce(phone.credential),
      phone.credential,
    );
    let counter = 0;
    const { secret } = await sessions.complete(
      ceremonyId,
      phone.credential,
      authenticator.authenticate(options, {
        origin: consent,
        counter: ++counter,
      }),
    );
    return {
      cookie: `__Host-station-device=${phone.credential}; ${OPERATOR_SESSION_COOKIE}=${secret}`,
      deny: async (id: string) => {
        const { store, tenantId } = runtime!.consentChannel;
        const review = store.renderReview(tenantId, id);
        if (!review.ok) throw new Error(review.reason);
        const session = sessions.resolve(secret, phone.credential)!;
        return store.decide(
          tenantId,
          id,
          'denied',
          review.nonce,
          'operator-session',
          { sessionId: session.sessionId },
        );
      },
      approve: async (id: string, matchNumber?: string) => {
        const { store, tenantId } = runtime!.consentChannel;
        const review = store.renderReview(tenantId, id);
        if (!review.ok) throw new Error(review.reason);
        const session = sessions.resolve(secret, phone.credential)!;
        return store.decide(
          tenantId,
          id,
          'approved',
          review.nonce,
          'operator-passkey',
          {
            sessionId: session.sessionId,
            matchNumber,
            verify: (challenge) =>
              sessions.verifyStepUp(
                secret,
                phone.credential,
                authenticator.authenticate(sessions.stepUpOptions(challenge), {
                  origin: consent,
                  counter: ++counter,
                }),
                challenge,
              ),
          },
        );
      },
    };
  }

  // Leave two independent sign-ins in the home for the real account router.
  async function signIns(
    home: string,
    username = 'accountowner',
    other = username,
  ) {
    const { environmentId } = JSON.parse(
      readFileSync(join(home, 'security', 'environment.json'), 'utf8'),
    ) as { environmentId: string };
    const accounts = await loadLocalAccounts(
      { publicOrigin: origin },
      { stationId: environmentId, homeDirectory: home },
      { mayRegister: async () => true },
    );
    const account = async (path: string, name = username) => {
      const response = await accounts.service.handle(
        new Request(`${origin}/api/account-auth${path}`, {
          method: 'POST',
          headers: {
            Origin: origin,
            'Content-Type': 'application/json',
            ...(path === '/sign-up/username'
              ? { 'x-station-invitation': 'invitation' }
              : {}),
          },
          body: JSON.stringify({
            username: name,
            password: 'Account fixture password 12345',
          }),
        }),
        path,
      );
      expect(response.status).toBe(200);
      return response.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; ');
    };
    try {
      await account('/sign-up/username');
      if (other !== username) await account('/sign-up/username', other);
      return {
        here: await account('/sign-in/username'),
        elsewhere: await account('/sign-in/username', other),
      };
    } finally {
      await accounts.service.close();
    }
  }

  const login = 'work@example.test';
  const other = 'personal@example.test';
  const mine = 'mine@example.test';
  const keep = 'keep@example.test';

  async function arrange(surface: string) {
    const member = surface.startsWith('member');
    const limited =
      surface === 'limited phone' || surface === 'passkey on a limited phone';
    let phone!: Phone;
    let mineDevice!: Phone;
    let keepDevice!: Phone;
    const home = await homeWith(async (path) => {
      phone = await paired(
        path,
        member
          ? { login: 'bob@example.test' }
          : surface === 'unconfirmed phone'
            ? { login: 'guest@example.test', untied: true }
            : limited
              ? { limited: true }
              : {},
      );
      mineDevice = await paired(path, { login: mine });
      keepDevice = await paired(path, { login: keep });
      chatOf(path, `human:tailscale-serve:${login}`);
      chatOf(path, `human:tailscale-serve:${other}`);
    });
    const store = new PersonalTokenStore({
      securityDir: join(home, 'security'),
    });
    const waiting: { token: { id: string; name: string }; secret: string }[] =
      [];
    for (const name of ['Backup', 'Build', 'Deploy']) {
      const minted = await store.mint(
        {
          name,
          ownerPrincipalId: OPERATOR,
          scope: 'orchestration:read',
          expiresAt: null,
        },
        20,
      );
      if (!minted) throw new Error('Could not create a waiting token');
      waiting.push(minted);
    }
    const { here, elsewhere } = await signIns(home);
    vi.stubEnv('STATION_PROJECT_SHARING', '1');
    vi.stubEnv('STATION_LOCAL_ACCOUNTS', '1');
    vi.stubEnv('STATION_AUTHENTICATION_ORIGIN', origin);
    vi.stubEnv('STATION_TRUSTED_CONSENT_ORIGIN', consent);
    seen.login = 'owner@example.test';
    const station = await start(home);
    const pairing = security().devicePairing;
    const device = (phone: Phone) => pairing.identifyDevice(phone.credential)!;
    if (limited) {
      // A confirmed owner's phone, still limited to reading.
      pairing.answerDeviceOwner(phone.id, 'owners');
      expect(device(phone).ownerConfirmation).toBeUndefined();
      expect(device(phone).scope).toBe('orchestration:read');
    }
    if (surface === 'unconfirmed phone')
      expect(device(phone).ownerConfirmation).toBe('unconfirmed');
    if (member) {
      pairing.answerLogin('bob@example.test', 'anothers');
      expect(device(phone).principalBinding).toMatchObject({
        subject: 'bob@example.test',
      });
      const manages = surface === 'member with access:devices';
      if (manages) {
        // The Member group would strip the grant before it reached the person gate.
        await security().assignGroup(BOB, 'admin');
        pairing.setDeviceScope(
          phone.id,
          [
            'orchestration:read',
            'orchestration:operate',
            'terminal:operate',
            'access:devices',
          ],
          { kind: 'presented-credential' },
        );
      }
      expect(!!pairing.deviceAccessAdministrator(phone.credential)).toBe(
        manages,
      );
    }
    const agent = surface === 'agent with the app session';
    const browser = surface === 'station open';
    const app = surface === 'Station app' || agent;
    const { credential } =
      app || browser
        ? pairing.mintDeviceSession({
            endpoint: origin,
            deviceName: surface,
            locality: 'home-possession',
            mintKind: browser ? 'ui-bootstrap' : 'local-grant',
          })
        : phone;
    expect(pairing.verifyCredential(credential)).toBe(true);
    if (surface === 'full-access phone')
      expect(pairing.credentialHasOwnerStanding(credential)).toBe(true);
    const headers: Record<string, string> =
      surface === 'passkey on a limited phone'
        ? { Cookie: (await operatorCookie(phone)).cookie }
        : { Authorization: `Bearer ${credential}` };
    if (agent)
      headers[STATION_CONTROL_ORIGIN_HEADER] =
        STATION_CONTROL_ORIGIN_AGENT_TOOL;
    return {
      home,
      station,
      pairing,
      device,
      mineDevice,
      keepDevice,
      credential,
      headers,
      waiting,
      here,
      elsewhere,
    };
  }

  const request = (
    path: string,
    headers: Record<string, string>,
    body?: object,
  ) =>
    seen.app!.request(
      path,
      {
        headers: {
          ...headers,
          ...(body && { 'Content-Type': 'application/json' }),
        },
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
      },
      { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
    );
  // Node fetch has no cookie jar. Send this browser's cookies only when the
  // client's fetch mode permits it. The test proxy attests any Tailscale login.
  async function inBrowser<T>(
    cookie: string,
    login: string | undefined,
    act: () => Promise<T>,
    continuation?: string,
  ) {
    const transport = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        const req = new Request(input, init);
        if (new URL(req.url).origin !== origin) throw new Error(req.url);
        if (req.method === 'POST') req.headers.set('Origin', origin);
        req.headers.set('Sec-Fetch-Site', 'same-origin');
        if (req.credentials !== 'omit') req.headers.set('Cookie', cookie);
        if (continuation && req.method === 'POST')
          req.headers.set(APPLICATION_SESSION_HEADER, continuation);
        if (login) {
          req.headers.set(INTERNAL_API_TOKEN_HEADER, getInternalApiToken());
          req.headers.set(
            INTERNAL_INGRESS_IDENTITY_HEADER,
            Buffer.from(
              JSON.stringify({ provider: 'tailscale-serve', login }),
            ).toString('base64url'),
          );
        }
        const response = await seen.app!.request(req, undefined, {
          incoming: { socket: { remoteAddress: '127.0.0.1' } },
        } as never);
        if (req.credentials !== 'omit') {
          for (const header of response.headers.getSetCookie()) {
            const pair = header.split(';')[0]!;
            const prefix = pair.slice(0, pair.indexOf('=') + 1);
            const keep = cookie
              .split('; ')
              .filter((value) => !value.startsWith(prefix));
            if (pair !== prefix) keep.push(pair);
            cookie = keep.join('; ');
          }
        }
        return response;
      });
    try {
      return await act();
    } finally {
      transport.mockRestore();
    }
  }

  async function enterCode(offer: { offerId: string; challenge: string }) {
    const code = {
      endpoint: origin,
      offerId: offer.offerId,
      proof: offer.challenge,
    };
    const receipt = await requestDevicePairing({
      ...code,
      deviceName: 'New browser',
    });
    if (receipt.status === 'pending') return { receipt };
    const exchange = await exchangeDevicePairing({
      ...code,
      requestId: receipt.requestId,
      browserSession: true,
    });
    expect(exchange.browserSession).toBe(true);
    return { receipt, device: exchange.device };
  }

  async function browserWithAccount(username = 'guest', other = username) {
    const home = await homeWith();
    const { here, elsewhere } = await signIns(home, username, other);
    vi.stubEnv('STATION_PROJECT_SHARING', '1');
    vi.stubEnv('STATION_LOCAL_ACCOUNTS', '1');
    vi.stubEnv('STATION_AUTHENTICATION_ORIGIN', origin);
    const station = await start(home);
    const pairing = security().devicePairing;
    const offer = () =>
      pairing.createOffer({
        endpoint: origin,
        approval: 'on-create',
        scope: 'orchestration:read',
      });
    const headers = { Cookie: here, Origin: origin };
    const session = () => request('/api/account-auth/session', headers);
    expect((await session()).status).toBe(200);
    return { home, here, elsewhere, offer, pairing, headers, session, station };
  }

  test('a signed-in guest entering an advance code at home needs a number', async () => {
    const { here, offer } = await browserWithAccount();
    const { receipt } = await inBrowser(here, undefined, () =>
      enterCode(offer()),
    );
    expect(receipt).toMatchObject({
      source: 'pairing-code',
      status: 'pending',
      matchNumber: expect.stringMatching(/^\d{6}$/),
      accountCandidate: { subject: expect.any(String) },
    });
  });

  test('a code cannot override a device conflict, provider failure, duplicate cookies or a failed continuation', async () => {
    const { here, offer, pairing } = await browserWithAccount();
    const { credential } = pairing.mintDeviceSession({
      endpoint: origin,
      deviceName: 'Home browser',
      locality: 'home-possession',
      mintKind: 'ui-bootstrap',
    });
    const service = runtimeServices().localAccounts.service;
    const stale = service.describe().sessionCookies[0] + '=stale';
    const ask = (cookie: string, continuation?: string) =>
      inBrowser(cookie, undefined, () => enterCode(offer()), continuation);
    await expect(
      ask(here + '; station-device=' + credential),
    ).rejects.toMatchObject({
      code: 'account_identity_conflict',
      status: 403,
    });
    const provider = vi
      .spyOn(service['provider'], 'authenticate')
      .mockRejectedValueOnce(new Error('offline'));
    try {
      await expect(ask(stale)).rejects.toMatchObject({
        code: 'authentication_unavailable',
        status: 503,
      });
      expect(provider).toHaveBeenCalledOnce();
    } finally {
      provider.mockRestore();
    }
    await expect(ask(here + '; ' + stale)).rejects.toMatchObject({
      code: 'account_authentication_invalid',
      status: 401,
    });
    await expect(ask(stale, 'invalid')).rejects.toMatchObject({
      code: 'account_authentication_invalid',
      status: 401,
    });
    expect(pairing.listRequests()).toEqual([]);
  });

  test('a signed-out cookie does not block a code or identify a guest', async () => {
    const { here, offer, headers, session } = await browserWithAccount();
    expect((await request(signOutPath, headers, {})).status).toBe(200);
    expect((await session()).status).toBe(401);
    // Replay the cookie a browser still has after a sign-out elsewhere.
    const signedOut = await inBrowser(here, undefined, () =>
      enterCode(offer()),
    );
    expect(signedOut.receipt.status).toBe('confirmed');
    expect(signedOut.receipt.accountCandidate).toBeUndefined();
    expect(signedOut.device?.principalBinding).toBeUndefined();
  });

  test.each(['guest', 'owner'])(
    'a signed-in %s entering a code over Tailscale shows both identities',
    async (who) => {
      seen.login = 'owner@example.test';
      const login = who + '@example.test';
      const { here, offer, pairing } = await browserWithAccount(who);
      const { receipt } = await inBrowser(here, login, () =>
        enterCode(offer()),
      );
      expect(receipt).toMatchObject({
        source: 'tailnet',
        requester: { login },
        status: 'pending',
        matchNumber: expect.stringMatching(/^\d{6}$/),
        accountCandidate: { subject: expect.any(String) },
      });
      expect(pairing.listRequests()).toContainEqual(
        expect.objectContaining({
          requestId: receipt.requestId,
          accountCandidate: receipt.accountCandidate,
          requester: { provider: 'tailscale-serve', login },
        }),
      );
    },
  );

  const askForAccess = (cookie: string, login?: string) =>
    inBrowser(cookie, login, () =>
      requestCurrentStationAccess({
        endpoint: origin,
        deviceName: 'New browser',
        scope: FULL_DEVICE_ACCESS_SCOPE,
      }),
    );

  test.each([undefined, 'guest@example.test'])(
    'asking for access presents the signed-in account for review (Tailscale login %s)',
    async (login) => {
      const { here, station } = await browserWithAccount();
      const { service } = runtimeServices().localAccounts;
      const account = await service.authenticate(
        new Request(origin, { headers: { Cookie: here } }),
      );
      if (account.kind !== 'authenticated') throw new Error(account.kind);
      const candidate = {
        issuer: service.describe().issuer,
        subject: account.session.subject,
        displayName: account.session.displayName,
      };
      const receipt = await askForAccess(here, login);
      expect(receipt.matchNumber).toMatch(/^\d{6}$/);
      const list = await station.call('/api/pairing/requests');
      expect(list.status).toBe(200);
      expect(list.body.requests).toMatchObject([
        {
          requestId: receipt.requestId,
          status: 'pending',
          accountCandidate: candidate,
          ...(login
            ? {
                source: 'tailnet',
                requester: { provider: 'tailscale-serve', login },
              }
            : { source: 'same-origin' }),
        },
      ]);
      expect(list.body.requests[0]).not.toHaveProperty('deviceOwner');
      expect(list.body.requests[0]).not.toHaveProperty('requireAccountBinding');
      expect(receipt.accountCandidate).toEqual(candidate);
    },
  );

  async function browserAuthority() {
    const response = await fetch(`${origin}/api/auth/authority`);
    const body = (await response.json()) as {
      principal?: { id: string };
      error?: { code: string };
    };
    return {
      status: response.status,
      principal: body.principal?.id,
      error: body.error?.code,
    };
  }

  const signInGuest = () =>
    runAccountOperation(origin, '/sign-in/username', {
      username: 'guest',
      password: 'Account fixture password 12345',
    });

  async function accountId(cookie: string) {
    const { service } = runtimeServices().localAccounts;
    const account = await service.authenticate(
      new Request(origin, { headers: { Cookie: cookie } }),
    );
    if (account.kind !== 'authenticated') throw new Error(account.kind);
    return account.principal.id;
  }

  test.each([
    ['keeps the same account after account approval', 'guest', 'guest', true],
    ['keeps the same account after personal approval', 'guest', 'guest', false],
    ['changes accounts after account approval', 'guest', 'other', true],
    ['changes accounts after personal approval', 'guest', 'other', false],
    ['loses its cookie after account approval', 'guest', 'none', true],
    ['signs out after personal approval', 'guest', 'none', false],
    ['signs in after a request without an account', 'none', 'guest', false],
    ['stays signed out', 'none', 'none', false],
  ] as const)(
    'full access requested in a browser that %s',
    async (_change, atRequest, atExchange, bindAccountIdentity) => {
      const { here, elsewhere, station, pairing, headers } =
        await browserWithAccount(
          'guest',
          atExchange === 'other' ? 'anotherguest' : 'guest',
        );
      const guest = await accountId(here);
      const receipt = await askForAccess(atRequest === 'guest' ? here : '');
      const approval = await station.call(
        `/api/pairing/requests/${receipt.requestId}/confirm`,
        undefined,
        {
          matchNumber: receipt.matchNumber,
          ...(bindAccountIdentity ? { bindAccountIdentity: true } : {}),
        },
      );
      expect(approval.status, JSON.stringify(approval.body)).toBe(200);
      if (
        atRequest === 'guest' &&
        atExchange === 'none' &&
        !bindAccountIdentity
      )
        expect((await request(signOutPath, headers, {})).status).toBe(200);
      const cookie =
        atExchange === 'none' ? '' : atExchange === 'other' ? elsewhere : here;
      const current = cookie ? await accountId(cookie) : undefined;
      if (atExchange === 'other') expect(current).not.toBe(guest);

      await inBrowser(cookie, undefined, async () => {
        const { device, browserSession } = await exchangeDevicePairing({
          endpoint: origin,
          offerId: receipt.offerId,
          proof: receipt.proof,
          requestId: receipt.requestId,
          browserSession: true,
        });
        const initial = await browserAuthority();
        const owner = () => pairing.deviceOwner(device.id);
        const expectedOwner = bindAccountIdentity
          ? { kind: 'person', principalId: guest }
          : { kind: 'operator', standing: 'owner' };
        expect.soft(owner()).toEqual(expectedOwner);
        expect
          .soft(pairing.deviceHasOwnerStanding(device.id))
          .toBe(!bindAccountIdentity);
        expect.soft(browserSession).toBe(true);
        const signedOut = bindAccountIdentity
          ? {
              status: 401,
              principal: undefined,
              error: 'account_authentication_required',
            }
          : { status: 200, principal: OPERATOR };
        if (bindAccountIdentity && atExchange !== 'guest') {
          expect.soft(initial).toMatchObject(
            atExchange === 'none'
              ? signedOut
              : {
                  status: 401,
                  principal: undefined,
                  error: 'account_identity_conflict',
                },
          );
          if (cookie) {
            await runAccountOperation(origin, '/sign-out', {});
            expect.soft(await browserAuthority()).toMatchObject(signedOut);
          }
          await signInGuest();
          expect
            .soft(await browserAuthority())
            .toMatchObject({ status: 200, principal: guest });
        } else {
          expect
            .soft(initial)
            .toMatchObject({ status: 200, principal: current ?? OPERATOR });
        }
        if (cookie || bindAccountIdentity)
          await runAccountOperation(origin, '/sign-out', {});
        expect.soft(await browserAuthority()).toMatchObject(signedOut);
        expect(owner()).toEqual(expectedOwner);
        expect(pairing.deviceHasOwnerStanding(device.id)).toBe(
          !bindAccountIdentity,
        );
      });
    },
  );

  test('full access requested in a browser that signs out after account approval and retries', async () => {
    const { here, station, pairing, headers } = await browserWithAccount();
    const guest = await accountId(here);
    const receipt = await askForAccess(here);
    const approval = await station.call(
      `/api/pairing/requests/${receipt.requestId}/confirm`,
      undefined,
      { matchNumber: receipt.matchNumber, bindAccountIdentity: true },
    );
    expect(approval.status, JSON.stringify(approval.body)).toBe(200);
    expect((await request(signOutPath, headers, {})).status).toBe(200);
    const devices = pairing.listDevices();
    await inBrowser('', undefined, async () => {
      const attempt = () =>
        exchangeDevicePairing({
          endpoint: origin,
          offerId: receipt.offerId,
          proof: receipt.proof,
          requestId: receipt.requestId,
          browserSession: true,
        }).catch((error: unknown) => error);
      const first = await attempt();
      const signedOut = await browserAuthority();
      await signInGuest();
      const account = await getAccountSession(origin);
      const retry = await attempt();
      const signedIn = await browserAuthority();
      await runAccountOperation(origin, '/sign-out', {});
      const after = await browserAuthority();
      expect
        .soft(first)
        .toMatchObject({ status: 409, code: 'person_binding_unavailable' });
      expect
        .soft(retry)
        .toMatchObject({ status: 409, code: 'person_binding_unavailable' });
      expect
        .soft(signedOut)
        .toMatchObject({ status: 401, principal: undefined });
      expect.soft(account?.principal.id).toBe(guest);
      expect
        .soft(signedIn)
        .toMatchObject({ status: 401, principal: undefined });
      expect.soft(after).toMatchObject({ status: 401, principal: undefined });
      expect(pairing.listDevices()).toEqual(devices);
    });
  });

  test('asking for access with an ended session leaves the account out', async () => {
    const { here, headers, session, pairing } = await browserWithAccount();
    expect((await request(signOutPath, headers, {})).status).toBe(200);
    expect((await session()).status).toBe(401);
    const receipt = await askForAccess(here);
    expect(receipt.accountCandidate).toBeUndefined();
    const [pending] = pairing.listRequests();
    expect(pending).toMatchObject({
      requestId: receipt.requestId,
      status: 'pending',
    });
    expect(pending?.accountCandidate).toBeUndefined();
  });

  test('asking for access refuses conflicting cookies and an unavailable account provider', async () => {
    const { here, pairing } = await browserWithAccount();
    const { service } = runtimeServices().localAccounts;
    const stale = service.describe().sessionCookies[0] + '=stale';
    await expect(askForAccess(here + '; ' + stale)).rejects.toMatchObject({
      code: 'account_authentication_invalid',
      status: 401,
    });
    const provider = vi
      .spyOn(service['provider'], 'authenticate')
      .mockRejectedValueOnce(new Error('offline'));
    try {
      await expect(askForAccess(stale)).rejects.toMatchObject({
        code: 'authentication_unavailable',
        status: 503,
      });
      expect(provider).toHaveBeenCalledOnce();
    } finally {
      provider.mockRestore();
    }
    expect(pairing.listRequests()).toEqual([]);
  });

  test.each(['paired', 'waiting', 'station open'] as const)(
    'entering an advance code with a %s cookie keeps the old device separate',
    async (surface) => {
      const home = await homeWith();
      const phone = await paired(home, { limited: true });
      await paired(home, { login: 'guest@example.test' });
      const station = await start(home);
      const pairing = security().devicePairing;
      if (surface === 'paired') pairing.answerDeviceOwner(phone.id, 'owners');
      const browser =
        surface === 'station open'
          ? pairing.mintDeviceSession({
              endpoint: origin,
              deviceName: 'Home browser',
              locality: 'home-possession',
              mintKind: 'ui-bootstrap',
            })
          : undefined;
      const oldId = browser?.device.id ?? phone.id;
      const oldCredential = browser?.credential ?? phone.credential;
      const oldOwner = pairing.deviceOwner(oldId);
      expect(oldOwner?.kind).toBe(
        surface === 'waiting' ? 'unconfirmed' : 'operator',
      );
      const opened = await station.call(
        '/api/pairing/offers',
        browser?.credential ?? station.credential,
        {
          endpoint: origin,
          approval: 'on-create',
          scope: 'orchestration:read',
        },
      );
      expect(opened.status).toBe(201);
      const { receipt, device } = await inBrowser(
        `station-device=${oldCredential}`,
        undefined,
        () => enterCode(opened.body),
      );
      expect(receipt).toMatchObject({
        status: 'confirmed',
        source: 'pairing-code',
      });
      expect(receipt.accountCandidate).toBeUndefined();
      expect(device!.id).not.toBe(oldId);
      expect(pairing.deviceOwner(device!.id)).toEqual({
        kind: 'operator',
        standing: 'narrowed',
      });
      expect(pairing.identifyDevice(oldCredential)?.id).toBe(oldId);
      expect(pairing.deviceOwner(oldId)).toEqual(oldOwner);
    },
  );

  // Forward the SDK's own approval POST as the browser, phone or pinned CLI.
  async function approveLogin(
    pending: { requestId: string; matchNumber?: string },
    headers: Record<string, string>,
    pin?: string,
  ) {
    const transport = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        const req = new Request(input, init);
        req.headers.set('Origin', origin);
        for (const [name, value] of Object.entries(headers))
          req.headers.set(name, value);
        const send = () =>
          seen.app!.request(req, undefined, {
            incoming: { socket: { remoteAddress: '127.0.0.1' } },
          } as never);
        if (!pin) return send();
        markPinnedHostRequest(req, pin);
        return runInPinnedHostScope(pin, send);
      });
    setClientCredentialResolver(() => ({ origin }));
    try {
      await confirmDevicePairingRequest(
        {
          requestId: pending.requestId,
          matchNumber: pending.matchNumber!,
          bindVerifiedIdentity: true,
        },
        origin,
      );
    } finally {
      setClientCredentialResolver(undefined);
      transport.mockRestore();
    }
  }

  test.each(['station open', 'confirmed phone'])(
    '%s can approve the verified login beside an account while Tailscale is silent',
    async (surface) => {
      // This fixture starts the runtime without the launcher's identity inputs.
      vi.stubEnv('STATION_INSTANCE_ID', 'test-station');
      vi.stubEnv('STATION_BOOT_ID', randomUUID());
      vi.stubEnv(
        'STATION_BUILD_SHA',
        '0123456789abcdef0123456789abcdef01234567',
      );
      const { home, here, pairing, offer } = await browserWithAccount();
      const browser = surface === 'station open';
      const { credential } = pairing.mintDeviceSession({
        endpoint: origin,
        deviceName: surface,
        ...(browser && {
          locality: 'home-possession' as const,
          mintKind: 'ui-bootstrap' as const,
        }),
      });
      if (browser)
        expect(pairing.isHostBrowserSessionCredential(credential)).toBe(true);
      else expect(pairing.credentialHasOwnerStanding(credential)).toBe(true);
      expect(pairing.ownLogin()).toBeUndefined();
      const login = 'guest@example.test';
      const code = offer();
      const { receipt } = await inBrowser(here, login, () => enterCode(code));
      expect(receipt).toMatchObject({
        status: 'pending',
        requester: { login },
        accountCandidate: { subject: expect.any(String) },
      });
      const headers: Record<string, string> = browser
        ? { Cookie: 'station-device=' + credential }
        : { Authorization: 'Bearer ' + credential };
      // The same surface still cannot bind the account.
      const denied = await request(
        '/api/pairing/requests/' + receipt.requestId + '/confirm',
        { ...headers, Origin: origin },
        { matchNumber: receipt.matchNumber, bindAccountIdentity: true },
      );
      expect(denied.status).toBe(403);
      await approveLogin(receipt, headers);
      const approved = await inBrowser(here, login, async () => {
        const result = await exchangeDevicePairing({
          endpoint: origin,
          offerId: code.offerId,
          proof: code.challenge,
          requestId: receipt.requestId,
          browserSession: true,
        });
        expect(result.browserSession).toBe(true);
        const owner = () => pairing.deviceOwner(result.device.id);
        const person = {
          kind: 'person',
          principalId: 'human:tailscale-serve:' + login,
        };
        expect(owner()).toEqual(person);
        const read = (path: string) =>
          fetch(origin + path, { credentials: 'include' });
        const conflict = await read('/api/system/identity');
        expect(conflict.status).toBe(401);
        expect(await conflict.json()).toMatchObject({
          error: { code: 'account_identity_conflict' },
          details: { accountSignOutHelps: true },
        });
        await runAccountOperation(origin, '/sign-out', {});
        expect((await read('/api/system/identity')).status).toBe(200);
        const access = await read('/api/auth/authority');
        expect(access.status).toBe(200);
        expect(await access.json()).toMatchObject({
          principal: { id: person.principalId },
          grant: { grantedScopes: ['orchestration:read'] },
        });
        expect(owner()).toEqual(person);
        expect(pairing.ownLogin()).toBeUndefined();
        return { id: result.device.id, person };
      });
      await runtime!.shutdown();
      runtime = undefined;
      await start(home);
      expect(security().devicePairing.deviceOwner(approved.id)).toEqual(
        approved.person,
      );
    },
  );

  function pinnedCli(pairing: DevicePairingService) {
    const pin = 'p'.repeat(43);
    const cli = pairing.mintDeviceSession({
      endpoint: origin,
      deviceName: 'cli-host',
      clientInstanceId: randomUUID(),
      locality: 'home-possession',
      mintKind: 'cli-host',
      hostEnrollment: { pin, deviceKey: 'k'.repeat(87) },
    });
    pairing.setDeviceScope(
      cli.device.id,
      [
        'orchestration:read',
        'orchestration:operate',
        'terminal:operate',
        'access:devices',
      ],
      { kind: 'presented-credential' },
    );
    runInPinnedHostScope(pin, () => {
      expect(pairing.deviceAccessAdministrator(cli.credential)?.id).toBe(
        cli.device.id,
      );
    });
    return { pin, credential: cli.credential };
  }

  test('a pinned CLI cannot answer for a login or a device', async () => {
    const { pairing, mineDevice } = await arrange('cli-host');
    const { pin, credential } = pinnedCli(pairing);
    const send = (path: string, body?: object) => {
      const req = new Request(new URL(path, origin), {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: 'Bearer ' + credential,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      markPinnedHostRequest(req, pin);
      return runInPinnedHostScope(pin, () =>
        seen.app!.fetch(req, {
          incoming: { socket: { remoteAddress: '127.0.0.1' } },
        } as never),
      );
    };
    const inventory = await send('/api/pairing/devices');
    expect(inventory.status).toBe(200);
    const list = await inventory.json();
    expect(list).not.toHaveProperty('loginAnswers');
    expect(list).toMatchObject({
      devices: expect.arrayContaining([
        expect.objectContaining({
          id: mineDevice.id,
          viewerCanAnswerOwner: false,
        }),
      ]),
    });
    const post = async (path: string, body: object) =>
      (await send(path, body)).status;
    expect([
      await post(loginPath, { login, decision: 'mine' }),
      await post(devicePath.replace(':deviceId', mineDevice.id), {
        decision: 'mine',
      }),
    ]).toEqual([403, 403]);
  });

  test.each([
    'cli-host',
    'limited phone',
    'unconfirmed phone',
    'member without access:devices',
    'agent with the app session',
    'passkey on a limited phone',
  ])(
    '%s cannot approve a verified login beside an account',
    async (surface) => {
      const { here, headers, pairing } = await arrange(surface);
      const cli = surface === 'cli-host' ? pinnedCli(pairing) : undefined;
      if (cli) headers.Authorization = 'Bearer ' + cli.credential;
      const offer = pairing.createOffer({
        endpoint: origin,
        approval: 'on-create',
        scope: 'orchestration:read',
      });
      const { receipt } = await inBrowser(here, 'someone@example.test', () =>
        enterCode(offer),
      );
      expect(receipt).toMatchObject({
        status: 'pending',
        accountCandidate: { subject: expect.any(String) },
        source: 'tailnet',
      });
      await expect(
        approveLogin(receipt, headers, cli?.pin),
      ).rejects.toMatchObject({
        status:
          surface === 'passkey on a limited phone'
            ? 400
            : expect.toBeOneOf([401, 403]),
      });
      expect(pairing.listRequests()).toContainEqual(
        expect.objectContaining({
          requestId: receipt.requestId,
          status: 'pending',
        }),
      );
    },
  );

  function connectAs(credential: string) {
    const app = seen.app!;
    setClientCredentialResolver(() => ({ credential, origin }));
    const transport = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) =>
        app.request(
          new Request(input, init),
          {},
          {
            incoming: { socket: { remoteAddress: '127.0.0.1' } },
          },
        ),
      );
    onTestFinished(() => {
      transport.mockRestore();
      setClientCredentialResolver(undefined);
    });
    return (path: string, init?: RequestInit) =>
      authenticatedFetch(origin + path, init);
  }

  test('pairing review saves both choices for the verified sign-in', async () => {
    seen.login = 'owner@example.test';
    const station = await start(await homeWith());
    connectAs(station.credential);
    const pairing = security().devicePairing;
    for (const [name, bindVerifiedIdentity, answer] of [
      [mine, false, 'owners'],
      [keep, true, 'anothers'],
    ] as const) {
      const pending = askAs(name);
      expect(pairing.whoseLogin(name)).toBe('open');
      if (pending.status !== 'pending')
        throw new Error('Expected a number to confirm');
      await confirmDevicePairingRequest(
        {
          requestId: pending.requestId,
          matchNumber: pending.matchNumber,
          bindVerifiedIdentity,
        },
        origin,
      );
      const { device } = pending.exchange();
      expect(pairing.whoseLogin(name)).toBe(answer);
      expect(device.principalBinding?.subject).toBe(
        bindVerifiedIdentity ? name : undefined,
      );
    }
  });

  test.each(['Devices', 'People'] as const)(
    '%s can claim a sign-in and then return it to its person',
    async (surface) => {
      const home = await homeWith();
      const phone = await paired(home, { login: mine });
      seen.login = 'owner@example.test';
      const station = await start(home);
      const send = connectAs(station.credential);
      const pairing = security().devicePairing;
      expect(pairing.whoseLogin(mine)).toBe('open');
      for (const [decision, answer] of [
        ['mine', 'owners'],
        ['keep', 'anothers'],
      ] as const) {
        if (surface === 'Devices')
          expect((await answerSignIn(send, mine, decision)).status).toBe(200);
        else await answerLoginOwner(mine, decision === 'mine', origin);
        expect(pairing.whoseLogin(mine)).toBe(answer);
        expect(await station.actsAsOwner(phone.credential)).toBe(
          decision === 'mine',
        );
      }
    },
  );

  test('Devices checks and saves the computer’s sign-in after startup', async () => {
    const home = await homeWith();
    await paired(home, { login: mine, untied: true });
    const station = await start(home);
    const send = connectAs(station.credential);
    const pairing = security().devicePairing;
    expect(pairing.ownLogin()).toBeUndefined();
    seen.login = 'owner@example.test';
    seen.loginClockOffset += 86_400_000;
    expect(await checkStationLogin(send)).toBe(seen.login);
    expect(pairing.ownLogin()).toBe(seen.login);
  });

  test('Devices confirms a phone and saves the choice for its sign-in', async () => {
    const home = await homeWith();
    const phone = await paired(home, { login: mine });
    seen.login = 'owner@example.test';
    const station = await start(home);
    const send = connectAs(station.credential);
    const pairing = security().devicePairing;
    expect(pairing.whoseLogin(mine)).toBe('open');
    expect((await answerDeviceOwner(send, phone.id, 'mine')).status).toBe(200);
    expect(pairing.whoseLogin(mine)).toBe('owners');
    expect(await station.actsAsOwner(phone.credential)).toBe(true);
  });

  test('without the app, the owner answers “Is <sign-in> you?” at the terminal by typing its name', async () => {
    const home = await homeWith();
    const phone = await paired(home, { login: mine });
    seen.login = 'owner@example.test';
    const station = await start(home);
    const pairing = security().devicePairing;
    expect(pairing.whoseLogin(mine)).toBe('open');
    expect(await station.actsAsOwner(phone.credential)).toBe(false);
    const printed: string[] = [];
    // The real dispatcher, its loopback proof and this home's operator
    // credential, answered by this Station's own routes.
    const cli = (
      args: string[],
      person: { atTerminal?: boolean; types?: string } = {},
    ) =>
      runEnvironmentCommand(
        ['people', ...args, '--api-base=http://127.0.0.1:31143'],
        {
          projectHome: home,
          request: (async (_base: string, path: string, init?: RequestInit) => {
            const response = await seen.app!.request(path, init ?? {}, {
              incoming: { socket: { remoteAddress: '127.0.0.1' } },
            } as never);
            const body = (await response.json().catch(() => undefined)) as any;
            if (!response.ok)
              throw Object.assign(new Error(`HTTP ${response.status}`), {
                status: response.status,
                code: body?.error?.code ?? body?.error,
              });
            return body;
          }) as never,
          stdout: (line: string) => printed.push(line),
          stderr: () => {},
          isInteractive: person.atTerminal === true,
          readNumber: async () => person.types ?? '',
        },
      );

    await cli(['sign-ins']);
    expect(printed.join('\n')).toContain(`${mine}  not answered`);
    // A script, a wrong name, and Station's own agent tool change nothing.
    await expect(cli(['mine', mine])).rejects.toThrow(/needs a terminal/);
    await expect(
      cli(['mine', mine], { atTerminal: true, types: 'mine' }),
    ).rejects.toThrow(/That isn’t/);
    const asAgentTool = await station.call(
      '/api/pairing/logins/owner',
      station.credential,
      { login: mine, decision: 'mine' },
      { [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL },
    );
    expect(asAgentTool.status).toBe(403);
    expect(pairing.whoseLogin(mine)).toBe('open');
    expect(await station.actsAsOwner(phone.credential)).toBe(false);

    // The owner at the terminal types the name: the older phone opens.
    await cli(['mine', mine], { atTerminal: true, types: mine });
    expect(pairing.whoseLogin(mine)).toBe('owners');
    expect(await station.actsAsOwner(phone.credential)).toBe(true);
    expect(printed.at(-1)).toBe(
      `“${mine}” is yours now: everything under it acts as you.`,
    );
  });

  test.each(['one', 'two'] as const)(
    'People keeps the selected waiting tokens, one at a time (%s)',
    async (count) => {
      const { pairing, credential, waiting } = await arrange('Station app');
      connectAs(credential);
      const ids = waiting.map(({ token }) => token.id);
      const working = () =>
        waiting.map(({ secret }) => pairing.verifyCredential(secret));
      expect(working()).toEqual([false, false, false]);
      if (count === 'one')
        await keepStationPersonToken(OPERATOR, ids[0]!, origin);
      else
        for (const id of ids.slice(1))
          await keepStationPersonToken(OPERATOR, id, origin);
      expect(working()).toEqual(
        count === 'one' ? [true, false, false] : [false, true, true],
      );
      expect(
        pairing
          .tokensWaitingForOwner()
          .map(({ id }) => id)
          .sort(),
      ).toEqual((count === 'one' ? ids.slice(1) : ids.slice(0, 1)).sort());
    },
  );

  test('without the app, the command line lists, keeps and revokes waiting tokens with the operator credential', async () => {
    const { home, pairing, headers, waiting } = await arrange('station open');
    // The browser `station open` opened can't read People (by design)…
    expect((await request('/api/pairing/people', headers)).status).toBe(403);
    // …so the owner without the app uses the terminal on Station's computer:
    // the real dispatcher, its loopback proof and the operator credential of
    // this home, answered by this Station's own routes.
    const printed: string[] = [];
    const cli = (
      args: string[],
      person: { atTerminal?: boolean; answers?: boolean } = {},
    ) =>
      runEnvironmentCommand([...args, '--api-base=http://127.0.0.1:31143'], {
        projectHome: home,
        request: (async (_base: string, path: string, init?: RequestInit) => {
          const response = await seen.app!.request(path, init ?? {}, {
            incoming: { socket: { remoteAddress: '127.0.0.1' } },
          } as never);
          const body = (await response.json().catch(() => undefined)) as any;
          if (!response.ok)
            throw Object.assign(new Error(`HTTP ${response.status}`), {
              status: response.status,
              code: body?.error?.code ?? body?.error,
            });
          return body;
        }) as never,
        stdout: (line: string) => printed.push(line),
        stderr: () => {},
        isInteractive: person.atTerminal === true,
        confirm: async () => person.answers === true,
      });
    const ids = waiting.map(({ token }) => token.id);
    const works = () =>
      waiting.map(({ secret }) => pairing.verifyCredential(secret));
    const listed = () =>
      pairing.listPersonalTokens(OPERATOR).map(({ id }) => id);
    expect(works()).toEqual([false, false, false]);

    await cli(['people']);
    const list = printed.join('\n');
    for (const name of ['Backup', 'Build', 'Deploy'])
      expect(list).toContain(name);
    expect(list).toContain(
      '3 tokens wait for you. Keep one with: station environment people keep <token-id>',
    );
    // Never several with one answer.
    expect(list).not.toContain('--waiting');

    // Nobody at the terminal and no --force: nothing is kept.
    await expect(cli(['people', 'keep', ids[0]!])).rejects.toThrow(
      /needs a person at the terminal/,
    );
    expect(works()).toEqual([false, false, false]);
    await cli(['people', 'keep', ids[0]!], { atTerminal: true, answers: true });
    expect(works()).toEqual([true, false, false]);

    // Revoking asks first; "no" leaves it, --force revokes.
    await cli(['people', 'revoke', ids[1]!], {
      atTerminal: true,
      answers: false,
    });
    expect(listed()).toContain(ids[1]);
    await cli(['people', 'revoke', ids[1]!, '--force']);
    expect(listed()).not.toContain(ids[1]);
    expect(pairing.verifyCredential(waiting[1]!.secret)).toBe(false);

    // Keeping has no --force and no "all": one token, a person answering.
    for (const args of [
      ['people', 'keep', ids[2]!, '--force'],
      ['people', 'keep', '--waiting'],
    ])
      await expect(cli(args), args.join(' ')).rejects.toThrow(/Usage/);
    expect(works()).toEqual([true, false, false]);
    await cli(['people', 'keep', ids[2]!], {
      atTerminal: true,
      answers: true,
    });
    expect(works()).toEqual([true, false, true]);
    expect(printed.at(-1)).toBe(
      'Kept “Deploy” of This Station’s owner. Anything using it works again.',
    );
    expect(pairing.tokensWaitingForOwner()).toEqual([]);
  });

  test('the desktop can confirm its own device only through the pinned listener', async () => {
    const home = await homeWith();
    writeFileSync(
      join(home, 'config', 'feature-previews.json'),
      JSON.stringify({ 'pinned-local-host': { enabled: true } }),
    );
    const plain = await listenOnLoopback();
    seen.login = 'owner@example.test';
    await start(home);
    const desktop = await enrollWithPinnedHost({
      home,
      purpose: 'desktop',
      clientId: randomUUID(),
      deviceName: 'Station app',
    });
    const pending = askAs(mine);
    const host = resolvePinnedHost(home);
    const approval = {
      method: 'POST',
      path: pending.path,
      body: JSON.stringify({
        matchNumber: pending.matchNumber,
        bindVerifiedIdentity: false,
      }),
    };
    const refused = await fetch(plain() + pending.path, {
      method: approval.method,
      headers: {
        Authorization: `Bearer ${desktop.credential}`,
        'Content-Type': 'application/json',
      },
      body: approval.body,
    });
    expect(refused.status).toBe(401);
    expect(
      (await appRequest(host, desktop, approval, { proof: false })).status,
    ).toBe(403);
    expect(pending.exchange).toThrow('request_not_confirmed');
    const list = await appRequest(host, desktop, {
      method: 'GET',
      path: '/api/pairing/requests',
    });
    expect(list.status).toBe(200);
    expect(list.body.requests).toContainEqual(
      expect.objectContaining({
        requestId: pending.requestId,
        numberEntry: 'here',
        deviceOwner: 'ask',
      }),
    );
    const inbox = await appRequest(host, desktop, {
      method: 'GET',
      path: '/api/attention',
    });
    expect(inbox.status).toBe(200);
    expect(inbox.body.data.items).toContainEqual(
      expect.objectContaining({
        source: expect.objectContaining({ requestId: pending.requestId }),
        requesterLogin: mine,
        deviceOwner: 'ask',
        viewerCanApprove: true,
        numberEntry: 'here',
      }),
    );
    const approved = await appRequest(host, desktop, approval);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const { device } = pending.exchange();
    expect(security().devicePairing.deviceOwner(device.id)?.kind).toBe(
      'operator',
    );
  });

  test('the card and the request list offer both answers only to current owner surfaces', async () => {
    const home = await homeWith();
    const phone = await paired(home, { login: mine, untied: true });
    const limited = await paired(home, { limited: true });
    const guest = await paired(home, { login: keep, untied: true });
    seen.login = 'owner@example.test';
    const station = await start(home);
    const pairing = security().devicePairing;
    expect(await station.answer(mine, 'mine')).toBe(200);
    pairing.answerDeviceOwner(limited.id, 'owners');
    pairing.setDeviceApprovalAuthority(limited.id, true, {
      kind: 'presented-credential',
    });
    const bearer = (credential: string) => ({
      Authorization: `Bearer ${credential}`,
    });
    const local = (mintKind: 'ui-bootstrap' | 'local-grant' | 'desktop-host') =>
      bearer(
        pairing.mintDeviceSession({
          endpoint: origin,
          deviceName: mintKind,
          locality: 'home-possession',
          mintKind,
          ...(mintKind === 'desktop-host'
            ? {
                clientInstanceId: randomUUID(),
                hostEnrollment: {
                  pin: 'p'.repeat(43),
                  deviceKey: 'k'.repeat(87),
                },
              }
            : {}),
        }).credential,
      );
    const token = await pairing.mintPersonalToken({
      name: 'Test',
      ownerPrincipalId: OPERATOR,
      expiresAt: null,
      scope: 'orchestration:read',
    });
    const app = local('local-grant');
    const cases: [string, Record<string, string>, boolean][] = [
      ['operator', bearer(station.credential), true],
      ['browser', local('ui-bootstrap'), true],
      ['app', app, true],
      ['unsigned desktop', local('desktop-host'), false],
      ['owner', bearer(phone.credential), true],
      ['limited', bearer(limited.credential), false],
      ['waiting', bearer(guest.credential), false],
      ['token', bearer(token.secret), false],
      [
        'internal',
        {
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_PROXY_CALLER_HEADER]: 'local',
        },
        false,
      ],
      [
        'agent',
        {
          ...app,
          [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL,
        },
        false,
      ],
    ];
    for (const [surface, headers, allowed] of cases) {
      const send = (path: string, body?: object) => {
        if (surface !== 'unsigned desktop') return request(path, headers, body);
        const incoming = new Request(new URL(path, origin), {
          headers: {
            ...headers,
            ...(body && { 'Content-Type': 'application/json' }),
          },
          ...(body && { method: 'POST', body: JSON.stringify(body) }),
        });
        const pin = 'p'.repeat(43);
        markPinnedHostRequest(incoming, pin);
        return runInPinnedHostScope(pin, () =>
          seen.app!.fetch(incoming, {
            incoming: { socket: { remoteAddress: '127.0.0.1' } },
          } as never),
        );
      };
      for (const bindVerifiedIdentity of [true, false]) {
        const name = `${surface}-${bindVerifiedIdentity}@example.test`;
        const pending = askAs(name);
        const list = await send('/api/pairing/requests');
        const appReplies = pairingReplies(
          name,
          pending.deviceName,
          'ask',
          'app',
          pending,
        );
        if (surface === 'app')
          expect({
            status: list.status,
            body: await list.clone().json(),
          }).toEqual(appReplies.list);
        if (allowed) expect(list.status, surface).toBe(200);
        if (list.ok) {
          const { requests } = (await list.json()) as {
            requests: { requestId: string; deviceOwner?: string }[];
          };
          const row = requests.find(
            (item) => item.requestId === pending.requestId,
          );
          expect
            .soft(row?.deviceOwner, surface)
            .toBe(allowed ? 'ask' : 'operator-required');
        } else expect([401, 403], surface).toContain(list.status);
        const inbox = await send('/api/attention');
        if (allowed) expect(inbox.status, surface).toBe(200);
        if (inbox.ok) {
          const { data } = (await inbox.json()) as {
            data: {
              items: {
                source?: { requestId?: string };
                deviceOwner?: string;
              }[];
            };
          };
          const item = data.items.find(
            (item) => item.source?.requestId === pending.requestId,
          );
          if (surface === 'app')
            expect(item).toEqual(
              approvalCard(
                name,
                pending.requestId,
                pending.deviceName,
                new Date(pending.createdAt).toISOString(),
              ),
            );
          if (allowed)
            expect.soft(item, surface).toMatchObject({
              requesterLogin: name,
              deviceOwner: 'ask',
              viewerCanApprove: true,
              numberEntry: 'here',
            });
          else expect(item?.deviceOwner, surface).not.toBe('ask');
        } else expect([401, 403], surface).toContain(inbox.status);
        const approved = await send(pending.path, {
          matchNumber: pending.matchNumber,
          bindVerifiedIdentity,
        });
        if (surface === 'app')
          expect({
            status: approved.status,
            body: await approved.clone().json(),
          }).toEqual(
            appReplies.confirmed(
              bindVerifiedIdentity,
              expect.any(String),
              expect.any(Number),
            ),
          );
        if (!allowed) {
          expect.soft([401, 403], surface).toContain(approved.status);
          expect.soft(pairing.whoseLogin(name), surface).toBe('open');
          expect
            .soft(pending.exchange, surface)
            .toThrow('request_not_confirmed');
          pairing.cancelOffer(pending.offerId);
          continue;
        }
        expect
          .soft(approved.status, surface + (await approved.text()))
          .toBe(200);
        if (!approved.ok) continue;
        const { device } = pending.exchange();
        if (bindVerifiedIdentity)
          expect(device.principalBinding).toMatchObject({
            subject: name,
            approvedBy: OPERATOR,
          });
        else expect(device.principalBinding).toBeUndefined();
        expect(pairing.whoseLogin(name)).toBe(
          bindVerifiedIdentity ? 'anothers' : 'owners',
        );
        expect(await station.questions()).not.toContain(name);
      }
    }
    const last = askAs('last@example.test');
    const list = await station.call('/api/pairing/requests', phone.credential);
    expect(list.body.requests).toContainEqual(
      expect.objectContaining({
        requestId: last.requestId,
        deviceOwner: 'ask',
      }),
    );
    pairing.setDeviceScope(phone.id, ['orchestration:read', 'access:approve'], {
      kind: 'presented-credential',
    });
    for (const bindVerifiedIdentity of [true, false]) {
      expect(
        (
          await request(last.path, bearer(phone.credential), {
            matchNumber: last.matchNumber,
            bindVerifiedIdentity,
          })
        ).status,
      ).toBe(403);
    }
    expect(last.exchange).toThrow('request_not_confirmed');
  });

  test('a passkey session cannot answer at the card and can approve only an owner sign-in', async () => {
    const home = await homeWith();
    const browser = await paired(home, { limited: true });
    await paired(home, { login: mine, untied: true });
    vi.stubEnv('STATION_TRUSTED_CONSENT_ORIGIN', consent);
    seen.login = 'owner@example.test';
    const station = await start(home);
    const { cookie, approve } = await operatorCookie(browser);
    const headers = { Cookie: cookie, Origin: origin };
    const pending = askAs(mine);
    const row = async (open = false) => {
      const list = await request('/api/pairing/requests', headers);
      if (open)
        expect({
          status: list.status,
          body: await list.clone().json(),
        }).toEqual(
          pairingReplies(
            mine,
            pending.deviceName,
            'operator-required',
            'passkey',
            pending,
          ).list,
        );
      expect(list.status).toBe(200);
      return (
        (await list.json()) as {
          requests: {
            requestId: string;
            deviceOwner?: string;
            numberEntry?: string;
          }[];
        }
      ).requests.find((item) => item.requestId === pending.requestId);
    };
    expect(await row(true)).toMatchObject({ deviceOwner: 'operator-required' });
    for (const bindVerifiedIdentity of [true, false]) {
      const refused = await request(pending.path, headers, {
        bindVerifiedIdentity,
      });
      expect([400, 403]).toContain(refused.status);
      expect(pending.exchange).toThrow('request_not_confirmed');
      expect(security().devicePairing.whoseLogin(mine)).toBe('open');
    }
    const review = async () => {
      const staged = await request(pending.path, headers, {});
      expect(staged.status, await staged.clone().text()).toBe(202);
      const { transaction } = (await staged.json()) as {
        transaction: { id: string };
      };
      return () => approve(transaction.id, pending.matchNumber);
    };
    expect(await (await review())()).toMatchObject({ ok: false });
    expect(pending.exchange).toThrow('request_not_confirmed');
    expect(await station.answer(mine, 'mine')).toBe(200);
    expect(await row()).toMatchObject({
      deviceOwner: 'operator',
      numberEntry: 'passkey-page',
    });
    const stale = await review();
    expect(await station.answer(mine, 'keep')).toBe(200);
    expect(await stale()).toMatchObject({ ok: false });
    expect(pending.exchange).toThrow('request_not_confirmed');
    expect(await station.answer(mine, 'mine')).toBe(200);
    expect(await (await review())()).toMatchObject({
      ok: true,
      status: 'approved',
    });
    expect(pending.exchange().device.principalBinding).toBeUndefined();
  });

  test('a passkey browser changes an answer both ways after confirmation, including a login with only a chat', async () => {
    const home = await homeWith();
    const browser = await paired(home, { limited: true });
    const phone = await paired(home, { login: mine });
    chatOf(home, `human:tailscale-serve:${login}`);
    vi.stubEnv('STATION_TRUSTED_CONSENT_ORIGIN', consent);
    seen.login = 'owner@example.test';
    const station = await start(home);
    const { cookie, approve, deny } = await operatorCookie(browser);
    const headers = { Cookie: cookie, Origin: origin };
    const inventory = async () => {
      const response = await request('/api/pairing/devices', headers);
      expect(response.status).toBe(200);
      return (await response.json()) as { loginAnswers: unknown[] };
    };
    const ask = async (login: string, decision: 'mine' | 'keep') => {
      const pending = await request(loginPath, headers, { login, decision });
      const body = (await pending.json()) as { transaction: { id: string } };
      const { id } = body.transaction;
      expect(id).toEqual(expect.any(String));
      expect({ status: pending.status, body }).toEqual(
        loginReview(id, expect.any(Number)),
      );
      return id;
    };
    const poll = async (id: string) => {
      const status = await request(
        `/api/pairing/device-access-transactions/${id}`,
        headers,
      );
      return { status: status.status, body: await status.json() };
    };
    const refused = await ask(mine, 'mine');
    expect(await deny(refused)).toMatchObject({ ok: true, status: 'denied' });
    expect(await poll(refused)).toEqual(loginDenied);
    expect(security().devicePairing.whoseLogin(mine)).toBe('open');
    const answers = [];
    for (const [name, decision] of [
      [mine, 'mine'],
      [mine, 'keep'],
      [mine, 'mine'],
      [login, 'keep'],
    ] as const) {
      const previous = await station.actsAsOwner(phone.credential);
      const id = await ask(name, decision);
      expect(await station.actsAsOwner(phone.credential)).toBe(previous);
      expect(await approve(id)).toMatchObject({
        ok: true,
        status: 'approved',
      });
      expect(await poll(id)).toEqual(loginApproved(name, decision));
      expect(await station.questions()).not.toContain(name);
      if (name === mine)
        expect(await station.actsAsOwner(phone.credential)).toBe(
          decision === 'mine',
        );
      answers.push({ name, decision, inventory: await inventory() });
    }
    for (const { name, decision, inventory } of answers)
      expect(inventory.loginAnswers).toContainEqual(
        expect.objectContaining({ login: name, decision }),
      );
  });

  test.each(['member with access:devices', 'unconfirmed phone'])(
    '%s cannot read the owner’s sign-in list',
    async (surface) => {
      const { station, headers } = await arrange(surface);
      const response = await request('/api/pairing/devices', headers);
      expect(response.status).toBe(403);
      expect(await response.json()).not.toHaveProperty('loginAnswers');
      const owner = await station.call('/api/pairing/devices');
      expect(owner.body.loginAnswers).toContainEqual(
        expect.objectContaining({ login, decision: 'open' }),
      );
    },
  );

  test('a phone approved as mine uses the signed-in account’s rights until sign-out, then the owner’s approved access', async () => {
    const { here, pairing, station } = await arrange('full-access phone');
    const offer = pairing.createOffer({ endpoint: origin });
    const proof = { offerId: offer.offerId, proof: offer.challenge };
    const asked = await request(
      PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
      { Cookie: here, Origin: origin },
      { ...proof, deviceName: 'My phone', showsMatchNumber: true },
    );
    expect(asked.status, await asked.clone().text()).toBe(202);
    const pending = (await asked.json()) as DevicePairingCodeRequestResponse;
    expect(pending.status).toBe('pending');
    const candidate = pending.accountCandidate;
    if (!candidate) throw new Error('Missing signed-in account on the request');
    const account = deploymentAccountPrincipal(
      candidate.issuer,
      candidate.subject,
      candidate.displayName,
    );
    const approved = await station.call(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      undefined,
      { matchNumber: pending.matchNumber },
    );
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const { credential, device } = pairing.exchange({
      ...proof,
      requestId: pending.requestId,
    });
    expect(device.principalBinding).toBeUndefined();
    await runtimeServices().projectService.createProject({
      name: 'Private',
      slug: 'private',
    });
    const signedIn = { Cookie: here, Origin: origin };
    const authority = '/api/auth/authority';
    const before = await station.call(
      authority,
      credential,
      undefined,
      signedIn,
    );
    expect(before.status, JSON.stringify(before.body)).toBe(200);
    expect(before.body.principal.id).toBe(account.id);
    // Project reads require an account-bound device for this cookie.
    // “This is my device” left the phone unbound.
    expect(
      await station.call('/api/projects', credential, undefined, signedIn),
    ).toEqual({
      status: 403,
      body: {
        error: { code: 'account_identity_conflict' },
        details: { accountSignOutHelps: true },
      },
    });
    const out = await station.call(signOutPath, credential, {}, signedIn);
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect((await request('/api/account-auth/session', signedIn)).status).toBe(
      401,
    );
    expect(pairing.credentialHasOwnerStanding(credential)).toBe(true);
    expect(await station.call(authority, credential)).toMatchObject({
      status: 200,
      body: {
        principal: { id: OPERATOR },
        grant: { deviceId: device.id, grantedScopes: offer.scope.split(' ') },
      },
    });
    expect(await station.call('/api/projects', credential)).toMatchObject({
      status: 200,
      body: { data: [{ slug: 'private' }] },
    });
  });

  test('an account without Projects sees an empty list only while signed in', async () => {
    const { here, pairing } = await arrange('full-access phone');
    const { service } = runtimeServices().localAccounts;
    const account = await service.authenticate(
      new Request(origin, { headers: { Cookie: here } }),
    );
    if (account.kind !== 'authenticated') throw new Error(account.kind);
    const offer = pairing.createOffer({
      endpoint: origin,
      scope: 'orchestration:read',
    });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Account phone',
      requesterPosition: 'off-box',
      source: 'same-origin',
      requireAccountBinding: true,
      accountCandidate: {
        issuer: service.describe().issuer,
        subject: account.session.subject,
        displayName: account.session.displayName,
      },
      accountCandidateSessionId: account.session.sessionId,
    });
    pairing.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      { principalId: account.principal.id, kind: 'account' },
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    const { credential } = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    });
    await runtimeServices().projectService.createProject({
      name: 'Notes',
      slug: 'notes',
    });
    const signedIn = {
      Authorization: `Bearer ${credential}`,
      Cookie: here,
      Origin: origin,
    };
    const read = () => request('/api/projects', signedIn);
    const list = await read();
    expect(list.status, await list.clone().text()).toBe(200);
    expect(await list.json()).toEqual({ success: true, data: [] });
    const clock = vi
      .spyOn(Date, 'now')
      .mockReturnValue(Date.parse(account.session.expiresAt) + 1);
    try {
      expect((await read()).status).toBe(401);
      expect(pairing.verifyCredential(credential)).toBe(true);
    } finally {
      clock.mockRestore();
    }
    expect((await request(signOutPath, signedIn, {})).status).toBe(200);
    expect((await read()).status).toBe(401);
  });

  test('the owner’s paired phone can replace a waiting token without confirming it when others are known', async () => {
    const { pairing, waiting, headers } = await arrange('full-access phone');
    pairing.answerLogin(other, 'anothers');
    expect(pairing.whoseLogin(other)).toBe('anothers');
    const old = waiting[0]!;
    const projects = (secret: string) =>
      request('/api/projects', { Authorization: `Bearer ${secret}` });
    expect((await projects(old.secret)).status).toBe(401);
    expect(pairing.waitingTokenReason(old.secret)).toBe('maker-not-recorded');
    const minted = await request('/api/access/tokens', headers, {
      name: 'New backup',
      scope: 'orchestration:read',
    });
    expect(minted.status).toBe(201);
    const { secret, token } = (await minted.json()) as {
      secret: string;
      token: { ownerPrincipalId: string };
    };
    expect(token.ownerPrincipalId).toBe(OPERATOR);
    expect((await projects(secret)).status).toBe(200);
    expect((await projects(old.secret)).status).toBe(401);
    expect(pairing.waitingTokenReason(old.secret)).toBe('maker-not-recorded');
  });

  // Only the Station app keeps waiting tokens directly. A passkey session
  // starts a review. See “access tokens that wait for the owner” in
  // device-pairing-routes.test.ts for the app-only rule inside the handler.
  test.each([
    // Surface, login/device answer, keep tokens, take over.
    ['station open', 200, 403, 200],
    ['Station app', 200, 200, 200],
    ['full-access phone', 200, 403, 200],
    ['passkey on a limited phone', 202, 202, 403],
    ['limited phone', 403, 403, 403],
    ['unconfirmed phone', 403, 403, 403],
    ['member with access:devices', 403, 403, 403],
    ['member without access:devices', 403, 403, 403],
    ['agent with the app session', 403, 403, 403],
  ] as const)('%s', async (surface, ownership, tokens, takeOver) => {
    const {
      station,
      pairing,
      device,
      mineDevice,
      keepDevice,
      credential,
      headers,
      waiting,
      here,
      elsewhere,
    } = await arrange(surface);
    const whose = (decision: 'mine' | 'keep') => {
      if (ownership !== 200) return 'open';
      return decision === 'mine' ? 'owners' : 'anothers';
    };
    const post = async (path: string, body: object, expected: number) => {
      const response = await request(
        path,
        { ...headers, Origin: origin },
        body,
      );
      const result = await response.json();
      const label = `${surface} ${path} ${JSON.stringify(body)}: ${JSON.stringify(result)}`;
      if (surface === 'limited phone' && path === loginPath)
        expect({ status: response.status, body: result }).toEqual(
          insufficientScope,
        );
      if (expected === 403)
        expect([401, 403], label).toContain(response.status);
      else expect(response.status, label).toBe(expected);
      if (expected === 202)
        expect(result).toMatchObject({
          status: 'step_up_required',
          transaction: { id: expect.any(String) },
        });
      return result;
    };

    // Add a row here whenever a new owner answer is mounted.
    const routes = seen.app!.routes.filter(
      ({ method, path }) =>
        method === 'POST' &&
        (/^\/api\/pairing\/.*\/(owner|keep)$/.test(path) ||
          /^\/scheduler\/.*\/take-over$/.test(path)),
    );
    expect(new Set(routes.map((route) => route.path))).toEqual(
      // No address keeps several tokens with one answer.
      new Set([loginPath, devicePath, onePath, takeOverPath]),
    );

    expect(await station.questions()).toEqual(
      expect.arrayContaining([login, other, mine, keep]),
    );
    for (const [name, first, second] of [
      [login, 'mine', 'keep'],
      [other, 'keep', 'mine'],
    ] as const) {
      for (const decision of [first, second]) {
        await post(loginPath, { login: name, decision }, ownership);
        expect(pairing.whoseLogin(name)).toBe(whose(decision));
        expect((await station.questions()).includes(name)).toBe(
          whose(decision) === 'open',
        );
      }
    }
    for (const [target, name, decision] of [
      [mineDevice, mine, 'mine'],
      [keepDevice, keep, 'keep'],
    ] as const) {
      const before = device(target);
      expect(before.ownerConfirmation).toBe('self-binding-review');
      await post(
        devicePath.replace(':deviceId', target.id),
        { decision },
        ownership,
      );
      const after = device(target);
      expect(pairing.whoseLogin(name)).toBe(whose(decision));
      expect(after.ownerConfirmation).toBe(
        ownership === 200 ? undefined : before.ownerConfirmation,
      );
      expect(after.principalBinding).toEqual(
        ownership === 200 && decision === 'mine'
          ? undefined
          : before.principalBinding,
      );
    }

    if (
      surface === 'station open' ||
      surface === 'full-access phone' ||
      surface === 'member without access:devices'
    ) {
      // PeopleSection.test.tsx covers the app directions for this refused read.
      const people = await request('/api/pairing/people', headers);
      expect(people.status).toBe(403);
      expect({ status: people.status, body: await people.json() }).toEqual(
        insufficientScope,
      );
    }
    const ids = waiting.map((entry) => entry.token.id);
    const checkTokens = (kept: number) => {
      expect(
        pairing
          .tokensWaitingForOwner()
          .map((token) => token.id)
          .sort(),
      ).toEqual(ids.slice(kept).sort());
      for (const [index, entry] of waiting.entries())
        expect(pairing.verifyCredential(entry.secret), entry.token.name).toBe(
          index < kept,
        );
    };
    checkTokens(0);
    const one = await post(
      onePath
        .replace(':principalId', encodeURIComponent(OPERATOR))
        .replace(':tokenId', ids[0]!),
      {},
      tokens,
    );
    if (tokens === 200) expect(one).toEqual({ kept: true });
    checkTokens(tokens === 200 ? 1 : 0);
    // The rest, one at a time as well.
    for (const id of ids.slice(1)) {
      const next = await post(
        onePath
          .replace(':principalId', encodeURIComponent(OPERATOR))
          .replace(':tokenId', id),
        {},
        tokens,
      );
      if (tokens === 200) expect(next).toEqual({ kept: true });
    }
    checkTokens(tokens === 200 ? 3 : 0);

    const job = await station.job();
    expect(job.wontRun).toBe('no-creator');
    const jobId = job.unattendedPrincipal!.jobId;
    expect(jobId).toBeTruthy();
    const status = await request('/scheduler/status', headers);
    const takeover = await request(
      takeOverPath.replace(':target', job.name),
      { ...headers, Origin: origin },
      { jobId },
    );
    expect(takeover.status).toBe(takeOver);
    if (surface.startsWith('member') || surface === 'unconfirmed phone') {
      expect(status.status).toBe(403);
      expect(takeover.status).toBe(403);
    } else {
      expect(status.status).toBe(200);
      expect(await status.json()).toMatchObject({
        success: true,
        data: { mayTakeOver: takeover.ok },
      });
    }
    expect((await station.outcomes())[job.name]).toBe(
      takeOver === 200 ? 'runs on' : 'no-creator',
    );
    const after = await station.job();
    if (takeOver === 200) {
      expect(after.ownerSince).toMatchObject({
        how: 'taken-over',
        from: OLD_PHONE,
      });
    } else {
      expect(after.createdBy).toEqual(job.createdBy);
      expect(after.ownerSince).toEqual(job.ownerSince);
    }

    // Sign-out belongs to the account in this browser. Device permissions
    // cannot replace a trusted Origin or end the sign-in on another device.
    const session = async (Cookie: string) =>
      (await request('/api/account-auth/session', { Cookie })).status;
    expect(await session(here)).toBe(200);
    expect(await session(elsewhere)).toBe(200);
    const accountHeaders = {
      ...headers,
      Cookie: [headers.Cookie, here].filter(Boolean).join('; '),
    };
    if (surface === 'full-access phone') {
      for (const path of [
        '/config/app',
        '/api/plugins/visibility',
        '/api/pairing/devices',
        '/api/pairing/people',
      ]) {
        const response = await request(path, accountHeaders);
        expect(
          { status: response.status, body: await response.json() },
          path,
        ).toEqual(
          path === '/api/pairing/people'
            ? insufficientScope
            : signedInOwnerDevice,
        );
      }
    }
    for (const untrusted of [undefined, 'https://other.example.test']) {
      expect(
        (
          await request(
            signOutPath,
            { ...accountHeaders, ...(untrusted && { Origin: untrusted }) },
            {},
          )
        ).status,
      ).toBe(403);
      expect(await session(here)).toBe(200);
    }
    const out = await request(
      signOutPath,
      { ...accountHeaders, Origin: origin },
      {},
    );
    expect(out.status).toBe(200);
    expect(out.headers.getSetCookie().join(';')).toMatch(
      /session_token=.*Max-Age=0/i,
    );
    expect(await session(here)).toBe(401);
    expect(await session(elsewhere)).toBe(200);
    expect(pairing.verifyCredential(credential)).toBe(true);
  });
});

describe('earlier Project members', { timeout: 60_000 }, () => {
  test('deleting a shared Project between starts leaves the waiting phone and older automation held', async () => {
    let waiting = { id: '', credential: '' };
    const home = await homeWith(async (path) => {
      waiting = await paired(path, { limited: true });
      await earlierGuest(path, 'p1', BOB, 'active');
    });
    const look = async (station: Awaited<ReturnType<typeof start>>) => ({
      phone: security().devicePairing.deviceOwner(waiting.id)?.kind,
      automation: (await station.outcomes())['from-an-old-phone'],
      alone: security().devicePairing.onlyOwnersSoFar(),
    });
    const before = await look(await start(home));
    await runtime!.shutdown();
    runtime = undefined;
    const { environmentId } = JSON.parse(
      readFileSync(join(home, 'security', 'environment.json'), 'utf8'),
    ) as { environmentId: string };
    const membership = createProjectMembershipRuntime(
      home,
      environmentId,
      new FileStorageAdapter(home),
    );
    try {
      expect(membership.service.deleteProject('p1')).toBe(true);
    } finally {
      membership.close();
    }
    const again = await start(home);
    const after = await look(again);
    expect(before).toEqual({
      phone: 'unconfirmed',
      automation: 'no-creator',
      alone: false,
    });
    expect.soft(after).toEqual(before);
    expect.soft(await again.questions()).toContain('bob@example.test');
    expect(await again.answer('bob@example.test', 'mine')).toBe(200);
    expect(await look(again)).toEqual({
      phone: 'operator',
      automation: 'runs on',
      alone: true,
    });
  });
});

describe('earlier group assignments', { timeout: 60_000 }, () => {
  test('resetting the only group assignment to Member leaves the waiting phone and older automation held', async () => {
    let waiting = { id: '', credential: '' };
    const home = await homeWith(async (path) => {
      waiting = await paired(path, { limited: true });
      const earlier = new EnvironmentSecurityService({ homeDir: path });
      await earlier.initialize();
      await earlier.assignGroup(BOB, 'admin');
      for (const name of ['device-owner-review.json', 'device-provenance.json'])
        rmSync(join(path, 'security', name), { force: true });
    });
    const look = async (station: Awaited<ReturnType<typeof start>>) => ({
      phone: security().devicePairing.deviceOwner(waiting.id)?.kind,
      automation: (await station.outcomes())['from-an-old-phone'],
      alone: security().devicePairing.onlyOwnersSoFar(),
    });
    const before = await look(await start(home));
    // What the People page does for "Member".
    await security().assignGroup(BOB, 'member');
    const atOnce = {
      phone: security().devicePairing.deviceOwner(waiting.id)?.kind,
      alone: security().devicePairing.onlyOwnersSoFar(),
    };
    await runtime!.shutdown();
    runtime = undefined;
    const after = await look(await start(home));
    expect.soft(atOnce).toEqual({ phone: 'unconfirmed', alone: false });
    expect(before).toEqual({
      phone: 'unconfirmed',
      automation: 'no-creator',
      alone: false,
    });
    expect(after).toEqual(before);
  });
});

describe('older chats of a device that is deleted', { timeout: 60_000 }, () => {
  const change = async (path: string, method: string, credential: string) => {
    const response = await seen.app!.request(
      path,
      { method, headers: { Authorization: `Bearer ${credential}` } },
      { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
    );
    expect(response.status, await response.clone().text()).toBe(200);
  };
  const listed = async (station: Awaited<ReturnType<typeof start>>) => {
    const { status, body } = await station.call(
      '/api/orchestration/sessions/read-model',
    );
    expect(status, JSON.stringify(body)).toBe(200);
    return JSON.stringify(body.data).includes('claude:workshop');
  };

  test('the owner removes and deletes their phone → its chat is in the list and opens, also after a restart', async () => {
    let phone!: Awaited<ReturnType<typeof paired>>;
    const home = await homeWith(async (path) => {
      phone = await paired(path, {});
      chatOf(path, `human:device:${phone.id}`, 'Check the workshop.');
      chatOf(path, `human:device:${phone.id}`);
    });
    const recorded = `human:device:${phone.id}`;
    let station = await start(home);
    // The control: it is there before.
    expect(await listed(station)).toBe(true);
    const device = `/api/pairing/devices/${phone.id}`;
    await change(device, 'DELETE', station.credential);
    await change(`${device}/record`, 'DELETE', station.credential);
    expect(
      security()
        .devicePairing.listDevices()
        .map(({ id }) => id),
    ).not.toContain(phone.id);
    for (const restarted of [false, true]) {
      if (restarted) {
        await runtime!.shutdown();
        station = await start(home);
      }
      expect(await listed(station)).toBe(true);
      expect(station.ownersChat(recorded)).toBe(true);
    }
  });

  test('“Not mine” and then “It was mine after all” → its automation runs again; the phone itself stays out, also after a restart', async () => {
    let phone!: Awaited<ReturnType<typeof paired>>;
    const home = await homeWith(async (path) => {
      phone = await paired(path, { limited: true });
      // Somebody else is here, so the phone waits.
      await paired(path, { login: 'guest@example.test' });
      madeBy(path, 'on-that-phone', `human:device:${phone.id}`);
    });
    seen.login = 'owner@example.test';
    let station = await start(home);
    const state = async () => ({
      automation: (await station.outcomes())['on-that-phone'],
      owned: security().devicePairing.isOperatorOwnedPrincipalId(
        `human:device:${phone.id}`,
      ),
      gets: (await station.call('/api/pairing/devices', phone.credential))
        .status,
    });
    await change(
      `/api/pairing/devices/${phone.id}`,
      'DELETE',
      station.credential,
    );
    expect(await state()).toEqual({
      automation: 'no-creator',
      owned: false,
      gets: 401,
    });
    const answered = await station.call(
      `/api/pairing/devices/${phone.id}/owner`,
      station.credential,
      { decision: 'mine' },
    );
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    const back = { automation: 'runs on', owned: true, gets: 401 };
    expect(await state()).toEqual(back);
    await runtime!.shutdown();
    station = await start(home);
    expect(await state()).toEqual(back);
  });

  test.each([
    ['It was mine', true],
    ['Somebody else’s', false],
  ] as const)(
    'a phone nobody answered for, “%s” when its record is deleted → its chat is in the list: %s, also after a restart',
    async (_answer, mine) => {
      let phone!: Awaited<ReturnType<typeof paired>>;
      const home = await homeWith(async (path) => {
        phone = await paired(path, { limited: true });
        // Somebody else is here, so the phone waits.
        await paired(path, { login: 'guest@example.test' });
        chatOf(path, `human:device:${phone.id}`, 'Check the workshop.');
      });
      seen.login = 'owner@example.test';
      let station = await start(home);
      const send = async (path: string, init: RequestInit) =>
        seen.app!.request(
          path,
          {
            ...init,
            headers: {
              ...(init.headers as Record<string, string>),
              Authorization: `Bearer ${station.credential}`,
            },
          },
          { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
        );
      const shown = async () =>
        (
          (await station.call('/api/pairing/devices')).body
            .devices as PairedDevice[]
        ).find(({ id }) => id === phone.id);
      expect(asksWhoseBeforeDeleting((await shown())!)).toBe(false);
      await change(
        `/api/pairing/devices/${phone.id}`,
        'DELETE',
        station.credential,
      );
      expect(asksWhoseBeforeDeleting((await shown())!)).toBe(true);

      const deleted = await deleteDeviceRecord(send, phone.id, mine);
      expect(deleted.status, await deleted.text()).toBe(200);
      expect(await shown()).toBeUndefined();
      expect(await listed(station)).toBe(mine);
      await runtime!.shutdown();
      station = await start(home);
      expect(await listed(station)).toBe(mine);
    },
  );

  test('a phone deleted before anybody answered for its sign-in → its chat follows that answer, also after a restart', async () => {
    let phone!: Awaited<ReturnType<typeof paired>>;
    const home = await homeWith(async (path) => {
      phone = await paired(path, { login: 'bob@example.test', untied: true });
      chatOf(path, `human:device:${phone.id}`, 'Check the workshop.');
    });
    seen.login = 'owner@example.test';
    let station = await start(home);
    const device = `/api/pairing/devices/${phone.id}`;
    await change(device, 'DELETE', station.credential);
    await change(`${device}/record`, 'DELETE', station.credential);
    expect(await listed(station)).toBe(false);
    expect(await station.questions()).toContain('bob@example.test');
    for (const [answer, shown] of [
      ['mine', true],
      ['keep', false],
      ['mine', true],
    ] as const) {
      expect(await station.answer('bob@example.test', answer)).toBe(200);
      expect(await listed(station)).toBe(shown);
      await runtime!.shutdown();
      station = await start(home);
      expect(await listed(station)).toBe(shown);
    }
  });

  test('an answered sign-in says which chats stand under it; its name can only be removed by the owner, and not while they do', async () => {
    let phone!: Awaited<ReturnType<typeof paired>>;
    const home = await homeWith(async (path) => {
      phone = await paired(path, { login: 'bob@example.test', untied: true });
      chatOf(path, `human:device:${phone.id}`, 'Check the workshop.');
    });
    seen.login = 'owner@example.test';
    const station = await start(home);
    const device = `/api/pairing/devices/${phone.id}`;
    await change(device, 'DELETE', station.credential);
    await change(`${device}/record`, 'DELETE', station.credential);
    expect(await station.answer('bob@example.test', 'keep')).toBe(200);
    const row = async () =>
      (
        (await station.call('/api/pairing/devices')).body.loginAnswers as {
          login: string;
          usedBy?: object;
        }[]
      ).find(({ login }) => login === 'bob@example.test');
    expect((await row())?.usedBy).toEqual({ chats: 1 });
    const remove = (login: string) =>
      station.call('/api/pairing/logins/remove', station.credential, { login });
    expect(await remove('bob@example.test')).toMatchObject({
      status: 409,
      body: { error: 'login_in_use' },
    });
    expect((await remove('nobody@example.test')).status).toBe(404);
    expect(await row()).toBeDefined();
  });

  test('a chat started just as its sign-in’s name is removed stays closed, and after the next start the owner is asked about it again', async () => {
    let phone!: Awaited<ReturnType<typeof paired>>;
    const home = await homeWith(async (path) => {
      phone = await paired(path, { login: 'bob@example.test', untied: true });
    });
    seen.login = 'owner@example.test';
    let station = await start(home);
    const device = `/api/pairing/devices/${phone.id}`;
    await change(device, 'DELETE', station.credential);
    await change(`${device}/record`, 'DELETE', station.credential);
    expect(await station.answer('bob@example.test', 'keep')).toBe(200);
    expect(
      await station.call('/api/pairing/logins/remove', station.credential, {
        login: 'bob@example.test',
      }),
    ).toMatchObject({ status: 200, body: { removed: true } });
    expect(await station.questions()).not.toContain('bob@example.test');
    await runtime!.shutdown();
    // What a chat that came between the count and the removal leaves behind.
    chatOf(home, BOB, 'Check the workshop.');
    station = await start(home);
    expect(await station.questions()).toContain('bob@example.test');
    expect(await listed(station)).toBe(false);
    const opens = () =>
      (
        runtime as unknown as { orchestrationService: OrchestrationService }
      ).orchestrationService.canUserReadSession(
        'claude:workshop',
        sessionReadAuthorityFromRequest(OPERATOR, undefined, undefined),
      );
    expect(opens()).toBe(false);
    // The answer decides, as for every other.
    expect(await station.answer('bob@example.test', 'mine')).toBe(200);
    expect(await listed(station)).toBe(true);
    expect(opens()).toBe(true);
  });

  test('deleted before the update → noted once with the number of chats; they stay closed, also for an owner who was always alone', async () => {
    const home = await homeWith((path) => {
      chatOf(path, OLD_PHONE, 'Check the workshop.');
      chatOf(path, OLD_PHONE);
    });
    const noted = () =>
      JSON.parse(
        readFileSync(
          join(home, 'security', 'device-owner-review.json'),
          'utf8',
        ),
      ).forgottenDevices;
    for (const _start of ['first', 'second']) {
      const station = await start(home);
      expect(noted()).toEqual({ [OLD_PHONE.slice('human:device:'.length)]: 2 });
      expect(await listed(station)).toBe(false);
      expect(
        (
          runtime as unknown as { orchestrationService: OrchestrationService }
        ).orchestrationService.canUserReadSession(
          `chat-of-${OLD_PHONE}`,
          sessionReadAuthorityFromRequest(OPERATOR, undefined, undefined),
        ),
      ).toBe(false);
      await runtime!.shutdown();
      runtime = undefined;
    }
  });
});
