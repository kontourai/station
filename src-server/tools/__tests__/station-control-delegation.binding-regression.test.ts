/**
 * archive#4543 regression: `station delegate status`/`events` could not
 * resolve a task the SAME create call had just dispatched, for every
 * delegation target (reproduced live against an ACP target).
 *
 * Root cause: `delegateTask`'s local session-start wrote
 * `metadata.environmentId` through the plain public
 * `orchestrationService.sessionCommands.execute` seam. archive#4024's
 * `ENVIRONMENT_ID_RESERVED_METADATA_KEY` (packages/contracts/src/provider.ts,
 * landed 2026-08-23) added `environmentId` to
 * `RESERVED_ORCHESTRATION_METADATA_KEYS`, which `OrchestrationService`'s
 * `prepareStart` strips from EVERY public `sessionCommands.execute` caller
 * unconditionally — so `environmentId` never reached the adapter or the
 * persisted `session.started`/`session.configured` event. `sessionBinding()`
 * (station-control-delegation.ts) only recognizes a delegation binding event
 * when `metadata.environmentId` is a string, so every freshly created task's
 * binding silently vanished and `status`/`events` failed closed with "The
 * requested task does not match a delegated-task binding in the selected
 * environment".
 *
 * `executeExecutionTargetMessage`'s own `startSession` closure — reached
 * indirectly by `continueDelegatedTask` via `continueExecutionTargetMessage`'s
 * tail call into it — already routed around the strip via
 * `orchestrationService.startSessionInternal`'s `conversationIdentity`
 * internal-only escape hatch (see its call site and
 * `orchestration-service.test.ts`'s "archive#2821 hardening L3" comment for
 * the established pattern). Commit a8a2dcb01 introduced BOTH the strip and
 * that escape-hatch fix together, migrating the foreground/continue path in
 * the same change that regressed this one — `delegateTask`'s own create path
 * alone was never migrated to it.
 *
 * This test exercises the REAL `OrchestrationService` (not a hand-rolled
 * `vi.fn()` double, unlike every other test in this file) so the real
 * `prepareStart` strip actually runs, proving the fix survives the seam that
 * let the regression ship silently: every existing delegation test mocks
 * `sessionCommands.execute`/`startSessionInternal` directly and never
 * exercises the metadata strip at all.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import type { ParallelWriterPolicy } from '@kontourai/station-contracts/workspace-isolation';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type {
  ProviderAdapterMetadata,
  ProviderAdapterShape,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionStartInput,
} from '../../providers/adapter-shape.js';
import type { IProviderAdapterRegistry } from '../../providers/provider-interfaces.js';
import { AsyncEventQueue } from '../../providers/sessions/async-event-queue.js';
import { AgentPolicyService } from '../../services/agents/agent-policy-service.js';
import { WorkflowSidecarService } from '../../services/evidence/workflow-sidecar-service.js';
import { FlowRunService } from '../../services/flow/flow-run-service.js';
import { FileDelegationAttemptClaimStore } from '../../services/orchestration/delegation-attempt-claim-store.js';
import { EventBus } from '../../services/orchestration/event-bus.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import { createSessionAgentResolver } from '../../services/orchestration/session-agent-resolution.js';

process.env.STATION_API_BASE = 'http://binding-regression.test';
process.env.STATION_INTERNAL_API_TOKEN = 'internal-test-token';

const CURRENT_API = 'http://binding-regression.test';
const fetchMock = vi.fn<typeof fetch>();

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * A minimal ACP-provider adapter double that, unlike this suite's usual
 * `vi.fn()` service doubles, actually publishes `session.started`/
 * `session.configured` runtime events the way `acp-adapter.ts` does —
 * `metadata: { ...input.metadata, ... }` — spreading whatever `input`
 * (the `ProviderSessionStartInput` `OrchestrationService.prepareStart`
 * handed it, i.e. POST-strip) actually carries. This is what makes the
 * test capable of catching the regression: the strip already ran by the
 * time this adapter sees `input`.
 */
