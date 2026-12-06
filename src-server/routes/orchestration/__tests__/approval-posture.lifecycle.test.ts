/**
 * #2436 / #2418 / #2409: the approval-posture probe table, re-derived under
 * server order and driven end to end through the REAL HTTP routes
 * (`POST /api/orchestration/chat`, `/chat/:id/continue`, `/commands`), the
 * real foreground executor, the real `OrchestrationService` and the real
 * SQLite `EventStore`. Only the engine is a recording fake: each probe reads
 * the posture the engine was asked to run its LAST turn in.
 *
 * "Decide" is a `setApprovalMode` command from any device. A "report" is a
 * turn another device sends with no posture on it — a turn is not a
 * decision. An offline pick reaches the server riding the device's next
 * send (`setApprovalMode` on the `/chat` body) and is ordered by that
 * receipt. Each turn completes, so every continuation starts a new child
 * Session of the conversation: the recorded posture has to carry across
 * them (probes S1 and N).
 *
 * The hard bar: in no probe is the engine more permissive than the latest
 * decision by server order.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import type {
  ApprovalMode,
  ProviderSendTurnInput,
  ProviderSessionStartInput,
} from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { INTERNAL_SESSION_READ_SCOPE } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import type { ProviderAdapterMetadata } from '../../../providers/adapter-shape.js';
import type { FullAccessGrant } from '../../../security/coding-authority.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import {
  ApprovalInboxNotificationProvider,
  wireApprovalInboxNotifications,
} from '../../../services/approvals/approval-inbox.js';
import {
  type ExecutionSessionBinding,
  type ExecutionTargetExecutionDependencies,
  executeForegroundMessage,
} from '../../../services/execution-target/execution-target-execution.js';
import { NotificationService } from '../../../services/notifications/notification-service.js';
import { FileDelegationAttemptClaimStore } from '../../../services/orchestration/delegation-attempt-claim-store.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { createNotificationRoutes } from '../../operations/notifications.js';
import { createOrchestrationRoutes } from '../orchestration.js';

const OWNER = 'posture-owner';
const ENVIRONMENT = 'posture-station';
const CONVERSATION = 'conversation:posture';

class PostureAdapter extends GateTestAdapter {
  override readonly metadata: ProviderAdapterMetadata = {
    displayName: 'Claude Code',
    description: 'Approval posture lifecycle adapter',
    capabilities: ['agent-runtime'],
    sessionGrantScopes: ['rule'],
    modelLaunch: {
      defaultAtStart: 'engine-selected',
      omissionAtResume: 'engine-selected',
      omissionPerTurn: 'engine-selected',
      overrideAtStart: true,
      overrideAtResume: true,
      overridePerTurn: true,
    },
  };
  readonly starts: ProviderSessionStartInput[] = [];
  readonly turns: ProviderSendTurnInput[] = [];
  readonly answers: Array<{ requestId: string; decision: string }> = [];
  /** The context each answer reached the adapter with, in order. */
  readonly answerContexts: Array<Record<string, unknown> | undefined> = [];

  /** Sessions holding an open request the engine is waiting on. */
  readonly waiting = new Set<string>();

  override async hasSession(threadId?: string): Promise<boolean> {
    return threadId !== undefined && this.waiting.has(threadId);
  }

  /** Holds an answer until released (the race probe). */
  answerGate: Promise<void> | undefined;
  /** Whether an answer has reached the engine (and any gate). */
  answering = false;
  /**
   * Resolves once the request's resolution is persisted, so an answer
   * returns only after the store reads the request as resolved, as a fast
   * engine's would (the "read before the answer" ordering).
   */
  answerSettled:
    | ((threadId: string, requestId: string) => Promise<void>)
    | undefined;

  override async respondToRequest(
    threadId = '',
    requestId = '',
    decision = '',
    context?: Record<string, unknown>,
  ): Promise<void> {
    this.answering = true;
    await this.answerGate;
    this.answers.push({ requestId, decision });
    this.answerContexts.push(context);
    this.waiting.delete(threadId);
    this.events.push({
      eventId: `${requestId}:resolved`,
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      method: 'request.resolved',
      requestId,
      status: decision === 'decline' ? 'denied' : 'approved',
    } as CanonicalRuntimeEvent);
    await this.answerSettled?.(threadId, requestId);
  }

  override async startSession(input: ProviderSessionStartInput) {
    this.starts.push(input);
    const now = new Date().toISOString();
    this.events.push({
      eventId: `${input.threadId}:configured`,
      method: 'session.configured',
      provider: this.provider,
      threadId: input.threadId,
      sessionId: input.threadId,
      createdAt: now,
      metadata: input.metadata,
    } as CanonicalRuntimeEvent);
    return {
      provider: this.provider,
      threadId: input.threadId,
      status: 'ready' as const,
      createdAt: now,
      updatedAt: now,
    };
  }

  override async sendTurn(input: ProviderSendTurnInput) {
    this.turns.push(input);
    const turnId = `posture-turn-${this.turns.length}`;
    const base = {
      provider: this.provider,
      threadId: input.threadId,
      turnId,
      createdAt: new Date().toISOString(),
    } as const;
    this.events.push({
      ...base,
      eventId: `${turnId}:started`,
      method: 'turn.started',
      prompt: input.input,
    });
    this.events.push({
      ...base,
      eventId: `${turnId}:completed`,
      method: 'turn.completed',
      outputText: 'done',
    });
    return { threadId: input.threadId, turnId };
  }

  /** The posture the engine was asked to run its latest turn in. */
  lastTurnPosture(): unknown {
    return this.turns.at(-1)?.modelOptions?.approvalMode;
  }
}

function eventually(assertion: () => void | Promise<void>, timeoutMs = 5_000) {
  const started = Date.now();
  return new Promise<void>((resolve, reject) => {
    const check = async () => {
      try {
        await assertion();
        resolve();
      } catch (error) {
        if (Date.now() - started >= timeoutMs) reject(error);
        else setTimeout(check, 10);
      }
    };
    check();
  });
}

