/**
 * Whose automations run, through the production composition: the real auth
 * boundary, principal resolver, people facts and scheduler. What matters most:
 * none of the owner's automations stops without saying so, and somebody alone
 * on their Station notices nothing.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  pairingScopePresetString,
} from '@kontourai/station-contracts/environment-security';
import {
  SCHEDULER_TOOL_NOT_ALLOWED_CODE,
  type SchedulerJob,
} from '@kontourai/station-contracts/scheduler';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { StationHttpError } from '../../../../packages/sdk/src/client/http.js';
import {
  getSchedulerStatus,
  takeOverJob,
} from '../../../../packages/sdk/src/client/scheduler.js';
import refusals from '../../../../packages/shared/src/__tests__/fixtures/automation-take-over.json' with {
  type: 'json',
};
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { stationPeopleSources } from '../../../services/access/station-people-sources.js';
import { ConsentChannelService } from '../../../services/consent/consent-channel.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { AttentionProjectionService } from '../../../services/projects/attention-projection.js';
import { ProjectManifestStore } from '../../../services/projects/project-manifest-store.js';
import { createProjectMembershipRuntime } from '../../../services/projects/project-membership-runtime.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import {
  BuiltinScheduler,
  SchedulerJobRunningError,
} from '../../../services/scheduling/builtin-scheduler.js';
import { createSchedulerLedger } from '../../../services/scheduling/scheduler-ledger.js';
import { SchedulerService } from '../../../services/scheduling/scheduler-service.js';
import {
  DevicePairingService,
  type PairingApproval,
} from '../../../services/ssh/device-pairing-service.js';
import { settleDeviceOwnersAtStartup } from '../../bootstrap/device-owner-migration.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';
import { routeTaskGraphStub } from './helpers/route-task-graph.js';

/** What the runtime hands its scheduler, and the scheduler it makes of it. */
const support = vi.hoisted(() => ({
  directory: '',
  ran: [] as string[],
  scheduler: undefined as unknown,
}));
vi.mock('../runtime-route-support.js', () => {
  const stub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: (
      _context: unknown,
      _flow: unknown,
      options: { jobOwnership?: never },
    ) => {
      const scheduler = new SchedulerService({
        builtin: {
          ledger: createSchedulerLedger({ directory: support.directory }),
          ...(options.jobOwnership
            ? { jobOwnership: options.jobOwnership }
            : {}),
          turnAdapter: {
            invoke: async (input: { prompt: string }) => {
              support.ran.push(input.prompt);
              return /stops/.test(input.prompt)
                ? {
                    kind: 'failed',
                    error: 'Stopped: it wanted to use “Write”.',
                    failureCode: SCHEDULER_TOOL_NOT_ALLOWED_CODE,
                  }
                : { kind: 'completed', output: 'what it wrote' };
            },
          },
        },
      } as never);
      support.scheduler = scheduler;
      return {
        schedulerService: scheduler,
        notificationService: stub,
        attentionProjection: new AttentionProjectionService(
          { list: () => [] } as never,
          { listSessionReadModel: async () => [] } as never,
          { getRunConsole: async () => ({ gates: [] }) } as never,
        ),
        webPushService: stub,
        webPushEnabled: false,
      };
    },
    createRuntimeSystemRouteDeps: () => stub,
  };
});

function deepStub<T extends object>(overrides: T): T {
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      const proxy: unknown = new Proxy(() => undefined, {
        get: (_target, property) => (property === 'then' ? undefined : proxy),
      });
      return proxy;
    },
  }) as T;
}

const OPERATOR_SECRET = 'operator-secret-job-ownership';
const operatorApproval: PairingApproval = { kind: 'presented-credential' };
const REMOTE = {
  incoming: { socket: { remoteAddress: '100.96.12.7' } },
} as never;
const BOB = 'human:tailscale-serve:bob@example.test';

// Registered first, so its cleanup runs after the stores below are closed.
const makeTempDir = trackTempDirs();
const cleanup: Array<() => unknown> = [];
beforeEach(() => {
  support.ran.length = 0;
});
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  vi.restoreAllMocks();
});

