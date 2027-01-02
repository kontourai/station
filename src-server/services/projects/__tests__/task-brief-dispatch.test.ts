/**
 * Epic #4003: a Session dispatched for a Task receives the Task brief with its
 * first turn, on every engine.
 *
 * The real seams: the TaskGraph dispatcher (`composeTaskDispatcher`) builds
 * the brief through the shared runtime composition (`composeTaskBriefSource`)
 * and starts the Session through the real OrchestrationService and SQLite
 * EventStore. The engine is a recording adapter that publishes
 * `session.started` with the start metadata, exactly as the real Claude,
 * Codex and Station adapters do. What is asserted is the input the engine
 * adapter is actually handed for the first turn.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { engineId } from '@kontourai/station-contracts/agent-identity';
import type { LearningReviewTaskContext } from '@kontourai/station-contracts/learning-review';
import { composeProjectSessionContext } from '@kontourai/station-contracts/project-session-context';
import type { ProjectWorkingContext } from '@kontourai/station-contracts/project-working-configuration';
import {
  TASK_BRIEF_COMPOSED_METADATA_KEY,
  TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type { TaskRecordWrite } from '@kontourai/station-contracts/task-memory';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TEST_AUTHOR } from '../../../__test-utils__/task-change-author.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type {
  ProviderAdapterShape,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionStartInput,
} from '../../../providers/adapter-shape.js';
import type { IProviderAdapterRegistry } from '../../../providers/provider-interfaces.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { EventBus } from '../../orchestration/event-bus.js';
import { EventStore } from '../../orchestration/event-store.js';
import { OrchestrationService } from '../../orchestration/orchestration-service.js';
import type { WorkItemObserver } from '../../work-item-providers/github-work-item-observer.js';
import { ProjectWorkingConfigurationService } from '../project-working-configuration.js';
import {
  TASK_BRIEF_QUOTE_RULE,
  TaskContextAdmissionError,
} from '../task-brief.js';
import {
  composeTaskBriefSource,
  createTaskBriefSource,
  type TaskBriefSource,
} from '../task-brief-source.js';
import { composeTaskDispatcher } from '../task-dispatch-composition.js';
import { TaskGraphService } from '../task-graph-service.js';
import {
  FIXTURE_TASK_AGENT,
  fixtureAgentStartResolver,
  fixtureTaskAgentSessionResolver,
} from './task-dispatch-test-helpers.js';

type EngineProvider = 'claude' | 'codex' | 'station-agent';

/** The opaque id of Project `brief-project` (verifier V1). */
const BRIEF_PROJECT_LOCAL_ID = 'f3a1c2d4-0000-4000-8000-00000000b71e';