class AcpFakeAdapter implements ProviderAdapterShape {
  constructor(readonly provider: 'acp' | 'opencode' = 'acp') {}
  readonly openEngineWork = new Set<string>();
  readonly metadata: ProviderAdapterMetadata = {
    displayName: 'ACP Runtime',
    description: 'Fake ACP adapter for station#4543 regression coverage',
    capabilities: ['agent-runtime'],
    modelLaunch: {
      defaultAtStart: 'engine-selected',
      omissionAtResume: 'engine-selected',
      omissionPerTurn: 'engine-selected',
      overrideAtStart: false,
      overrideAtResume: false,
      overridePerTurn: false,
    },
  };
  readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  private readonly sessions = new Map<string, ProviderSession>();

  async startSession(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSession> {
    const now = new Date().toISOString();
    const session: ProviderSession = {
      provider: this.provider,
      threadId: input.threadId,
      status: 'ready',
      cwd: input.cwd,
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(input.threadId, session);
    // Mirrors acp-adapter.ts's real publish shape closely enough to prove
    // the point: whatever survives `prepareStart`'s strip is what a real
    // ACP session persists as its binding metadata.
    this.events.push({
      eventId: `${input.threadId}-started`,
      provider: this.provider,
      threadId: input.threadId,
      createdAt: now,
      method: 'session.started',
      sessionId: input.threadId,
      initialState: 'created',
      cwd: input.cwd,
      metadata: { ...input.metadata },
    } as unknown as CanonicalRuntimeEvent);
    this.events.push({
      eventId: `${input.threadId}-configured`,
      provider: this.provider,
      threadId: input.threadId,
      createdAt: now,
      method: 'session.configured',
      sessionId: input.threadId,
      metadata: { ...input.metadata },
    } as unknown as CanonicalRuntimeEvent);
    return session;
  }

  private turnCounter = 0;
  private readonly invocationIds = new Map<string, string | undefined>();

  completeTurn(threadId: string, turnId: string): void {
    this.events.push({
      eventId: randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      method: 'turn.completed',
      turnId,
      invocationId: this.invocationIds.get(turnId),
      finishReason: 'stop',
    });
  }

  hasOpenEngineWork(threadId: string): boolean {
    return this.openEngineWork.has(threadId);
  }

  async sendTurn(input: ProviderSendTurnInput) {
    // A distinct turnId per call: OrchestrationService's turn-boundary
    // coordinator (session-execution-coordinator.ts) rejects a REPEATED
    // turnId on the same thread as indeterminate (`markTurnAccepted`
    // returns false once a turnId is already known), so a constant id here
    // would make every turn after the first look like a duplicate.
    this.turnCounter += 1;
    const turnId = `${this.provider}-turn-${this.turnCounter}`;
    this.invocationIds.set(turnId, input.invocationId);
    return { threadId: input.threadId, turnId };
  }

  async interruptTurn() {
    return { outcome: 'no-active-turn' as const };
  }

  async respondToRequest(): Promise<void> {}

  async stopSession(threadId: string): Promise<void> {
    this.sessions.delete(threadId);
  }

  async listSessions(): Promise<ProviderSession[]> {
    return [...this.sessions.values()];
  }

  async hasSession(threadId: string): Promise<boolean> {
    return this.sessions.has(threadId);
  }

  async stopAll(): Promise<void> {
    this.sessions.clear();
  }

  streamEvents(options?: {
    signal?: AbortSignal;
  }): AsyncIterable<CanonicalRuntimeEvent> {
    return this.events.iterable(options);
  }
}

function createRegistry(
  adapters: ProviderAdapterShape[],
): IProviderAdapterRegistry {
  return {
    register() {},
    get(provider) {
      return adapters.find((adapter) => adapter.provider === provider);
    },
    list() {
      return adapters;
    },
  } as IProviderAdapterRegistry;
}

async function waitFor<T>(
  read: () => T,
  matches: (value: T) => boolean,
  timeoutMs = 2000,
): Promise<T> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const value = read();
    if (matches(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for test condition');
}

function installCurrentStationFetch(
  projectDirectory?: string,
  provider: 'acp' | 'opencode' = 'acp',
): void {
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === `${CURRENT_API}/.well-known/station/v1`) {
      return json({ environmentId: 'environment-current' });
    }
    if (url === `${CURRENT_API}/api/projects/workspace` && projectDirectory) {
      return json({
        success: true,
        data: {
          slug: 'workspace',
          workingDirectory: projectDirectory,
          defaultWorkspaceIsolation: 'shared',
        },
      });
    }
    if (url === `${CURRENT_API}/api/agents/opencode-agent`) {
      return json({
        success: true,
        data: {
          slug: 'opencode-agent',
          name: 'OpenCode Agent',
          available: true,
          execution: { agentConnectionId: 'opencode-connection' },
        },
      });
    }
    if (url === `${CURRENT_API}/api/connections/opencode-connection`) {
      return json({
        success: true,
        data: {
          id: 'opencode-connection',
          kind: 'agent',
          type: 'acp',
          enabled: true,
          status: 'ready',
          capabilities: ['agent-runtime'],
          config: { provider },
        },
      });
    }
    throw new Error(`Unexpected request in binding-regression test: ${url}`);
  });
}