/** Pair a device through the real pairing store, the way the routes do. */
function pair(
  pairing: DevicePairingService,
  options: {
    name: string;
    scope?: string;
    kind?: 'device' | 'delegation';
  } & (
    | { requester?: never; answer?: never }
    | { requester: string; answer: 'theirs' | 'legacy-binding' }
  ),
) {
  const offer = pairing.createOffer({
    endpoint: 'https://station.example.test',
    scope: options.scope ?? pairingScopePresetString('standard'),
    ...(options.kind ? { kind: options.kind } : {}),
  });
  const base = {
    requesterPosition: 'off-box' as const,
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: options.name,
  };
  const request = options.requester
    ? pairing.requestPairing({
        ...base,
        source: 'tailnet',
        requester: { provider: 'tailscale-serve', login: options.requester },
      })
    : pairing.requestPairing(base);
  pairing.confirmRequest(
    request.requestId,
    operatorApproval,
    options.requester
      ? { principalId: LOCAL_OPERATOR_PRINCIPAL_ID, kind: 'verified-ingress' }
      : undefined,
    {
      matchNumber: request.matchNumber,
      mayDeny: true,
      ...(options.answer === 'theirs'
        ? { loginAnswer: 'anothers' as const }
        : {}),
    },
  );
  return pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: request.requestId,
  });
}