/** Publishes what real adapters publish: `session.started` with the start metadata. */
class RecordingAdapter implements ProviderAdapterShape {
  readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  readonly sessions = new Map<string, ProviderSession>();
  readonly metadata: ProviderAdapterShape['metadata'];
  readonly startSession = vi.fn(async (input: ProviderSessionStartInput) => {
    const now = new Date().toISOString();
    this.events.push({
      eventId: `evt-${input.threadId}-started`,
      provider: this.provider,
      threadId: input.threadId,
      sessionId: input.threadId,
      createdAt: now,
      method: 'session.started',
      initialState: 'created',
      metadata: { ...input.metadata },
    } as CanonicalRuntimeEvent);
    const session: ProviderSession = {
      provider: this.provider,
      threadId: input.threadId,
      status: 'ready',
      cwd: input.cwd,
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(input.threadId, session);
    return session;
  });
  private turns = 0;
  readonly sendTurn = vi.fn(async (input: ProviderSendTurnInput) => {
    this.turns += 1;
    const turnId = `${this.provider}-turn-${this.turns}`;
    this.events.push({
      eventId: `evt-${input.threadId}-${turnId}`,
      provider: this.provider,
      threadId: input.threadId,
      turnId,
      invocationId: input.invocationId,
      createdAt: new Date().toISOString(),
      method: 'turn.started',
      prompt: input.displayInput ?? input.input,
    } as CanonicalRuntimeEvent);
    this.events.push({
      eventId: `evt-${input.threadId}-${turnId}-completed`,
      provider: this.provider,
      threadId: input.threadId,
      turnId,
      invocationId: input.invocationId,
      createdAt: new Date().toISOString(),
      method: 'turn.completed',
    });
    return { threadId: input.threadId, turnId };
  });

  constructor(readonly provider: EngineProvider) {
    this.metadata = {
      displayName: provider,
      description: `${provider} recording adapter`,
      capabilities: ['agent-runtime'],
      engineId: engineId(provider === 'station-agent' ? 'station' : provider),
      builtin: true,
      modelLaunch: {
        defaultAtStart: 'engine-selected',
        omissionAtResume: 'engine-selected',
        omissionPerTurn: 'engine-selected',
        overrideAtStart: true,
        overrideAtResume: true,
        overridePerTurn: true,
      },
    };
  }
  async interruptTurn() {
    return { outcome: 'no-active-turn' as const };
  }
  async respondToRequest() {}
  async stopSession(threadId: string) {
    this.sessions.delete(threadId);
  }
  async listSessions() {
    return [...this.sessions.values()];
  }
  async hasSession(threadId: string) {
    return this.sessions.has(threadId);
  }
  async stopAll() {
    this.sessions.clear();
  }
  streamEvents(options?: { signal?: AbortSignal }) {
    return this.events.iterable(options);
  }
  async getPrerequisites() {
    return [];
  }
}

async function waitFor(check: () => boolean, timeoutMs = 2000) {
  const startedAt = Date.now();
  while (!check()) {
    if (Date.now() - startedAt > timeoutMs)
      throw new Error('Timed out waiting for test condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** The Task document is the person-authored brief only. */
const DOCUMENT = [
  '# Ship the brief',
  'Seeded from the issue: make dispatched Sessions start with context.',
].join('\n');

/** Task memory, written to the real store before dispatch. */
const SUMMARY = 'Parser landed. Next: wire the route.';
const MEMORY: TaskRecordWrite[] = [
  { kind: 'question', key: 'row-limit', text: 'How many rows should we test?' },
  {
    kind: 'question',
    key: 'row-limit',
    action: 'answer',
    text: 'Test exactly 10,001 rows.',
    keepInBrief: true,
  },
  {
    kind: 'decision',
    key: 'first-turn',
    text: 'Use the first-turn channel on every engine.',
  },
  {
    kind: 'question',
    key: 'tracker-reread',
    text: 'Should get_task_brief re-read the tracker?',
  },
];

describe('Task dispatch delivers the Task brief with the first turn', () => {
  // Created before the afterEach below, so the directory outlives the
  // service and event store that hook closes (after-hooks run in reverse).
  const makeTempDir = trackTempDirs();
  let tmp: string;
  let eventStore: EventStore;
  let adapters: RecordingAdapter[];
  let service: OrchestrationService;
  let graph: TaskGraphService;
  let registry: IProviderAdapterRegistry;

  beforeEach(() => {
    tmp = makeTempDir('task-brief-dispatch-');
    eventStore = new EventStore(join(tmp, 'orchestration.sqlite'));
    adapters = (['claude', 'codex', 'station-agent'] as const).map(
      (provider) => new RecordingAdapter(provider),
    );
    registry = {
      register() {},
      get: (provider) => adapters.find((a) => a.provider === provider),
      list: () => adapters,
    };
    service = new OrchestrationService({
      adapterRegistry: registry,
      eventBus: new EventBus(),
      eventStore,
      logger: { debug: vi.fn(), warn: vi.fn() },
      // #4005: a dispatched start runs as the Task's Agent.
      resolveSessionAgent: fixtureTaskAgentSessionResolver,
      // Another person's Session runs only on Station's own engine, and only
      // for an Agent without such tools.
      agentReachesComputer: () => false,
    });
    const root = join(tmp, 'graph');
    mkdirSync(root, { recursive: true });
    graph = new TaskGraphService(root, {
      projectService: {
        getProject: (slug) => ({
          id: slug,
          slug,
          name: slug,
          workingDirectory: tmp,
          createdAt: '2026-10-20T00:00:00.000Z',
          updatedAt: '2026-10-20T00:00:00.000Z',
        }),
      },
    });
  });

  afterEach(async () => {
    await service.shutdown();
    eventStore.close?.();
  });

  async function dispatch(
    provider: EngineProvider,
    options: {
      workItemRef?: string;
      /** How the ref entered; defaults to a board-checked create. */
      unchecked?: boolean;
      observeWorkItem?: WorkItemObserver['observeWorkItem'];
      document?: string;
      memory?: TaskRecordWrite[];
      omitDispatchBrief?: boolean;
      /** Dispatch this existing Task again instead of creating one. */
      taskId?: string;
      /** Who dispatches; the Station operator by default. */
      ownerUserId?: string;
      workingConfiguration?: (
        task: TaskRecord,
        userId: string | undefined,
      ) => Promise<ProjectWorkingContext>;
      learningContext?: (
        task: TaskRecord,
        owner: string | undefined,
      ) => Promise<LearningReviewTaskContext | undefined>;
    } = {},
  ) {
    const task = options.taskId
      ? graph.readTaskView(options.taskId)!
      : await graph.createTask(
          {
            projectId: 'brief-project',
            title: 'Ship the Task brief',
            description: 'Dispatched Sessions start with the Task memory.',
            ...(options.workItemRef
              ? { sourceProvider: 'github', workItemRef: options.workItemRef }
              : {}),
          },
          undefined,
          undefined,
          undefined,
          // As `POST /api/tasks` records a ref the Project's board offered.
          options.workItemRef && !options.unchecked
            ? { workItemProvenance: 'project-board' }
            : {},
        );
    if (!options.taskId) {
      const write = {
        projectId: task.projectId,
        taskId: task.id,
        taskCreatedAt: task.createdAt,
        author: { kind: 'session', sessionId: 'session-a' } as const,
      };
      if (!options.memory)
        expect(
          eventStore
            .taskMemoryStore()
            .updateSummary({ ...write, text: SUMMARY, baseRevision: 0 }).kind,
        ).toBe('updated');
      for (const record of options.memory ?? MEMORY)
        expect(
          eventStore.taskMemoryStore().writeRecord({ ...write, write: record })
            .kind,
        ).toBe('recorded');
    }
    const bindSource = (source: TaskBriefSource) => {
      service.bindTaskHandoffBriefReader(async (session) => {
        const result = await source.forSession(session);
        if (result.kind !== 'brief') throw new Error('Task brief unavailable');
        return result.brief;
      });
      service.bindMandatoryTaskContextVerifier((sessionId, digest) =>
        source.assertMandatoryContextCurrent(sessionId, digest),
      );
      return options.omitDispatchBrief ? undefined : source;
    };
    const dispatcher = composeTaskDispatcher(graph, {
      orchestrationService: service,
      resolveAgentStart: fixtureAgentStartResolver(provider),
      // A namespaced workItemRef routes through dispatch-as-claim; stub the
      // claim so these tests observe the brief, not the claim gate.
      resolveProjectWorkspace: () => tmp,
      assignmentClaimService: {
        claim: vi.fn().mockResolvedValue({
          outcome: 'claimed',
          record: { claimed_at: '2026-10-20T00:00:00.000Z' },
        }),
        release: vi.fn(),
        status: vi.fn(),
      } as never,
      taskBrief: bindSource(
        composeTaskBriefSource({
          ...(options.workingConfiguration
            ? { workingConfiguration: options.workingConfiguration }
            : {}),
          taskGraph: graph,
          learningContext: options.learningContext,
          eventStore,
          sessionReadModel: service,
          readAuthorityForUser: (userId) =>
            sessionReadAuthorityFromRequest(userId, undefined, undefined),
          // The Task names its Project by slug; claims are scoped by the
          // Project's opaque id, as `stationControlSessionScope` writes them.
          localProjectIdFor: (identity) =>
            identity === 'brief-project' ? BRIEF_PROJECT_LOCAL_ID : undefined,
          roomRuntime: () => ({
            readTaskDocumentForBrief: async () => ({
              kind: 'available',
              revision: 'rev-7',
              text: options.document ?? DOCUMENT,
            }),
          }),
          workItemObserver: {
            observeWorkItem:
              options.observeWorkItem ??
              (async () => {
                throw new Error(
                  'this dispatch was not expected to read the tracker',
                );
              }),
          },
        }),
      ),
    });
    const outcome = await dispatcher.dispatch(task.id, {
      agentId: FIXTURE_TASK_AGENT,
      ownerUserId: options.ownerUserId ?? 'human:local:operator',
      fullAccessGrant: null,
      author: TEST_AUTHOR,
      runtimeConfig: { provider, cwd: tmp },
    });
    expect(outcome).toMatchObject({ kind: 'dispatched' });
    const sessionId = graph.readTaskView(task.id)!.sessionId!;
    await waitFor(() =>
      eventStore
        .listEvents(sessionId)
        .some((event) => event.method === 'session.started'),
    );
    return { task, sessionId };
  }

  test.each([false, true])(
    'an answer reaches the new engine on the first handoff turn (original brief omitted: %s)',
    async (omitDispatchBrief) => {
      const { task, sessionId } = await dispatch('codex', {
        omitDispatchBrief,
        workItemRef: 'github:owner/repo#12',
        observeWorkItem: async () => ({
          status: 'unavailable',
          reason: 'offline',
        }),
        memory: [{ kind: 'question', key: 'rows', text: 'Which row count?' }],
      });
      const owner = 'human:local:operator';
      const answered = eventStore.taskMemoryStore().writeRecord({
        projectId: task.projectId,
        taskId: task.id,
        taskCreatedAt: task.createdAt,
        author: { kind: 'person', principalId: owner },
        write: {
          kind: 'question',
          key: 'rows',
          action: 'answer',
          text: 'Use 10,001 rows.',
          keepInBrief: true,
        },
      });
      expect(answered.kind).toBe('recorded');
      const successor = eventStore.reserveNextConversationSession({
        conversationId: sessionId,
        predecessorSessionId: sessionId,
        proposedSessionId: `${sessionId}-handoff`,
        createdAt: new Date().toISOString(),
      }).lineage.sessionId;
      const started = await service.startSessionInternal(
        {
          type: 'start-session',
          input: {
            threadId: successor,
            provider: 'claude',
            cwd: tmp,
            metadata: { userId: owner },
          },
        },
        { userId: owner },
        {
          conversationIdentity: {
            conversationId: sessionId,
            environmentId: 'local',
          },
        },
      );
      expect(started.status).toBe('accepted');
      await waitFor(() =>
        eventStore
          .listEvents(successor)
          .some((event) => event.method === 'session.started'),
      );
      await service.dispatch({
        type: 'sendTurn',
        input: { threadId: successor, input: 'Continue.' },
      });
      const sent = adapters.find((adapter) => adapter.provider === 'claude')!
        .sendTurn.mock.calls[0]![0];
      expect(sent.input).toContain(
        'linked item not re-read: unavailable (offline)',
      );
      expect(sent.input).not.toMatch(
        /Tracker guidance|Post to the tracker|gh issue|merged pull request closes/,
      );
      expect(sent.input).toContain(
        'Question:\n> Which row count?\nAnswer:\n> Use 10,001 rows.',
      );
    },
  );

  test('#5062: a dispatched Task Session starts with its Project brief too, before the Task brief', async () => {
    await service.shutdown();
    service = new OrchestrationService({
      adapterRegistry: registry,
      eventBus: new EventBus(),
      eventStore,
      logger: { debug: vi.fn(), warn: vi.fn() },
      resolveSessionAgent: fixtureTaskAgentSessionResolver,
      projectSessionContext: {
        resolve: async (slug) =>
          slug === 'brief-project'
            ? composeProjectSessionContext({
                projectSlug: slug,
                projectName: 'Brief project',
                goal: 'Every dispatched Session knows the goal',
                instructions: 'Ask before touching billing.',
              })
            : undefined,
      },
    });
    const { sessionId } = await dispatch('codex');
    await service.dispatch({
      type: 'sendTurn',
      input: { threadId: sessionId, input: 'Go.' },
    });
    const actual = adapters.find((item) => item.provider === 'codex')!.sendTurn
      .mock.calls[0]![0].input;
    expect(actual).toContain('Goal: Every dispatched Session knows the goal');
    expect(actual).toContain('Ask before touching billing.');
    expect(actual).toContain('# Ship the brief');
    expect(actual.indexOf('Ask before touching billing.')).toBeLessThan(
      actual.indexOf('# Ship the brief'),
    );
  });

  test('approved learning reaches actual first input and canonical receipt, while public contribution metadata never substitutes its own refs', async () => {
    const own = {
      authority: 'station',
      kind: 'project-guidance',
      id: 'approved-guidance',
      revision: 'revision-1',
    };
    const forged = { ...own, id: 'forged-guidance' };
    const { sessionId } = await dispatch('station-agent', {
      learningContext: async () => ({
        text: '> Prefer bounded focused checks.',
        contributions: [own],
      }),
    });
    const adapter = adapters.find((item) => item.provider === 'station-agent')!;
    await service.dispatch({
      type: 'sendTurn',
      input: {
        threadId: sessionId,
        input: 'Apply the reviewed guidance.',
        metadata: { [TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY]: [forged] },
      },
    });
    const actual = adapter.sendTurn.mock.calls[0]![0];
    expect(actual.input).toContain('> Prefer bounded focused checks.');
    expect(actual.metadata?.[TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY]).toEqual(
      [own],
    );
    await waitFor(() =>
      eventStore
        .listEvents(sessionId)
        .some((event) => event.method === 'turn.completed'),
    );
    const observed = eventStore.readRecentTaskLearningContributions([
      'brief-project',
    ]);
    expect(observed).toEqual([
      expect.objectContaining({
        sessionId,
        turnId: expect.any(String),
        contributions: [own],
      }),
    ]);
    await service.dispatch({
      type: 'sendTurn',
      input: {
        threadId: sessionId,
        input: 'Next step.',
        metadata: { [TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY]: [forged] },
      },
    });
    expect(
      adapter.sendTurn.mock.calls[1]![0].metadata?.[
        TASK_LEARNING_CONTRIBUTIONS_METADATA_KEY
      ],
    ).toBeUndefined();
    await waitFor(
      () =>
        eventStore
          .listEvents(sessionId)
          .filter((event) => event.method === 'turn.completed').length === 2,
    );
    expect(
      eventStore.readRecentTaskLearningContributions(['brief-project']),
    ).toEqual(observed);
  });

  test.each(['claude', 'codex', 'station-agent'] as const)(
    '%s: the first turn the engine receives carries the brief, once',
    async (provider) => {
      const { task, sessionId } = await dispatch(provider);
      const adapter = adapters.find((a) => a.provider === provider)!;

      await service.dispatch({
        type: 'sendTurn',
        input: { threadId: sessionId, input: 'Start on the route.' },
      });
      const first = adapter.sendTurn.mock.calls[0]![0];
      // The engine reads `input`; the Station engine's relay forwards
      // `ambientContext` beside the typed text.
      expect(first.input).toContain('# Station Task brief');
      expect(first.input).toContain(`Task id: ${task.id}`);
      expect(first.input).toContain(
        '> How many rows should we test?\nAnswer:\n> Test exactly 10,001 rows.',
      );
      expect(first.input).toContain('Plan revision: rev-7');
      // Memory comes from the store; the document is shown as written.
      expect(first.input).toContain(
        `## Task summary (revision 1, by session session-a at `,
      );
      expect(first.input).toContain(`\n> ${SUMMARY}\n`);
      expect(first.input).toContain(
        '- `first-turn` (by session session-a):\n> Use the first-turn channel on every engine.',
      );
      expect(first.input).toContain(
        '- `tracker-reread` (asked by session session-a):\n> Should get_task_brief re-read the tracker?',
      );
      expect(first.input).toContain(
        '## Plan\nQuoted, written by agents and people on this Task:\n> # Ship the brief\n> Seeded from the issue',
      );
      expect(first.input).toContain('`task_summary_update`');
      expect(first.input).toContain('`task_record`');
      expect(first.input.endsWith('Start on the route.')).toBe(true);
      expect(first.ambientContext).toContain('# Station Task brief');
      // The transcript keeps the typed text only.
      expect(first.displayInput).toBe('Start on the route.');
      expect(first.metadata?.[TASK_BRIEF_COMPOSED_METADATA_KEY]).toMatch(
        /^[0-9a-f]{64}$/,
      );

      await waitFor(() =>
        eventStore
          .listEvents(sessionId)
          .some((event) => event.method === 'turn.completed'),
      );
      await service.dispatch({
        type: 'sendTurn',
        input: { threadId: sessionId, input: 'Next step.' },
      });
      const second = adapter.sendTurn.mock.calls[1]![0];
      expect(second.input).toBe('Next step.');
      expect(
        second.metadata?.[TASK_BRIEF_COMPOSED_METADATA_KEY],
      ).toBeUndefined();
    },
  );
  test('a reviewed Project context revoked after Session start refuses the first model turn instead of dropping mandatory context', async () => {
    let allowed = true;
    const workingConfiguration = async (): Promise<ProjectWorkingContext> => {
      if (!allowed)
        throw new TaskContextAdmissionError('Project context was revoked.');
      return {
        state: 'reviewed',
        revision: 1,
        sourceDigest: 'a'.repeat(64),
        text: '> Retained reviewed rule.',
        omittedRules: 0,
      };
    };
    const { sessionId } = await dispatch('claude', { workingConfiguration });
    allowed = false;
    await expect(
      service.dispatch({
        type: 'sendTurn',
        input: { threadId: sessionId, input: 'Start on the source.' },
      }),
    ).rejects.toThrow(/context|revoked/i);
    expect(
      adapters.find((adapter) => adapter.provider === 'claude')!.sendTurn,
    ).not.toHaveBeenCalled();
  });

  test('a Task started before working configuration promotion can continue without guidance, but refuses newly reviewed rules', async () => {
    writeFileSync(join(tmp, 'AGENTS.md'), 'Preserve intentional edits.');
    const configuration = new ProjectWorkingConfigurationService(
      tmp,
      async () => ({
        projectId: BRIEF_PROJECT_LOCAL_ID,
        cwd: tmp,
      }),
    );
    let promoted = false;
    const { sessionId } = await dispatch('codex', {
      workingConfiguration: () =>
        promoted
          ? configuration.forTask('brief-project', () => true)
          : Promise.resolve({ state: 'disabled', text: '', omittedRules: 0 }),
    });
    const adapter = adapters.find((entry) => entry.provider === 'codex')!;
    await service.dispatch({
      type: 'sendTurn',
      input: { threadId: sessionId, input: 'Before promotion.' },
    });
    await waitFor(
      () =>
        eventStore
          .listEvents(sessionId)
          .filter((event) => event.method === 'turn.completed').length === 1,
    );
    promoted = true;
    await service.dispatch({
      type: 'sendTurn',
      input: {
        threadId: sessionId,
        input: 'After promotion without reviewed rules.',
      },
    });
    await waitFor(
      () =>
        eventStore
          .listEvents(sessionId)
          .filter((event) => event.method === 'turn.completed').length === 2,
    );
    const view = await configuration.discover('brief-project', () => true);
    await configuration.apply(
      'brief-project',
      {
        expectedProjectId: view.projectId,
        expectedRevision: 0,
        sourceDigest: view.sourceDigest,
        operationId: randomUUID(),
        draft: view.suggested,
      },
      'human:local:operator',
      () => true,
    );
    await expect(
      service.dispatch({
        type: 'sendTurn',
        input: {
          threadId: sessionId,
          input: 'New guidance requires a refreshed execution.',
        },
      }),
    ).rejects.toThrow(/context/i);
    expect(adapter.sendTurn).toHaveBeenCalledTimes(2);
  });

  test('a fresh Task execution delivers reviewed Project rules, acceptance and lazy evidence with the existing memory brief at the actual engine boundary', async () => {
    writeFileSync(
      join(tmp, 'AGENTS.md'),
      'Keep intentional edits. Private handoff only.',
    );
    const configuration = new ProjectWorkingConfigurationService(
      tmp,
      async () => ({ projectId: BRIEF_PROJECT_LOCAL_ID, cwd: tmp }),
    );
    const discovered = await configuration.discover(
      'brief-project',
      () => true,
    );
    await configuration.apply(
      'brief-project',
      {
        expectedProjectId: BRIEF_PROJECT_LOCAL_ID,
        expectedRevision: 0,
        sourceDigest: discovered.sourceDigest,
        operationId: randomUUID(),
        draft: {
          ...discovered.suggested,
          completionCriteria: 'Independent review.',
          evidencePointers: ['docs/work.md'],
        },
      },
      'human:local:operator',
      () => true,
    );
    const workingConfiguration = vi.fn(
      async (
        _task: TaskRecord,
        userId: string | undefined,
      ): Promise<ProjectWorkingContext> => {
        expect(userId).toBe('human:local:operator');
        return configuration.forTask(
          'brief-project',
          () => userId === 'human:local:operator',
        );
      },
    );
    const { task, sessionId } = await dispatch('station-agent', {
      workItemRef: 'github:owner/repo#15',
      observeWorkItem: async () => ({
        status: 'unavailable',
        reason: 'offline',
      }),
      workingConfiguration,
    });
    await service.dispatch({
      type: 'sendTurn',
      input: {
        threadId: sessionId,
        input: 'Resume the Task from its current state.',
      },
    });
    const first = adapters.find(
      (adapter) => adapter.provider === 'station-agent',
    )!.sendTurn.mock.calls[0]![0];
    expect(workingConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({ id: task.id }),
      'human:local:operator',
    );
    expect(first.ambientContext).toContain(
      '> Keep intentional edits. Private handoff only.',
    );
    expect(first.ambientContext).toContain('github:owner/repo#15');
    expect(first.ambientContext).not.toMatch(
      /Tracker guidance|Post to the tracker|gh issue|merged pull request closes/,
    );
    expect(first.ambientContext).toContain('> Independent review.');
    expect(first.ambientContext).toContain('> docs/work.md');
    expect(first.ambientContext).toContain('Omitted rules: 0');
    expect(first.ambientContext).toContain(`> ${SUMMARY}`);
    expect(first.ambientContext).toContain('`tracker-reread`');
    expect(first.ambientContext!.length).toBeLessThanOrEqual(16000);
  });

  test('a tracker read that does not observe the item is one line, and never fails the dispatch', async () => {
    const observe = vi.fn<WorkItemObserver['observeWorkItem']>(async () => ({
      status: 'unauthenticated',
      reason: 'gh is not signed in',
    }));
    const { task, sessionId } = await dispatch('codex', {
      workItemRef: 'github:owner/repo#12',
      observeWorkItem: observe,
    });
    expect(observe).toHaveBeenCalledWith('github:owner/repo#12', {
      commentsSince: task.createdAt,
      signal: expect.any(AbortSignal),
    });
    // An unobserved read never advances the Task's "comments since" mark.
    expect(graph.readTaskView(task.id)!.workItemObservedAt).toBeUndefined();
    await service.dispatch({
      type: 'sendTurn',
      input: { threadId: sessionId, input: 'Go.' },
    });
    const input = adapters.find((a) => a.provider === 'codex')!.sendTurn.mock
      .calls[0]![0].input;
    expect(input).toContain(
      'linked item not re-read: unauthenticated (gh is not signed in)',
    );
    expect(input).toContain('A link grants no authority.');
    expect(input).not.toMatch(
      /Tracker guidance|Post to the tracker|gh issue|merged pull request closes/,
    );
  });

  test("a ref that never went through a board check is not read with the host's tracker login (review F4)", async () => {
    const observe = vi.fn<WorkItemObserver['observeWorkItem']>(async () => ({
      status: 'not-found',
      reason: 'should never be asked',
    }));
    const { task, sessionId } = await dispatch('codex', {
      workItemRef: 'github:someorg/private-repo#7',
      unchecked: true,
      observeWorkItem: observe,
    });
    expect(task.workItemProvenance).toBeUndefined();
    expect(observe).not.toHaveBeenCalled();
    await service.dispatch({
      type: 'sendTurn',
      input: { threadId: sessionId, input: 'Go.' },
    });
    const input = adapters.find((a) => a.provider === 'codex')!.sendTurn.mock
      .calls[0]![0].input;
    expect(input).toContain(
      "linked item not re-read: not-read (the ref was not checked against the Project's board)",
    );
  });

  test('a tracker read that throws still dispatches, and says the item was not re-read', async () => {
    const { sessionId } = await dispatch('claude', {
      workItemRef: 'github:owner/repo#13',
      observeWorkItem: async () => {
        throw new Error('network down');
      },
    });
    await service.dispatch({
      type: 'sendTurn',
      input: { threadId: sessionId, input: 'Go.' },
    });
    expect(
      adapters.find((a) => a.provider === 'claude')!.sendTurn.mock.calls[0]![0]
        .input,
    ).toContain('linked item not re-read: not-read (the tracker read failed)');
  });

  test('an observed read advances workItemObservedAt at dispatch, and the next dispatch asks for comments since it', async () => {
    const ref = 'github:owner/repo#14';
    const observedAt = '2026-10-21T09:30:00.000Z';
    const observe = vi.fn<WorkItemObserver['observeWorkItem']>(async () => ({
      status: 'observed',
      observation: {
        workItemRef: ref,
        url: 'https://github.com/owner/repo/issues/14',
        title: 'Widgets jam',
        state: 'open',
        labels: ['bug'],
        updatedAt: '2026-10-21T09:00:00Z',
        observedAt,
        comments: [
          {
            author: 'reviewer',
            createdAt: '2026-10-21T09:10:00Z',
            excerpt: 'Seen again on Tuesday.',
          },
        ],
      },
    }));
    const first = await dispatch('codex', {
      workItemRef: ref,
      observeWorkItem: observe,
    });
    expect(observe).toHaveBeenLastCalledWith(ref, {
      commentsSince: first.task.createdAt,
      signal: expect.any(AbortSignal),
    });
    expect(graph.readTaskView(first.task.id)!.workItemObservedAt).toBe(
      observedAt,
    );
    await service.dispatch({
      type: 'sendTurn',
      input: { threadId: first.sessionId, input: 'Go.' },
    });
    const input = adapters.find((a) => a.provider === 'codex')!.sendTurn.mock
      .calls[0]![0].input;
    expect(input).toContain('Title: Widgets jam');
    expect(input).toContain('separate authorization and confirmation');
    expect(input).not.toMatch(
      /Tracker guidance|Post to the tracker|gh issue|merged pull request closes/,
    );
    expect(input).toContain(
      '> reviewer (2026-10-21T09:10:00Z): Seen again on Tuesday.',
    );

    // A second dispatch of the same Task reads only what is newer.
    await graph.updateTaskStatus(first.task.id, 'blocked');
    await graph.updateTaskStatus(first.task.id, 'ready');
    await dispatch('claude', {
      taskId: first.task.id,
      observeWorkItem: observe,
    });
    expect(observe).toHaveBeenLastCalledWith(ref, {
      commentsSince: observedAt,
      signal: expect.any(AbortSignal),
    });
  });

  test("each Session's line in the brief shows its active Task-scoped claims, and only those", async () => {
    const first = await dispatch('codex');
    const claims = eventStore.createWorkClaimStore({
      maxActivePerClaimant: 10,
    });
    const claim = (input: {
      taskId: string;
      workItemRef?: string;
      paths: string[];
    }) => {
      const outcome = claims.claim({
        claimant: { sessionId: first.sessionId },
        scope: { kind: 'project', id: BRIEF_PROJECT_LOCAL_ID },
        ttlSeconds: 1800,
        ...input,
      });
      if (outcome.kind !== 'claimed') throw new Error(outcome.kind);
      return outcome.claim;
    };
    const held = claim({
      taskId: first.task.id,
      workItemRef: 'github:owner/repo#7',
      paths: ['src/brief.ts'],
    });
    const released = claim({ taskId: first.task.id, paths: ['src/gone.ts'] });
    expect(
      claims.release(released.claimId, { sessionId: first.sessionId }).kind,
    ).toBe('released');
    // Another Task's claim, by the same Session, is not this Task's.
    claim({ taskId: 'task-elsewhere', paths: ['src/other-task.ts'] });

    await graph.updateTaskStatus(first.task.id, 'blocked');
    await graph.updateTaskStatus(first.task.id, 'ready');
    const second = await dispatch('claude', { taskId: first.task.id });
    await service.dispatch({
      type: 'sendTurn',
      input: { threadId: second.sessionId, input: 'Go.' },
    });
    const input = adapters.find((a) => a.provider === 'claude')!.sendTurn.mock
      .calls[0]![0].input as string;
    const sessions = input.slice(
      input.indexOf('## Sessions in this Task'),
      input.indexOf('\n\n', input.indexOf('## Sessions in this Task')),
    );
    const lines = sessions.split('\n');
    const firstLine = lines.findIndex((line) =>
      line.startsWith(`- ${first.sessionId} `),
    );
    expect(firstLine).toBeGreaterThan(0);
    expect(lines[firstLine + 1]).toBe(
      `> claimed: github:owner/repo#7, src/brief.ts (until ${held.expiresAt.replace(/\.\d+Z$/, 'Z')})`,
    );
    expect(sessions).not.toContain('src/gone.ts');
    expect(sessions).not.toContain('src/other-task.ts');
    // One Session holds claims, so there is one claims line.
    expect(lines.filter((line) => line.startsWith('> claimed:'))).toHaveLength(
      1,
    );
  });

  test("a dispatched Session's brief names only the Task's Sessions its owner may read (review F10)", async () => {
    const first = await dispatch('codex');
    await graph.updateTaskStatus(first.task.id, 'blocked');
    await graph.updateTaskStatus(first.task.id, 'ready');
    // Another person dispatches the same Task.
    const second = await dispatch('station-agent', {
      taskId: first.task.id,
      ownerUserId: 'human:local:carol',
    });
    await service.dispatch({
      type: 'sendTurn',
      input: { threadId: second.sessionId, input: 'Go.' },
    });
    const input = adapters.find((a) => a.provider === 'station-agent')!.sendTurn
      .mock.calls[0]![0].input as string;
    // The brief is built before the new Session is recorded on the Task, so
    // the only other Session is the first, which carol may not read.
    expect(input).toContain(
      '## Sessions in this Task (newest activity first)\nNone.\n',
    );
    expect(input).not.toContain(first.sessionId);
    // The same owner's next dispatch does name it.
    await graph.updateTaskStatus(first.task.id, 'blocked');
    await graph.updateTaskStatus(first.task.id, 'ready');
    const third = await dispatch('claude', { taskId: first.task.id });
    await service.dispatch({
      type: 'sendTurn',
      input: { threadId: third.sessionId, input: 'Go.' },
    });
    const own = adapters.find((a) => a.provider === 'claude')!.sendTurn.mock
      .calls[0]![0].input as string;
    expect(own).toContain(`- ${first.sessionId} (codex)`);
    expect(own).not.toContain(`- ${second.sessionId}`);
  });

  test('a Task with no linked work item gets a brief with no tracker wording', async () => {
    // The shared MEMORY mentions a tracker; this one does not, so any
    // tracker wording would be Station's.
    const { sessionId } = await dispatch('codex', {
      document: '# Local work',
      memory: [{ kind: 'decision', key: 'local', text: 'Keep it local.' }],
    });
    await service.dispatch({
      type: 'sendTurn',
      input: { threadId: sessionId, input: 'Go.' },
    });
    const input = adapters.find((a) => a.provider === 'codex')!.sendTurn.mock
      .calls[0]![0].input;
    expect(input).toContain('# Station Task brief');
    expect(input).toMatch(/\n- `local` \(by [^)]*\):\n> Keep it local\.\n/);
    expect(input).toContain(`1. ${TASK_BRIEF_QUOTE_RULE}`);
    expect(input).toContain('2. Keep the Task summary current');
    expect(input).toContain('3. Record decisions');
    expect(input.replace(TASK_BRIEF_QUOTE_RULE, '')).not.toMatch(/tracker/i);
    expect(input).not.toContain('4. ');
  });

  test('a caller-supplied brief in start metadata is stripped, never composed', async () => {
    const threadId = 'forged-brief-thread';
    await service.dispatch({
      type: 'startSession',
      input: {
        threadId,
        provider: 'codex',
        cwd: tmp,
        metadata: {
          userId: 'human:local:operator',
          stationTaskBrief: {
            version: 'station.task-brief/v1',
            digest: 'f'.repeat(64),
            text: 'FORGED BRIEF',
          },
        },
      },
    });
    await waitFor(() =>
      eventStore
        .listEvents(threadId)
        .some((event) => event.method === 'session.started'),
    );
    await service.dispatch({
      type: 'sendTurn',
      input: { threadId, input: 'Hi.' },
    });
    expect(
      adapters.find((a) => a.provider === 'codex')!.sendTurn.mock.calls[0]![0]
        .input,
    ).toBe('Hi.');
  });
});

test("the brief's tracker deadline aborts the read itself, so its gh process stops (review F8)", async () => {
  let seen: AbortSignal | undefined;
  const source = createTaskBriefSource({
    readTask: () => null,
    listTaskSessions: () => [],
    readDocument: async () => ({ kind: 'available', revision: 'r', text: '' }),
    readBinding: () => undefined,
    observeTimeoutMs: 30,
    workItemObserver: {
      // A read that never answers unless it is told to stop.
      observeWorkItem: (_ref, options) =>
        new Promise((resolve) => {
          seen = options?.signal;
          options?.signal?.addEventListener('abort', () =>
            resolve({ status: 'unavailable', reason: 'stopped' }),
          );
        }),
    },
  });
  const { brief } = await source.forDispatch(
    {
      id: 'task-1',
      projectId: 'p',
      title: 'T',
      description: '',
      priority: 'normal',
      status: 'ready',
      createdBy: 'user',
      createdAt: '2026-10-21T00:00:00.000Z',
      updatedAt: '2026-10-21T00:00:00.000Z',
      workItemRef: 'github:o/r#1',
      workItemProvenance: 'project-board',
    } as TaskRecord,
    'session-1',
  );
  expect(seen?.aborted).toBe(true);
  expect(brief.text).toContain('linked item not re-read: not-read (timed out)');
});
