/**
 * #3161, end to end: a pull request an EXTERNAL engine declares reaches the
 * Task, and a Task a person opted in closes when that pull request merges.
 *
 * Everything between the engine and the Task is real: the engine's own
 * station-control MCP connection (`/mcp/station-control` with the URL token a
 * Codex session is given), the tool, the production runtime composition
 * (`configureRuntimeRoutes`: credential pipeline, authority guard, caller and
 * scope derivation, the declare route), the real `OrchestrationService` over a
 * real SQLite event store, the real declaration operation and exact-identity
 * resolver, the real session-outputs and Task keep routes, the real
 * `TaskGraphService` and its close-out. The stand-ins are the engine itself
 * (a fake Codex adapter whose turn events the test publishes), the forge (a
 * fake provider that reports each pull request's state) and the repository
 * the workspace is.
 */

import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { pullRequestFeedbackKey } from '@kontourai/station-contracts/pull-request-feedback';
import type {
  PullRequest,
  PullRequestRepositoryIdentityContext,
  PullRequestResult,
} from '@kontourai/station-contracts/pull-request-provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { UNIFIED_SEARCH_V1 } from '@kontourai/station-contracts/unified-search';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { UsageAggregator } from '../../../analytics/usage-aggregator.js';
import { registerPullRequestProvider } from '../../../providers/registries/registry.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { __resetStationServerSelfAttestationForTests } from '../../../security/station-server-scope.js';
import { automationConfigurationFingerprint } from '../../../services/automation/automation-intent.js';
import {
  createAutomationLedger,
  SharedAutomationLedger,
} from '../../../services/automation/automation-ledger.js';
import { AutomationStore } from '../../../services/automation/automation-store.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { NotificationService } from '../../../services/notifications/notification-service.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { SESSION_LOCAL_PROJECT_ID_METADATA_KEY } from '../../../services/orchestration/session-project-identity.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { TaskWorktreeStore } from '../../../services/projects/task-worktree-store.js';
import { WorktreeProvisioningService } from '../../../services/projects/worktree-provisioning-service.js';
import { ConversationPullRequestLinkStore } from '../../../services/pull-requests/conversation-pull-request-link-store.js';
import { LinkedPullRequestSnapshots } from '../../../services/pull-requests/linked-pull-request-snapshots.js';
import { NativeDeclaredPullRequestResolver } from '../../../services/pull-requests/native-declared-pull-request-resolver.js';
import {
  PullRequestFeedbackStore,
  pullRequestFeedbackStorePath,
} from '../../../services/pull-requests/pull-request-feedback-store.js';
import type { PullRequestRepositoryContextResolver } from '../../../services/pull-requests/pull-request-repository-context-resolver.js';
import { createRuntimeSearch } from '../../../services/search/runtime-search.js';
import { DevicePairingService } from '../../../services/ssh/device-pairing-service.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../../utils/internal-api-token.js';
import { createLogger } from '../../../utils/logger.js';
import { orchestrationUsageRefFor } from '../../bootstrap/orchestration-usage-ref.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpToken,
} from '../../mcp/station-control-mcp-token.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';

/** Finalization opens checked repository snapshots; slow on a loaded host. */
const FINALIZED = { timeout: 15_000, interval: 50 };

const support = vi.hoisted(() => ({
  notificationService: undefined as unknown,
  closeWatches: undefined as (() => void) | undefined,
  /**
   * What the runtime hands the scheduler to run on its minute tick. The
   * scheduler is a stand-in here, so a test that needs a tick calls it.
   */
  pullRequestFeedback: undefined as
    | { tick(input: { now: number; signal: AbortSignal }): void }
    | undefined,
}));

vi.mock('../runtime-route-support.js', async () => {
  const { configureGitHubWatches } = await import(
    '../github-watch-composition.js'
  );

  const stub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: (
      context: Parameters<typeof configureGitHubWatches>[0],
      _flowRuns: unknown,
      options: Parameters<typeof configureGitHubWatches>[1],
    ) => {
      support.pullRequestFeedback = options.pullRequestFeedback;
      const home = context.configLoader.getProjectHomeDir();
      const automationStore = new AutomationStore(home);
      const automationLedger = new SharedAutomationLedger(
        () => createAutomationLedger({ directory: join(home, 'automation') }),
        () => true,
      );
      const watches = configureGitHubWatches(
        context,
        options,
        automationStore,
        automationLedger,
      );
      support.closeWatches = () => {
        watches.unsubscribeReactiveWatchFlush?.();
        watches.githubWebhookIntake?.close();
        watches.reactiveWatches?.close();
        automationLedger.close();
      };
      return {
        ...watches,
        automationLedger,
        automationStore,
        schedulerService: stub,
        notificationService: support.notificationService,
        attentionProjection: stub,
        webPushService: stub,
        webPushEnabled: false,
      };
    },
    createRuntimeSystemRouteDeps: () => stub,
  };
});

/** Answers every unlisted member with an inert, non-thenable proxy. */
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

/**
 * The forge: pull requests of the workspace's repository, by state. The
 * provider registry keeps one provider per id for the life of the worker, so
 * the forge is one object and each test starts it empty.
 */
const states: Record<string, string> = {};
/** Every feedback read the forge was asked for, in order. */
const feedbackReads: string[] = [];
const forge = {
  id: 'testforge',
  canServeHost: (host: string) => host === 'forge.test',
  getHost: () => 'forge.test',
  getPullRequestByIdentity: async (
    context: PullRequestRepositoryIdentityContext,
    ref: string,
  ): Promise<PullRequestResult<PullRequest>> => {
    const state =
      states[`${context.repository.owner}/${context.repository.name}#${ref}`];
    if (!state) return { available: false, reason: 'not found' } as never;
    return {
      available: true,
      data: {
        provider: 'testforge',
        host: context.host,
        repository: context.repository,
        ref,
        nativeId: `native-${ref}`,
        url: 'https://forge.test/kontourai/station/pull/7',
        title: 'The fix',
        body: null,
        state,
        author: { login: 'codex' },
        sourceBranch: 'fix',
        targetBranch: 'main',
        commits: 1,
        reviewStatus: 'NONE',
        comments: 0,
        mergeability: 'unknown',
      },
    } as never;
  },
  /** The one read the pull request poller makes of a claimed pull request. */
  getFeedbackObservation: async (
    context: PullRequestRepositoryIdentityContext,
    ref: string,
  ) => {
    const key = `${context.repository.owner}/${context.repository.name}#${ref}`;
    feedbackReads.push(key);
    const state = states[key];
    if (!state)
      return { state: 'unavailable', cause: 'not-found', reason: 'not found' };
    return {
      state: 'observed',
      observation: {
        identity: {
          provider: 'testforge',
          host: context.host,
          repository: context.repository,
          ref,
        },
        url: `https://forge.test/kontourai/station/pull/${ref}`,
        state,
        draft: false,
        headSha: `head-${ref}`,
        baseSha: 'base',
        headRefName: 'fix',
        baseRefName: 'main',
        mergeable: 'unknown',
        checks: [],
        checksTruncated: false,
        threads: [],
        threadsTotal: 0,
        reviews: [],
        observedAt: new Date().toISOString(),
      },
    };
  },
};