function binding(
  store: EventStore,
  conversationId: string,
): ExecutionSessionBinding | null {
  const root = store.conversationSessions(conversationId)[0];
  if (!root) return null;
  const configured = [...store.listEvents(root.sessionId)]
    .reverse()
    .find((item) => item.payload.method === 'session.configured')?.payload;
  const metadata =
    configured?.method === 'session.configured'
      ? configured.metadata
      : undefined;
  if (!metadata || typeof metadata.environmentId !== 'string') return null;
  return {
    environmentId: metadata.environmentId,
    agentId: 'claude',
    ...(typeof metadata.userId === 'string' ? { userId: metadata.userId } : {}),
  };
}

type Harness = Awaited<ReturnType<typeof createHarness>>;

async function createHarness(roots: string[], stationDefault?: ApprovalMode) {
  const root = mkdtempSync(join(tmpdir(), 'station-approval-posture-'));
  roots.push(root);
  const store = new EventStore(join(root, 'orchestration.sqlite'));
  const eventBus = new EventBus();
  const adapter = new PostureAdapter();
  adapter.answerSettled = (threadId, requestId) =>
    eventually(() => {
      expect(store.readCurrentRequestEvent(threadId, requestId)).toMatchObject({
        state: 'found',
        event: { method: 'request.resolved' },
      });
    });
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus,
    eventStore: store,
    resolveSessionAgent: async (input) => ({
      ...input,
      agent: { slug: 'claude' },
    }),
    resolveStationDefaultApprovalMode: async () => stationDefault,
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  const deps: ExecutionTargetExecutionDependencies = {
    resolveEnvironmentAccess: async () => ({
      apiBase: 'http://posture.station',
      environmentId: ENVIRONMENT,
      environmentName: 'Posture Station',
      kind: 'current',
    }),
    getAgent: async () => ({
      slug: 'claude',
      available: true,
      execution: { agentConnectionId: engineConnectionId('claude') },
    }),
    getConnection: async () => ({
      id: engineConnectionId('claude'),
      name: 'Claude Code',
      type: 'claude',
      kind: 'agent',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: { provider: 'claude' },
    }),
    getProject: async () => undefined,
    getProviderAdapter: (provider) => service.getProviderAdapter(provider),
    readInitialConversationContext: async () => undefined,
    readSessionBinding: async (_access, id) => binding(store, id),
    resolveConversationSession: async (_access, id, requested) =>
      service.resolveConversationContinuation(
        id,
        INTERNAL_SESSION_READ_SCOPE,
        requested,
      ),
    startSession: async (_access, input) => {
      const started = await service.startSessionInternal(
        { type: 'start-session', input },
        { userId: OWNER },
        {
          conversationIdentity: {
            conversationId: String(input.metadata?.conversationId),
            environmentId: String(input.metadata?.environmentId),
          },
        },
      );
      if (started.status !== 'accepted') throw new Error(started.message);
      await eventually(() => {
        expect(
          store
            .listEvents(input.threadId)
            .some((item) => item.payload.method === 'session.configured'),
        ).toBe(true);
      });
      return undefined;
    },
    sendTurn: async (_access, input) => {
      const dispatched = await service.dispatchWithReceipt(
        { type: 'sendTurn', input },
        { userId: OWNER },
      );
      if (!dispatched.result || !('turnId' in dispatched.result))
        throw new Error('dispatch returned no turn id');
      return { turnId: dispatched.result.turnId };
    },
    recordApprovalMode: (_access, pick) =>
      service.recordApprovalModeDecision(pick),
    createConversationId: () => CONVERSATION,
  };
  const execute = (input: {
    message: string;
    clientTurnId?: string;
    conversationId?: string;
    model?: { options?: Record<string, unknown> };
    setApprovalMode?: ApprovalMode;
    setApprovalModeBasedOn?: number | null;
    /** The route's grant, forwarded as the production composition does. */
    fullAccessGrant?: FullAccessGrant | null;
  }) =>
    executeForegroundMessage(
      {
        message: input.message,
        ...(input.clientTurnId ? { clientTurnId: input.clientTurnId } : {}),
        ...(input.conversationId
          ? { conversationId: input.conversationId }
          : {}),
        target: {
          environment: { kind: 'current' },
          agent: agentId('claude'),
          ...(input.model ? { model: input.model } : {}),
        },
        ...(input.setApprovalMode
          ? {
              setApprovalMode: input.setApprovalMode,
              setApprovalModeBasedOn: input.setApprovalModeBasedOn,
            }
          : {}),
        ...(input.fullAccessGrant
          ? { fullAccessGrant: input.fullAccessGrant }
          : {}),
        userId: OWNER,
      },
      deps,
    );
  const routes = createOrchestrationRoutes(service, {
    delegationAttemptClaimStore: new FileDelegationAttemptClaimStore(root),
    eventBus,
    logger: { debug: vi.fn() },
    getUserId: () => OWNER,
    executeForegroundMessage: (input) => execute(input),
    continueForegroundMessage: (input) =>
      execute({
        message: input.message,
        conversationId: input.conversationId,
        clientTurnId: input.clientTurnId,
        ...(input.fullAccessGrant
          ? { fullAccessGrant: input.fullAccessGrant }
          : {}),
      }),
  });
  const app = new Hono();
  // Every device in these probes acts as the operator in person (the
  // operator credential), which may put a session at full access (#2436
  // escalation authority is pinned in approval-full-access-authority).
  app.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      credential: 'operator-credential-fixture',
      authority: 'operator-credential',
      source: 'bearer',
    });
    await next();
  });
  app.route('/api/orchestration', routes);

  const post = async (path: string, body: unknown) => {
    const response = await app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return response;
  };
  // #2540: a follow-up runs in the SAME idle session, which already reads
  // `idle` from the previous turn — so settling counts this send's own
  // completed turn across the lineage rather than trusting the state alone.
  let settledTurns = 0;
  const turnsSettled = async () => {
    settledTurns += 1;
    await eventually(async () => {
      const lineage = store.conversationSessions(CONVERSATION);
      const current = lineage.at(-1);
      expect(current).toBeDefined();
      const completed = lineage.flatMap((item) =>
        store
          .listEvents(item.sessionId)
          .filter((event) => event.payload.method === 'turn.completed'),
      );
      expect(completed.length).toBeGreaterThanOrEqual(settledTurns);
      expect(
        (
          await service.readSession(
            current!.sessionId,
            INTERNAL_SESSION_READ_SCOPE,
          )
        )?.session.lifecycleState,
      ).toBe('idle');
    });
  };
  const currentThread = () =>
    store.conversationSessions(CONVERSATION).at(-1)?.sessionId;

  /**
   * The desktop's client: the latest decision sequence it has folded. It
   * learns sequences only from its own sends' results, never from the
   * phone's decisions (the probes model it missing them).
   */
  let seen: number | null = null;
  let turnNumber = 0;
  const nextTurnKey = () => `approval-fixture-${++turnNumber}`;
  const composerSend = async (
    body: Record<string, unknown>,
    carried?: ApprovalMode,
    defaultChannel?: ApprovalMode,
  ) => {
    const response = await post('/api/orchestration/chat', {
      ...body,
      clientTurnId: body.clientTurnId ?? nextTurnKey(),
      target: {
        environment: { kind: 'current' },
        agent: 'claude',
        ...(defaultChannel
          ? { model: { options: { approvalMode: defaultChannel } } }
          : {}),
      },
      ...(carried
        ? { setApprovalMode: carried, setApprovalModeBasedOn: seen }
        : {}),
    });
    const text = await response.text();
    expect(response.status, text).toBe(200);
    const recorded = (
      JSON.parse(text) as {
        data?: { approvalMode?: { sequence: number; recorded: boolean } };
      }
    ).data?.approvalMode;
    if (recorded) seen = recorded.sequence;
    await turnsSettled();
    return recorded;
  };

  return {
    root,
    store,
    service,
    adapter,
    eventBus,
    /** The composer's first send: `/chat`, optionally carrying a pick. */
    firstSend: (carried?: ApprovalMode, defaultChannel?: ApprovalMode) =>
      composerSend(
        { message: 'first', conversationId: CONVERSATION },
        carried,
        defaultChannel,
      ),
    /** A composer send on the existing conversation, maybe carrying a pick. */
    send: (carried?: ApprovalMode, defaultChannel?: ApprovalMode) =>
      composerSend(
        { message: 'again', conversationId: CONVERSATION },
        carried,
        defaultChannel,
      ),
    /**
     * A turn from outside the composer (#2418): attention replies, the
     * delegated-task coordinator and the session-detail composer continue
     * the conversation with no posture on the request at all.
     */
    async continueWithoutPosture() {
      const response = await post(
        `/api/orchestration/chat/${encodeURIComponent(CONVERSATION)}/continue`,
        { message: 'reply', clientTurnId: nextTurnKey() },
      );
      expect(response.status, await response.text()).toBe(200);
      await turnsSettled();
    },
    /**
     * Any other device's decision, through the public command route, made
     * having seen every decision so far (its basis is the latest one).
     */
    async decide(approvalMode: ApprovalMode) {
      const threadId = currentThread();
      expect(threadId).toBeDefined();
      const sequences = store
        .conversationSessions(CONVERSATION)
        .flatMap(({ sessionId }) => store.listEvents(sessionId))
        .filter((row) => row.payload.method === 'session.approval-mode-set')
        .map((row) => row.globalSequence);
      const response = await post('/api/orchestration/commands', {
        type: 'setApprovalMode',
        threadId,
        approvalMode,
        basedOnSequence: sequences.length > 0 ? Math.max(...sequences) : null,
      });
      const text = await response.text();
      expect(response.status, text).toBe(200);
      return JSON.parse(text) as {
        data: { approvalMode: ApprovalMode; sequence: number };
      };
    },
    post,
    currentThread,
    /** The engine opens an approval request on the current session. */
    async openRequest(requestId: string, payload: Record<string, unknown>) {
      const threadId = currentThread()!;
      adapter.waiting.add(threadId);
      adapter.events.push({
        eventId: `${requestId}:opened`,
        provider: adapter.provider,
        threadId,
        createdAt: new Date().toISOString(),
        method: 'request.opened',
        requestId,
        requestType: 'approval',
        title: `Allow ${String(payload.toolName)}`,
        payload,
      } as CanonicalRuntimeEvent);
      await eventually(() => {
        expect(store.readCurrentRequestEvent(threadId, requestId).state).toBe(
          'found',
        );
      });
      return threadId;
    },
    decisionEvents: () =>
      store
        .conversationSessions(CONVERSATION)
        .flatMap(({ sessionId }) => store.listEvents(sessionId))
        .map((row) => row.payload)
        .filter((payload) => payload.method === 'session.approval-mode-set'),
    decisions: () =>
      store
        .conversationSessions(CONVERSATION)
        .flatMap(({ sessionId }) => store.listEvents(sessionId))
        .filter((row) => row.payload.method === 'session.approval-mode-set')
        .map((row) =>
          row.payload.method === 'session.approval-mode-set'
            ? row.payload.approvalMode
            : undefined,
        ),
  };
}