/** These automations are due since a minute ago; `by` absent: nobody recorded. */
async function station(
  jobs: Record<string, string | undefined>,
  options: {
    bob?: 'theirs';
    target?: SchedulerJob['target'];
    /** The home before this start, as an earlier one left it. */
    earlier?: (home: string, pairing: DevicePairingService) => unknown;
    /** Project sharing is switched off now; what it stored is still there. */
    sharingOff?: boolean;
    /** This computer's own Tailscale login, for the first decision. */
    hostLogin?: string;
  } = {},
) {
  const home = makeTempDir('station-job-ownership-');
  mkdirSync(join(home, 'security'), { mode: 0o700 });
  const open = (newHome: boolean) =>
    new DevicePairingService({
      homeDir: home,
      environmentId: '33333333-3333-4333-8333-333333333333',
      newHome,
      ownerDeviceStanding: true,
    });
  if (options.earlier) await options.earlier(home, open(true));
  const pairing = open(!options.earlier);
  const phone = pair(pairing, { name: 'Owner phone' }).credential;
  const bob = options.bob
    ? pair(pairing, {
        name: 'Bob phone',
        requester: 'bob@example.test',
        answer: options.bob,
      }).credential
    : '';
  support.directory = join(home, 'scheduler');
  const seed = createSchedulerLedger({ directory: support.directory });
  for (const [name, by] of Object.entries(jobs))
    seed.create({
      name,
      schedule: { kind: 'every', everyMs: 60_000 },
      prompt: `do ${name}`,
      ...(options.target ? { target: options.target } : {}),
      enabled: true,
      createdAt: new Date(Date.now() - 90_000).toISOString(),
      ...(by ? { createdBy: { userId: by } } : {}),
    });
  seed.close();

  const storage = new FileStorageAdapter(home);
  const projects = new ProjectService(
    storage,
    new ProjectManifestStore(home, storage),
  );
  const membership = options.sharingOff
    ? undefined
    : createProjectMembershipRuntime(home, 'environment-local', storage);
  cleanup.push(() => membership?.close());
  if (options.hostLogin)
    await settleDeviceOwnersAtStartup({
      devicePairing: pairing,
      ...stationPeopleSources({
        home,
        chatMakers: () => [],
        membership: () => membership?.service,
        localAccounts: () => undefined,
        groupPrincipalIds: () => [],
      }),
      localAccountList: () => [],
      hostTailnetLogin: async () => options.hostLogin,
    });
  const store = new EventStore(join(home, 'orchestration.sqlite'));
  cleanup.push(() => store.close());
  const app = new Hono();
  const consentChannel = new ConsentChannelService();
  consentChannel.markListening(4322);
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const context = deepStub({
    app,
    consentChannel,
    // Said, not left to the stub, which would answer for each of them.
    deploymentAuthentication: undefined,
    localAccounts: undefined,
    applicationSessions: undefined,
    stationPeople: undefined,
    port: 4321,
    appConfig: {},
    configLoader: { getProjectHomeDir: () => home, loadAppConfig: () => ({}) },
    logger,
    featurePreviews: new FeaturePreviewRegistry(home, logger as never),
    projectMembership: membership?.service,
    projectSharedTasks: membership?.sharedTasks,
    storageAdapter: storage,
    projectService: projects,
    taskGraphService: routeTaskGraphStub(),
    activeAgents: new Map(),
    agentService: { listAgents: () => [] },
    agentMetadataMap: new Map(),
    agentFixedTokens: new Map(),
    agentTools: new Map(),
    agentStats: new Map(),
    agentStatus: new Map(),
    memoryAdapters: new Map(),
    metricsLog: [],
    monitoringEvents: [],
    orchestrationEventStore: store,
    eventBus: new EventBus(),
    orchestrationService: deepStub({
      listActiveTurnThreadIds: () => [],
      resolveSessionProjectSlug: () => undefined,
      listSessions: async () => [],
    }),
    environmentSecurityService: deepStub({
      verifyCredential: (credential: string) =>
        credential === OPERATOR_SECRET || pairing.verifyCredential(credential),
      authorizeCredential: (credential: string) =>
        credential === OPERATOR_SECRET || pairing.verifyCredential(credential),
      verifyOperatorCredential: (credential: string) =>
        credential === OPERATOR_SECRET,
      resolveGrantedScope: (credential: string) =>
        credential === OPERATOR_SECRET
          ? DEFAULT_GRANT_PAIRING_SCOPE
          : pairing.identifyDevice(credential)?.scope,
      identifyDevice: (credential: string) =>
        pairing.identifyDevice(credential),
      credentialHasOwnerStanding: (credential: string) =>
        pairing.credentialHasOwnerStanding(credential),
      deviceHasOwnerStanding: (deviceId: string) =>
        pairing.deviceHasOwnerStanding(deviceId),
      canSharePersonalConversation: (requester: string, owner: string) =>
        pairing.canSharePersonalConversation(requester, owner),
      credentialLocality: (credential: string) =>
        pairing.credentialLocality(credential),
      credentialMintKind: (credential: string) =>
        pairing.credentialMintKind(credential),
      groupAssignments: () => [],
      devicePairing: pairing,
      getPublicHandshake: async () => ({
        environmentId: pairing.environmentId(),
      }),
    }),
  });
  Reflect.set(context as object, 'buildRuntimeContext', () => context);
  const runtime = configureRuntimeRoutes(
    context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
  );
  await runtime.kitLifecycleReady;
  cleanup.push(() => runtime.projectRoomRuntime.close());
  const scheduler = support.scheduler as SchedulerService;
  cleanup.push(() => scheduler.stop());

  const call = async (
    credential: string,
    method: string,
    path: string,
    body?: object,
  ) => {
    const response = await app.request(
      path,
      {
        method,
        headers: {
          Authorization: `Bearer ${credential}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      REMOTE,
    );
    return { status: response.status, body: (await response.json()) as any };
  };
  const list = async (credential: string) =>
    (await call(credential, 'GET', '/scheduler/jobs')).body
      .data as SchedulerJob[];
  return { app, scheduler, call, list, phone, bob, home, pairing };
}
const NEW = { name: 'new-one', cron: '0 9 * * *', prompt: 'do new-one' };

describe('taking over through the SDK', () => {
  test.each([
    'automation_running',
    'automation_agent_unknown',
    'automation_owner_only',
    'insufficient_scope',
    'station_owner_only',
    'success',
  ] as const)('%s', async (code) => {
    const { app, scheduler, list, phone, bob, pairing } = await station(
      { digest: BOB },
      {
        bob: 'theirs',
        ...(code === 'automation_agent_unknown'
          ? {
              target: { kind: 'conversation', conversationId: 'gone' } as const,
            }
          : {}),
      },
    );
    const [held] = await list(phone);
    const jobId = held!.unattendedPrincipal!.jobId;
    if (code === 'automation_running')
      vi.spyOn(scheduler, 'takeOverJob').mockRejectedValueOnce(
        new SchedulerJobRunningError('digest'),
      );
    let credential = phone;
    if (code === 'station_owner_only') credential = bob;
    if (code === 'automation_owner_only' || code === 'insufficient_scope')
      credential = pair(pairing, {
        name: 'Limited phone',
        scope:
          code === 'insufficient_scope'
            ? 'orchestration:read'
            : 'orchestration:read orchestration:operate',
      }).credential;

    const base = 'https://station.example.test';
    let answer: unknown;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const response = await app.request(new Request(input, init), {}, REMOTE);
      answer = { status: response.status, body: await response.clone().json() };
      return response;
    });
    if (code === 'automation_owner_only' || code === 'success') {
      const status = await getSchedulerStatus(base, {
        credential,
        credentialOrigin: base,
      });
      const permissions =
        code === 'success'
          ? refusals.ownerPermissions
          : refusals.limitedPermissions;
      expect(answer).toMatchObject({
        status: 200,
        body: { success: true, data: permissions },
      });
      expect(status).toMatchObject(permissions);
    }
    const result = takeOverJob(base, 'digest', jobId, {
      credential,
      credentialOrigin: base,
    });
    if (code === 'success') {
      await expect(result).resolves.toBeUndefined();
      expect(answer).toEqual({ status: 200, body: { success: true } });
      expect((await list(phone))[0]?.ownerSince?.how).toBe('taken-over');
      return;
    }
    const failure = await result.catch((error: unknown) => error);
    expect(answer).toEqual(refusals[code]);
    expect(failure).toBeInstanceOf(StationHttpError);
    expect(failure).toMatchObject({ status: refusals[code].status, code });
  });
});

describe('somebody alone on their Station', () => {
  test('notices nothing: every automation runs, whoever is recorded for it', async () => {
    const { call, list, phone } = await station({
      mine: LOCAL_OPERATOR_PRINCIPAL_ID,
      'before-station-kept-that': undefined,
      // From a phone that was removed before Station remembered whose it was.
      'from-an-old-phone': 'human:device:00000000-0000-4000-8000-000000000000',
    });
    await vi.waitFor(() =>
      expect([...support.ran].sort()).toEqual([
        'do before-station-kept-that',
        'do from-an-old-phone',
        'do mine',
      ]),
    );
    for (const credential of [OPERATOR_SECRET, phone]) {
      for (const job of await list(credential)) {
        expect(job, job.name).not.toHaveProperty('wontRun');
        expect(job.nextRun, job.name).toBeTruthy();
      }
      expect(
        (await call(credential, 'GET', '/scheduler/status')).body.data.maySetUp,
      ).toBe(true);
    }
    // From their phone as from the computer itself.
    for (const [index, credential] of [OPERATOR_SECRET, phone].entries())
      expect(
        (
          await call(credential, 'POST', '/scheduler/jobs', {
            ...NEW,
            name: `new-${index}`,
          })
        ).status,
      ).toBe(200);
    expect((await list(phone)).map(({ wontRun }) => wontRun)).toEqual(
      Array(5).fill(undefined),
    );
  });
});

describe('with somebody else on the Station', () => {
  test('the owner’s automations go on; the others say why they won’t', async () => {
    const { call, list, phone, bob } = await station(
      {
        mine: LOCAL_OPERATOR_PRINCIPAL_ID,
        'before-station-kept-that': undefined,
        bobs: BOB,
      },
      { bob: 'theirs' },
    );
    await vi.waitFor(() => expect(support.ran).toEqual(['do mine']));
    // The owner is told of each that doesn't run, on every device of theirs.
    for (const credential of [OPERATOR_SECRET, phone])
      expect(
        Object.fromEntries(
          (await list(credential)).map((job) => [job.name, job.wontRun]),
        ),
      ).toEqual({
        mine: undefined,
        'before-station-kept-that': 'no-creator',
        bobs: 'another-person',
      });
    // Automations are the owner's: the others read none, not even theirs.
    expect(await call(bob, 'GET', '/scheduler/jobs')).toMatchObject({
      status: 403,
      body: { code: 'station_owner_only' },
    });
  });

  test.each(['anothers', 'owners'] as const)(
    'an older job keeps its recorded login while the answer is open, then follows %s',
    async (answer) => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      cleanup.push(() => vi.useRealTimers());
      const { list, phone, pairing } = await station(
        { bobs: BOB },
        {
          earlier: (home, previous) => {
            pair(previous, {
              name: 'Bob phone',
              requester: 'bob@example.test',
              answer: 'legacy-binding',
            });
            asMainLeftIt(home);
          },
        },
      );
      const job = async () => (await list(phone))[0]!;
      expect(pairing.whoseLogin('bob@example.test')).toBe('open');
      expect(await job()).toMatchObject({
        createdBy: { userId: BOB },
        wontRun: 'no-creator',
      });
      expect(support.ran).toEqual([]);
      pairing.answerLogin('bob@example.test', answer);
      await vi.advanceTimersByTimeAsync(60_000);
      const after = await job();
      expect(after.createdBy?.userId).toBe(BOB);
      expect(after).not.toHaveProperty('ownerSince');
      if (answer === 'anothers') {
        expect(after.wontRun).toBe('another-person');
        expect(support.ran).toEqual([]);
      } else {
        expect(after).not.toHaveProperty('wontRun');
        await vi.waitFor(() => expect(support.ran).toEqual(['do bobs']));
      }
    },
  );

  test('they set up, start and stop none, and take none over', async () => {
    const { call, list, phone, bob } = await station(
      { bobs: BOB },
      { bob: 'theirs' },
    );
    const jobId = (await list(phone))[0]!.unattendedPrincipal!.jobId;
    // A Project of the owner's that Bob is not in, and one that isn't there.
    expect(
      (
        await call(OPERATOR_SECRET, 'POST', '/api/projects', {
          name: 'Atlas',
          slug: 'atlas',
        })
      ).status,
    ).toBeLessThan(300);
    const inProject = (projectSlug: string) => ({
      ...NEW,
      target: {
        kind: 'dedicated',
        agent: 'claude',
        workspace: { kind: 'project', projectSlug },
      },
    });
    for (const [method, path, body] of [
      ['GET', '/scheduler/status', undefined],
      ['GET', '/scheduler/jobs', undefined],
      ['POST', '/scheduler/jobs', NEW],
      ['POST', '/scheduler/jobs', inProject('atlas')],
      ['POST', '/scheduler/jobs', inProject('no-such-project')],
      ['PUT', '/scheduler/jobs/bobs', { prompt: 'x' }],
      ['PUT', '/scheduler/jobs/bobs', { target: inProject('atlas').target }],
      [
        'PUT',
        '/scheduler/jobs/bobs',
        { target: inProject('no-such-project').target },
      ],
      ['POST', '/scheduler/jobs/bobs/run', undefined],
      ['POST', '/scheduler/jobs/bobs/monitor/restart', undefined],
      ['PUT', '/scheduler/jobs/bobs/enable', undefined],
      ['PUT', '/scheduler/jobs/bobs/disable', undefined],
      ['POST', '/scheduler/jobs/bobs/take-over', { jobId }],
    ] as const) {
      const refused = await call(bob, method, path, body);
      expect([refused.status, refused.body.code], path).toEqual([
        403,
        'station_owner_only',
      ]);
    }
    // A setup file is another way to bring automations in: the owner's too.
    for (const step of ['preview', 'import'])
      expect(
        (await call(bob, 'POST', `/api/setup-bundles/${step}`, {})).status,
        step,
      ).toBe(403);
    expect(
      (await list(phone)).map(({ name, enabled, target }) => [
        name,
        enabled,
        target,
      ]),
    ).toEqual([['bobs', true, undefined]]);
    expect(support.ran).toEqual([]);
  });

  test('the owner takes one over from their phone, and it runs', async () => {
    const { call, list, phone } = await station(
      { bobs: BOB },
      { bob: 'theirs' },
    );
    const [held] = await list(phone);
    const run = () => call(phone, 'POST', '/scheduler/jobs/bobs/run');
    expect((await run()).body.code).toBe('automation_wont_run');
    expect(
      (
        await call(phone, 'POST', '/scheduler/jobs/bobs/take-over', {
          jobId: held!.unattendedPrincipal!.jobId,
        })
      ).status,
    ).toBe(200);
    const [job] = await list(phone);
    expect(job).toMatchObject({
      createdBy: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
      ownerSince: { how: 'taken-over', from: BOB },
      enabled: true,
    });
    expect(job).not.toHaveProperty('wontRun');
    expect((await run()).status).toBe(200);
    expect(support.ran).toEqual(['do bobs']);
  });
});

const CASEY_LOGIN = 'casey@example.test';
const CASEY = `human:tailscale-serve:${CASEY_LOGIN}`;
/** A phone Station no longer has: its record was deleted before the update. */
const OLD_PHONE = 'human:device:00000000-0000-4000-8000-000000000000';
const security = (home: string, name: string) => join(home, 'security', name);

/** The home as main leaves it: nothing of who owns what is written down. */
function asMainLeftIt(home: string) {
  for (const name of ['device-owner-review.json', 'device-provenance.json'])
    rmSync(security(home, name), { force: true });
  const path = security(home, 'personal-tokens.json');
  let saved: { tokens: Record<string, unknown>[] };
  try {
    saved = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return;
  }
  for (const token of saved.tokens) {
    delete token.settled;
    delete token.madeByDevice;
    delete token.askOwner;
  }
  writeFileSync(path, JSON.stringify({ version: 1, tokens: saved.tokens }));
}

type Call = Awaited<ReturnType<typeof station>>['call'];
describe('a run that saved its output to a file', () => {
  type Run = { runId: string; sourceId: string; outputRef: object };
  const listed = async (call: Call, credential: string) =>
    (await call(credential, 'GET', '/api/runs?source=schedule')).body
      .data as Run[];
  /** What a person gets of one run, by every way to it. */
  async function seen(call: Call, credential: string, run: Run) {
    const mine = (await listed(call, credential)).filter(
      ({ runId }) => runId === run.runId,
    );
    const logs = await call(
      credential,
      'GET',
      `/scheduler/jobs/${run.sourceId}/logs`,
    );
    const page = `/api/runs/${encodeURIComponent(run.runId)}`;
    return {
      listed: mine.length,
      page: (await call(credential, 'GET', page)).status,
      logs: logs.status === 200 ? logs.body.data.length : logs.status,
      output: (
        await call(credential, 'POST', '/api/runs/output', run.outputRef)
      ).body.data?.content,
    };
  }

  test('is open to who set it up and to the owner, and to nobody else', async () => {
    // Both ran before anybody asked whose automations run.
    const earlier = async (home: string) => {
      const scheduler = new BuiltinScheduler({
        ledger: createSchedulerLedger({ directory: join(home, 'scheduler') }),
        turnAdapter: {
          invoke: async () => ({ kind: 'completed', output: 'what it wrote' }),
        },
      } as never);
      for (const [name, by] of [['bobs', BOB], ['nobodys']]) {
        await scheduler.addJob({
          name,
          schedule: { kind: 'every', everyMs: 86_400_000 },
          prompt: `do ${name}`,
          ...(by ? { createdBy: { userId: by } } : {}),
        } as never);
        await scheduler.runJob(name!);
      }
      await scheduler.stop();
    };
    const { call, phone, bob } = await station(
      { owners: LOCAL_OPERATOR_PRINCIPAL_ID },
      { bob: 'theirs', earlier },
    );
    await vi.waitFor(async () =>
      expect(
        (await listed(call, phone)).map((run) => run.sourceId).sort(),
      ).toEqual(['bobs', 'nobodys', 'owners']),
    );
    const runs = await listed(call, phone);
    const runOf = (name: string) =>
      runs.find(({ sourceId }) => sourceId === name)!;

    const open = { listed: 1, page: 200, logs: 1, output: 'what it wrote' };
    expect(await seen(call, phone, runOf('owners'))).toEqual(open);
    expect(await seen(call, phone, runOf('nobodys'))).toEqual(open);
    expect(await seen(call, phone, runOf('bobs'))).toEqual(open);
    // Others get the list of runs, with when each ran and why it failed. Its
    // page, its output, the automations and what needs somebody are the
    // owner's here.
    const theirs = { listed: 1, page: 403, logs: 403, output: undefined };
    const closed = { ...theirs, listed: 0 };
    expect(await seen(call, bob, runOf('bobs'))).toEqual(theirs);
    expect(await seen(call, bob, runOf('owners'))).toEqual(closed);
    // Nobody recorded: the owner's alone.
    expect(await seen(call, bob, runOf('nobodys'))).toEqual(closed);
    expect(await call(bob, 'GET', '/api/attention')).toMatchObject({
      status: 403,
      body: { code: 'station_owner_only' },
    });
    // The answer is the one for a run that isn't there.
    const read = (runId: string) =>
      call(bob, 'GET', `/api/runs/${encodeURIComponent(runId)}`);
    expect(await read(runOf('owners').runId)).toEqual(
      await read(`${runOf('owners').runId}-not-there`),
    );
  });

  test('and stopped at a tool asks the owner until they change the automation', async () => {
    const { call, phone } = await station({
      'it-stops': LOCAL_OPERATOR_PRINCIPAL_ID,
    });
    await call(phone, 'POST', '/scheduler/jobs/it-stops/run');
    const asks = async (credential: string) => {
      const answer = await call(credential, 'GET', '/api/attention');
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return (answer.body.data.items as { kind: string }[]).length;
    };
    expect(await asks(phone)).toBe(1);
    expect(
      (
        await call(phone, 'PUT', '/scheduler/jobs/it-stops', {
          prompt: 'do without it',
        })
      ).status,
    ).toBe(200);
    expect(await asks(phone)).toBe(0);
  });
});

describe('what earlier starts left behind', () => {
  // Finding 7.
  test('guests of a Project count, also with sharing switched off now', async () => {
    const { list, phone } = await station(
      { 'from-an-old-phone': OLD_PHONE },
      {
        sharingOff: true,
        earlier: async (home) => {
          const storage = new FileStorageAdapter(home);
          const sharing = createProjectMembershipRuntime(
            home,
            'environment-local',
            storage,
          );
          sharing.close();
          // A guest who was invited and removed again.
          const { DatabaseSync } = await import('node:sqlite');
          const db = new DatabaseSync(
            security(home, 'project-membership.sqlite'),
          );
          db.exec(
            `INSERT INTO shared_projects VALUES ('p1', 'portable', 'team');
             INSERT INTO project_members VALUES ('p1', '${BOB}', '{}');`,
          );
          db.close();
        },
      },
    );
    const [job] = await list(phone);
    expect(job?.wontRun).toBeDefined();
    expect(job).not.toHaveProperty('ownerSince');
    expect(support.ran).toEqual([]);
  });

  test('sharing that was never used takes nothing from the owner', async () => {
    const { list, phone } = await station(
      { 'from-an-old-phone': OLD_PHONE },
      { sharingOff: true },
    );
    await vi.waitFor(() =>
      expect(support.ran).toEqual(['do from-an-old-phone']),
    );
    expect((await list(phone))[0]).toMatchObject({
      ownerSince: { how: 'alone', from: OLD_PHONE },
    });
  });

  // Finding 8.
  test.each([
    ['at the start that finds it gone', 0],
    ['and at the next one', 1],
  ])(
    'a lost list of devices is not known, never “alone”: %s',
    async (_, startsSince) => {
      const { list, call } = await station(
        { mine: LOCAL_OPERATOR_PRINCIPAL_ID, 'from-an-old-phone': OLD_PHONE },
        {
          earlier: (home, pairing) => {
            pair(pairing, {
              name: 'Bob phone',
              requester: 'bob@example.test',
              answer: 'legacy-binding',
            });
            rmSync(security(home, 'paired-devices.json'));
            for (let start = 0; start < startsSince; start += 1) {
              // A start that writes a new list, which says nothing of Bob.
              const next = new DevicePairingService({
                homeDir: home,
                environmentId: '33333333-3333-4333-8333-333333333333',
                ownerDeviceStanding: true,
              });
              pair(next, { name: 'Owner laptop' });
            }
          },
        },
      );
      // The owner loses nothing of their own, and nothing is made theirs.
      await vi.waitFor(() => expect(support.ran).toEqual(['do mine']));
      const jobs = await list(OPERATOR_SECRET);
      expect(jobs.find(({ name }) => name === 'mine')).not.toHaveProperty(
        'wontRun',
      );
      const old = jobs.find(({ name }) => name === 'from-an-old-phone')!;
      expect(old.wontRun).toBeDefined();
      expect(old).not.toHaveProperty('ownerSince');
      // They can still say that it is.
      expect(
        (
          await call(
            OPERATOR_SECRET,
            'POST',
            '/scheduler/jobs/from-an-old-phone/take-over',
            { jobId: old.unattendedPrincipal!.jobId },
          )
        ).status,
      ).toBe(200);
    },
  );

  // Finding 6.
  test('the owner’s own old phone is nobody else’s access', async () => {
    const { list, phone } = await station(
      { 'under-the-login': CASEY, 'from-an-old-phone': OLD_PHONE },
      {
        hostLogin: CASEY_LOGIN,
        earlier: (home, pairing) => {
          const old = pair(pairing, {
            name: 'Old phone',
            requester: CASEY_LOGIN,
            answer: 'legacy-binding',
          });
          pairing.revokeDevice(old.device.id, 'operator-credential');
          asMainLeftIt(home);
        },
      },
    );
    await vi.waitFor(() =>
      expect([...support.ran].sort()).toEqual([
        'do from-an-old-phone',
        'do under-the-login',
      ]),
    );
    for (const job of await list(phone))
      expect(job, job.name).not.toHaveProperty('wontRun');
  });

  test('a second Station still counts, and the owner is asked', async () => {
    const { list } = await station(
      { 'from-an-old-phone': OLD_PHONE },
      {
        earlier: (home, pairing) => {
          pair(pairing, { name: 'Studio', kind: 'delegation' });
          asMainLeftIt(home);
        },
      },
    );
    const [job] = await list(OPERATOR_SECRET);
    expect(job?.wontRun).toBeDefined();
    expect(support.ran).toEqual([]);
  });
});

// Finding 1.
describe('the owner’s own access tokens after the update', () => {
  const world = async (scope: string, login = CASEY_LOGIN) => {
    let secret = '';
    const made = await station(
      { mine: LOCAL_OPERATOR_PRINCIPAL_ID },
      {
        hostLogin: CASEY_LOGIN,
        earlier: async (home, pairing) => {
          const phone = pair(pairing, {
            name: 'Phone',
            requester: login,
            answer: 'legacy-binding',
          });
          secret = (await pairing.mintPersonalToken({
            name: 'Backup',
            ownerPrincipalId: `human:tailscale-serve:${login}`,
            binding: phone.device.principalBinding!,
            scope,
            expiresAt: null,
          }))!.secret;
          asMainLeftIt(home);
        },
      },
    );
    return { ...made, secret };
  };
  const READ = 'orchestration:read';
  const BOTH = 'orchestration:read orchestration:operate';

  test('work as the owner, no further than what they were made for', async () => {
    const reader = await world(READ);
    expect((await reader.list(reader.secret)).map(({ name }) => name)).toEqual([
      'mine',
    ]);
    for (const path of ['/api/orchestration/sessions', '/api/runs'])
      expect(
        (await reader.call(reader.secret, 'GET', path)).status,
        path,
      ).not.toBe(403);
    // A token that reads sets up nothing.
    expect(
      (await reader.call(reader.secret, 'POST', '/scheduler/jobs', NEW)).status,
    ).toBe(403);
    // And none settles what only the owner in person may.
    expect(
      (
        await reader.call(
          reader.secret,
          'POST',
          `/api/pairing/people/${encodeURIComponent('human:local:operator')}/tokens/x/keep`,
        )
      ).status,
    ).toBeGreaterThanOrEqual(401);

    const operator = await world(BOTH);
    expect(
      (await operator.call(operator.secret, 'POST', '/scheduler/jobs/mine/run'))
        .status,
    ).toBe(200);
  });

  test('of somebody else stay theirs', async () => {
    const { call, secret } = await world(BOTH, 'bob@example.test');
    expect(
      (await call(secret, 'GET', '/api/orchestration/sessions')).status,
    ).toBeGreaterThanOrEqual(401);
  });

  test('can be made again from the owner’s phone', async () => {
    const { call, list, phone, pairing } = await world(READ);
    const made = await call(phone, 'POST', '/api/access/tokens', {
      name: 'New backup',
      scope: READ,
      expiresInDays: 30,
    });
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    const { secret } = made.body;
    // It reads as the owner, sets up nothing, and makes no other.
    expect((await list(secret)).map(({ name }) => name)).toEqual(['mine']);
    expect(
      (await call(secret, 'GET', '/api/orchestration/sessions')).status,
    ).toBe(200);
    expect((await call(secret, 'POST', '/scheduler/jobs', NEW)).status).toBe(
      403,
    );
    expect(
      (
        await call(secret, 'POST', '/api/access/tokens', {
          name: 'x',
          scope: READ,
        })
      ).status,
    ).toBe(403);
    // The phone lists it beside the one from before the update.
    const listed = await call(phone, 'GET', '/api/access/tokens');
    expect(
      listed.body.tokens.map(({ name }: { name: string }) => name).sort(),
    ).toEqual(['Backup', 'New backup']);
    // It ends with the phone that made it.
    pairing.revokeDevice(
      pairing.identifyDevice(phone)!.id,
      'operator-credential',
    );
    expect(
      (await call(secret, 'GET', '/api/orchestration/sessions')).status,
    ).toBe(401);
  });
});