const OPERATOR_CREDENTIAL = 'test-only-operator-credential-declare-engine';
const THREAD = 'codex-session-1';
const PROJECT = 'project-alpha';
const AT = '2026-10-04T00:00:00.000Z';
const makeTempDir = trackTempDirs();

describe('an external engine declares a pull request: the Task shows it, a merge closes the Task', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    support.closeWatches?.();
    support.closeWatches = undefined;
    __resetStationControlMcpTokensForTests();
    const failures: unknown[] = [];
    for (const close of closers.splice(0)) {
      try {
        await close();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length)
      throw new AggregateError(failures, 'Engine declaration teardown failed');
  });

  async function setup(
    options: {
      git?: boolean;
      search?: boolean;
      /** The Agent whose conversation the session is; a person can settle it. */
      agent?: string;
      /** Who the session is recorded to; the operator unless given. */
      owner?: string;
    } = {},
  ) {
    const homeDir = makeTempDir('station-declare-engine-');
    // A git workspace sits in its own parent, so the `<repo>-worktrees`
    // sibling a Task worktree is made in is cleaned up with it.
    const workspace = options.git
      ? join(realpathSync(makeTempDir('station-declare-engine-wt-')), 'repo')
      : realpathSync(makeTempDir('station-declare-engine-ws-'));
    mkdirSync(workspace, { recursive: true });
    if (options.git) {
      const git = (...args: string[]) =>
        execFileSync('git', args, {
          cwd: workspace,
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: 'Station Test',
            GIT_AUTHOR_EMAIL: 'test@station.invalid',
            GIT_COMMITTER_NAME: 'Station Test',
            GIT_COMMITTER_EMAIL: 'test@station.invalid',
          },
          windowsHide: true,
        });
      git('init', '--quiet', '--initial-branch=main');
      writeFileSync(join(workspace, 'README.md'), 'project\n');
      git('add', 'README.md');
      git('commit', '--quiet', '-m', 'initial');
    }
    const notifications = new NotificationService(
      new EventBus(),
      homeDir,
      999_999,
    );
    closers.push(() => notifications.shutdown());
    support.notificationService = notifications;
    __resetStationServerSelfAttestationForTests();

    for (const key of Object.keys(states)) delete states[key];
    feedbackReads.length = 0;
    support.pullRequestFeedback = undefined;
    // The workspace is the repository `kontourai/station`.
    const contexts = {
      readExactIdentity: async <T>(
        _input: { workingDirectory?: string },
        read: (identity: PullRequestRepositoryIdentityContext) => Promise<T>,
      ) => {
        const identity: PullRequestRepositoryIdentityContext = {
          host: 'forge.test',
          repository: { owner: 'kontourai', name: 'station' },
        };
        return {
          available: true as const,
          identity,
          value: await read(identity),
        };
      },
    } satisfies Pick<PullRequestRepositoryContextResolver, 'readExactIdentity'>;

    // ── Station's own state: real store, service, Task graph ──────────────
    const store = new EventStore(join(homeDir, 'orchestration.sqlite'));
    closers.push(async () => {
      await store.close();
    });
    // Station reads an engine's events from `streamEvents`; this one has
    // none to say, since the test publishes the turn's events itself.
    const engineEvents = new AsyncEventQueue<CanonicalRuntimeEvent>();
    const adapter = {
      provider: 'codex',
      metadata: { displayName: 'Codex' },
      stopAll: async () => {},
      // The engine keeps no sessions of its own beyond the one Station runs.
      listSessions: async () => [],
      streamEvents: (options?: { signal?: AbortSignal }) =>
        engineEvents.iterable(options),
    };
    const orchestration = new OrchestrationService({
      adapterRegistry: {
        register() {},
        get: (id: string) => (id === 'codex' ? adapter : undefined),
        list: () => [adapter],
      } as never,
      eventBus: new EventBus(),
      eventStore: store,
      logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn() } as never,
      nativeDeclaredPullRequestResolver: new NativeDeclaredPullRequestResolver({
        providers: () => [forge as never],
        contexts,
      }),
    });
    closers.unshift(async () => {
      await orchestration.shutdown();
    });
    // Teardown runs the newest first: the engine's event stream ends before
    // the service shuts down (its shutdown marks sessions closed in the
    // store), and the store closes last.
    closers.unshift(async () => engineEvents.close());
    const projectService = {
      listProjects: () => [
        { id: PROJECT, slug: PROJECT, workingDirectory: workspace },
      ],
      getProject: (slug: string) => {
        if (slug !== PROJECT) throw new Error('missing project');
        return {
          id: PROJECT,
          slug: PROJECT,
          name: 'Project alpha',
          workingDirectory: workspace,
          createdAt: AT,
          updatedAt: AT,
        };
      },
    };
    const taskGraph = new TaskGraphService(homeDir, {
      projectService: projectService as never,
    });

    // The engine's session: Codex, owned by the operator, in project-alpha,
    // running a turn.
    (orchestration as any).sessionAdapters.set(THREAD, adapter);
    let eventNumber = 0;
    const emit = (event: Record<string, unknown>) => {
      eventNumber += 1;
      const eventId = `event-${eventNumber}`;
      (orchestration as any).projectAndPublishEvent({
        eventId,
        provider: 'codex',
        threadId: THREAD,
        createdAt: AT,
        ...event,
      } as CanonicalRuntimeEvent);
      return eventId;
    };
    emit({
      method: 'session.started',
      sessionId: THREAD,
      metadata: {
        userId: options.owner ?? LOCAL_OPERATOR_PRINCIPAL_ID,
        [SESSION_LOCAL_PROJECT_ID_METADATA_KEY]: PROJECT,
        ...(options.agent ? { assignedAgentSlug: options.agent } : {}),
      },
    });
    emit({ method: 'turn.started', turnId: 'turn-1', prompt: 'open a PR' });
    // The session the adapter started names the workspace it runs in.
    const started = (orchestration as any).sessionReadModel.get(THREAD);
    started.cwd = workspace;
    store.upsertSession({ ...started, cwd: workspace });

    // ── the runtime, listening ────────────────────────────────────────────
    const app = new Hono();
    let resolvePort!: (port: number) => void;
    const listening = new Promise<number>((resolve) => {
      resolvePort = resolve;
    });
    const server = serve(
      { fetch: app.fetch, hostname: '127.0.0.1', port: 0 },
      (info) => resolvePort((info as AddressInfo).port),
    );
    closers.unshift(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    const port = await listening;
    // A real paired device on this host holding the read tier only
    // (local-grant, so it acts for the person; its scope is what is under test).
    const pairingHome = join(homeDir, 'pairing');
    mkdirSync(join(pairingHome, 'security'), { recursive: true, mode: 0o700 });
    const pairing = new DevicePairingService({
      homeDir: pairingHome,
      environmentId: '22222222-2222-4222-8222-222222222222',
    });
    const offer = pairing.createOffer({
      endpoint: 'https://station.example.test',
      scope: 'orchestration:read',
    });
    const pairRequest = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Read-only device',
    });
    pairing.confirmRequest(
      pairRequest.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: pairRequest.matchNumber, mayDeny: true },
    );
    const readerCredential = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pairRequest.requestId,
      locality: 'home-possession',
      mintKind: 'local-grant',
    }).credential;
    const mintOwner = () => {
      const offer = pairing.createOffer({
        endpoint: 'https://station.example.test',
      });
      const pairRequest = pairing.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Local owner',
      });
      pairing.confirmRequest(
        pairRequest.requestId,
        { kind: 'presented-credential' },
        undefined,
        { matchNumber: pairRequest.matchNumber, mayDeny: true },
      );
      return pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pairRequest.requestId,
        locality: 'home-possession',
        mintKind: 'local-grant',
      }).credential;
    };
    const logger = createLogger({
      name: 'pull-request-route-test',
      level: 'error',
    });
    const featurePreviews = new FeaturePreviewRegistry(homeDir, logger);
    if (options.search) orchestration.initialize();
    const runtimeSearch = options.search
      ? createRuntimeSearch({
          stationId: 'station-test',
          tasks: taskGraph,
          transcripts: orchestration,
        })
      : undefined;
    if (runtimeSearch)
      closers.unshift(async () => {
        await runtimeSearch.close();
      });
    const context = deepStub({
      runtimeSearch,
      usageAggregator: new UsageAggregator(
        homeDir,
        orchestrationUsageRefFor(() => orchestration),
      ),
      featurePreviews,
      projectSharedTasks: undefined,
      deploymentAuthentication: undefined,
      localAccounts: undefined,
      applicationSessions: undefined,
      app,
      port,
      appConfig: {},
      configLoader: {
        getProjectHomeDir: () => homeDir,
        loadAppConfig: () => ({}),
      },
      logger,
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
      orchestrationService: orchestration,
      storageAdapter: deepStub({
        getProject: (slug: string) => {
          if (slug !== PROJECT) throw new Error('no project');
          return { id: PROJECT };
        },
      }),
      projectMembership: undefined,
      taskGraphService: taskGraph,
      projectService,
      environmentSecurityService: deepStub({
        verifyCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL ||
          pairing.verifyCredential(credential),
        authorizeCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL ||
          pairing.verifyCredential(credential),
        verifyOperatorCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        resolveGrantedScope: (credential: string) =>
          credential === OPERATOR_CREDENTIAL
            ? 'orchestration:read orchestration:operate access:manage'
            : pairing.identifyDevice(credential)?.scope,
        identifyDevice: (credential: string) =>
          pairing.identifyDevice(credential),
        credentialLocality: (credential: string) =>
          pairing.credentialLocality(credential),
        credentialMintKind: (credential: string) =>
          pairing.credentialMintKind(credential),
        // Owner standing as the pairing service itself judges it.
        credentialHasOwnerStanding: (credential: string) =>
          pairing.credentialHasOwnerStanding(credential),
        deviceHasOwnerStanding: (deviceId: string) =>
          pairing.deviceHasOwnerStanding(deviceId),
        devicePairing: pairing,
      }),
    });
    Reflect.set(context as object, 'buildRuntimeContext', () => context);
    const configured = configureRuntimeRoutes(
      context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
    );
    closers.unshift(async () => {
      // The room workers share the orchestration SQLite file. Retire them
      // before orchestration shutdown marks sessions closed in that store.
      const closed = await configured.projectTaskRoomRuntime?.close();
      expect(closed?.kind).toBe('closed');
    });
    await configured.kitLifecycleReady;
    // `configureRuntimeRoutes` registers the real forge CLIs (`github`,
    // `gitlab`); this fake is a provider of its own.
    registerPullRequestProvider(forge as never);
    const base = `http://127.0.0.1:${port}`;

    const operator = {
      'content-type': 'application/json',
      authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
    };
    const asCredential = async (
      credential: string,
      method: string,
      path: string,
      body?: unknown,
    ): Promise<{ status: number; json: any }> => {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: { ...operator, authorization: `Bearer ${credential}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      let json: any;
      try {
        json = JSON.parse(text);
      } catch {
        json = text;
      }
      return { status: response.status, json };
    };
    const asOperator = (method: string, path: string, body?: unknown) =>
      asCredential(OPERATOR_CREDENTIAL, method, path, body);
    const asReader = (method: string, path: string, body?: unknown) =>
      asCredential(readerCredential, method, path, body);
    /**
     * Someone else: a device paired from off this host for a tailnet person,
     * approved by the operator. It may read and operate, has no host shell,
     * and so holds no owner standing.
     */
    const visitorOffer = pairing.createOffer({
      endpoint: 'https://station.example.test',
      scope: 'orchestration:read orchestration:operate',
    });
    const visitorRequest = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: visitorOffer.offerId,
      proof: visitorOffer.challenge,
      deviceName: 'Visitor phone',
      source: 'tailnet',
      requester: { provider: 'tailscale-serve', login: 'visitor@github' },
    });
    pairing.confirmRequest(
      visitorRequest.requestId,
      {
        kind: 'presented-credential',
      },
      undefined,
      { matchNumber: visitorRequest.matchNumber, mayDeny: true },
    );
    const visitorCredential = pairing.exchange({
      offerId: visitorOffer.offerId,
      proof: visitorOffer.challenge,
      requestId: visitorRequest.requestId,
    }).credential;
    const asVisitor = (method: string, path: string, body?: unknown) =>
      asCredential(visitorCredential, method, path, body);

    /**
     * The engine's own station-control MCP connection: the URL-token
     * channel Codex is given (`bearer-exposed`), over streamable HTTP.
     */
    const mcpToken = mintStationControlMcpToken(THREAD, 'url-token').token;
    const mcp = async (id: number, method: string, params: object) => {
      const response = await fetch(
        `${base}/mcp/station-control?token=${mcpToken}`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        },
      );
      const text = await response.text();
      const data = text
        .split('\n')
        .find((line) => line.startsWith('data: '))
        ?.slice('data: '.length);
      return JSON.parse(data ?? text);
    };
    await mcp(1, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'codex', version: '0' },
    });
    /** Any Station Control tool, as the engine's agent calls it. */
    const tool = async (name: string, args: Record<string, unknown>) => {
      const reply = await mcp(3, 'tools/call', { name, arguments: args });
      const text = reply.result?.content?.[0]?.text;
      return {
        isError: reply.result?.isError === true || reply.error !== undefined,
        text: typeof text === 'string' ? text : JSON.stringify(reply),
      };
    };
    const declare = async (
      args: Record<string, unknown>,
    ): Promise<{ isError: boolean; body: any }> => {
      const reply = await mcp(2, 'tools/call', {
        name: 'declare_pull_request',
        arguments: args,
      });
      const result = reply.result;
      const text = result?.content?.[0]?.text;
      return {
        isError: result?.isError === true || reply.error !== undefined,
        body: text ? JSON.parse(text) : reply,
      };
    };

    /** The directory the engine's session recorded it runs in. */
    const setSessionCwd = (cwd: string) => {
      const session = (orchestration as any).sessionReadModel.get(THREAD);
      session.cwd = cwd;
      store.upsertSession({ ...session, cwd });
    };

    return {
      homeDir,
      mintOwner,
      asCredential,
      featurePreviews,
      tool,
      asVisitor,
      setSessionCwd,
      store,
      taskGraph,
      states,
      emit,
      declare,
      asOperator,
      asReader,
      workspace,
      base,
    };
  }

  const PR = {
    provider: 'testforge',
    host: 'forge.test',
    repository: { owner: 'kontourai', name: 'station' },
    ref: '7',
  };

  const OTHER_PR = { ...PR, ref: '8' };

  test('another person’s chat cannot wait for GitHub, which Station reads with its owner’s sign-in', async () => {
    const e = await setup({ owner: 'human:deployment:mira' });
    await e.featurePreviews.setEnabled('github-automation-actions', true);
    for (const [name, args] of [
      ['watch_workflow_run', { repository: 'someone/private' }],
      [
        'watch_pull_request',
        { repository: 'someone/private', pullRequestNumber: 7 },
      ],
    ] as const) {
      const refused = await e.tool(name, args);
      expect(refused.isError, refused.text).toBe(true);
      expect(refused.text).toContain('station_control_role_required');
    }
  });

  test('a verified MCP watch receives one matching signed webhook through the listening runtime', async () => {
    const e = await setup();
    const repo = 'kontourai/station';
    const args = { repository: repo, runId: '9103', oneShot: true };
    const disabled = await e.tool('watch_workflow_run', args);
    expect(disabled.isError, disabled.text).toBe(true);
    await e.featurePreviews.setEnabled('github-automation-observations', true);
    await e.featurePreviews.setEnabled('github-automation-actions', true);
    const store = new AutomationStore(e.homeDir);
    const { source, secret } = await store.createSource({
      kind: 'github-webhook',
      name: 'Station webhook',
      repository: repo,
    });
    await store.setEnabled({
      kind: 'source',
      id: source.id,
      expectedFingerprint: automationConfigurationFingerprint(store.read()),
      enabled: true,
    });
    const registration = await e.tool('watch_workflow_run', args);
    expect(registration.isError, registration.text).toBe(false);
    expect(registration.text).toContain('armed');
    const deliver = async (id: number, valid = true) => {
      const body = JSON.stringify({
        action: 'completed',
        repository: { id: 101, full_name: repo },
        workflow_run: {
          id,
          run_attempt: 1,
          status: 'completed',
          conclusion: 'failure',
          path: '.github/workflows/ci.yml',
          event: 'push',
          head_sha: 'c'.repeat(40),
          head_branch: 'main',
          html_url: `https://github.com/${repo}/actions/runs/${id}`,
          updated_at: new Date().toISOString(),
          repository: { id: 101, full_name: repo },
          head_repository: { id: 101, full_name: repo },
        },
      });
      const response = await fetch(
        `${e.base}/api/webhooks/github/${source.id}`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-github-event': 'workflow_run',
            'x-github-delivery': randomUUID(),
            'x-hub-signature-256':
              'sha256=' +
              createHmac('sha256', valid ? secret! : 'wrong')
                .update(body)
                .digest('hex'),
          },
          body,
        },
      );
      return { status: response.status, text: await response.text() };
    };
    const wakes = () =>
      e.store
        .threadInboxStore()
        .list(THREAD)
        .filter((entry) => entry.key.startsWith('reactive-watch:'));
    const invalid = await deliver(9103, false);
    expect([401, 403], invalid.text).toContain(invalid.status);
    const other = await deliver(9102);
    expect(other.status, other.text).toBe(202);
    expect(wakes()).toHaveLength(0);
    const accepted = await deliver(9103);
    expect(accepted.status, accepted.text).toBe(202);
    expect(wakes()).toHaveLength(1);
    const duplicate = await deliver(9103);
    expect(duplicate.status, duplicate.text).toBe(202);
    expect(wakes()).toHaveLength(1);
  });

  test('Search finds an explicitly linked chat before status is observed, only with feedback enabled', async () => {
    const e = await setup({ search: true, agent: 'codex' });
    const links = new ConversationPullRequestLinkStore(e.homeDir);
    await links.link(THREAD, PR, 'operator', () => true);
    const search = () =>
      e.asOperator('POST', '/api/search', {
        version: UNIFIED_SEARCH_V1,
        query: '#7',
        filters: { kinds: ['session'] },
      });
    const disabled = await search();
    expect(disabled.status).toBe(200);
    expect(disabled.json.data).toMatchObject({
      state: 'restricted',
      results: [],
    });
    await e.featurePreviews.setEnabled('pull-request-agent-feedback', true);
    const response = await search();
    expect(response.status).toBe(200);
    expect(response.json.data).toMatchObject({
      state: 'complete',
      results: [
        {
          providerId: 'station.linked-pull-requests',
          kind: 'session',
          id: THREAD,
          snippet: '#7 · kontourai/station · Status unavailable',
          openIntent: {
            kind: 'station-resource',
            resourceKind: 'session',
            resourceId: THREAD,
          },
        },
      ],
    });
    expect(feedbackReads).toEqual([]);
  });

  test('Search batches stored titles, ignores stale ones and does not schedule forge refreshes', async () => {
    const e = await setup({ search: true, agent: 'codex' });
    await e.featurePreviews.setEnabled('pull-request-agent-feedback', true);
    const links = new ConversationPullRequestLinkStore(e.homeDir);
    const store = new PullRequestFeedbackStore(
      pullRequestFeedbackStorePath(e.homeDir),
    );
    try {
      for (const [identity, title, age] of [
        [PR, 'Current release', 0],
        [OTHER_PR, 'Outdated release', 300_000],
      ] as const) {
        await links.link(THREAD, identity, 'operator', () => true);
        const observedAt = new Date(Date.now() - age).toISOString();
        store.writeObservation(pullRequestFeedbackKey(identity), {
          observation: {
            identity,
            url: `https://forge.test/kontourai/station/pull/${identity.ref}`,
            state: 'OPEN',
            draft: false,
            headSha: 'head',
            baseSha: 'base',
            headRefName: 'fix',
            baseRefName: 'main',
            mergeable: 'unknown',
            checks: [],
            checksTruncated: false,
            threads: [],
            threadsTotal: 0,
            reviews: [],
            observedAt,
            snapshot: { title, pullRequestState: 'OPEN', observedAt },
          },
          observedAt,
          unchangedSince: observedAt,
          digest: identity.ref,
        });
      }
    } finally {
      store.close();
    }
    const batch = vi.spyOn(
      PullRequestFeedbackStore.prototype,
      'workMapSnapshots',
    );
    const enroll = vi.spyOn(LinkedPullRequestSnapshots.prototype, 'get');
    try {
      const search = (query: string) =>
        e.asOperator('POST', '/api/search', {
          version: UNIFIED_SEARCH_V1,
          query,
          filters: { kinds: ['session'] },
        });
      const current = await search('Current release');
      expect(current.status).toBe(200);
      expect(current.json.data).toMatchObject({
        state: 'complete',
        results: [
          {
            id: THREAD,
            snippet: expect.stringContaining('#7 Current release'),
          },
        ],
      });
      expect(batch).toHaveBeenCalledExactlyOnceWith(
        [PR, OTHER_PR].map(pullRequestFeedbackKey),
      );
      const stale = await search('Outdated release');
      expect(stale.status).toBe(200);
      expect(stale.json.data).toMatchObject({ state: 'complete', results: [] });
      expect(enroll).not.toHaveBeenCalled();
      expect(feedbackReads).toEqual([]);
    } finally {
      batch.mockRestore();
      enroll.mockRestore();
    }
  });

  test('declared through the engine’s MCP connection, listed after the turn, kept onto the Task', async () => {
    const e = await setup();
    e.states['kontourai/station#7'] = 'OPEN';

    const declared = await e.declare({ ...PR, label: 'The fix' });
    expect(declared).toEqual({ isError: false, body: { status: 'declared' } });
    // The same call again is a repeat, not a second declaration.
    await expect(e.declare(PR)).resolves.toEqual({
      isError: false,
      body: { status: 'already-declared' },
    });

    // Nothing is listed until the turn completes.
    const before = await e.asOperator(
      'GET',
      `/api/orchestration/sessions/${THREAD}/outputs`,
    );
    expect(before.status).toBe(200);
    expect(before.json.data.items).toEqual([]);

    const eventId = e.emit({
      method: 'turn.completed',
      turnId: 'turn-1',
      finishReason: 'stop',
    });
    const listed = await e.asOperator(
      'GET',
      `/api/orchestration/sessions/${THREAD}/outputs`,
    );
    expect(listed.json.data.items).toEqual([
      expect.objectContaining({
        ref: { sessionId: THREAD, eventId },
        turnId: 'turn-1',
        label: 'The fix',
        descriptor: expect.objectContaining({
          kind: 'pull-request',
          provider: 'testforge',
          host: 'forge.test',
          repository: { owner: 'kontourai', name: 'station' },
          ref: '7',
          nativeId: 'native-7',
        }),
      }),
    ]);

    // A person keeps it onto the Task: the Task now shows the pull request.
    const task = await e.taskGraph.createTask({
      projectId: PROJECT,
      title: 'Ship the fix',
    });
    const kept = await e.asOperator(
      'POST',
      `/api/tasks/${task.id}/declared-outputs/${THREAD}/${eventId}/keep`,
      { operationId: 'keep-1' },
    );
    expect(kept.status).toBe(201);
    expect(kept.json.data).toMatchObject({
      status: 'kept',
      kind: 'pull-request',
      outcome: 'kept',
    });
    expect(
      e.taskGraph.listKeptDeclaredPullRequestsForSession(task.id, THREAD),
    ).toMatchObject([
      {
        provider: 'testforge',
        repository: { owner: 'kontourai', name: 'station' },
        ref: '7',
        provenance: { sessionId: THREAD, eventId },
      },
    ]);
  });

  test('a session whose turn is over is told so, and records nothing', async () => {
    const e = await setup();
    e.states['kontourai/station#7'] = 'OPEN';
    e.emit({
      method: 'turn.completed',
      turnId: 'turn-1',
      finishReason: 'stop',
    });
    await expect(e.declare(PR)).resolves.toEqual({
      isError: false,
      body: { status: 'no-active-turn' },
    });
  });

  test('a pull request outside the session’s own repository is refused as a tool error', async () => {
    const e = await setup();
    e.states['kontourai/station-2#7'] = 'OPEN';
    const refused = await e.declare({
      ...PR,
      repository: { owner: 'kontourai', name: 'station-2' },
    });
    expect(refused.isError).toBe(true);
  });

  async function declaredAndKept(e: Awaited<ReturnType<typeof setup>>) {
    await e.declare(PR);
    const eventId = e.emit({
      method: 'turn.completed',
      turnId: 'turn-1',
      finishReason: 'stop',
    });
    const task = await e.taskGraph.createTask({
      projectId: PROJECT,
      title: 'Ship the fix',
    });
    await e.taskGraph.updateTaskStatus(task.id, 'in_progress');
    await e.asOperator(
      'POST',
      `/api/tasks/${task.id}/declared-outputs/${THREAD}/${eventId}/keep`,
      { operationId: 'keep-1' },
    );
    return task;
  }

  test('landing overhead joins kept PR timestamps and authorized usage over HTTP, without counting cumulative restatements', async () => {
    const e = await setup();
    e.states['kontourai/station#7'] = 'OPEN';
    const task = await declaredAndKept(e);
    expect(e.taskGraph.listKeptDeclaredPullRequests(task.id)).toHaveLength(1);
    const path = '/api/analytics/landing-tax?days=7';
    const owner = e.mintOwner();
    expect((await e.asCredential(owner, 'GET', path)).status).toBe(404);
    await e.featurePreviews.setEnabled('pull-request-agent-feedback', true);
    const opened = Date.now() - 60_000;
    const observedAt = new Date().toISOString();
    const store = new PullRequestFeedbackStore(
      pullRequestFeedbackStorePath(e.homeDir),
    );
    try {
      store.writeObservation(pullRequestFeedbackKey(PR), {
        observation: {
          identity: PR,
          url: 'https://forge.test/kontourai/station/pull/7',
          state: 'OPEN',
          draft: false,
          headSha: 'head',
          baseSha: 'base',
          headRefName: 'fix',
          baseRefName: 'main',
          mergeable: 'unknown',
          checks: [],
          checksTruncated: false,
          threads: [],
          threadsTotal: 0,
          reviews: [],
          observedAt,
          snapshot: {
            title: 'Private title',
            pullRequestState: 'OPEN',
            createdAt: new Date(opened).toISOString(),
            observedAt,
          },
        },
        observedAt,
        unchangedSince: observedAt,
        digest: PR.ref,
      });
    } finally {
      store.close();
    }
    e.emit({ method: 'session.configured', metadata: { taskId: task.id } });
    for (const [provider, offset, promptTokens] of [
      ['claude', -1000, 25],
      ['claude', 1000, 5],
      ['codex', 2000, 400],
    ] as const) {
      e.emit({
        method: 'token-usage.updated',
        provider,
        createdAt: new Date(opened + offset).toISOString(),
        turnId: `turn-${offset}`,
        promptTokens,
        completionTokens: 5,
      });
    }
    const response = await e.asCredential(owner, 'GET', path);
    expect(response.status, JSON.stringify(response.json)).toBe(200);
    expect(response.json.data).toMatchObject({
      attributedReceipts: 2,
      unsupportedReceipts: 1,
      prePrOpenTokens: 30,
      postPrOpenTokens: 10,
      landingTaxRatio: 0.25,
    });
    expect(JSON.stringify(response.json)).not.toContain('Private title');
    expect((await e.asOperator('GET', path)).status).toBe(403);
    expect((await e.asReader('GET', path)).status).toBe(403);
    await e.featurePreviews.setEnabled('pull-request-agent-feedback', false);
    expect((await e.asCredential(owner, 'GET', path)).status).toBe(404);
  });

  // #4507: a Task whose Project isolates Sessions in worktrees runs them in
  // the Task's own worktree. Keeping their pull request compares the
  // Session's directory with that worktree, not the Project checkout, so the
  // Task can be opted in to close on merge; the merge then finalizes it.
  test('a worktree Task keeps its Session’s pull request, and the merge finalizes its clean worktree', async () => {
    const e = await setup({ git: true });
    e.states['kontourai/station#7'] = 'OPEN';
    const task = await e.taskGraph.createTask({
      projectId: PROJECT,
      title: 'Ship the fix in its worktree',
    });
    await e.taskGraph.updateTaskStatus(task.id, 'in_progress');
    // The Task's worktree as dispatch records it: real provisioning, the
    // real store writer.
    const { metadata: worktree } =
      await new WorktreeProvisioningService().provisionForTask({
        repoPath: e.workspace,
        taskId: task.id,
        providerKind: 'codex',
        isolation: { mode: 'worktree' },
      });
    await new TaskWorktreeStore(e.homeDir).update(task.id, () => ({
      taskCreatedAt: task.createdAt,
      worktree,
    }));
    e.setSessionCwd(worktree.path);

    await e.declare(PR);
    const eventId = e.emit({
      method: 'turn.completed',
      turnId: 'turn-1',
      finishReason: 'stop',
    });
    const kept = await e.asOperator(
      'POST',
      `/api/tasks/${task.id}/declared-outputs/${THREAD}/${eventId}/keep`,
      { operationId: 'keep-worktree' },
    );
    expect(kept.status, JSON.stringify(kept.json)).toBe(201);
    expect(kept.json.data).toMatchObject({ status: 'kept', outcome: 'kept' });

    const optIn = await e.asOperator(
      'PUT',
      `/api/tasks/${task.id}/close-on-merge`,
      { enabled: true },
    );
    expect(optIn.status).toBe(200);
    e.states['kontourai/station#7'] = 'MERGED';
    await e.asOperator('GET', `/api/conversation-pull-requests/${THREAD}`);
    await vi.waitFor(() =>
      expect(e.taskGraph.readTask(task.id)?.status).toBe('done'),
    );
    // #4554: close-on-merge writes the end time in the same write as done.
    const closed = e.taskGraph.readTask(task.id)!;
    expect(closed.endedAt).toBe(closed.updatedAt);
    // Clean, and its branch has no commit of its own: removed and forgotten.
    await vi.waitFor(() => {
      expect(existsSync(worktree.path)).toBe(false);
      expect(e.taskGraph.readTaskWorktree(task.id)).toBeUndefined();
    }, FINALIZED);
  });

  // A corrupt (or newer-version) worktree store reads as no entries: a
  // shared Task still keeps its Session's pull request, and a worktree
  // Task's keep is an ordinary refusal, never a server error.
  test('an unreadable worktree store does not break keeping', async () => {
    const e = await setup({ git: true });
    e.states['kontourai/station#7'] = 'OPEN';
    writeFileSync(join(e.homeDir, 'task-worktrees.json'), 'not json');
    await e.declare(PR);
    const eventId = e.emit({
      method: 'turn.completed',
      turnId: 'turn-1',
      finishReason: 'stop',
    });
    const shared = await e.taskGraph.createTask({
      projectId: PROJECT,
      title: 'Shared Task',
    });
    const kept = await e.asOperator(
      'POST',
      `/api/tasks/${shared.id}/declared-outputs/${THREAD}/${eventId}/keep`,
      { operationId: 'keep-shared' },
    );
    expect(kept.status, JSON.stringify(kept.json)).toBe(201);

    // The Session now runs in a Task's worktree the store cannot vouch for.
    const worktreeTask = await e.taskGraph.createTask({
      projectId: PROJECT,
      title: 'Worktree Task',
    });
    const { metadata } =
      await new WorktreeProvisioningService().provisionForTask({
        repoPath: e.workspace,
        taskId: worktreeTask.id,
        providerKind: 'codex',
        isolation: { mode: 'worktree' },
      });
    e.setSessionCwd(metadata.path);
    const refused = await e.asOperator(
      'POST',
      `/api/tasks/${worktreeTask.id}/declared-outputs/${THREAD}/${eventId}/keep`,
      { operationId: 'keep-worktree' },
    );
    expect(refused.status).toBe(404);
  });

  test('a Task a person opted in is done after the pull request merges and the conversation refreshes', async () => {
    const e = await setup();
    e.states['kontourai/station#7'] = 'OPEN';
    const task = await declaredAndKept(e);
    const optIn = await e.asOperator(
      'PUT',
      `/api/tasks/${task.id}/close-on-merge`,
      {
        enabled: true,
      },
    );
    expect(optIn.status).toBe(200);
    expect(optIn.json.data.closeOnMerge).toBe(true);

    // Still open at the provider: the refresh leaves the Task alone.
    const open = await e.asOperator(
      'GET',
      `/api/conversation-pull-requests/${THREAD}`,
    );
    expect(open.json.data.links).toMatchObject([
      {
        source: 'task-declared',
        status: { state: 'current', pullRequestState: 'OPEN' },
      },
    ]);
    expect(e.taskGraph.readTask(task.id)?.status).toBe('in_progress');

    e.states['kontourai/station#7'] = 'MERGED';
    await e.asOperator('GET', `/api/conversation-pull-requests/${THREAD}`);
    await vi.waitFor(() =>
      expect(e.taskGraph.readTask(task.id)?.status).toBe('done'),
    );
  });

  // A refresh is an `orchestration:read` call; moving a Task to done needs the
  // tier `PATCH /api/tasks/:id/status` needs.
  test('a read-only paired device refreshing does not close the Task; an operate-tier viewer does', async () => {
    const e = await setup();
    e.states['kontourai/station#7'] = 'OPEN';
    const task = await declaredAndKept(e);
    await e.asOperator('PUT', `/api/tasks/${task.id}/close-on-merge`, {
      enabled: true,
    });
    e.states['kontourai/station#7'] = 'MERGED';

    const read = await e.asReader(
      'GET',
      `/api/conversation-pull-requests/${THREAD}`,
    );
    // The device may read the refresh, and it sees the merge...
    expect(read.status, JSON.stringify(read.json)).toBe(200);
    expect(read.json.data.links).toMatchObject([
      { status: { pullRequestState: 'MERGED' } },
    ]);
    // ...but it does not move the Task.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(e.taskGraph.readTask(task.id)?.status).toBe('in_progress');

    await e.asOperator('GET', `/api/conversation-pull-requests/${THREAD}`);
    await vi.waitFor(() =>
      expect(e.taskGraph.readTask(task.id)?.status).toBe('done'),
    );
  });

  test('a pull request closed without merging leaves the Task open', async () => {
    const e = await setup();
    e.states['kontourai/station#7'] = 'OPEN';
    const task = await declaredAndKept(e);
    await e.asOperator('PUT', `/api/tasks/${task.id}/close-on-merge`, {
      enabled: true,
    });
    e.states['kontourai/station#7'] = 'CLOSED';
    const refreshed = await e.asOperator(
      'GET',
      `/api/conversation-pull-requests/${THREAD}`,
    );
    expect(refreshed.json.data.links).toMatchObject([
      { status: { pullRequestState: 'CLOSED' } },
    ]);
    // Give a (wrongly) detached close every chance to land.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(e.taskGraph.readTask(task.id)?.status).toBe('in_progress');
  });

  test('a Task nobody opted in stays as it is when its pull request merges', async () => {
    const e = await setup();
    e.states['kontourai/station#7'] = 'OPEN';
    const task = await declaredAndKept(e);
    e.states['kontourai/station#7'] = 'MERGED';
    await e.asOperator('GET', `/api/conversation-pull-requests/${THREAD}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(e.taskGraph.readTask(task.id)?.status).toBe('in_progress');
  });

  // The refresh route is named by no station-control tool, so the guard refuses
  // a tool's request to it before it can reach the close-out observer.
  test('a station-control tool request to the refresh route is refused and closes nothing', async () => {
    const e = await setup();
    e.states['kontourai/station#7'] = 'OPEN';
    const task = await declaredAndKept(e);
    await e.asOperator('PUT', `/api/tasks/${task.id}/close-on-merge`, {
      enabled: true,
    });
    e.states['kontourai/station#7'] = 'MERGED';
    const response = await fetch(
      `${e.base}/api/conversation-pull-requests/${THREAD}`,
      {
        headers: {
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_PROXY_CALLER_HEADER]: 'local',
          'x-station-control-caller-token': mintStationControlMcpToken(
            THREAD,
            'sdk-in-process',
          ).token,
        },
      },
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: 'station_control_route_unmapped',
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(e.taskGraph.readTask(task.id)?.status).toBe('in_progress');
  });

  test('an agent cannot opt a Task in: the authority guard names no tool for the route', async () => {
    const e = await setup();
    const task = await e.taskGraph.createTask({
      projectId: PROJECT,
      title: 'Not for an agent to close',
    });
    // The agent's own station-control credential, as the tool sends it.
    const response = await fetch(
      `${e.base}/api/tasks/${task.id}/close-on-merge`,
      {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_PROXY_CALLER_HEADER]: 'local',
          'x-station-control-caller-token': mintStationControlMcpToken(
            THREAD,
            'sdk-in-process',
          ).token,
        },
        body: JSON.stringify({ enabled: true }),
      },
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: 'station_control_route_unmapped',
    });
    expect(e.taskGraph.readTask(task.id)?.closeOnMerge).toBeUndefined();
  });

  // ── #5105: a chat settles when its last pull request is seen merged ──────
  const FEEDBACK_ON = {
    fixFailingChecks: true,
    addressReviewComments: true,
    reviewEachHead: false,
  };

  /**
   * An idle chat of the operator's with two linked pull requests, both
   * claimed for agent feedback so the poller reads them, and the previews
   * as given. Nothing here asks a forge for anything but the poller's tick.
   */
  async function linkedChat(
    options: { settlePreview?: boolean; idle?: boolean; owner?: string } = {},
  ) {
    const e = await setup({
      agent: 'codex',
      ...(options.owner ? { owner: options.owner } : {}),
    });
    await e.featurePreviews.setEnabled('conversation-resolution', true);
    await e.featurePreviews.setEnabled('pull-request-agent-feedback', true);
    if (options.settlePreview !== false)
      await e.featurePreviews.setEnabled('settle-when-done', true);
    e.states['kontourai/station#7'] = 'OPEN';
    e.states['kontourai/station#8'] = 'OPEN';
    // Linked by the person, as the link route's own store writes it.
    const links = new ConversationPullRequestLinkStore(e.homeDir);
    for (const link of [PR, OTHER_PR])
      await links.link(THREAD, link, 'operator', () => true);
    // Claimed with feedback on, as turning feedback on records it.
    const path = pullRequestFeedbackStorePath(e.homeDir);
    mkdirSync(join(path, '..'), { recursive: true });
    const claims = new PullRequestFeedbackStore(path);
    for (const identity of [PR, OTHER_PR])
      claims.writeClaim({
        prKey: pullRequestFeedbackKey(identity),
        identity,
        conversationId: THREAD,
        settings: FEEDBACK_ON,
        enabledBy: LOCAL_OPERATOR_PRINCIPAL_ID,
        now: new Date().toISOString(),
      });
    claims.close();
    if (options.idle !== false)
      e.emit({
        method: 'turn.completed',
        turnId: 'turn-1',
        finishReason: 'stop',
      });
    const workState = async () =>
      (await e.asOperator('GET', '/api/conversations/work-state')).json
        .data as {
        settled: Record<string, string>;
        autoSettled?: Record<string, string>;
      };
    let clock = Date.now();
    /**
     * The scheduler's minute tick, as the runtime wired it, far enough on
     * that every claim is due, and waited for until the forge was asked
     * `reads` more times.
     */
    const tick = async (reads: number) => {
      const feedback = support.pullRequestFeedback;
      if (!feedback) throw new Error('The runtime gave the scheduler no tick');
      const before = feedbackReads.length;
      clock += 7 * 60 * 60_000;
      feedback.tick({ now: clock, signal: new AbortController().signal });
      await vi.waitFor(
        () => expect(feedbackReads.length).toBe(before + reads),
        FINALIZED,
      );
      // The merges are passed on after that poll's deliveries.
      await new Promise((resolve) => setTimeout(resolve, 300));
    };
    return { ...e, workState, tick };
  }

  test('the poller’s own tick settles the operator’s chat when the last linked pull request is seen merged; reopened, it stays open', async () => {
    const e = await linkedChat();
    await e.tick(2);
    expect((await e.workState()).settled).toEqual({});

    e.states['kontourai/station#8'] = 'MERGED';
    await e.tick(2);
    expect((await e.workState()).settled).toEqual({});

    e.states['kontourai/station#7'] = 'MERGED';
    await e.tick(2);
    const state = await e.workState();
    expect(Object.keys(state.settled)).toEqual([THREAD]);
    // The read says the Station did it: the same time as the settled record.
    expect(state.autoSettled).toEqual({ [THREAD]: state.settled[THREAD] });

    // The person's own Reopen, through the route the inbox calls.
    const reopened = await e.asOperator(
      'PUT',
      `/api/conversations/${THREAD}/work-state`,
      { settled: false },
    );
    expect(reopened.status, JSON.stringify(reopened.json)).toBe(200);
    // Both merged pull requests are read again, and nothing settles.
    await e.tick(2);
    expect((await e.workState()).settled).toEqual({});
  });

  test.each([
    ['the settle preview off', { settlePreview: false }],
    ['a turn still running', { idle: false }],
    [
      'the chat recorded to another person',
      { owner: 'human:tailscale-serve:visitor@github' },
    ],
  ])('with %s the same merges settle nothing', async (_name, options) => {
    const e = await linkedChat(options);
    // Read open first: only a merge the Station saw happen counts.
    await e.tick(2);
    e.states['kontourai/station#7'] = 'MERGED';
    e.states['kontourai/station#8'] = 'MERGED';
    await e.tick(2);
    await e.tick(2);
    expect(existsSync(join(e.homeDir, 'conversation-work-state.json'))).toBe(
      false,
    );
    // Turned on afterwards, those merges are not seen a second time.
    await e.featurePreviews.setEnabled('settle-when-done', true);
    await e.tick(2);
    expect(existsSync(join(e.homeDir, 'conversation-work-state.json'))).toBe(
      false,
    );
  });

  test('with Open and Settled inbox off nothing settles and the read is refused as before', async () => {
    const e = await linkedChat();
    await e.tick(2);
    await e.featurePreviews.setEnabled('conversation-resolution', false);
    e.states['kontourai/station#7'] = 'MERGED';
    e.states['kontourai/station#8'] = 'MERGED';
    await e.tick(2);
    expect(existsSync(join(e.homeDir, 'conversation-work-state.json'))).toBe(
      false,
    );
    const read = await e.asOperator('GET', '/api/conversations/work-state');
    expect(read.status).toBe(404);
    expect(read.json.code).toBe('feature_preview_disabled');
  });
});