const OWNER = 'human:test:delegator';

describe('station#4543: delegate create -> status/events binding survives for an ACP target', () => {
  let tmp: string;
  let eventStore: EventStore;
  let service: OrchestrationService;
  let acp: AcpFakeAdapter;
  let opencode: AcpFakeAdapter;
  let policy: ParallelWriterPolicy | undefined;
  let projectDirectory: string;

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    installCurrentStationFetch();

    tmp = mkdtempSync(join(tmpdir(), 'station-delegation-binding-'));
    projectDirectory = join(tmp, 'project');
    policy = undefined;
    eventStore = new EventStore(join(tmp, 'orchestration.sqlite'));
    acp = new AcpFakeAdapter();
    opencode = new AcpFakeAdapter('opencode');
    service = new OrchestrationService({
      adapterRegistry: createRegistry([acp, opencode]),
      eventBus: new EventBus(),
      eventStore,
      adoptionLedger: eventStore.createAdoptionLedger(),
      sessionOwnerCacheMaxEntries: 2,
      flowRunService: new FlowRunService(),
      listProjects: () => [
        { slug: 'workspace', workingDirectory: projectDirectory },
      ],
      readProjectParallelWriterPolicy: async () => policy,
      agentPolicyService: new AgentPolicyService({
        env: { ...process.env, SA_HOOK_PROFILE: '', SA_DISABLED_HOOKS: '' },
        logger: { debug: vi.fn(), warn: vi.fn() },
      }),
      workflowSidecarService: new WorkflowSidecarService({
        logger: { debug: vi.fn(), warn: vi.fn() },
      }),
      // ACP is a session-delivery-capable provider (sessionDeliveryChannels
      // is defined for it), so `resolveSessionAgentForStart`'s fail-closed
      // authored-spec gate (archive#3027) requires a resolvable Agent spec
      // for 'opencode-agent' or every session start refuses before this
      // test can reach the binding logic under test.
      resolveSessionAgent: createSessionAgentResolver({
        loadAgentSpec: async (slug) =>
          slug === 'opencode-agent'
            ? { name: 'OpenCode Agent', prompt: '' }
            : null,
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      }),
      logger: { debug: vi.fn(), warn: vi.fn() },
    } as never);
  });

  afterEach(() => {
    eventStore.close();
    rmSync(tmp, { recursive: true, force: true });
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  async function delegateInProject(mode?: 'plan', callerSessionId?: string) {
    const { delegateTask } = await import('../station-control-delegation.js');
    return delegateTask(
      {
        prompt: 'Work on this Project',
        userId: OWNER,
        clientTurnId: randomUUID(),
        ...(callerSessionId
          ? { createRequestCallerSessionId: callerSessionId }
          : {}),
        delegationAttemptClaimStore: new FileDelegationAttemptClaimStore(tmp),
        target: {
          environment: { kind: 'current' },
          agent: agentId('opencode-agent'),
          workspace: { kind: 'project', projectSlug: 'workspace' },
          ...(mode ? { model: { options: { mode } } } : {}),
        },
      },
      service,
    );
  }

  /** `send_message` as Station's route hands it on: a new conversation. */
  async function messageInProject(
    startedBy: { agentSessionId: string } | 'person',
  ) {
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );
    return executeExecutionTargetMessage(
      {
        message: 'Work on this Project',
        userId: OWNER,
        clientTurnId: randomUUID(),
        target: {
          environment: { kind: 'current' },
          agent: agentId('opencode-agent'),
          workspace: { kind: 'project', projectSlug: 'workspace' },
        },
        ...(startedBy === 'person'
          ? {}
          : {
              delegation: {
                mode: 'isolated-child' as const,
                depth: 1,
                maxDepth: 3,
                parentAgentSlug: agentId('opencode-agent'),
                parentSessionId: startedBy.agentSessionId,
                rootAgentSlug: agentId('opencode-agent'),
              },
              delegationProvenance: 'caller-derived' as const,
            }),
      },
      service,
    );
  }

  function makeProjectRepository() {
    mkdirSync(projectDirectory);
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', projectDirectory, ...args], {
        stdio: 'pipe',
        windowsHide: true,
      });
    git('init', '-q');
    git(
      '-c',
      'user.name=Station Test',
      '-c',
      'user.email=test@example.test',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '-qm',
      'Fixture',
      '--allow-empty',
    );
    return git('rev-parse', 'HEAD').toString().trim();
  }

  const decisions = (threadId: string) =>
    eventStore
      .listEvents(threadId)
      .map(({ payload }) => payload)
      .filter(
        (event) =>
          event.method === 'runtime.warning' &&
          event.code === 'parallel_writer_workspace',
      );

  test('a second delegated writer receives a pinned worktree and both Sessions record why', async () => {
    const baseCommit = makeProjectRepository();
    installCurrentStationFetch(projectDirectory);
    const parent = await delegateInProject();
    const first = await delegateInProject(undefined, parent.taskId);
    const second = await delegateInProject(undefined, parent.taskId);

    expect(eventStore.readSessionByThread(first.taskId)?.cwd).toBe(
      projectDirectory,
    );
    const secondCwd = eventStore.readSessionByThread(second.taskId)?.cwd;
    expect(secondCwd).toBeTruthy();
    expect(secondCwd).not.toBe(projectDirectory);
    expect(
      execFileSync('git', ['-C', secondCwd!, 'rev-parse', 'HEAD'], {
        windowsHide: true,
      })
        .toString()
        .trim(),
    ).toBe(baseCommit);
    const reason =
      'Own worktree: another agent is writing in this folder. Its uncommitted changes there are not in this worktree.';
    expect(second.parallelWriterDecision).toEqual({
      policy: 'isolate',
      reason,
    });
    expect(
      eventStore.listEvents(second.taskId).map(({ payload }) => payload),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: 'session.started',
          metadata: expect.objectContaining({
            parallelWriterDecision: { policy: 'isolate', reason },
            worktree: expect.objectContaining({ path: secondCwd, baseCommit }),
          }),
        }),
      ]),
    );
    expect(decisions(first.taskId)).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('started in its own worktree'),
      }),
    ]);
    expect(decisions(second.taskId)).toEqual([
      expect.objectContaining({ message: reason }),
    ]);
    const transcript = projectRuntimeEventsToMessages(
      eventStore.listEvents(second.taskId).map(({ payload }) => payload),
    );
    expect(transcript.flatMap(({ parts }) => parts ?? [])).toContainEqual(
      expect.objectContaining({ text: reason }),
    );
  });

  test('a second delegated writer gets its worktree while the first leaves the folder dirty (#5960)', async () => {
    const baseCommit = makeProjectRepository();
    installCurrentStationFetch(projectDirectory);
    const parent = await delegateInProject();
    const first = await delegateInProject(undefined, parent.taskId);
    // The first writer's work in progress, uncommitted in the shared folder.
    writeFileSync(join(projectDirectory, 'in-progress.txt'), 'first writer\n');

    const second = await delegateInProject(undefined, parent.taskId);

    expect(eventStore.readSessionByThread(first.taskId)?.cwd).toBe(
      projectDirectory,
    );
    const secondCwd = eventStore.readSessionByThread(second.taskId)?.cwd;
    expect(secondCwd).toBeTruthy();
    expect(secondCwd).not.toBe(projectDirectory);
    expect(
      execFileSync('git', ['-C', secondCwd!, 'rev-parse', 'HEAD'], {
        windowsHide: true,
      })
        .toString()
        .trim(),
    ).toBe(baseCommit);
    expect(existsSync(join(secondCwd!, 'in-progress.txt'))).toBe(false);
    expect(
      readFileSync(join(projectDirectory, 'in-progress.txt'), 'utf8'),
    ).toBe('first writer\n');
    expect(decisions(second.taskId)).toEqual([
      expect.objectContaining({
        message: expect.stringContaining(
          'Its uncommitted changes there are not in this worktree.',
        ),
      }),
    ]);
  });

  test('a new conversation another agent starts beside an active writer gets its own worktree (#5960)', async () => {
    const baseCommit = makeProjectRepository();
    installCurrentStationFetch(projectDirectory);
    const caller = await delegateInProject();
    const writer = await delegateInProject(undefined, caller.taskId);
    writeFileSync(join(projectDirectory, 'in-progress.txt'), 'writer\n');

    const started = await messageInProject({ agentSessionId: caller.taskId });

    const cwd = eventStore.readSessionByThread(started.sessionId)?.cwd;
    expect(cwd).toBeTruthy();
    expect(cwd).not.toBe(projectDirectory);
    expect(
      execFileSync('git', ['-C', cwd!, 'rev-parse', 'HEAD'], {
        windowsHide: true,
      })
        .toString()
        .trim(),
    ).toBe(baseCommit);
    expect(existsSync(join(cwd!, 'in-progress.txt'))).toBe(false);
    expect(decisions(started.sessionId)).toEqual([
      expect.objectContaining({
        message:
          'Own worktree: another agent is writing in this folder. Its uncommitted changes there are not in this worktree.',
      }),
    ]);
    expect(decisions(writer.taskId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message:
            'This folder was busy, so the new Session started in its own worktree.',
        }),
      ]),
    );
  });

  test('a person-started conversation keeps the folder they chose beside an active writer (#5960)', async () => {
    makeProjectRepository();
    installCurrentStationFetch(projectDirectory);
    const writer = await delegateInProject();

    const started = await messageInProject('person');

    expect(eventStore.readSessionByThread(started.sessionId)?.cwd).toBe(
      projectDirectory,
    );
    expect(decisions(started.sessionId)).toEqual([]);
    expect(decisions(writer.taskId)).toEqual([]);
  });

  test("an agent's own writing does not make its new conversation isolate (#5960)", async () => {
    makeProjectRepository();
    installCurrentStationFetch(projectDirectory);
    const caller = await delegateInProject();

    const started = await messageInProject({ agentSessionId: caller.taskId });

    expect(eventStore.readSessionByThread(started.sessionId)?.cwd).toBe(
      projectDirectory,
    );
    expect(decisions(started.sessionId)).toEqual([]);
  });

  test('an agent-started conversation beside an active writer is refused under the refuse policy (#5960)', async () => {
    makeProjectRepository();
    installCurrentStationFetch(projectDirectory);
    policy = 'refuse';
    const caller = await delegateInProject();
    await delegateInProject(undefined, caller.taskId);

    await expect(
      messageInProject({ agentSessionId: caller.taskId }),
    ).rejects.toMatchObject({ code: 'parallel_writer_refused' });
  });

  test.each(['share-with-warning', 'refuse', 'isolate'] as const)(
    'a busy non-Git folder applies the %s policy',
    async (selectedPolicy) => {
      policy = selectedPolicy;
      mkdirSync(projectDirectory);
      installCurrentStationFetch(projectDirectory);
      const first = await delegateInProject();
      expect(eventStore.readSessionByThread(first.taskId)?.cwd).toBe(
        projectDirectory,
      );
      if (selectedPolicy === 'share-with-warning') {
        const second = await delegateInProject();
        expect(eventStore.readSessionByThread(second.taskId)?.cwd).toBe(
          projectDirectory,
        );
        expect(decisions(second.taskId)).toEqual([
          expect.objectContaining({
            message:
              'Shared folder warning: another agent is writing in this folder',
          }),
        ]);
      } else {
        await expect(delegateInProject()).rejects.toMatchObject({
          code:
            selectedPolicy === 'refuse'
              ? 'parallel_writer_refused'
              : 'worktree_unavailable',
          message: expect.stringContaining(
            selectedPolicy === 'refuse'
              ? 'policy refuses another writer'
              : 'worktree is unavailable',
          ),
        });
        expect(
          (await acp.listSessions()).map(({ threadId }) => threadId),
        ).toEqual([first.taskId]);
      }
      expect(decisions(first.taskId)).toEqual([
        expect.objectContaining({
          details: expect.objectContaining({ policy: selectedPolicy }),
        }),
      ]);
    },
  );

  test('concurrent delegated starts in one folder cannot both see it as idle', async () => {
    mkdirSync(projectDirectory);
    installCurrentStationFetch(projectDirectory);
    policy = 'refuse';

    const outcomes = await Promise.allSettled([
      delegateInProject(),
      delegateInProject(),
    ]);
    expect(outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 'fulfilled' }),
        expect.objectContaining({
          status: 'rejected',
          reason: expect.objectContaining({ code: 'parallel_writer_refused' }),
        }),
      ]),
    );
    expect(await acp.listSessions()).toHaveLength(1);
  });

  test('open engine work keeps a folder busy after its turn ends', async () => {
    mkdirSync(projectDirectory);
    installCurrentStationFetch(projectDirectory);
    policy = 'refuse';
    const first = await delegateInProject();
    expect(first.turnId).toBeTruthy();
    acp.openEngineWork.add(first.taskId);
    expect(service.hasActiveTurn(first.taskId)).toBe(true);
    acp.completeTurn(first.taskId, first.turnId!);
    await waitFor(
      () => service.hasActiveTurn(first.taskId),
      (active) => !active,
    );
    await expect(delegateInProject()).rejects.toMatchObject({
      code: 'parallel_writer_refused',
    });
    acp.openEngineWork.delete(first.taskId);
    const next = await delegateInProject();
    expect(eventStore.readSessionByThread(next.taskId)?.cwd).toBe(
      projectDirectory,
    );
  });

  /** An agent asked in a Task's room, as Station's route hands it on. */
  async function askInTask(
    taskId: string,
    recheck: () => Promise<void> = async () => {},
    sessionId = `task:${randomUUID()}`,
    more: { shareBusyFolder?: true } = {},
  ) {
    const { delegateTask } = await import('../station-control-delegation.js');
    return delegateTask(
      {
        prompt: 'Check the crane times',
        userId: OWNER,
        clientTurnId: randomUUID(),
        sessionId,
        delegationAttemptClaimStore: new FileDelegationAttemptClaimStore(tmp),
        target: {
          environment: { kind: 'current' },
          agent: agentId('opencode-agent'),
          workspace: { kind: 'project', projectSlug: 'workspace' },
        },
        taskRoomInvocationAdmission: {
          roomBinding: { projectId: 'project-workspace', taskId },
          recheck,
        },
        ...more,
      },
      service,
    );
  }

  test('an agent asked in a second Task is told which Session keeps the folder', async () => {
    makeProjectRepository();
    installCurrentStationFetch(projectDirectory);
    const first = await askInTask('task-one');
    expect(service.hasActiveTurn(first.taskId)).toBe(true);
    const second = `task:${randomUUID()}`;
    await expect(
      askInTask('task-two', undefined, second),
    ).rejects.toMatchObject({
      code: 'parallel_writer_refused',
      activeWriters: [first.taskId],
      canShare: true,
      message: expect.stringContaining('Nothing was sent'),
    });
    expect(service.mayHaveReachedEngine(second)).toBe(false);
    expect(service.mayHaveReachedEngine(first.taskId)).toBe(true);

    acp.completeTurn(first.taskId, first.turnId!);
    await waitFor(
      () => service.hasActiveTurn(first.taskId),
      (active) => !active,
    );
    expect((await askInTask('task-two')).turnId).toBeTruthy();
  });

  test('a person who was told starts beside the other agent, in the same folder', async () => {
    makeProjectRepository();
    installCurrentStationFetch(projectDirectory);
    const first = await askInTask('task-one');
    const beside = await askInTask('task-two', undefined, undefined, {
      shareBusyFolder: true,
    });
    expect(beside.turnId).toBeTruthy();
    expect(service.hasActiveTurn(first.taskId)).toBe(true);
    const folder = (id: string) =>
      eventStore.readSessionByThread(id)?.cwd ?? 'none';
    expect(folder(beside.taskId)).toBe(folder(first.taskId));
    // Both runs carry the warning.
    for (const id of [first.taskId, beside.taskId])
      expect(
        eventStore
          .listEventsByMethods(id, ['runtime.warning'])
          .map(({ payload }) => payload),
      ).toContainEqual(
        expect.objectContaining({
          message: expect.stringContaining('Shared folder warning'),
        }),
      );
  });

  test('a start refused by a database lock holds up no later start', async () => {
    makeProjectRepository();
    installCurrentStationFetch(projectDirectory);
    // A real writer on a second connection, taken once the turn is reserved:
    // the next write on this thread is the one that records the message.
    const writer = new DatabaseSync(join(tmp, 'orchestration.sqlite'));
    let locked = false;
    try {
      const refusedSession = `task:${randomUUID()}`;
      const sendTurn = vi.spyOn(acp, 'sendTurn');
      const holdLock = async () => {
        if (locked) return;
        const reserved = writer
          .prepare(
            "SELECT 1 FROM orchestration_turn_boundaries WHERE state='reserved'",
          )
          .get();
        if (!reserved) return;
        writer.exec('BEGIN IMMEDIATE');
        locked = true;
      };
      const refused = await askInTask(
        'task-one',
        holdLock,
        refusedSession,
      ).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(Error);
      expect(refused).not.toMatchObject({ outcome: 'indeterminate' });
      expect(locked).toBe(true);
      expect(sendTurn).not.toHaveBeenCalled();
      writer.exec('ROLLBACK');
      expect(service.mayHaveReachedEngine(refusedSession)).toBe(false);
      const second = await askInTask('task-two');
      expect(second.turnId).toBeTruthy();
    } finally {
      writer.close();
    }
  }, 60_000);

  test('a plan-mode child can start in the folder of an active writer', async () => {
    mkdirSync(projectDirectory);
    installCurrentStationFetch(projectDirectory, 'opencode');
    const first = await delegateInProject();
    const reader = await delegateInProject('plan');
    expect(eventStore.readSessionByThread(reader.taskId)?.cwd).toBe(
      projectDirectory,
    );
    expect(reader.parallelWriterDecision).toBeUndefined();
    expect(decisions(first.taskId)).toEqual([]);
  });

  test('an ACP-target task created via delegateTask resolves through status, events, and continue — both id forms', async () => {
    const {
      delegateTask,
      observeDelegatedTask,
      observeDelegatedTaskEvents,
      continueDelegatedTask,
    } = await import('../station-control-delegation.js');

    const handle = await delegateTask(
      {
        prompt: 'Write the requested file',
        // The delegating principal owns the task session; every later read
        // below is that principal's.
        userId: OWNER,
        delegationAttemptClaimStore: new FileDelegationAttemptClaimStore(tmp),
        target: {
          environment: { kind: 'current' },
          agent: agentId('opencode-agent'),
        },
      },
      service,
    );

    expect(handle.target).toMatchObject({
      kind: 'agent',
      id: 'opencode-agent',
    });
    const taskId = handle.taskId;
    expect(taskId.startsWith('task:')).toBe(true);

    // The adapter published its session.started/session.configured events
    // synchronously inside the awaited startSession call, but
    // OrchestrationService persists them off a separate subscription loop —
    // wait for that persistence to land before asserting on it, exactly as
    // this codebase's other real-OrchestrationService tests do.
    await waitFor(
      () => eventStore.listEvents(taskId).map((event) => event.payload.method),
      (methods) => methods.includes('session.configured'),
    );

    // This is the exact regression: before the fix, `environmentId` never
    // reached the persisted event, so `sessionBinding()` never recognized
    // this event as a delegation binding and both calls below threw "The
    // requested task does not match a delegated-task binding in the
    // selected environment" for a task the create call just produced.
    await expect(
      observeDelegatedTask({ taskId, userId: OWNER }, service),
    ).resolves.toMatchObject({
      taskId,
      target: { kind: 'agent', id: 'opencode-agent' },
    });
    await expect(
      observeDelegatedTaskEvents({ taskId, userId: OWNER }, service),
    ).resolves.toMatchObject({ taskId });

    // archive#4543 MED-1 (issue-author ruling): both id forms RESOLVE — the
    // bare uuid is not a separate identity, just the same task missing its
    // prefix, and `loadDelegatedTask` retries under the prefixed form on a
    // primary miss. The CLI keeps printing the canonical `task:<uuid>` form
    // regardless of which form looked it up (`snapshotFor` derives `taskId`
    // from the bound metadata, never the caller's input string).
    const bareUuid = taskId.slice('task:'.length);
    await expect(
      observeDelegatedTask({ taskId: bareUuid, userId: OWNER }, service),
    ).resolves.toMatchObject({
      taskId,
      target: { kind: 'agent', id: 'opencode-agent' },
    });
    await expect(
      observeDelegatedTaskEvents({ taskId: bareUuid, userId: OWNER }, service),
    ).resolves.toMatchObject({ taskId });

    // archive#4543 LOW-5: `continueDelegatedTask` loads the same binding
    // through `loadDelegatedTask` before it can dispatch a follow-up turn —
    // the same strip broke it for a freshly created task pre-fix, and this
    // fix transitively repairs it. Pin that half of the verb surface too.
    await expect(
      continueDelegatedTask(
        { taskId, message: 'Now also write a second file', userId: OWNER },
        service,
      ),
    ).resolves.toMatchObject({ taskId });
  });

  test('station#661: a task with more runtime events than the projection fold still resolves events, with the true thread event count', async () => {
    const { delegateTask, observeDelegatedTaskEvents } = await import(
      '../station-control-delegation.js'
    );

    const handle = await delegateTask(
      {
        prompt: 'Write the requested file',
        // The delegating principal owns the task session; every later read
        // below is that principal's.
        userId: OWNER,
        delegationAttemptClaimStore: new FileDelegationAttemptClaimStore(tmp),
        target: {
          environment: { kind: 'current' },
          agent: agentId('opencode-agent'),
        },
      },
      service,
    );
    const taskId = handle.taskId;

    await waitFor(
      () => eventStore.hasEventId(`${taskId}-configured`),
      (persisted) => persisted,
    );
    const initialEventCount = eventStore.listEvents(taskId).length;

    // `listSessionProjectionEvents`'s fold only ever retains a handful of
    // NAMED slots (session.started, session.configured, the thread's overall
    // latest event, ...) — never every persisted row. Publish a run's worth
    // of ordinary content/tool events, none of which occupy a dedicated
    // fold slot except (at most) the very last one as "latest", so the fold
    // stays small while the thread's real event count keeps growing. This
    // is the exact shape of a real ACP run with text deltas and tool calls
    // that station#661 reported as "invalid task event state".
    const now = new Date().toISOString();
    const turnCount = 5;
    for (let turn = 0; turn < turnCount; turn += 1) {
      const itemId = `item-${turn}`;
      const toolCallId = `tool-call-${turn}`;
      acp.events.push({
        eventId: `${taskId}-text-${turn}`,
        provider: 'acp',
        threadId: taskId,
        createdAt: now,
        method: 'content.text-delta',
        itemId,
        delta: `chunk ${turn}`,
      } as unknown as CanonicalRuntimeEvent);
      acp.events.push({
        eventId: `${taskId}-tool-started-${turn}`,
        provider: 'acp',
        threadId: taskId,
        createdAt: now,
        method: 'tool.started',
        itemId,
        toolCallId,
        toolName: 'write_file',
      } as unknown as CanonicalRuntimeEvent);
      acp.events.push({
        eventId: `${taskId}-tool-progress-${turn}`,
        provider: 'acp',
        threadId: taskId,
        createdAt: now,
        method: 'tool.progress',
        itemId,
        toolCallId,
        message: 'writing',
      } as unknown as CanonicalRuntimeEvent);
      acp.events.push({
        eventId: `${taskId}-tool-completed-${turn}`,
        provider: 'acp',
        threadId: taskId,
        createdAt: now,
        method: 'tool.completed',
        itemId,
        toolCallId,
        toolName: 'write_file',
        status: 'success',
      } as unknown as CanonicalRuntimeEvent);
    }
    const expectedTotalEvents = initialEventCount + turnCount * 4;

    await waitFor(
      () => eventStore.hasEventId(`${taskId}-tool-completed-${turnCount - 1}`),
      (persisted) => persisted,
    );
    const trueEventCount = eventStore.countEventsByThread(taskId);
    expect(trueEventCount).toBe(expectedTotalEvents);
    // The fold staying smaller than the thread total is what makes this test
    // discriminating: if the projection fold ever grows to retain these
    // runtime methods, eventCount-from-fold would equal the true count and a
    // revert of the fix would pass unnoticed.
    expect(eventStore.listSessionProjectionEvents(taskId).length).toBeLessThan(
      expectedTotalEvents,
    );

    // Pre-fix, `readSessionEventPage` labeled the fold's own (much smaller)
    // length as `eventCount`, so the consumer guard's
    // `rawNextSequence > eventCount` tripped and threw "The selected Station
    // returned invalid task event state" for a perfectly healthy task. Both
    // the resolution and the reported count must reflect the thread's real
    // event total, not the projection fold's size.
    const page = await observeDelegatedTaskEvents(
      { taskId, userId: OWNER },
      service,
    );
    expect(page.taskId).toBe(taskId);
    expect(page.eventCount).toBe(expectedTotalEvents);
  });
});