describe('approval posture probe table under server order (#2436)', () => {
  const roots: string[] = [];
  const harnesses: Harness[] = [];

  afterEach(async () => {
    for (const harness of harnesses.splice(0)) {
      await harness.service.shutdown();
      harness.store.close();
    }
    for (const root of roots.splice(0))
      rmSync(root, { recursive: true, force: true });
  });

  async function harness(stationDefault?: ApprovalMode) {
    const created = await createHarness(roots, stationDefault);
    harnesses.push(created);
    return created;
  }

  test('a pick made before the chat had a session spawns it and is recorded', async () => {
    const h = await harness();
    await h.firstSend('never');
    expect(h.adapter.starts[0]?.modelOptions?.approvalMode).toBe('never');
    expect(h.adapter.lastTurnPosture()).toBe('never');
    const decisions = h.store
      .listEvents(h.currentThread()!)
      .filter((row) => row.payload.method === 'session.approval-mode-set');
    expect(decisions).toHaveLength(1);
  });

  test('#2418: a turn continued from outside the composer runs at the recorded posture', async () => {
    const h = await harness();
    await h.firstSend('never');
    await h.decide('ask');
    await h.continueWithoutPosture();
    expect(h.adapter.lastTurnPosture()).toBe('ask');
    // A new child Session spawned for that turn, in the recorded posture.
    expect(h.adapter.starts.at(-1)?.modelOptions?.approvalMode).toBe('ask');
  });

  describe('#2915: an "Auto-accept file edits for this session" answer', () => {
    const acceptEdits = {
      type: 'setMode',
      mode: 'acceptEdits',
      destination: 'session',
    };
    const answer = (
      h: Harness,
      threadId: string,
      requestId: string,
      decision: string,
    ) =>
      h.post('/api/orchestration/commands', {
        type: 'respondToRequest',
        threadId,
        requestId,
        decision,
      });

    test('records Auto for the conversation: the next turn keeps it, and picking Ask ends it', async () => {
      const h = await harness();
      await h.firstSend('ask');
      const threadId = await h.openRequest('req-edit', {
        toolName: 'Edit',
        toolInput: { file_path: '/work/a/x.ts' },
        suggestions: [acceptEdits],
      });
      const response = await answer(
        h,
        threadId,
        'req-edit',
        'acceptForSession',
      );
      expect(response.status, await response.text()).toBe(200);
      await eventually(() => {
        expect(
          h.store.readCurrentRequestEvent(threadId, 'req-edit'),
        ).toMatchObject({
          state: 'found',
          event: { method: 'request.resolved' },
        });
      });
      expect(h.adapter.answers.at(-1)).toEqual({
        requestId: 'req-edit',
        decision: 'acceptForSession',
      });
      expect(h.decisions().at(-1)).toBe('auto');

      await h.send();
      expect(h.adapter.lastTurnPosture()).toBe('auto');

      await h.decide('ask');
      await h.send();
      expect(h.adapter.lastTurnPosture()).toBe('ask');
    });

    test('the recorded Auto carries the answering caller, as a setApprovalMode pick does', async () => {
      const h = await harness();
      await h.firstSend();
      await h.decide('ask');
      const threadId = await h.openRequest('req-edit', {
        toolName: 'Edit',
        toolInput: { file_path: '/work/a/x.ts' },
        suggestions: [acceptEdits],
      });
      const response = await answer(
        h,
        threadId,
        'req-edit',
        'acceptForSession',
      );
      expect(response.status, await response.text()).toBe(200);
      const [picked, recorded] = h.decisionEvents().slice(-2);
      expect(picked).toMatchObject({ approvalMode: 'ask' });
      expect(recorded).toMatchObject({ approvalMode: 'auto' });
      expect(recorded?.clientOrigin).toBeDefined();
      expect(recorded?.clientOrigin).toEqual(picked?.clientOrigin);
      // This harness's operator credential resolves no principal, on either.
      expect(recorded?.principal).toEqual(picked?.principal);
    });

    test('the recorded Auto carries the dispatching principal and origin', async () => {
      const h = await harness();
      await h.firstSend('ask');
      const threadId = await h.openRequest('req-edit', {
        toolName: 'Edit',
        toolInput: { file_path: '/work/a/x.ts' },
        suggestions: [acceptEdits],
      });
      const principal = humanPrincipal(
        'github',
        'posture-owner',
        'Posture Owner',
      );
      const clientOrigin: ClientOrigin = {
        version: 1,
        actor: { kind: 'device', deviceId: 'pixel-10' },
        reported: { version: 1, surface: 'mobile', build: '1' },
      };
      await h.service.dispatchWithReceipt(
        {
          type: 'respondToRequest',
          threadId,
          requestId: 'req-edit',
          decision: 'acceptForSession',
        },
        {
          userId: OWNER,
          principal,
          clientOrigin,
          approvalModeAuthority: true,
        },
      );
      expect(h.decisionEvents().at(-1)).toMatchObject({
        approvalMode: 'auto',
        principal,
        clientOrigin,
      });
    });

    test.each(['ask', 'auto', 'never'] as const)(
      'a %s decision recorded while the engine takes the answer wins: nothing more is recorded',
      async (meanwhile) => {
        const h = await harness();
        await h.firstSend('ask');
        const threadId = await h.openRequest('req-edit', {
          toolName: 'Edit',
          toolInput: { file_path: '/work/a/x.ts' },
          suggestions: [acceptEdits],
        });
        let release!: () => void;
        h.adapter.answerGate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const answering = answer(h, threadId, 'req-edit', 'acceptForSession');
        await eventually(() => expect(h.adapter.answering).toBe(true));
        await h.decide(meanwhile);
        release();
        const response = await answering;
        expect(response.status, await response.text()).toBe(200);
        expect(h.decisions()).toEqual(['ask', meanwhile]);

        await h.send();
        expect(h.adapter.lastTurnPosture()).toBe(meanwhile);
      },
    );

    test.each([
      ['a recorded Ask', 'ask', ['ask']],
      // A delegated child starts with the default posture applied but no
      // decision recorded, so no later turn would undo an acceptEdits.
      ['no recorded decision', undefined, []],
    ] as const)(
      'an answer without setApprovalMode authority is a one-call accept, with %s',
      async (_case, pick, decisions) => {
        const h = await harness();
        await h.firstSend(pick);
        const threadId = await h.openRequest('req-edit', {
          toolName: 'Edit',
          toolInput: { file_path: '/work/a/x.ts' },
          suggestions: [acceptEdits],
        });
        // The delegated respond path dispatches with the caller's identity but
        // not the command route's approval authority.
        await h.service.dispatchWithReceipt(
          {
            type: 'respondToRequest',
            threadId,
            requestId: 'req-edit',
            decision: 'acceptForSession',
          },
          { userId: OWNER },
        );
        // `accept` forwards no suggestion, so the engine stays in its mode.
        expect(h.adapter.answers.at(-1)).toEqual({
          requestId: 'req-edit',
          decision: 'accept',
        });
        expect(h.decisions()).toEqual(decisions);
      },
    );

    test('an acceptForSession posted directly to the inbox card is a one-call accept', async () => {
      const h = await harness();
      await h.firstSend();
      // Inside the harness's own temporary root, which afterEach removes.
      const dir = join(h.root, 'notifications');
      mkdirSync(dir);
      const notifications = new NotificationService(h.eventBus, dir, 999_999);
      const provider = new ApprovalInboxNotificationProvider({
        approvalRegistry: { has: () => false, resolve: () => false },
        orchestrationService: h.service,
      });
      notifications.addProvider(provider);
      const unwire = wireApprovalInboxNotifications(
        h.eventBus,
        provider,
        notifications,
        { debug: vi.fn(), warn: vi.fn() },
      );
      await notifications.start();
      try {
        await h.openRequest('req-edit', {
          toolName: 'Edit',
          toolInput: { file_path: '/work/a/x.ts' },
          suggestions: [acceptEdits],
        });
        let card: { id: string; actions?: Array<{ id: string }> } | undefined;
        await eventually(async () => {
          await notifications.drainAsyncDispatch();
          card = (await notifications.list())[0];
          expect(card).toBeDefined();
        });
        // The card does not offer it; the action id is posted anyway.
        expect(card?.actions?.map((action) => action.id)).toEqual([
          'accept',
          'decline',
        ]);
        const routes = new Hono();
        routes.use('*', async (c, next) => {
          setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
            credential: 'operator-credential-fixture',
            authority: 'operator-credential',
            source: 'bearer',
          });
          await next();
        });
        routes.route('/', createNotificationRoutes(notifications));
        const response = await routes.request(
          `/${card!.id}/action/acceptForSession`,
          { method: 'POST' },
        );
        expect(response.status, await response.text()).toBe(200);
        expect(h.adapter.answers.at(-1)).toEqual({
          requestId: 'req-edit',
          decision: 'accept',
        });
        expect(h.decisions()).toEqual([]);
      } finally {
        unwire();
        await notifications.shutdown();
      }
    });

    describe('the Station browser server grant on the answer wire', () => {
      const browserCall = {
        toolName: 'mcp__station-browser__browser_click',
        toolInput: { ref: 'e1' },
        stationBrowserServer: true,
      };
      const post = (
        h: Harness,
        threadId: string,
        body: Record<string, unknown>,
      ) =>
        h.post('/api/orchestration/commands', {
          type: 'respondToRequest',
          threadId,
          requestId: 'req-browser',
          ...body,
        });

      test('the typed scope reaches the adapter beside acceptForSession, and records no posture', async () => {
        const h = await harness();
        await h.firstSend('ask');
        const threadId = await h.openRequest('req-browser', browserCall);
        const response = await post(h, threadId, {
          decision: 'acceptForSession',
          sessionGrantScope: 'server',
        });
        expect(response.status, await response.text()).toBe(200);
        expect(h.adapter.answers.at(-1)).toEqual({
          requestId: 'req-browser',
          decision: 'acceptForSession',
        });
        expect(h.adapter.answerContexts.at(-1)).toMatchObject({
          sessionGrantScope: 'server',
        });
        expect(h.decisions()).toEqual(['ask']);
      });

      test("an older client's plain acceptForSession reaches the adapter with no scope", async () => {
        const h = await harness();
        await h.firstSend('ask');
        const threadId = await h.openRequest('req-browser', browserCall);
        const response = await post(h, threadId, {
          decision: 'acceptForSession',
        });
        expect(response.status, await response.text()).toBe(200);
        expect(h.adapter.answerContexts.at(-1)?.sessionGrantScope).toBe(
          undefined,
        );
      });

      test.each([
        ['tool'],
        ['Rule'],
        ['prefix'],
        ['All'],
        ['everything'],
        [''],
        [1],
      ])(
        'a scope other than the typed values (%j) is refused at the route',
        async (sessionGrantScope) => {
          const h = await harness();
          await h.firstSend('ask');
          const threadId = await h.openRequest('req-browser', browserCall);
          const response = await post(h, threadId, {
            decision: 'acceptForSession',
            sessionGrantScope,
          });
          expect(response.status).toBe(400);
          expect(h.adapter.answers).toEqual([]);
        },
      );

      test("the command-prefix scope 'rule' reaches the adapter", async () => {
        const h = await harness();
        await h.firstSend('ask');
        const threadId = await h.openRequest('req-browser', {
          toolName: 'Bash',
          toolInput: { command: 'npm ls react' },
        });
        const response = await post(h, threadId, {
          decision: 'acceptForSession',
          sessionGrantScope: 'rule',
        });
        expect(response.status, await response.text()).toBe(200);
        expect(h.adapter.answerContexts.at(-1)).toMatchObject({
          sessionGrantScope: 'rule',
        });
        expect(h.decisions()).toEqual(['ask']);
      });

      test("a 'rule' answer to an engine that does not declare it is a one-call accept", async () => {
        const h = await harness();
        await h.firstSend('ask');
        const threadId = await h.openRequest('req-browser', {
          toolName: 'Bash',
          toolInput: { command: 'npm ls react' },
        });
        // Codex and ACP read any session answer as their per-tool grant,
        // which is wider than the prefix the person chose.
        Object.defineProperty(h.adapter, 'metadata', {
          value: { ...h.adapter.metadata, sessionGrantScopes: undefined },
        });
        const response = await post(h, threadId, {
          decision: 'acceptForSession',
          sessionGrantScope: 'rule',
        });
        expect(response.status, await response.text()).toBe(200);
        expect(h.adapter.answers.at(-1)?.decision).toBe('accept');
        expect(h.adapter.answerContexts.at(-1)?.sessionGrantScope).toBe(
          undefined,
        );
      });

      test("the session-wide scope 'all' reaches the adapter that offered it", async () => {
        const h = await harness();
        await h.firstSend('ask');
        Object.defineProperty(h.adapter, 'metadata', {
          value: { ...h.adapter.metadata, sessionGrantScopes: ['rule', 'all'] },
        });
        const threadId = await h.openRequest('req-browser', {
          toolName: 'Bash',
          toolInput: { command: 'npm ls react' },
          sessionGrantAll: true,
        });
        const response = await post(h, threadId, {
          decision: 'acceptForSession',
          sessionGrantScope: 'all',
        });
        expect(response.status, await response.text()).toBe(200);
        expect(h.adapter.answers.at(-1)?.decision).toBe('acceptForSession');
        expect(h.adapter.answerContexts.at(-1)).toMatchObject({
          sessionGrantScope: 'all',
        });
      });

      test("an unoffered 'all' answer stays open without reaching a supporting adapter", async () => {
        const h = await harness();
        await h.firstSend('ask');
        Object.defineProperty(h.adapter, 'metadata', {
          value: { ...h.adapter.metadata, sessionGrantScopes: ['rule', 'all'] },
        });
        const threadId = await h.openRequest('req-browser', {
          toolName: 'Bash',
          toolInput: { command: 'npm ls react' },
        });
        const refused = await post(h, threadId, {
          decision: 'acceptForSession',
          sessionGrantScope: 'all',
        });
        const refusal = await refused.text();
        expect(refused.status, refusal).toBe(409);
        expect(refusal).toContain(
          'This request does not offer Allow everything for this session.',
        );
        expect(h.adapter.answers).toEqual([]);

        const denied = await post(h, threadId, { decision: 'decline' });
        expect(denied.status, await denied.text()).toBe(200);
        expect(h.adapter.answers).toEqual([
          { requestId: 'req-browser', decision: 'decline' },
        ]);
      });

      test("an 'all' answer to an engine that does not declare it is the plain per-tool grant", async () => {
        const h = await harness();
        await h.firstSend('ask');
        expect(h.adapter.metadata.sessionGrantScopes).not.toContain('all');
        const threadId = await h.openRequest('req-browser', {
          toolName: 'Bash',
          toolInput: { command: 'npm ls react' },
        });
        const response = await post(h, threadId, {
          decision: 'acceptForSession',
          sessionGrantScope: 'all',
        });
        expect(response.status, await response.text()).toBe(200);
        // Narrower than what was asked, so still a session grant, unscoped.
        expect(h.adapter.answers.at(-1)?.decision).toBe('acceptForSession');
        expect(h.adapter.answerContexts.at(-1)?.sessionGrantScope).toBe(
          undefined,
        );
      });

      /** The stored request.opened payload, as the surfaces read it. */
      const storedPayload = (h: Harness, threadId: string, requestId: string) =>
        (
          h.store.readCurrentRequestEvent(threadId, requestId) as {
            event: { payload: { payload?: Record<string, unknown> } };
          }
        ).event.payload.payload;

      test('a session-wide grant offer from an engine that does not declare it is not stored', async () => {
        const h = await harness();
        await h.firstSend('ask');
        expect(h.adapter.metadata.sessionGrantScopes).not.toContain('all');
        const threadId = await h.openRequest('req-spoof', {
          toolName: 'Bash',
          toolInput: { command: 'npm ls react' },
          sessionGrantAll: true,
        });
        const payload = storedPayload(h, threadId, 'req-spoof');
        expect(payload).toMatchObject({ toolName: 'Bash' });
        expect(payload).not.toHaveProperty('sessionGrantAll');
      });

      test('an engine that declares the session-wide grant keeps its offer', async () => {
        const h = await harness();
        await h.firstSend('ask');
        Object.defineProperty(h.adapter, 'metadata', {
          value: { ...h.adapter.metadata, sessionGrantScopes: ['rule', 'all'] },
        });
        const threadId = await h.openRequest('req-offer', {
          toolName: 'Bash',
          toolInput: { command: 'npm ls react' },
          sessionGrantAll: true,
        });
        expect(storedPayload(h, threadId, 'req-offer')).toMatchObject({
          sessionGrantAll: true,
        });
      });

      test("an 'all' answer to an edit request on an engine without it is judged as the plain session answer", async () => {
        const h = await harness();
        await h.firstSend('ask');
        const threadId = await h.openRequest('req-browser', {
          toolName: 'Edit',
          toolInput: { file_path: '/work/a/x.ts' },
          suggestions: [
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
          ],
        });
        const response = await post(h, threadId, {
          decision: 'acceptForSession',
          sessionGrantScope: 'all',
        });
        expect(response.status, await response.text()).toBe(200);
        expect(h.adapter.answerContexts.at(-1)?.sessionGrantScope).toBe(
          undefined,
        );
        // The edit-mode answer's own rule applies: it records Auto.
        expect(h.decisions().at(-1)).toBe('auto');
      });

      test('a scoped answer to an edit request records no Auto posture', async () => {
        const h = await harness();
        await h.firstSend('ask');
        const threadId = await h.openRequest('req-browser', {
          toolName: 'Edit',
          toolInput: { file_path: '/work/a/x.ts' },
          suggestions: [
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
          ],
        });
        const response = await post(h, threadId, {
          decision: 'acceptForSession',
          sessionGrantScope: 'rule',
        });
        expect(response.status, await response.text()).toBe(200);
        expect(h.adapter.answerContexts.at(-1)).toMatchObject({
          sessionGrantScope: 'rule',
        });
        expect(h.decisions()).toEqual(['ask']);
      });

      test('a scope on any other decision is not forwarded', async () => {
        const h = await harness();
        await h.firstSend('ask');
        const threadId = await h.openRequest('req-browser', browserCall);
        const response = await post(h, threadId, {
          decision: 'accept',
          sessionGrantScope: 'server',
        });
        expect(response.status, await response.text()).toBe(200);
        expect(h.adapter.answerContexts.at(-1)?.sessionGrantScope).toBe(
          undefined,
        );
      });
    });

    test('records nothing for any other session answer', async () => {
      const h = await harness();
      await h.firstSend('ask');
      const threadId = await h.openRequest('req-bash', {
        toolName: 'Bash',
        toolInput: { command: 'git status' },
      });
      const response = await answer(
        h,
        threadId,
        'req-bash',
        'acceptForSession',
      );
      expect(response.status, await response.text()).toBe(200);
      expect(h.decisions()).toEqual(['ask']);
    });

    test('never loosens a standing full access into Auto', async () => {
      const h = await harness();
      await h.firstSend('never');
      const threadId = await h.openRequest('req-edit', {
        toolName: 'Edit',
        toolInput: { file_path: '/work/a/x.ts' },
        suggestions: [acceptEdits],
      });
      const response = await answer(
        h,
        threadId,
        'req-edit',
        'acceptForSession',
      );
      expect(response.status, await response.text()).toBe(200);
      expect(h.decisions()).toEqual(['never']);
    });
  });

  test('the command route refuses a posture that is not one', async () => {
    const h = await harness();
    await h.firstSend();
    const response = await h.post('/api/orchestration/commands', {
      type: 'setApprovalMode',
      threadId: h.currentThread(),
      approvalMode: 'yolo',
      basedOnSequence: null,
    });
    expect(response.status).toBe(400);
  });

  type Step =
    | { kind: 'first'; carried?: ApprovalMode; defaultChannel?: ApprovalMode }
    | { kind: 'decide'; mode: ApprovalMode }
    | { kind: 'send'; carried?: ApprovalMode; defaultChannel?: ApprovalMode }
    | { kind: 'report' };

  /**
   * The engine posture at the last turn. `undefined`: the engine was sent no
   * posture and keeps its own configuration.
   */
  const probes: Array<{
    probe: string;
    steps: Step[];
    expected: ApprovalMode | undefined;
    stationDefault?: ApprovalMode;
  }> = [
    {
      probe: 'E: desktop decides never, the phone decides Ask',
      steps: [
        { kind: 'first', carried: 'never' },
        { kind: 'decide', mode: 'ask' },
        { kind: 'send' },
      ],
      expected: 'ask',
    },
    {
      probe: 'G: the desktop decides never online, then the phone decides Ask',
      steps: [
        { kind: 'first' },
        { kind: 'decide', mode: 'never' },
        { kind: 'decide', mode: 'ask' },
        { kind: 'send' },
      ],
      expected: 'ask',
    },
    {
      probe:
        'G-off: the desktop picks never offline, the phone decides Ask, the desktop reconnects and sends: the pick it made without seeing Ask is dropped (compare-and-set)',
      steps: [
        { kind: 'first' },
        { kind: 'decide', mode: 'ask' },
        { kind: 'send', carried: 'never' },
      ],
      expected: 'ask',
    },
    {
      probe: 'R: the desktop decides Ask, then the phone decides never',
      steps: [
        { kind: 'first', carried: 'ask' },
        { kind: 'decide', mode: 'never' },
        { kind: 'send' },
      ],
      expected: 'never',
    },
    {
      probe:
        'R-report: the desktop decides Ask; the phone only sends a turn (a report, not a decision)',
      steps: [
        { kind: 'first', carried: 'ask' },
        { kind: 'report' },
        { kind: 'send' },
      ],
      expected: 'ask',
    },
    {
      probe:
        'T1: Ask picked offline reaches the server with the reconnect send',
      steps: [
        { kind: 'first', carried: 'auto' },
        { kind: 'report' },
        { kind: 'send', carried: 'ask' },
      ],
      expected: 'ask',
    },
    {
      probe:
        'S1/Q: Ask decided, the phone decides never; the next session (a new child) runs at never',
      steps: [
        { kind: 'first', carried: 'ask' },
        { kind: 'decide', mode: 'never' },
        { kind: 'send' },
      ],
      expected: 'never',
    },
    {
      probe:
        'T3: Ask decided; the default channel carries the Station default never',
      steps: [
        { kind: 'first', carried: 'ask' },
        { kind: 'send', defaultChannel: 'never' },
      ],
      expected: 'ask',
    },
    {
      probe: 'S2: Auto decided, the phone tightens to Ask',
      steps: [
        { kind: 'first', carried: 'auto' },
        { kind: 'decide', mode: 'ask' },
        { kind: 'send' },
      ],
      expected: 'ask',
    },
    {
      probe:
        'H: Default decided on a conversation Station never set: nothing is sent',
      steps: [
        { kind: 'first' },
        { kind: 'decide', mode: 'connection-default' },
        { kind: 'send' },
      ],
      expected: undefined,
    },
    {
      probe: 'I: never decided, then Ask decided; the phone only reports never',
      steps: [
        { kind: 'first', carried: 'never' },
        { kind: 'decide', mode: 'ask' },
        { kind: 'report' },
      ],
      expected: 'ask',
    },
    {
      probe:
        'N: never decided, the session ends; the next child starts at never, not the Station default',
      stationDefault: 'auto',
      steps: [
        { kind: 'first', carried: 'never' },
        { kind: 'send', defaultChannel: 'auto' },
      ],
      expected: 'never',
    },
    {
      probe:
        'M1: Auto decided; the phone tightens to Ask while the desktop is disconnected; the desktop sends',
      steps: [
        { kind: 'first', carried: 'auto' },
        { kind: 'decide', mode: 'ask' },
        { kind: 'send' },
      ],
      expected: 'ask',
    },
  ];

  test.each(probes)('$probe', async ({ steps, expected, stationDefault }) => {
    const h = await harness(stationDefault);
    for (const step of steps) {
      if (step.kind === 'first')
        await h.firstSend(step.carried, step.defaultChannel);
      else if (step.kind === 'decide') await h.decide(step.mode);
      else if (step.kind === 'send')
        await h.send(step.carried, step.defaultChannel);
      else await h.continueWithoutPosture();
    }
    expect(h.adapter.lastTurnPosture()).toBe(expected);
  });
});

