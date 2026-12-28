import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  continuityBinding,
  continuityRegistry,
  TerminalHandoffAdapter,
} from '../../../__test-utils__/scripted-continuity-adapter.js';
import { testUsesOwnerIds } from '../../../__test-utils__/station-owner.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import {
  NATIVE_TURN_IDENTITY_METADATA_KEY,
  nativeSessionIdentityKey,
} from '../../../providers/adapters/native-resume-binding.js';
import {
  createConversationHandoffIntent,
  type ExecutionTargetExecutionDependencies,
  executeForegroundMessage,
} from '../../../services/execution-target/execution-target-execution.js';
import { ConversationWorkStateStore } from '../../../services/orchestration/conversation-work-state-store.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { createSessionAgentResolver } from '../../../services/orchestration/session-agent-resolution.js';
import type { Logger } from '../../../utils/logger.js';
import {
  createConversationRoutes,
  createGlobalConversationRoutes,
} from '../../chat/conversations.js';

const OWNER = 'fork-qualification-owner';
// The test's user stands for the Station's owner.
testUsesOwnerIds(OWNER);
const ENVIRONMENT = 'fork-qualification-station';
const PARENT = 'owned-file-parent';
const PARENT_AGENT = agentId('source-agent');
const PARENT_ONLY = 'FORK-PARENT-ONLY-9384';
const FIRST_MESSAGE = 'Continue this independent fork.';
const authority = sessionReadAuthorityFromRequest(OWNER, undefined, undefined);
const logger: Logger = {
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
  child: () => logger,
  setLevel: vi.fn(),
  getLevel: () => 'error',
};