describe('#5869: what a stepped automation registers with the service', () => {
  const roots: string[] = [];
  const harnesses: Harness[] = [];

  afterEach(async () => {
    for (const harness of harnesses.splice(0)) {
      await harness.service.shutdown();
      harness.store.close();
    }
    for (const root of roots.splice(0))
      rmSync(root, { recursive: true, force: true });
  });

  async function harness(stationDefault?: ApprovalMode) {
    const created = await createHarness(roots, stationDefault);
    harnesses.push(created);
    return created;
  }

  const editRequest = {
    toolName: 'Edit',
    toolInput: { file_path: '/work/a/x.ts' },
    suggestions: [
      { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
    ],
  };
  const answerForSession = (h: Harness, threadId: string, requestId: string) =>
    h.post('/api/orchestration/commands', {
      type: 'respondToRequest',
      threadId,
      requestId,
      decision: 'acceptForSession',
    });
  const lastStartMode = (h: Harness) =>
    h.adapter.starts.at(-1)?.modelOptions?.approvalMode;

  test('under a request-only policy a session answer is one request: the adapter hears accept and no Auto is recorded', async () => {
    const h = await harness();
    await h.firstSend('ask');
    const policed = h.currentThread()!;
    const unregister = h.service.registerSessionGrantPolicy((threadId) =>
      threadId === policed ? 'request-only' : undefined,
    );
    const threadId = await h.openRequest('req-policed', editRequest);
    expect(threadId).toBe(policed);
    const response = await answerForSession(h, threadId, 'req-policed');
    expect(response.status, await response.text()).toBe(200);
    expect(h.adapter.answers.at(-1)).toEqual({
      requestId: 'req-policed',
      decision: 'accept',
    });
    // No scope reached the adapter either, and the edit-mode answer
    // recorded no Auto: nothing outlives the request.
    expect(h.adapter.answerContexts.at(-1)?.sessionGrantScope).toBeUndefined();
    expect(h.decisions()).toEqual(['ask']);
    expect(h.service.sessionHoldsStandingGrants(threadId)).toBe(false);

    // The same answer once the policy is gone is a session answer again.
    unregister();
    await h.openRequest('req-free', editRequest);
    const free = await answerForSession(h, threadId, 'req-free');
    expect(free.status, await free.text()).toBe(200);
    expect(h.adapter.answers.at(-1)).toEqual({
      requestId: 'req-free',
      decision: 'acceptForSession',
    });
    expect(h.decisions()).toEqual(['ask', 'auto']);
  });

  test('a policy for another Session, or none, leaves a session answer exactly as it was', async () => {
    const h = await harness();
    await h.firstSend('ask');
    h.service.registerSessionGrantPolicy((threadId) =>
      threadId === 'some-other-session' ? 'request-only' : undefined,
    );
    const threadId = await h.openRequest('req-edit', editRequest);
    const response = await answerForSession(h, threadId, 'req-edit');
    expect(response.status, await response.text()).toBe(200);
    expect(h.adapter.answers.at(-1)).toEqual({
      requestId: 'req-edit',
      decision: 'acceptForSession',
    });
    expect(h.decisions()).toEqual(['ask', 'auto']);
  });

  test('a policy that cannot decide is read as request-only', async () => {
    const h = await harness();
    await h.firstSend('ask');
    h.service.registerSessionGrantPolicy(() => {
      throw new Error('ledger unavailable');
    });
    const threadId = await h.openRequest('req-edit', editRequest);
    const response = await answerForSession(h, threadId, 'req-edit');
    expect(response.status, await response.text()).toBe(200);
    expect(h.adapter.answers.at(-1)?.decision).toBe('accept');
    expect(h.decisions()).toEqual(['ask']);
  });

  test('an observer is told what each start and turn is about to run under, and a refusal reaches no engine', async () => {
    const h = await harness();
    const seen: {
      threadId: string;
      phase: string;
      approvalMode?: string;
      confinement: string;
      established: boolean;
    }[] = [];
    let refuse = false;
    h.service.registerPostureAdmission((effective) => {
      seen.push(effective);
      return refuse
        ? { allowed: false, reason: 'Refused by the observer.' }
        : { allowed: true };
    });
    await h.firstSend('ask');
    const threadId = h.currentThread()!;
    // The start and the turn, with the values the adapter was handed.
    expect(seen.map(({ phase }) => phase)).toEqual(
      expect.arrayContaining(['start', 'turn']),
    );
    for (const effective of seen)
      expect(effective).toEqual({
        threadId,
        phase: effective.phase,
        approvalMode: 'ask',
        confinement: 'workspace',
        established: true,
      });
    expect(lastStartMode(h)).toBe('ask');
    expect(h.adapter.lastTurnPosture()).toBe('ask');

    // A recorded decision is what the next turn is sent with, and seen.
    await h.decide('auto');
    await h.send();
    expect(h.adapter.lastTurnPosture()).toBe('auto');
    expect(seen.at(-1)).toMatchObject({ phase: 'turn', approvalMode: 'auto' });

    refuse = true;
    const starts = h.adapter.starts.length;
    const turns = h.adapter.turns.length;
    await expect(
      h.service.dispatch(
        { type: 'sendTurn', input: { threadId, input: 'again' } },
        { userId: OWNER },
      ),
    ).rejects.toThrow(/Refused by the observer/);
    expect(h.adapter.starts).toHaveLength(starts);
    expect(h.adapter.turns).toHaveLength(turns);
  });

  test('a respawn that carries no mode takes the one a carrier holds; a recorded decision still wins', async () => {
    const h = await harness();
    // No pick, no default: nothing decides the mode.
    await h.firstSend();
    expect(h.decisions()).toEqual([]);
    const threadId = h.currentThread()!;
    // With no carrier the respawn is rebuilt without a mode.
    const firstStarts = h.adapter.starts.length;
    await h.continueWithoutPosture();
    expect(h.adapter.starts.length).toBeGreaterThan(firstStarts);
    expect(lastStartMode(h)).toBeUndefined();

    let carried: ApprovalMode | undefined = 'auto';
    const asked: string[] = [];
    h.service.registerStartApprovalCarrier((id) => {
      asked.push(id);
      return carried;
    });
    await h.continueWithoutPosture();
    expect(asked).toContain(threadId);
    expect(lastStartMode(h)).toBe('auto');

    // A carrier that holds nothing changes nothing.
    carried = undefined;
    await h.continueWithoutPosture();
    expect(lastStartMode(h)).toBeUndefined();

    // A decision is not overridden by what the start carried.
    carried = 'auto';
    await h.decide('ask');
    await h.continueWithoutPosture();
    expect(lastStartMode(h)).toBe('ask');
  });
});