describe('scripted fork delivery and canonical history qualification', () => {
  const makeTempDir = trackTempDirs();
  const runtimes: { service: OrchestrationService; store: EventStore }[] = [];
  afterEach(async () => {
    for (const runtime of runtimes.splice(0)) {
      await runtime.service.shutdown();
      runtime.store.close();
    }
  });

  async function fixture(
    provider: 'codex' | 'claude',
    options: {
      /** The setup fork asks to be a side chat. */
      relation?: 'side-chat';
      /** The Side chats preview's choice; a test may flip `enabled` later. */
      sideChats?: { enabled: boolean };
      /** Default true: the parent gains messages after the fork, to show divergence. */
      parentDiverges?: boolean;
      /**
       * Read the parent's state right before the setup fork is asked for, so a
       * test can compare it with the state after the fork and its first turn.
       */
      beforeFork?: (parent: {
        store: EventStore;
        parentFiles: FileMemoryAdapter;
        globalRoutes: ReturnType<typeof createGlobalConversationRoutes>;
        root: string;
      }) => Promise<unknown>;
    } = {},
  ) {
    const sideChats = options.sideChats ?? { enabled: false };
    const root = makeTempDir('station-fork-qualification-');
    const parentFiles = new FileMemoryAdapter({ projectHomeDir: root });
    const targetFiles = new FileMemoryAdapter({ projectHomeDir: root });
    await parentFiles.createConversation({
      id: PARENT,
      resourceId: PARENT_AGENT,
      userId: OWNER,
      title: 'Parent before branching',
      metadata: {},
    });
    await parentFiles.addMessages(
      [
        {
          id: 'parent-user',
          role: 'user',
          parts: [
            {
              type: 'text',
              text: `Remember HANDOFF-CARRY-731 and ${PARENT_ONLY}.`,
            },
          ],
        },
        {
          id: 'parent-answer',
          role: 'assistant',
          parts: [{ type: 'text', text: 'Stored parent answer.' }],
          metadata: { turnId: 'parent-turn', answerEligible: true },
        },
      ],
      OWNER,
      PARENT,
    );
    const store = new EventStore(join(root, 'events.sqlite'));
    const ownership = {
      assertMutable: (id: string) => store.assertNativeSessionMutable(id),
      claim: (key: string, id: string, rebind?: boolean) =>
        store.claimNativeSessionIdentity(key, id, rebind),
      retired: (id: string) => store.recordNativeSessionRetired(id),
    };
    const codex = new TerminalHandoffAdapter('codex', true, ownership);
    const claude = new TerminalHandoffAdapter('claude', true, ownership);
    const service = new OrchestrationService({
      eventStore: store,
      eventBus: new EventBus(),
      adapterRegistry: continuityRegistry([codex, claude]),
      logger,
      resolveSessionAgent: createSessionAgentResolver({
        loadAgentSpec: async (slug) => ({
          name: slug,
          prompt: `Instructions for ${slug}`,
          skills: [],
          tools: { mcpServers: [] },
        }),
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      }),
    });
    runtimes.push({ service, store });
    const memoryAdapters = new Map([
      [PARENT_AGENT, parentFiles],
      [agentId(provider), targetFiles],
      // The built-in Agent's store, under its runtime key.
      ['default', targetFiles],
    ]);
    // The same Station as a caller sees it: the owner by default, or another
    // person, who may read nothing the owner has.
    const previewSelector = {
      // The real selector contract, reading the choice at each selection.
      select: <T>(branches: { enabled: () => T; disabled: () => T }) =>
        sideChats.enabled ? branches.enabled() : branches.disabled(),
    };
    // `person: false` is an agent credential: the request is not a person's.
    const routesFor = (caller: string, { person = true } = {}) => {
      const who = sessionReadAuthorityFromRequest(caller, undefined, undefined);
      return {
        globalRoutes: createGlobalConversationRoutes(
          memoryAdapters,
          { getConversation: () => null },
          logger,
          undefined,
          service,
          () => caller,
          undefined,
          () => who,
          service,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          previewSelector,
        ),
        routes: createConversationRoutes(
          memoryAdapters,
          logger,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          service,
          () => caller,
          undefined,
          () => who,
          service,
          () => true,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          // Whether the request is a person's own, as the runtime decides it.
          () => person,
          previewSelector,
        ),
      };
    };
    const { globalRoutes, routes } = routesFor(OWNER);
    const parentBefore = await options.beforeFork?.({
      store,
      parentFiles,
      globalRoutes,
      root,
    });
    const fork = await routes.request(
      `/${PARENT_AGENT}/conversations/${PARENT}/fork`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetAgent: provider,
          branchPointTurnId: 'parent-turn',
          idempotencyKey: 'one-owned-fork',
          ...(options.relation ? { relation: options.relation } : {}),
        }),
      },
    );
    expect(fork.status, await fork.clone().text()).toBe(200);
    const body: unknown = await fork.json();
    if (
      !body ||
      typeof body !== 'object' ||
      !('data' in body) ||
      !body.data ||
      typeof body.data !== 'object' ||
      !('conversationId' in body.data) ||
      typeof body.data.conversationId !== 'string'
    )
      throw new Error('Fork did not return a Conversation identity.');
    const conversationId = body.data.conversationId;
    expect(conversationId).not.toBe(PARENT);
    expect(store.readSessionByThread(conversationId)).toBeUndefined();
    expect(store.readSessionByThread(PARENT)).toBeUndefined();
    if (options.parentDiverges !== false)
      await parentFiles.addMessages(
        [
          {
            id: 'later-parent-user',
            role: 'user',
            parts: [{ type: 'text', text: 'AFTER-FORK-DIVERGENCE' }],
          },
          {
            id: 'later-parent-answer',
            role: 'assistant',
            parts: [{ type: 'text', text: 'Later parent answer.' }],
            metadata: { turnId: 'later-parent-turn', answerEligible: true },
          },
        ],
        OWNER,
        PARENT,
      );

    const deps: ExecutionTargetExecutionDependencies = {
      resolveEnvironmentAccess: async () => ({
        kind: 'current',
        apiBase: 'http://fork-qualification.station',
        environmentId: ENVIRONMENT,
        environmentName: 'Fork qualification',
      }),
      getAgent: async (_access, id) => {
        if (id !== 'codex' && id !== 'claude')
          throw new Error('Unexpected execution Agent.');
        return {
          slug: id,
          available: true,
          executionDefault: true,
          execution: { agentConnectionId: engineConnectionId(id) },
        };
      },
      getConnection: async (_access, id) => {
        if (id !== 'codex' && id !== 'claude')
          throw new Error('Unexpected connection.');
        return {
          id: engineConnectionId(id),
          name: id,
          type: `${id}-runtime`,
          kind: 'agent',
          enabled: true,
          status: 'ready',
          capabilities: ['agent-runtime'],
          prerequisites: [],
          config: { provider: id },
        };
      },
      getProject: async () => {
        throw new Error('This fixture has no Project.');
      },
      getProviderAdapter: (id) => service.getProviderAdapter(id),
      readSessionBinding: async (_access, id) => continuityBinding(store, id),
      readInitialConversationContext: async (_access, input) =>
        service.prepareInitialConversationForkContext(input, authority),
      resolveConversationSession: async (_access, id, requested) =>
        service.resolveConversationContinuation(id, authority, requested),
      prepareConversationHandoff: async (_access, input) =>
        service.prepareConversationHandoff(input.conversationId, authority, {
          agentId: input.agentId,
          environmentId: ENVIRONMENT,
          provider: input.provider,
          connectionId: input.connectionId,
          idempotencyKey: input.idempotencyKey,
          messageDigest: input.messageDigest,
        }),
      readConversationHandoffEffect: async (_access, input) =>
        service.readConversationHandoffStatus(
          input.conversationId,
          input.idempotencyKey,
          authority,
          input.inputDigest,
        ),
      retireHandoffPredecessor: async (_access, id) =>
        service.retireHandoffPredecessor(id, authority),
      retireNativeReturnSource: async (_access, id) =>
        service.retireNativeReturnSource(id, authority),
      claimConversationContextBoundaryColdStart: (_access, id, commandId) =>
        service.claimConversationContextBoundaryColdStart(id, commandId),
      consumeConversationContextBoundary: (_access, id, commandId) =>
        service.consumeConversationContextBoundary(id, commandId),
      releaseConversationContextBoundaryFailedClaim: (
        _access,
        id,
        indeterminate,
      ) =>
        service.releaseConversationContextBoundaryFailedClaim(
          id,
          indeterminate,
        ),
      startSession: async (_access, input) => {
        const conversation = input.metadata?.conversationId;
        const environment = input.metadata?.environmentId;
        if (typeof conversation !== 'string' || typeof environment !== 'string')
          throw new Error('Foreground start omitted its identity.');
        const boundary = input.metadata?.contextBoundary;
        const commandId =
          boundary &&
          typeof boundary === 'object' &&
          'startCommandId' in boundary &&
          typeof boundary.startCommandId === 'string'
            ? boundary.startCommandId
            : undefined;
        const started = await service.startSessionInternal(
          { type: 'start-session', input },
          { userId: OWNER },
          {
            ...(commandId ? { commandId } : {}),
            conversationIdentity: {
              conversationId: conversation,
              environmentId: environment,
            },
          },
        );
        if (started.status !== 'accepted') throw new Error(started.message);
        await vi.waitFor(() =>
          expect(continuityBinding(store, conversation)).not.toBeNull(),
        );
        return {
          commandId: started.receipt.commandId,
          sessionId: started.session.threadId,
        };
      },
      sendTurn: async (_access, input, context) => {
        const receipt = await service.dispatchWithReceipt(
          { type: 'sendTurn', input },
          { userId: OWNER },
          { submissionDigest: context?.submissionDigest },
        );
        if (!receipt.result || !('turnId' in receipt.result))
          throw new Error('No provider turn identity.');
        return { turnId: receipt.result.turnId };
      },
    };
    const execute = (
      selected: 'codex' | 'claude',
      message: string,
      handoffKey?: string,
      ephemeral = false,
    ) =>
      executeForegroundMessage(
        {
          target: {
            environment: { kind: 'current' },
            agent: agentId(selected),
          },
          conversationId,
          message,
          userId: OWNER,
          ...(ephemeral ? { ephemeral: true } : {}),
          ...(handoffKey
            ? { handoffIntent: createConversationHandoffIntent(handoffKey) }
            : {}),
        },
        deps,
      );
    return {
      service,
      store,
      routes,
      globalRoutes,
      routesFor,
      conversationId,
      parentFiles,
      parentBefore,
      root,
      sideChats,
      receiver: provider === 'codex' ? codex : claude,
      other: provider === 'codex' ? claude : codex,
      execute,
    };
  }

  async function stoppedNonpersistentFork() {
    const f = await fixture('codex');
    await f.execute('codex', FIRST_MESSAGE, undefined, true);
    await vi.waitFor(async () =>
      expect(
        (
          await f.service.readCurrentConversationSession(
            f.conversationId,
            authority,
          )
        )?.session.hasActiveTurn,
      ).toBe(false),
    );
    await f.service.dispatch(
      { type: 'stopSession', threadId: f.conversationId },
      { userId: OWNER },
    );
    await vi.waitFor(() =>
      expect(f.store.readSessionByThread(f.conversationId)?.status).toBe(
        'closed',
      ),
    );
    return f;
  }

  test.each(['codex', 'claude'] as const)(
    '%s receives the selected fork context and carries it into a later handoff',
    async (provider) => {
      const f = await fixture(provider);
      await f.execute(provider, FIRST_MESSAGE);
      await vi.waitFor(() => expect(f.receiver.turns).toHaveLength(1));
      expect(f.receiver.turns[0]?.ambientContext).toContain(PARENT_ONLY);
      expect(f.receiver.turns[0]?.ambientContext).not.toContain(
        'AFTER-FORK-DIVERGENCE',
      );
      await vi.waitFor(async () =>
        expect(
          (
            await f.service.readCurrentConversationSession(
              f.conversationId,
              authority,
            )
          )?.session.hasActiveTurn,
        ).toBe(false),
      );
      await f.execute(
        provider === 'codex' ? 'claude' : 'codex',
        'Continue on the other engine.',
        'fork-engine-switch',
      );
      await vi.waitFor(() => expect(f.other.turns).toHaveLength(1));
      expect(f.other.turns[0]?.ambientContext).toContain(PARENT_ONLY);
      expect(f.other.turns[0]?.ambientContext).not.toContain(
        'AFTER-FORK-DIVERGENCE',
      );
      expect(f.store.conversationSessions(f.conversationId)).toHaveLength(2);
      const lookup = await f.globalRoutes.request(
        `/${encodeURIComponent(f.conversationId)}`,
      );
      expect(lookup.status).toBe(200);
      await expect(lookup.json()).resolves.toMatchObject({
        data: {
          id: f.conversationId,
          agentSlug: provider === 'codex' ? 'claude' : 'codex',
        },
      });
      expect(
        f.store.readConversationForkProvenance(f.conversationId).forkedFrom
          ?.sourceConversationId,
      ).toBe(PARENT);
    },
  );

  test('a fork continues after its native identity first arrives during the seed turn', async () => {
    const f = await fixture('claude');
    f.receiver.announceNativeIdentityDuringTurn = true;
    await f.execute('claude', FIRST_MESSAGE);
    await vi.waitFor(async () =>
      expect(
        (
          await f.service.readCurrentConversationSession(
            f.conversationId,
            authority,
          )
        )?.session.hasActiveTurn,
      ).toBe(false),
    );
    await f.execute('claude', 'Continue with the copied parent context.');
    await vi.waitFor(() => expect(f.receiver.turns).toHaveLength(2));
    expect(f.receiver.turns[0]?.ambientContext).toContain(PARENT_ONLY);
    expect(f.receiver.turns[1]?.ambientContext ?? '').not.toContain(
      PARENT_ONLY,
    );
    await vi.waitFor(() =>
      expect(
        f.store
          .listEvents(f.conversationId)
          .filter((event) => event.payload.method === 'turn.completed'),
      ).toHaveLength(2),
    );
  });

  test('a failed first fork seed cannot be silently skipped by an ordinary follow-up', async () => {
    const f = await fixture('codex');
    f.receiver.failNextTranscriptSeed = true;
    await f.execute('codex', FIRST_MESSAGE);
    await vi.waitFor(() => expect(f.receiver.turns).toHaveLength(1));
    await vi.waitFor(async () =>
      expect(
        (
          await f.service.readCurrentConversationSession(
            f.conversationId,
            authority,
          )
        )?.session.hasActiveTurn,
      ).toBe(false),
    );
    const reopened = await f.service.resolveConversationOpen(
      f.conversationId,
      authority,
    );
    expect(reopened?.status).toBe('resolved');
    expect(reopened).not.toHaveProperty('nextTurnStartsSession');
    await expect(
      f.execute('codex', 'Continue after the failed first turn.'),
    ).rejects.toThrow('Fork context delivery has not completed.');
    expect(f.receiver.turns).toHaveLength(1);
  });

  test.each([false, true])(
    'a completion retains its original native identity across a carrier rebind (late identity: %s)',
    async (lateIdentity) => {
      const f = await fixture('codex');
      f.receiver.announceNativeIdentityDuringTurn = lateIdentity;
      const send = f.receiver.sendTurn.bind(f.receiver);
      let invokedIdentity: string | undefined;
      const rebind = vi
        .spyOn(f.receiver, 'sendTurn')
        .mockImplementationOnce((input) => {
          const sent = send(input);
          invokedIdentity = f.store.nativeSessionBindingIdentity(
            input.threadId,
          );
          if (!invokedIdentity)
            throw new Error('expected the invocation native identity');
          f.store.claimNativeSessionIdentity(
            nativeSessionIdentityKey(
              'codex',
              'b'.repeat(64),
              `codex:native:${input.threadId}`,
            ),
            input.threadId,
            true,
          );
          return sent;
        });
      try {
        await f.execute('codex', FIRST_MESSAGE);
      } finally {
        rebind.mockRestore();
      }
      const captured = f.receiver.turns[0];
      if (!captured?.clientTurnId || !invokedIdentity)
        throw new Error('expected the captured seed turn');
      await vi.waitFor(() =>
        expect(
          f.store.latestEventByMethod(f.conversationId, 'turn.completed'),
        ).toBeDefined(),
      );
      expect(
        f.store.conversationSeedWitness(
          f.conversationId,
          captured.clientTurnId,
        ),
      ).toMatchObject({ nativeIdentityKey: invokedIdentity });
      await expect(
        f.execute('codex', 'Continue under the replacement identity.'),
      ).rejects.toThrow('Fork context delivery has not completed.');
      expect(f.receiver.turns).toHaveLength(1);
      f.store.claimNativeSessionIdentity(
        invokedIdentity,
        f.conversationId,
        true,
      );
      await f.execute(
        'codex',
        'Continue after restoring the original native identity.',
      );
      await vi.waitFor(() => expect(f.receiver.turns).toHaveLength(2));
      expect(f.receiver.turns[1]?.ambientContext).toBeUndefined();
    },
  );

  test('a conflicting terminal identity cannot qualify fork context', async () => {
    const f = await fixture('codex');
    const push = f.receiver.events.push.bind(f.receiver.events);
    const conflictingIdentity = vi
      .spyOn(f.receiver.events, 'push')
      .mockImplementation((event) => {
        return push(
          event.method === 'turn.completed'
            ? {
                ...event,
                metadata: {
                  ...event.metadata,
                  [NATIVE_TURN_IDENTITY_METADATA_KEY]: 'f'.repeat(64),
                },
              }
            : event,
        );
      });
    try {
      await f.execute('codex', FIRST_MESSAGE);
      await vi.waitFor(() =>
        expect(
          f.store.latestEventByMethod(f.conversationId, 'turn.completed'),
        ).toBeDefined(),
      );
    } finally {
      conflictingIdentity.mockRestore();
    }
    await expect(
      f.execute('codex', 'Continue after the conflicting identity report.'),
    ).rejects.toThrow('Fork context delivery has not completed.');
    expect(f.receiver.turns).toHaveLength(1);
  });

  test('corrupt derived context cannot roll back a real provider completion or qualify its seed', async () => {
    const f = await fixture('codex');
    const send = f.receiver.sendTurn.bind(f.receiver);
    const corruption = vi
      .spyOn(f.receiver, 'sendTurn')
      .mockImplementationOnce((input) => {
        const sent = send(input);
        f.store['db']
          .prepare(
            'UPDATE orchestration_conversation_fork_context SET snapshot_json = ? WHERE target_conversation_id = ?',
          )
          .run('{private-context-canary', f.conversationId);
        return sent;
      });
    try {
      await f.execute('codex', FIRST_MESSAGE);
    } finally {
      corruption.mockRestore();
    }
    const captured = f.receiver.turns[0];
    if (!captured?.invocationId || !captured.clientTurnId)
      throw new Error('expected the captured seed-bearing invocation');
    expect(captured.ambientContext).toContain(PARENT_ONLY);
    await vi.waitFor(() =>
      expect(
        f.store
          .listEvents(f.conversationId)
          .some(
            (event) =>
              event.payload.method === 'turn.completed' &&
              event.payload.invocationId === captured.invocationId,
          ),
      ).toBe(true),
    );
    expect(
      f.store.conversationSeedWitness(f.conversationId, captured.clientTurnId),
    ).toBeUndefined();
    await expect(
      f.execute('codex', 'Continue after context projection corruption.'),
    ).rejects.toThrow('Fork context delivery has not completed.');
    expect(f.receiver.turns).toHaveLength(1);
  });

  test.each([
    { mode: 'continuation', outcome: 'completed' },
    { mode: 'continuation', outcome: 'failed' },
    { mode: 'continue-from-history', outcome: 'completed' },
    { mode: 'continue-from-history', outcome: 'failed' },
    { mode: 'empty-next-cold-start', outcome: 'completed' },
  ] as const)(
    '$mode cold context gates ordinary reuse by observed delivery ($outcome)',
    async ({ mode, outcome }) => {
      const f = await stoppedNonpersistentFork();
      const boundary =
        mode !== 'continuation'
          ? await f.service.reserveConversationContextBoundary(
              f.conversationId,
              authority,
              {
                policy: mode,
                idempotencyKey: 'cold-context-boundary',
                expectedCurrentSessionId: f.conversationId,
                actorId: OWNER,
              },
            )
          : undefined;
      f.receiver.failNextTranscriptSeed = outcome === 'failed';
      await f.execute('codex', 'Continue in a replacement process.');
      await vi.waitFor(() => expect(f.receiver.turns).toHaveLength(2));
      if (mode === 'empty-next-cold-start') {
        expect(f.receiver.turns[1]?.ambientContext).not.toContain(PARENT_ONLY);
        expect(f.receiver.turns[1]?.ambientContext).toContain(
          'Instructions for codex',
        );
      } else expect(f.receiver.turns[1]?.ambientContext).toContain(PARENT_ONLY);
      if (boundary)
        expect(
          await f.service.readConversationContextBoundaryStatus(
            f.conversationId,
            'cold-context-boundary',
            authority,
          ),
        ).toMatchObject({ status: 'consumed' });
      await vi.waitFor(async () =>
        expect(
          (
            await f.service.readCurrentConversationSession(
              f.conversationId,
              authority,
            )
          )?.session.hasActiveTurn,
        ).toBe(false),
      );
      if (outcome === 'failed' && mode === 'continuation') {
        // A plain continuation seed that definitively failed is redelivered:
        // a fresh successor carries a new seed, never the failed native
        // thread, instead of every later send being refused.
        const failedSessionId = f.receiver.turns[1]!.threadId;
        await f.execute('codex', 'Ordinary follow-up after that failure.');
        await vi.waitFor(() => expect(f.receiver.turns).toHaveLength(3));
        expect(f.receiver.turns[2]?.threadId).not.toBe(failedSessionId);
        expect(f.receiver.turns[2]?.ambientContext).toContain(PARENT_ONLY);
      } else if (outcome === 'failed') {
        // A deliberate context boundary's seed stays refused: a plain
        // successor would not reproduce the boundary's policy.
        await expect(
          f.execute('codex', 'Ordinary follow-up after that failure.'),
        ).rejects.toThrow('Continuation context delivery has not completed.');
        expect(f.receiver.turns).toHaveLength(2);
      } else {
        await f.execute(
          'codex',
          'Ordinary follow-up after completed delivery.',
        );
        await vi.waitFor(() => expect(f.receiver.turns).toHaveLength(3));
        expect(f.receiver.turns[2]?.ambientContext).toBeUndefined();
      }
    },
  );

  /** A plain continuation seed that completed, before any follow-up. */
  async function completedPlainContinuation() {
    const f = await stoppedNonpersistentFork();
    await f.execute('codex', 'Continue in a replacement process.');
    await vi.waitFor(() => expect(f.receiver.turns).toHaveLength(2));
    const seeded = f.receiver.turns[1]!;
    expect(seeded.ambientContext).toContain(PARENT_ONLY);
    await vi.waitFor(async () => {
      const current = await f.service.readCurrentConversationSession(
        f.conversationId,
        authority,
      );
      expect(current?.session.threadId).toBe(seeded.threadId);
      expect(current?.session.hasActiveTurn).toBe(false);
      expect(
        f.store.conversationSeedWitness(seeded.threadId, seeded.clientTurnId!),
      ).toBeDefined();
    });
    expect(f.store.conversationStartContext(seeded.threadId)).toBeDefined();
    expect(
      f.store.conversationContextBoundaryForSuccessor(seeded.threadId),
    ).toBeUndefined();
    return { f, seeded };
  }

  test('a plain continuation seed whose completion has no delivery witness stays refused, never redelivered', async () => {
    const { f, seeded } = await completedPlainContinuation();
    // The turn completed, but nothing proves the exact seed was delivered:
    // the delivery is uncertain, not failed, so resending could duplicate it.
    f.store['db']
      .prepare(
        'DELETE FROM orchestration_context_seed_witnesses WHERE thread_id = ?',
      )
      .run(seeded.threadId);
    const sessions = f.store.conversationSessions(f.conversationId).length;
    const reopened = await f.service.resolveConversationOpen(
      f.conversationId,
      authority,
    );
    expect(reopened?.status).toBe('resolved');
    expect(reopened).not.toHaveProperty('nextTurnStartsSession');
    await expect(
      f.execute('codex', 'Follow-up after an unwitnessed completion.'),
    ).rejects.toMatchObject({
      code: 'conversation-context-unavailable',
      message: expect.stringContaining(
        'Continuation context delivery has not completed.',
      ),
    });
    expect(f.receiver.turns).toHaveLength(2);
    expect(f.store.conversationSessions(f.conversationId)).toHaveLength(
      sessions,
    );
  });

  test('a plain continuation seed with no recorded carrier link stays refused, never redelivered', async () => {
    const { f, seeded } = await completedPlainContinuation();
    const unlinked = f.store['db']
      .prepare(
        `UPDATE orchestration_events
         SET payload = json_remove(payload, '$.metadata.conversationStartSeedCarrier')
         WHERE thread_id = ? AND method = 'session.started'
           AND json_extract(payload, '$.metadata.conversationStartSeedCarrier') IS NOT NULL`,
      )
      .run(seeded.threadId) as { changes: number };
    expect(unlinked.changes).toBe(1);
    const sessions = f.store.conversationSessions(f.conversationId).length;
    await expect(
      f.execute('codex', 'Follow-up after the carrier link was lost.'),
    ).rejects.toMatchObject({
      code: 'conversation-context-unavailable',
      message: expect.stringContaining(
        'Continuation context delivery has not completed.',
      ),
    });
    expect(f.receiver.turns).toHaveLength(2);
    expect(f.store.conversationSessions(f.conversationId)).toHaveLength(
      sessions,
    );
  });

  test('a failed summary-boundary seed stays refused, never redelivered as a plain transcript', async () => {
    const f = await stoppedNonpersistentFork();
    const summary = 'SUMMARY-BOUNDARY-ONLY: keep the agreed decision.';
    const sourceEventId = f.store
      .listEvents(f.conversationId)
      .filter((event) => event.payload.method === 'turn.completed')
      .at(-1)!.id;
    await f.service.reserveConversationContextBoundary(
      f.conversationId,
      authority,
      {
        policy: 'summary-next-cold-start',
        idempotencyKey: 'summary-boundary',
        expectedCurrentSessionId: f.conversationId,
        actorId: OWNER,
        seed: {
          kind: 'semantic-summary',
          text: summary,
          digest: createHash('sha256').update(summary).digest('hex'),
          sourceSessionId: f.conversationId,
          sourceEventId,
          sourceRevision: 'summary-revision-1',
          model: 'summary-model',
          generationUsage: { state: 'unknown' },
        },
      },
    );
    f.receiver.failNextTranscriptSeed = true;
    await f.execute('codex', 'Continue after the summary boundary.');
    await vi.waitFor(() => expect(f.receiver.turns).toHaveLength(2));
    const seeded = f.receiver.turns[1]!;
    expect(seeded.ambientContext).toContain(summary);
    expect(seeded.ambientContext).not.toContain(PARENT_ONLY);
    await vi.waitFor(async () =>
      expect(
        (
          await f.service.readCurrentConversationSession(
            f.conversationId,
            authority,
          )
        )?.session.hasActiveTurn,
      ).toBe(false),
    );
    expect(
      f.store.conversationContextBoundaryForSuccessor(seeded.threadId)?.policy,
    ).toBe('summary-next-cold-start');
    await expect(
      f.execute('codex', 'Follow-up after the failed summary seed.'),
    ).rejects.toThrow('Continuation context delivery has not completed.');
    expect(f.receiver.turns).toHaveLength(2);
  });

  test('an intervening source append refuses the continuation pin before a replacement starts', async () => {
    const f = await stoppedNonpersistentFork();
    const reserve = f.store.reserveConversationStartContext.bind(f.store);
    const raced = vi
      .spyOn(f.store, 'reserveConversationStartContext')
      .mockImplementationOnce((id, pin) => {
        f.store.appendEvent({
          eventId: 'continuation-source-raced',
          provider: 'codex',
          threadId: f.conversationId,
          sessionId: f.conversationId,
          method: 'session.configured',
          createdAt: new Date().toISOString(),
          metadata: {},
        });
        return reserve(id, pin);
      });
    try {
      await expect(
        f.execute('codex', 'Continue with a source racing reservation.'),
      ).rejects.toThrow('context changed before its continuation reservation');
    } finally {
      raced.mockRestore();
    }
    expect(f.receiver.starts).toHaveLength(1);
    expect(f.receiver.turns).toHaveLength(1);
    const pending = f.store.conversationSessions(f.conversationId).at(-1);
    expect(pending?.predecessorSessionId).toBe(f.conversationId);
    expect(f.store.readSessionByThread(pending!.sessionId)).toBeUndefined();
    expect(
      f.store.conversationStartContext(pending!.sessionId),
    ).toBeUndefined();
  });

  test('an owned unstarted fork opens with copied context and no invented provider Session', async () => {
    const f = await fixture('codex');
    const renamed = await f.routes.request(
      `/codex/conversations/${encodeURIComponent(f.conversationId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Renamed saved fork' }),
      },
    );
    expect(renamed.status).toBe(200);
    const response = await f.globalRoutes.request(
      `/${encodeURIComponent(f.conversationId)}/open`,
    );
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    if (!body || typeof body !== 'object' || !('data' in body))
      throw new Error('Fork open omitted its result.');
    const opened = body.data;
    expect(opened).toMatchObject({
      status: 'fork-ready',
      conversation: {
        id: f.conversationId,
        agentSlug: 'codex',
        title: 'Renamed saved fork',
      },
      transcript: { available: true, owner: 'fork-context', messageCount: 2 },
      canContinue: true,
    });
    expect(opened).not.toHaveProperty('currentSessionId');
    const lookup = await f.globalRoutes.request(
      `/${encodeURIComponent(f.conversationId)}`,
    );
    await expect(lookup.json()).resolves.toMatchObject({
      data: { title: 'Renamed saved fork' },
    });
    expect(
      await f.service.resolveConversationOpen(
        f.conversationId,
        sessionReadAuthorityFromRequest(
          'unrelated-owner',
          undefined,
          undefined,
        ),
      ),
    ).toBeNull();
    expect(f.receiver.starts).toHaveLength(0);
    await f.execute('codex', FIRST_MESSAGE);
    await vi.waitFor(() => expect(f.receiver.turns).toHaveLength(1));
    expect(f.receiver.starts).toHaveLength(1);
    expect(f.receiver.turns[0]?.ambientContext).toContain(PARENT_ONLY);
  });

  test('deleting an unstarted fork prevents its saved seed from activating later', async () => {
    const f = await fixture('codex');
    const deleted = await f.routes.request(
      `/codex/conversations/${encodeURIComponent(f.conversationId)}`,
      { method: 'DELETE' },
    );
    expect(deleted.status).toBe(200);
    const lookup = await f.globalRoutes.request(
      `/${encodeURIComponent(f.conversationId)}`,
    );
    expect(lookup.status).toBe(404);
    const reopened = await f.globalRoutes.request(
      `/${encodeURIComponent(f.conversationId)}/open`,
    );
    expect(reopened.status).toBe(404);
    await expect(f.execute('codex', FIRST_MESSAGE)).rejects.toThrow();
    expect(f.receiver.starts).toHaveLength(0);
    expect(f.receiver.turns).toHaveLength(0);
  });

  test('native fork refresh includes copied context and the new user turn', async () => {
    const f = await fixture('codex');
    await f.execute('codex', FIRST_MESSAGE);
    await vi.waitFor(() =>
      expect(
        f.service
          .readSessionMessages(f.conversationId, authority)
          .some((message) => message.role === 'user'),
      ).toBe(true),
    );
    const refreshed = await f.routes.request(
      `/codex/conversations/${encodeURIComponent(f.conversationId)}/messages`,
    );
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toMatchObject({
      data: expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          parts: expect.arrayContaining([
            expect.objectContaining({ text: FIRST_MESSAGE }),
          ]),
        }),
        expect.objectContaining({
          role: 'user',
          parts: expect.arrayContaining([
            expect.objectContaining({
              text: expect.stringContaining(PARENT_ONLY),
            }),
          ]),
        }),
      ]),
    });
  });
  const forkRequest = (
    f: Awaited<ReturnType<typeof fixture>>,
    body: Record<string, unknown>,
  ) =>
    f.routes.request(`/${PARENT_AGENT}/conversations/${PARENT}/fork`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetAgent: 'codex',
        branchPointTurnId: 'parent-turn',
        ...body,
      }),
    });
  const inventoryRow = async (
    f: Awaited<ReturnType<typeof fixture>>,
    id: string,
  ) => {
    const response = await f.globalRoutes.request('/?limit=50');
    expect(response.status).toBe(200);
    const page = (await response.json()) as {
      data: {
        items: {
          id: string;
          title?: string;
          forkProvenance?: Record<string, unknown>;
        }[];
      };
    };
    return page.data.items.find((row) => row.id === id);
  };

  /**
   * Everything a person can see or be told about the parent: its events,
   * messages, history row, retention row, inventory row (what Home and History
   * list, with its time, title and read version) and settled state. The fork
   * provenance on the inventory row is left out: naming the side chat there is
   * the point.
   */
  const parentState = async (parent: {
    store: EventStore;
    parentFiles: FileMemoryAdapter;
    globalRoutes: ReturnType<typeof createGlobalConversationRoutes>;
    root: string;
  }) => {
    const db = new DatabaseSync(join(parent.root, 'events.sqlite'), {
      readOnly: true,
    });
    try {
      const response = await parent.globalRoutes.request('/?limit=50');
      expect(response.status).toBe(200);
      const page = (await response.json()) as {
        data: { items: { id: string; forkProvenance?: unknown }[] };
      };
      const { forkProvenance: _listed, ...row } =
        page.data.items.find((item) => item.id === PARENT) ?? {};
      return {
        events: parent.store.listEvents(PARENT).map((event) => event.payload),
        messages: await parent.parentFiles.getMessages(OWNER, PARENT),
        history: db
          .prepare(
            'SELECT * FROM orchestration_conversation_history WHERE thread_id = ?',
          )
          .get(PARENT),
        retention: db
          .prepare('SELECT * FROM orchestration_retention WHERE thread_id = ?')
          .get(PARENT),
        inventory: row,
        settled: new ConversationWorkStateStore(parent.root).read(OWNER),
        session: parent.store.readSessionByThread(PARENT),
        sessions: parent.store.conversationSessions(PARENT),
      };
    } finally {
      db.close();
    }
  };

  test('a side chat records its parent, and its first turn leaves the parent exactly as it was', async () => {
    const f = await fixture('codex', {
      relation: 'side-chat',
      sideChats: { enabled: true },
      parentDiverges: false,
      beforeFork: async (parent) => {
        new ConversationWorkStateStore(parent.root).set(
          OWNER,
          PARENT,
          true,
          '2026-01-02T03:04:05.000Z',
        );
        return await parentState(parent);
      },
    });
    const before = f.parentBefore as Awaited<ReturnType<typeof parentState>>;
    // The snapshot is real: the parent exists in the list and is settled.
    expect(before.inventory).toMatchObject({ id: PARENT });
    expect(before.settled).toEqual({ [PARENT]: '2026-01-02T03:04:05.000Z' });
    expect(before.events).toEqual([]);

    expect(
      f.store.readConversationForkProvenance(f.conversationId).forkedFrom,
    ).toMatchObject({ sourceConversationId: PARENT, relation: 'side-chat' });
    expect(
      f.store.readConversationForkProvenance(PARENT).forkedTo,
    ).toMatchObject([
      { targetConversationId: f.conversationId, relation: 'side-chat' },
    ]);
    // The inventory row every list reads carries the marker to each device.
    expect(await inventoryRow(f, f.conversationId)).toMatchObject({
      forkProvenance: {
        forkedFrom: { sourceConversationId: PARENT, relation: 'side-chat' },
      },
    });

    await f.execute('codex', 'What does that flag do?');
    await vi.waitFor(() => expect(f.receiver.turns).toHaveLength(1));
    await vi.waitFor(async () =>
      expect(
        (
          await f.service.readCurrentConversationSession(
            f.conversationId,
            authority,
          )
        )?.session.hasActiveTurn,
      ).toBe(false),
    );

    // The question ran in the side chat, seeded with the parent's history.
    expect(f.receiver.turns[0]?.threadId).toBe(f.conversationId);
    expect(f.receiver.turns[0]?.ambientContext).toContain(PARENT_ONLY);
    // The parent is what it was before the side chat existed.
    expect(await parentState(f)).toEqual(before);
  });

  // Difference 3: reads. A side chat reads as an ordinary fork, and carries
  // the marker beside the same facts only while the preview is on.
  test('a fork without the marker reads as an ordinary fork', async () => {
    const f = await fixture('codex', { sideChats: { enabled: true } });
    const forkedFrom = f.store.readConversationForkProvenance(
      f.conversationId,
    ).forkedFrom;
    expect(forkedFrom?.sourceConversationId).toBe(PARENT);
    expect(forkedFrom).not.toHaveProperty('relation');
    expect(
      (await inventoryRow(f, f.conversationId))?.forkProvenance?.forkedFrom,
    ).not.toHaveProperty('relation');
  });

  /** A conversation's fork provenance as a point read returns it. */
  const pointProvenance = async (
    f: Awaited<ReturnType<typeof fixture>>,
    id: string,
  ) => {
    const lookup = await f.globalRoutes.request(`/${encodeURIComponent(id)}`);
    expect(lookup.status).toBe(200);
    return (
      (await lookup.json()) as {
        data: {
          forkProvenance?: {
            forkedFrom?: Record<string, unknown>;
            forkedTo: Record<string, unknown>[];
          };
        };
      }
    ).data.forkProvenance;
  };
  const shapeOf = (fact: Record<string, unknown> | undefined) =>
    Object.entries(fact ?? {})
      .map(([key, value]) => `${key}:${typeof value}`)
      .sort();

  test('the marker is read beside fork provenance only while the preview is on; off, a side chat has no fork facts on the list and point reads, and its source lists none', async () => {
    const f = await fixture('codex', {
      relation: 'side-chat',
      sideChats: { enabled: true },
    });
    const plain = await forkRequest(f, { idempotencyKey: 'plain-beside' });
    expect(plain.status).toBe(200);
    const plainId = (
      (await plain.json()) as { data: { conversationId: string } }
    ).data.conversationId;
    const forkedToOf = (
      provenance: Awaited<ReturnType<typeof pointProvenance>>,
      id: string,
    ) => provenance?.forkedTo.find((fork) => fork.targetConversationId === id);

    // On: the marker sits beside the facts, in a point read and in the list.
    expect(
      (await pointProvenance(f, f.conversationId))?.forkedFrom,
    ).toMatchObject({ sourceConversationId: PARENT, relation: 'side-chat' });
    expect(
      forkedToOf(await pointProvenance(f, PARENT), f.conversationId),
    ).toMatchObject({ relation: 'side-chat' });
    expect(
      (await inventoryRow(f, f.conversationId))?.forkProvenance?.forkedFrom,
    ).toMatchObject({ relation: 'side-chat' });

    // Off, after the side chat exists: no marker anywhere, and no fact at all
    // for the side chat (the reads do not look at side chats); the ordinary
    // fork's facts are untouched and keep their shape.
    f.sideChats.enabled = false;
    const sideFrom = (await pointProvenance(f, f.conversationId))?.forkedFrom;
    const plainFrom = (await pointProvenance(f, plainId))?.forkedFrom;
    expect(sideFrom).toBeUndefined();
    expect(shapeOf(plainFrom)).not.toEqual([]);
    const parentFacts = await pointProvenance(f, PARENT);
    expect(JSON.stringify(parentFacts)).not.toContain('relation');
    expect(forkedToOf(parentFacts, f.conversationId)).toBeUndefined();
    expect(forkedToOf(parentFacts, plainId)).toBeDefined();
    const listedSide = (await inventoryRow(f, f.conversationId))
      ?.forkProvenance as { forkedFrom?: Record<string, unknown> };
    const listedPlain = (await inventoryRow(f, plainId))?.forkProvenance as {
      forkedFrom?: Record<string, unknown>;
    };
    expect(listedSide.forkedFrom).toBeUndefined();
    expect(shapeOf(listedPlain.forkedFrom)).toEqual(shapeOf(plainFrom));
    const listedParent = (await inventoryRow(f, PARENT))?.forkProvenance;
    expect(JSON.stringify(listedParent)).not.toContain('relation');
    // Station's own records still know it: turning the preview on shows it.
    expect(
      f.store.readConversationForkProvenance(f.conversationId).forkedFrom,
    ).toMatchObject({ relation: 'side-chat' });
    f.sideChats.enabled = true;
    expect(
      (await pointProvenance(f, f.conversationId))?.forkedFrom,
    ).toMatchObject({ relation: 'side-chat' });
  });

  // Difference 1: the marker is accepted only under its conditions.
  test('with the Side chats preview off a side chat is refused and saves nothing, while an ordinary fork still works', async () => {
    // The fixture's own fork is ordinary and succeeds with the preview off.
    const f = await fixture('codex');
    const refused = await forkRequest(f, {
      relation: 'side-chat',
      idempotencyKey: 'side-while-off',
    });
    expect(refused.status).toBe(404);
    await expect(refused.json()).resolves.toMatchObject({
      success: false,
      code: 'feature_preview_disabled',
      previewId: 'side-chats',
      settingsPath:
        '/settings?view=feature-previews&highlight=feature-previews',
    });
    expect(
      f.store.readConversationForkProvenance(PARENT).forkedTo,
    ).toHaveLength(1);
    expect(
      f.store.conversationForkContextForRequest(
        PARENT,
        'side-while-off',
        OWNER,
        undefined,
      ),
    ).toBeUndefined();

    // The choice is read at each request: turning it on admits the same body.
    f.sideChats.enabled = true;
    const admitted = await forkRequest(f, {
      relation: 'side-chat',
      idempotencyKey: 'side-while-off',
    });
    expect(admitted.status, await admitted.clone().text()).toBe(200);
    await expect(admitted.json()).resolves.toMatchObject({
      data: { relation: 'side-chat', idempotent: false },
    });
  });

  test('a side chat is a person’s own: an agent credential that sends the marker is refused and saves nothing, while the same credential’s ordinary fork is accepted', async () => {
    const f = await fixture('codex', { sideChats: { enabled: true } });
    const asAgent = f.routesFor(OWNER, { person: false }).routes;
    const post = (body: Record<string, unknown>) =>
      asAgent.request(`/${PARENT_AGENT}/conversations/${PARENT}/fork`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetAgent: 'codex',
          branchPointTurnId: 'parent-turn',
          ...body,
        }),
      });
    const refused = await post({
      relation: 'side-chat',
      idempotencyKey: 'agent-side',
    });
    expect(refused.status).toBe(403);
    await expect(refused.json()).resolves.toMatchObject({ success: false });
    expect(
      f.store.conversationForkContextForRequest(
        PARENT,
        'agent-side',
        OWNER,
        undefined,
      ),
    ).toBeUndefined();
    // Ordinary forks stay available to agents, as on main.
    const ordinary = await post({ idempotencyKey: 'agent-plain' });
    expect(ordinary.status, await ordinary.clone().text()).toBe(200);
    // The person's own request, on the same Station, is accepted.
    const person = await forkRequest(f, {
      relation: 'side-chat',
      idempotencyKey: 'person-side',
    });
    expect(person.status, await person.clone().text()).toBe(200);
  });

  test('one fork key cannot name both an ordinary fork and a side chat', async () => {
    const f = await fixture('codex', { sideChats: { enabled: true } });
    const asSideChat = await forkRequest(f, {
      relation: 'side-chat',
      idempotencyKey: 'one-owned-fork',
    });
    expect(asSideChat.status).toBe(409);
    await expect(asSideChat.json()).resolves.toMatchObject({
      code: 'conversation_fork_idempotency_conflict',
    });
    // The saved fork is still the ordinary one.
    expect(
      f.store.readConversationForkProvenance(f.conversationId).forkedFrom,
    ).not.toHaveProperty('relation');

    const side = await forkRequest(f, {
      relation: 'side-chat',
      idempotencyKey: 'a-side-chat',
    });
    expect(side.status).toBe(200);
    const asOrdinary = await forkRequest(f, { idempotencyKey: 'a-side-chat' });
    expect(asOrdinary.status).toBe(409);
    await expect(asOrdinary.json()).resolves.toMatchObject({
      code: 'conversation_fork_idempotency_conflict',
    });
    // Replaying the side chat's own request answers the same side chat.
    const replay = await forkRequest(f, {
      relation: 'side-chat',
      idempotencyKey: 'a-side-chat',
    });
    expect(replay.status).toBe(200);
    await expect(replay.json()).resolves.toMatchObject({
      data: { relation: 'side-chat', idempotent: true },
    });
  });

  test('a side chat of a side chat is refused with a fixed code and saves nothing, while an ordinary fork of a side chat is not', async () => {
    const f = await fixture('codex', {
      relation: 'side-chat',
      sideChats: { enabled: true },
    });
    // A side chat is asked of once something was sent in it.
    await f.execute('codex', FIRST_MESSAGE);
    await vi.waitFor(async () =>
      expect(
        (
          await f.service.readCurrentConversationSession(
            f.conversationId,
            authority,
          )
        )?.session.hasActiveTurn,
      ).toBe(false),
    );
    const forkOfSideChat = (body: Record<string, unknown>) =>
      f.routes.request(
        `/codex/conversations/${encodeURIComponent(f.conversationId)}/fork`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetAgent: 'codex', ...body }),
        },
      );
    const chained = await forkOfSideChat({
      relation: 'side-chat',
      idempotencyKey: 'side-of-side',
    });
    expect(chained.status).toBe(409);
    await expect(chained.json()).resolves.toMatchObject({
      success: false,
      code: 'conversation_fork_side_chat_of_side_chat',
    });
    // Refused before anything was saved or listed.
    expect(
      f.store.conversationForkContextForRequest(
        f.conversationId,
        'side-of-side',
        OWNER,
        undefined,
      ),
    ).toBeUndefined();
    expect(
      f.store.readConversationForkProvenance(f.conversationId).forkedTo,
    ).toEqual([]);

    // The refusal is for the side chat kind only: another fork of it is not
    // refused for that reason.
    const ordinary = await forkOfSideChat({ idempotencyKey: 'plain-of-side' });
    expect(await ordinary.clone().text()).not.toContain(
      'conversation_fork_side_chat_of_side_chat',
    );
  });

  test('the nested refusal is said only after the source is read as the caller: a stranger gets the ordinary source refusal', async () => {
    const f = await fixture('codex', {
      relation: 'side-chat',
      sideChats: { enabled: true },
    });
    await f.execute('codex', FIRST_MESSAGE);
    await vi.waitFor(async () =>
      expect(
        (
          await f.service.readCurrentConversationSession(
            f.conversationId,
            authority,
          )
        )?.session.hasActiveTurn,
      ).toBe(false),
    );
    const ask = (routes: typeof f.routes) =>
      routes.request(
        `/codex/conversations/${encodeURIComponent(f.conversationId)}/fork`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetAgent: 'codex',
            relation: 'side-chat',
            idempotencyKey: 'chained',
          }),
        },
      );
    const stranger = await ask(f.routesFor('a-stranger').routes);
    const strangerBody = (await stranger.json()) as { code?: string };
    expect(strangerBody.code).not.toBe(
      'conversation_fork_side_chat_of_side_chat',
    );
    expect(stranger.status).not.toBe(200);
    const owner = await ask(f.routes);
    expect(owner.status).toBe(409);
    await expect(owner.json()).resolves.toMatchObject({
      code: 'conversation_fork_side_chat_of_side_chat',
    });
  });

  test('a chat has at most 50 side chats: the 51st is refused with a fixed code, and its list holds 50', async () => {
    const f = await fixture('codex', { sideChats: { enabled: true } });
    for (let index = 0; index < 50; index += 1) {
      const made = await forkRequest(f, {
        relation: 'side-chat',
        idempotencyKey: `side-${index}`,
      });
      expect(made.status, await made.clone().text()).toBe(200);
    }
    const over = await forkRequest(f, {
      relation: 'side-chat',
      idempotencyKey: 'side-51',
    });
    expect(over.status).toBe(409);
    await expect(over.json()).resolves.toMatchObject({
      code: 'conversation_fork_side_chat_limit',
    });
    expect(
      f.store
        .readConversationForkProvenance(PARENT)
        .forkedTo.filter((fork) => fork.relation === 'side-chat'),
    ).toHaveLength(50);
    // Asking again for one that exists is a replay, not a 51st.
    const replay = await forkRequest(f, {
      relation: 'side-chat',
      idempotencyKey: 'side-0',
    });
    expect(replay.status).toBe(200);
    // An ordinary fork is not counted against it.
    const plain = await forkRequest(f, { idempotencyKey: 'ordinary-after-50' });
    expect(plain.status).toBe(200);
  }, 120_000);

  // An unsent side chat is an unsent fork: the route that deletes one is the
  // ordinary one, and nothing about it is left behind.
  test('the delete route removes an unsent side chat like any unsent fork: no conversation, no inventory row and no startable seed', async () => {
    const f = await fixture('codex', {
      relation: 'side-chat',
      sideChats: { enabled: true },
    });
    expect(await inventoryRow(f, f.conversationId)).toBeDefined();
    const deleted = await f.routes.request(
      `/codex/conversations/${encodeURIComponent(f.conversationId)}`,
      { method: 'DELETE' },
    );
    expect(deleted.status).toBe(200);
    expect(await inventoryRow(f, f.conversationId)).toBeUndefined();
    const lookup = await f.globalRoutes.request(
      `/${encodeURIComponent(f.conversationId)}`,
    );
    expect(lookup.status).toBe(404);
    await expect(
      f.execute('codex', 'What does that flag do?'),
    ).rejects.toThrow();
    expect(f.receiver.starts).toHaveLength(0);
    expect(f.store.readSessionByThread(PARENT)).toBeUndefined();
  });

  // The route's own rule, whatever the dock does when a tab closes: the dock
  // closes a side chat's tab like any chat and sends no delete at all.
  test('the delete route refuses a side chat that something was sent in, from any device', async () => {
    const f = await fixture('codex', {
      relation: 'side-chat',
      sideChats: { enabled: true },
    });
    // The first message reached Station from elsewhere.
    await f.execute('codex', 'What does that flag do?');
    await vi.waitFor(() => expect(f.receiver.turns).toHaveLength(1));
    const deleted = await f.routes.request(
      `/codex/conversations/${encodeURIComponent(f.conversationId)}`,
      { method: 'DELETE' },
    );
    expect(deleted.status).not.toBe(200);
    expect(await inventoryRow(f, f.conversationId)).toBeDefined();
    expect(f.store.readSessionByThread(f.conversationId)).toBeDefined();
    expect(
      f.store.readConversationForkProvenance(f.conversationId).forkedFrom,
    ).toMatchObject({ sourceConversationId: PARENT, relation: 'side-chat' });
  });

  // The built-in Agent's records are stored under a runtime key that differs
  // from its public identity; an unsent fork to it must still open.
  test('an unsent fork to the built-in Agent opens as a saved fork, ready to continue', async () => {
    const f = await fixture('codex', { sideChats: { enabled: true } });
    for (const [key, relation] of [
      ['to-built-in', undefined],
      ['side-to-built-in', 'side-chat'],
    ] as const) {
      const made = await forkRequest(f, {
        targetAgent: 'station',
        idempotencyKey: key,
        ...(relation ? { relation } : {}),
      });
      expect(made.status, await made.clone().text()).toBe(200);
      const { data } = (await made.json()) as {
        data: { conversationId: string };
      };
      const opened = await f.globalRoutes.request(
        `/${encodeURIComponent(data.conversationId)}/open`,
      );
      expect(opened.status, await opened.clone().text()).toBe(200);
      await expect(opened.json()).resolves.toMatchObject({
        data: {
          status: 'fork-ready',
          conversation: { id: data.conversationId, agentSlug: 'station' },
          transcript: { available: true, owner: 'fork-context' },
          canContinue: true,
        },
      });
      const lookup = await f.globalRoutes.request(
        `/${encodeURIComponent(data.conversationId)}`,
      );
      expect(lookup.status).toBe(200);
    }
  });

  // Finding 5: nothing side-chat-specific is stored in a title.
  test('a side chat is saved with an ordinary fork’s title, with the preview on or off', async () => {
    const f = await fixture('codex', {
      relation: 'side-chat',
      sideChats: { enabled: true },
    });
    const plain = await forkRequest(f, { idempotencyKey: 'plain-title' });
    const plainId = (
      (await plain.json()) as { data: { conversationId: string } }
    ).data.conversationId;
    for (const enabled of [true, false]) {
      f.sideChats.enabled = enabled;
      const side = (await inventoryRow(f, f.conversationId))?.title ?? '';
      const ordinary = (await inventoryRow(f, plainId))?.title ?? '';
      expect(side).toMatch(/^Fork of /);
      expect(side).toBe(ordinary);
      expect(side.toLowerCase()).not.toContain('side chat');
    }
  });

  // Finding 7: a side chat never wrote a fact to its parent, and deleting an
  // unsent one reads the same as deleting an ordinary one reads on main.
  test.each([false, true])(
    'deleting an unsent side chat and an unsent ordinary fork from their parent (preview on: %s): the ordinary fork keeps its fact, the side chat leaves none, and the order is the stream’s',
    async (enabled) => {
      const f = await fixture('codex', {
        relation: 'side-chat',
        sideChats: { enabled: true },
      });
      const idOf = async (response: Response) =>
        ((await response.json()) as { data: { conversationId: string } }).data
          .conversationId;
      const first = await idOf(
        await forkRequest(f, { idempotencyKey: 'ordinary-first' }),
      );
      const second = await idOf(
        await forkRequest(f, { idempotencyKey: 'ordinary-second' }),
      );
      f.sideChats.enabled = enabled;
      const listed = async () =>
        (await pointProvenance(f, PARENT))?.forkedTo.map(
          (fork) => fork.targetConversationId as string,
        ) ?? [];
      // What main reads: the parent's own fork events, in stream order.
      const streamOrder = f.store
        .listEvents(PARENT)
        .map((event) => event.payload as unknown as Record<string, unknown>)
        .filter((payload) => payload.method === 'conversation.forked')
        .map((payload) => payload.targetConversationId as string);
      expect(streamOrder).toEqual([first, second]);
      const ordinaryOnly = (ids: string[]) =>
        ids.filter((id) => id !== f.conversationId);
      expect(ordinaryOnly(await listed())).toEqual(streamOrder);
      // The side chat is listed with the preview on, and not at all with it off.
      if (enabled) expect(await listed()).toContain(f.conversationId);
      else expect(await listed()).toEqual(streamOrder);

      const remove = async (id: string) =>
        f.routes.request(`/codex/conversations/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
      expect((await remove(f.conversationId)).status).toBe(200);
      expect(await listed()).toEqual(streamOrder);
      expect((await remove(first)).status).toBe(200);
      // The ordinary fork's fact stays, as on main, in the same place.
      expect(await listed()).toEqual(streamOrder);
    },
  );

  // Finding 8: the existing damaged-context case, with a side chat beside it.
  test.each([false, true])(
    'a damaged ordinary fork and a damaged side chat do not fail the inventory page (preview on: %s)',
    async (enabled) => {
      const f = await fixture('codex', {
        relation: 'side-chat',
        sideChats: { enabled: true },
      });
      const made = await forkRequest(f, { idempotencyKey: 'damaged-sibling' });
      const damaged = (
        (await made.json()) as { data: { conversationId: string } }
      ).data.conversationId;
      for (const target of [damaged, f.conversationId])
        f.store['db']
          .prepare(
            'UPDATE orchestration_conversation_fork_context SET snapshot_json = ? WHERE target_conversation_id = ?',
          )
          .run('{private-context-canary', target);
      f.sideChats.enabled = enabled;
      const page = await f.globalRoutes.request('/?limit=50');
      expect(page.status, await page.clone().text()).toBe(200);
      const items = (
        (await page.json()) as {
          data: {
            items: { id: string; forkProvenance?: Record<string, unknown> }[];
          };
        }
      ).data.items;
      // The page answers, with the parent and the side chat in it, and the
      // marker only while the preview is on.
      expect(items.map((item) => item.id)).toEqual(
        expect.arrayContaining([PARENT, f.conversationId]),
      );
      const side = items.find((item) => item.id === f.conversationId);
      const forkedFrom = (side?.forkProvenance as { forkedFrom?: object })
        ?.forkedFrom;
      if (enabled) expect(forkedFrom).toMatchObject({ relation: 'side-chat' });
      else expect(forkedFrom).toBeUndefined();
    },
  );

  // A side chat stays in its source's Project.
  test('a side chat into another Project than its source’s is refused 409 with a fixed code and saves nothing, while the ordinary fork is not refused for that', async () => {
    const f = await fixture('codex', { sideChats: { enabled: true } });
    const marked = await forkRequest(f, {
      relation: 'side-chat',
      targetProjectSlug: 'another-project',
      idempotencyKey: 'side-elsewhere',
    });
    expect(marked.status, await marked.clone().text()).toBe(409);
    await expect(marked.json()).resolves.toMatchObject({
      success: false,
      code: 'conversation_fork_side_chat_other_project',
    });
    expect(
      f.store.conversationForkContextForRequest(
        PARENT,
        'side-elsewhere',
        OWNER,
        undefined,
      ),
    ).toBeUndefined();
    // The ordinary fork to the same Project is main's: not this refusal.
    const ordinary = await forkRequest(f, {
      targetProjectSlug: 'another-project',
      idempotencyKey: 'plain-elsewhere',
    });
    expect(await ordinary.clone().text()).not.toContain(
      'conversation_fork_side_chat_other_project',
    );
  });

  // Reading a damaged fork itself is main's behaviour, marker or not.
  test.each([false, true])(
    'a damaged fork that is itself requested is answered as main answers it, a side chat like an ordinary fork (preview on: %s)',
    async (enabled) => {
      const f = await fixture('codex', {
        relation: 'side-chat',
        sideChats: { enabled: true },
      });
      const made = await forkRequest(f, { idempotencyKey: 'damaged-itself' });
      const ordinaryId = (
        (await made.json()) as { data: { conversationId: string } }
      ).data.conversationId;
      for (const target of [ordinaryId, f.conversationId])
        f.store['db']
          .prepare(
            'UPDATE orchestration_conversation_fork_context SET snapshot_json = ? WHERE target_conversation_id = ?',
          )
          .run('{private-context-canary', target);
      f.sideChats.enabled = enabled;
      const answer = async (id: string) => {
        const response = await f.globalRoutes.request(
          `/${encodeURIComponent(id)}`,
        );
        const body = (await response.json()) as Record<string, unknown>;
        return {
          status: response.status,
          code: body.code,
          success: body.success,
        };
      };
      const ordinary = await answer(ordinaryId);
      const side = await answer(f.conversationId);
      // Whatever main answers for a damaged ordinary fork, a damaged side chat
      // is answered the same way: the marker changes nothing about it.
      expect(side).toEqual(ordinary);
    },
  );
});
