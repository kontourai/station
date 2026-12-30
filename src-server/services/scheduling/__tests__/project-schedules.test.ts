/**
 * #5070: scheduled jobs that belong to a Project, and #5069's hold on them.
 *
 * Real `BuiltinScheduler` and SQLite `SchedulerLedger`. The Project hold is
 * a mutable set, and the Project runner a recording fake: what is under
 * test is which runs the scheduler starts and what it hands the runner.
 * `ScheduledProjectRuns` (how a run becomes a Task) is tested below with
 * its own fakes.
 *
 * #5126: who a run acts as is tested through the real scheduler, the
 * production composition (`composeScheduledProjectRuns`) and the real
 * Project membership rule over a real `ProjectMembershipService`; only the
 * dispatcher, conversation run and summary store are recording fakes.
 */

import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import { isStationEngine } from '@kontourai/station-contracts/connection';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import {
  AUTOMATION_RUN_POLICY,
  type SchedulerAutomationCreator,
} from '@kontourai/station-contracts/scheduler';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import {
  composeProjectLifecycle,
  composeScheduledProjectRuns,
} from '../../../runtime/routes/project-lifecycle-composition.js';
import { createLogger, type Logger } from '../../../utils/logger.js';
import type { AgentMetadata } from '../../agents/agent-service.js';
import { modelOptionsRefusal } from '../../execution-target/execution-target-resolver.js';
import { FeaturePreviewRegistry } from '../../feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { ProjectManifestStore } from '../../projects/project-manifest-store.js';
import {
  type ProjectMembershipAuthority,
  ProjectMembershipService,
} from '../../projects/project-membership-service.js';
import { ProjectMembershipStore } from '../../projects/project-membership-store.js';
import {
  createProjectPrincipalPermission,
  projectJobCreatorMayRun,
} from '../../projects/project-principal-permission.js';
import { ProjectService } from '../../projects/project-service.js';
import type { DispatchIntent } from '../../projects/task-dispatcher.js';
import { TaskGraphService } from '../../projects/task-graph-service.js';
import {
  BuiltinScheduler,
  type ScheduledProjectRunner,
} from '../builtin-scheduler.js';
import type {
  ScheduledConversationRunInput,
  ScheduledConversationRunOutcome,
} from '../scheduled-conversation-runs.js';
import { ScheduledProjectRuns } from '../scheduled-project-runs.js';
import {
  createSchedulerLedger,
  PROJECT_JOB_OWNER_NEEDED_REASON,
} from '../scheduler-ledger.js';

const makeTempDir = trackTempDirs();
const schedulers: BuiltinScheduler[] = [];
const databases: DatabaseSync[] = [];
afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) await scheduler.stop();
  for (const db of databases.splice(0)) db.close();
});

const PROJECT = 'id-atlas';

function harness(
  root = makeTempDir('station-project-schedules-'),
  projectExists: (id: string) => boolean = (id) => id === PROJECT,
) {
  const held = new Set<string>();
  const preview = { on: true };
  const invocations: Parameters<ScheduledProjectRunner['invoke']>[0][] = [];
  const turnAdapter = { invoke: vi.fn() };
  const ledger = createSchedulerLedger({ directory: root });
  const scheduler = new BuiltinScheduler({
    ledger,
    turnAdapter,
    projectRuns: {
      invoke: async (input) => {
        invocations.push(input);
        return { kind: 'completed', output: '{"taskId":"task-1"}' };
      },
    },
    projectHold: {
      snapshot: () => ({
        ids: new Set(projectExists(PROJECT) ? [PROJECT] : []),
        heldIds: held,
        heldSlugs: new Set(),
      }),
      projectExists,
      projectRunsEnabled: () => preview.on,
    },
  });
  schedulers.push(scheduler);
  return { scheduler, ledger, held, preview, invocations, turnAdapter };
}

describe('a Project job', () => {
  test('a leftover job after Project deletion stays unclaimed across restart and can be removed', async () => {
    const root = makeTempDir('station-deleted-project-');
    const first = harness(root);
    await first.scheduler.addJob({
      name: 'digest',
      schedule: {
        kind: 'at',
        timeMs: Date.now() - 1_000,
        deleteAfterRun: false,
      },
      prompt: 'Summarize',
      projectId: PROJECT,
    });
    const [job] = await first.scheduler.listJobs();
    const jobId = job.unattendedPrincipal?.jobId;
    expect(jobId).toBeTruthy();
    await first.scheduler.stop();

    const { scheduler, ledger, invocations } = harness(root, () => false);
    scheduler.start();
    await expect(scheduler.runJob('digest', jobId)).rejects.toThrow(
      'belongs to a paused or archived Project',
    );
    expect(ledger.logs('digest')).toEqual({ kind: 'available', value: [] });
    expect(invocations).toEqual([]);
    expect(await scheduler.listJobs()).toMatchObject([
      {
        name: 'digest',
        unattendedPrincipal: { jobId },
        projectHold: 'unavailable',
        nextRun: undefined,
      },
    ]);
    await scheduler.removeJob('digest', jobId);
    expect(await scheduler.listJobs()).toEqual([]);
  });

  test('is created with its Project and runs as a Project run, not a bare turn', async () => {
    const { scheduler, invocations, turnAdapter } = harness();
    await scheduler.addJob({
      name: 'monday-digest',
      schedule: { kind: 'cron', expr: '0 9 * * 1' },
      prompt: 'Summarize last week',
      agent: 'writer',
      projectId: PROJECT,
    });
    expect((await scheduler.listJobs())[0]).toMatchObject({
      name: 'monday-digest',
      projectId: PROJECT,
    });

    const receipt = await scheduler.runJob('monday-digest');

    expect(receipt.outcome).toBe('completed');
    expect(invocations).toEqual([
      expect.objectContaining({
        projectId: PROJECT,
        jobName: 'monday-digest',
        agentSlug: 'writer',
        prompt: 'Summarize last week',
      }),
    ]);
    expect(turnAdapter.invoke).not.toHaveBeenCalled();
  });

  test('does not fire while its Project is paused, and fires once released', async () => {
    const { scheduler, ledger, held, invocations } = harness();
    held.add(PROJECT);
    await scheduler.addJob({
      name: 'due-now',
      schedule: {
        kind: 'at',
        timeMs: Date.now() - 1_000,
        deleteAfterRun: false,
      },
      prompt: 'x',
      projectId: PROJECT,
    });

    // The scheduler's own claim: the held job is left unclaimed and unrun.
    const [waiting] = await scheduler.listJobs();
    expect(waiting).toMatchObject({
      enabled: true,
      projectHold: 'paused-or-archived',
    });
    expect(waiting?.nextRun).toBeUndefined();
    scheduler.start();
    const claimedWhileHeld = ledger.claimDue(Date.now(), (job) =>
      Boolean(job.projectId && held.has(job.projectId)),
    );
    expect(claimedWhileHeld).toEqual({ kind: 'available', value: [] });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(invocations).toHaveLength(0);
    expect(ledger.logs('due-now')).toEqual({ kind: 'available', value: [] });
    await expect(scheduler.runJob('due-now')).rejects.toThrow(
      'belongs to a paused or archived Project',
    );
    expect(invocations).toHaveLength(0);

    held.delete(PROJECT);
    expect((await scheduler.listJobs())[0]?.projectHold).toBeUndefined();
    await scheduler.runJob('due-now');
    expect(invocations).toHaveLength(1);
  });

  test('one catalog read covers all Project jobs and a failed read holds only Project work', async () => {
    const home = makeTempDir('station-scheduler-project-catalog-');
    const storage = new FileStorageAdapter(home);
    const projects = new ProjectService(
      storage,
      new ProjectManifestStore(home, storage),
    );
    const atlas = await projects.createProject({
      name: 'Atlas',
      slug: 'atlas',
    });
    const featurePreviews = new FeaturePreviewRegistry(
      home,
      createLogger({ name: 'project-schedules', level: 'error' }),
    );
    // The default-off `projectSchedules` setting, read at each claim.
    const settings = { projectSchedules: false };
    const { projectHold } = composeProjectLifecycle({
      projectService: projects,
      featurePreviews,
      configLoader: { readAppConfigSync: () => ({ ...settings }) },
      orchestrationService: {
        registerTurnAdmission: () => () => {},
        listActiveTurnThreadIds: () => [],
        resolveSessionProjectSlug: () => undefined,
        interruptTurn: async () => {},
      },
    });
    const scheduler = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory: join(home, 'scheduler') }),
      turnAdapter: { invoke: vi.fn() },
      projectRuns: { invoke: vi.fn() },
      projectHold,
    });
    schedulers.push(scheduler);
    const job = { cron: '0 9 * * 1', prompt: 'Brief' };
    await scheduler.addJob({ ...job, name: 'other' });
    const catalog = vi.spyOn(projects, 'listProjects');
    await scheduler.listJobs();
    expect(catalog).not.toHaveBeenCalled();
    for (const name of ['one', 'two'])
      await scheduler.addJob({ ...job, name, projectId: atlas.id });
    catalog.mockClear();
    const held = await scheduler.listJobs();
    expect(catalog).toHaveBeenCalledTimes(1);
    expect(held.filter((j) => j.projectHold === 'preview-off')).toHaveLength(2);
    catalog.mockImplementationOnce(() => {
      throw new Error('catalog offline');
    });
    const degraded = await scheduler.listJobs();
    expect(catalog).toHaveBeenCalledTimes(2);
    expect(
      degraded.filter((j) => j.projectHold === 'unavailable' && !j.nextRun),
    ).toHaveLength(2);
    expect(degraded.find((j) => j.name === 'other')?.nextRun).toBeTruthy();
    settings.projectSchedules = true;
    const recovered = await scheduler.listJobs();
    expect(recovered).toHaveLength(3);
    expect(recovered.every((job) => job.nextRun && !job.projectHold)).toBe(
      true,
    );
  });

  test('with the Project schedules setting off, no Project job is claimed or run', async () => {
    const { scheduler, ledger, preview, invocations } = harness();
    await scheduler.addJob({
      name: 'due-now',
      schedule: {
        kind: 'at',
        timeMs: Date.now() - 1_000,
        deleteAfterRun: false,
      },
      prompt: 'x',
      projectId: PROJECT,
    });
    preview.on = false;
    expect((await scheduler.listJobs())[0]?.projectHold).toBe('preview-off');
    scheduler.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ledger.logs('due-now')).toEqual({ kind: 'available', value: [] });
    await expect(scheduler.runJob('due-now')).rejects.toThrow(
      'Turn on Project schedules in Settings → Agent runs',
    );
    expect(invocations).toHaveLength(0);
    preview.on = true;
    await scheduler.runJob('due-now');
    expect(invocations).toHaveLength(1);
  });

  test('a Project occurrence more than the cutoff late is recorded missed, not run', () => {
    const { ledger } = harness();
    ledger.create({
      name: 'weekly',
      schedule: { kind: 'cron', expr: '0 9 * * *' },
      prompt: 'x',
      projectId: PROJECT,
      enabled: true,
      createdAt: '2026-10-20T00:00:00.000Z',
    });
    const now =
      Date.parse('2026-10-27T09:00:00.000Z') +
      AUTOMATION_RUN_POLICY.latenessCutoffMs +
      60_000;
    expect(ledger.claimDue(now)).toEqual({ kind: 'available', value: [] });
    const logs = ledger.logs('weekly');
    if (logs.kind !== 'available') throw new Error('expected logs');
    expect(logs.value).toEqual([expect.objectContaining({ skipped: 'late' })]);
  });

  test.each([
    [
      'an unknown Project',
      { projectId: 'id-missing' },
      'does not exist on this Station',
    ],
    [
      'a chat target as well',
      {
        projectId: PROJECT,
        target: { kind: 'conversation', conversationId: 'c' },
        createdBy: { userId: 'u' },
      },
      'runs as a Task in its Project',
    ],
  ] as const)('refuses %s', async (_label, extra, message) => {
    const { scheduler } = harness();
    await expect(
      scheduler.addJob({
        name: 'bad',
        schedule: { kind: 'every', everyMs: 3_600_000 },
        prompt: 'x',
        ...extra,
      }),
    ).rejects.toThrow(message);
  });

  test('cannot move to another Project', async () => {
    const { scheduler } = harness();
    await scheduler.addJob({
      name: 'digest',
      schedule: { kind: 'every', everyMs: 3_600_000 },
      prompt: 'x',
      projectId: PROJECT,
    });
    await expect(
      scheduler.editJob('digest', { projectId: 'id-birch' }),
    ).rejects.toThrow('cannot move');
  });

  test('is refused where Project runs are unavailable (hosted)', async () => {
    const scheduler = new BuiltinScheduler({
      ledger: createSchedulerLedger({
        directory: makeTempDir('station-project-schedules-off-'),
      }),
      turnAdapter: { invoke: vi.fn() },
    });
    schedulers.push(scheduler);
    await expect(
      scheduler.addJob({
        name: 'digest',
        schedule: { kind: 'every', everyMs: 3_600_000 },
        prompt: 'x',
        projectId: PROJECT,
      }),
    ).rejects.toThrow('unavailable on this Station');
  });
});

describe('ScheduledProjectRuns', () => {
  function runner(
    options: {
      dispatch?: 'dispatched' | 'failed';
      outcome?: ScheduledConversationRunOutcome;
    } = {},
  ) {
    const tasks: { input: unknown; key: string }[] = [];
    const turns: ScheduledConversationRunInput[] = [];
    const summaries: unknown[] = [];
    const dispatches: unknown[] = [];
    const runs = new ScheduledProjectRuns({
      createTask: async (input, key) => {
        tasks.push({ input, key });
        return {
          id: 'task-1',
          createdAt: '2026-11-16T09:00:00.000Z',
          projectId: input.projectId,
        };
      },
      dispatchTask: async (input) => {
        dispatches.push(input);
        return options.dispatch === 'failed'
          ? { kind: 'failed', reason: 'no engine' }
          : ({
              kind: 'dispatched',
              result: { session: { threadId: 'session-1' } },
            } as never);
      },
      conversationForSession: (sessionId) =>
        sessionId === 'session-1' ? 'chat-of-task-1' : undefined,
      conversationRuns: {
        run: async (input) => {
          turns.push(input);
          return (
            options.outcome ?? {
              kind: 'completed',
              output: '{}',
              conversationId: 'chat-of-task-1',
            }
          );
        },
      },
      creatorMayRunInProject: () => true,
      recordSummary: (input) => summaries.push(input),
      now: () => new Date('2026-11-16T09:05:00.000Z'),
    });
    return { runs, tasks, turns, summaries, dispatches };
  }

  const invoke = (
    runs: ScheduledProjectRuns,
    createdBy: SchedulerAutomationCreator = {
      userId: 'person-a',
      ownerAttribution: 'verified-bound',
    },
  ) =>
    runs.invoke({
      projectId: PROJECT,
      jobName: 'monday-digest',
      jobLabel: 'monday-digest',
      createdBy,
      agentSlug: 'writer',
      prompt: 'Summarize last week',
      receipt: {} as never,
      approval: 'unattended-deny',
      principal: { kind: 'scheduled-job', jobId: 'job-1', runId: 'run-1' },
      signal: new AbortController().signal,
    });

  test('creates a Task in the Project, starts it, and sends the prompt as its first turn', async () => {
    const { runs, tasks, turns, summaries, dispatches } = runner();

    const outcome = await invoke(runs);

    expect(tasks).toEqual([
      {
        input: {
          projectId: PROJECT,
          title: 'Scheduled: monday-digest',
          description: 'Summarize last week',
          agentId: 'writer',
        },
        key: 'run-1',
      },
    ]);
    expect(dispatches).toEqual([
      expect.objectContaining({
        taskId: 'task-1',
        agentId: 'writer',
        owner: { userId: 'person-a', ownerAttribution: 'verified-bound' },
      }),
    ]);
    // The turn lands in the dispatched Task's own chat, which is where the
    // dispatch stamped the Task brief for the first turn.
    expect(turns).toEqual([
      expect.objectContaining({
        runId: 'run-1',
        prompt: 'Summarize last week',
        target: { kind: 'conversation', conversationId: 'chat-of-task-1' },
        createdBy: {
          userId: 'person-a',
          ownerAttribution: 'verified-bound',
        },
      }),
    ]);
    expect(summaries).toEqual([
      expect.objectContaining({
        projectId: PROJECT,
        taskId: 'task-1',
        sessionId: 'session-1',
        text: 'Scheduled run of "monday-digest" finished at 2026-11-16T09:05:00.000Z. To read the answer, open the run’s chat under the Project in the sidebar.',
      }),
    ]);
    expect(outcome).toMatchObject({ kind: 'completed' });
    expect(JSON.parse((outcome as { output: string }).output)).toMatchObject({
      projectId: PROJECT,
      taskId: 'task-1',
      sessionId: 'session-1',
    });
  });

  test('a Task that does not start sends no turn and is retryable', async () => {
    const { runs, turns } = runner({ dispatch: 'failed' });
    await expect(invoke(runs)).resolves.toEqual({
      kind: 'definitely-not-invoked',
      error: "The run's Task did not start: no engine",
    });
    expect(turns).toHaveLength(0);
  });

  test("a refused first turn fails the run: the Task's Session already started", async () => {
    const { runs, summaries } = runner({
      outcome: {
        kind: 'definitely-not-invoked',
        error: 'This Project is paused. Resume it to continue.',
      },
    });
    await expect(invoke(runs)).resolves.toEqual({
      kind: 'failed',
      error: 'This Project is paused. Resume it to continue.',
    });
    expect(summaries).toEqual([
      expect.objectContaining({
        text: expect.stringContaining('did not start'),
      }),
    ]);
  });
});

describe("a Project job's run acts as its creator (#5126)", () => {
  const owner = humanPrincipal('deployment', 'owner', 'Owner');
  const member = humanPrincipal('deployment', 'member', 'Member');

  /**
   * A real Project with membership on: its owner, and `member` accepted as
   * a viewer (`view` only). The operator, an unrestricted principal on this
   * Station, holds `execute` there; the viewer does not.
   */
  async function membershipWorld() {
    const home = makeTempDir('station-project-schedule-members-');
    const storage = new FileStorageAdapter(home);
    const manifests = new ProjectManifestStore(home, storage);
    const projects = new ProjectService(storage, manifests);
    const project = await projects.createProject({
      name: 'Atlas',
      slug: 'atlas',
    });
    const db = new DatabaseSync(join(home, 'access.sqlite'));
    databases.push(db);
    const membership = new ProjectMembershipService(
      'station-one',
      storage,
      manifests,
      new ProjectMembershipStore(db, 'station-one'),
    );
    let actor = owner;
    const access: ProjectMembershipAuthority = {
      current: async () => ({
        principal: actor,
        verifiedEmails: actor.id === member.id ? ['member@example.test'] : [],
      }),
      operator: async () => undefined,
    };
    const view = await membership.enable('atlas', project.id, access);
    const offer = await membership.invite(
      view.scope,
      {
        email: 'member@example.test',
        role: 'viewer',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
      access,
    );
    actor = member;
    await membership.accept(offer.token, access);
    actor = owner;
    return {
      projectId: project.id,
      projects,
      graph: new TaskGraphService(home, { projectService: projects }),
      membership,
      makeContributor: () =>
        membership.changeMember(
          view.scope,
          member.id,
          1,
          { role: 'contributor', status: 'active' },
          access,
        ),
    };
  }

  /** The real scheduler running Project jobs through the production runner. */
  function runWorld({
    projectId,
    projects,
    graph,
    membership,
  }: Awaited<ReturnType<typeof membershipWorld>>) {
    const dispatches: (DispatchIntent & { taskId: string })[] = [];
    const turns: ScheduledConversationRunInput[] = [];
    const may = createProjectPrincipalPermission(membership);
    const agents: AgentMetadata[] = [
      {
        slug: 'writer',
        name: 'Writer',
        execution: { agentConnectionId: engineConnectionId('claude') },
      },
    ];
    const runs = composeScheduledProjectRuns({
      agentService: { listAgents: async () => agents },
      projectService: projects,
      taskGraphService: graph,
      taskDispatcher: {
        dispatch: async (taskId, intent) => {
          dispatches.push({ taskId, ...intent });
          const engine = agents[0]?.execution?.agentConnectionId ?? 'station';
          const provider = isStationEngine(engine) ? 'station-agent' : engine;
          const refusal = modelOptionsRefusal(
            provider,
            intent.runtimeConfig?.modelOptions,
            'writer',
          );
          if (refusal) return { kind: 'failed', reason: refusal };
          return {
            kind: 'dispatched',
            result: { session: { threadId: 'session-1' } },
          } as never;
        },
      },
      eventStore: {
        conversationForSession: (sessionId) =>
          sessionId === 'session-1'
            ? ({ conversationId: 'chat-of-task-1' } as never)
            : undefined,
        taskMemoryStore: () =>
          ({
            readSummary: () => undefined,
            updateSummary: () => ({ kind: 'updated' }),
          }) as never,
      },
      conversationRuns: {
        run: async (input) => {
          turns.push(input);
          return {
            kind: 'completed',
            output: '{}',
            conversationId: 'chat-of-task-1',
          };
        },
      },
      creatorMayRunInProject: projectJobCreatorMayRun(may),
      // As the runtime wires it: only the Station owner's jobs run an Agent.
      creatorIsStationOwner: (creatorId) =>
        creatorId === LOCAL_OPERATOR_PRINCIPAL_ID,
      logger: { warn: vi.fn() } as unknown as Logger,
    });
    const ledger = createSchedulerLedger({
      directory: makeTempDir('station-project-schedule-runs-'),
    });
    const scheduler = new BuiltinScheduler({
      ledger,
      turnAdapter: { invoke: vi.fn() },
      projectRuns: runs,
      projectHold: {
        snapshot: () => ({
          ids: new Set([projectId]),
          heldIds: new Set(),
          heldSlugs: new Set(),
        }),
        projectExists: (id) => id === projectId,
      },
    });
    schedulers.push(scheduler);
    const addJob = (
      name: string,
      createdBy?: SchedulerAutomationCreator,
      displayName?: string,
    ) =>
      scheduler.addJob({
        name,
        ...(displayName ? { displayName } : {}),
        schedule: { kind: 'every', everyMs: 3_600_000 },
        prompt: `Run ${name}`,
        agent: 'writer',
        projectId,
        ...(createdBy ? { createdBy } : {}),
      });
    return {
      scheduler,
      ledger,
      addJob,
      graph,
      dispatches,
      turns,
      projectId,
      agents,
    };
  }

  test.each([
    ['names no engine', undefined],
    [
      'names Station’s own',
      { agentConnectionId: engineConnectionId('station') },
    ],
  ])(
    'a Station-engine Task whose Agent %s pins its provider without an unsupported approval override',
    async (_how, execution) => {
      const world = runWorld(await membershipWorld());
      await world.addJob('digest', { userId: LOCAL_OPERATOR_PRINCIPAL_ID });
      world.agents[0] = {
        slug: 'writer',
        name: 'Writer',
        ...(execution ? { execution } : {}),
      };
      expect(await world.scheduler.runJob('digest')).toMatchObject({
        outcome: 'completed',
      });
      expect(world.dispatches).toEqual([
        expect.objectContaining({
          agentId: 'writer',
          provider: 'station-agent',
          fullAccessGrant: null,
        }),
      ]);
      expect(world.turns).toHaveLength(1);
    },
  );

  test('a missing scheduled Agent cannot be treated as an unbound Agent', async () => {
    const world = runWorld(await membershipWorld());
    await world.addJob('digest', { userId: LOCAL_OPERATOR_PRINCIPAL_ID });
    world.agents.length = 0;
    expect(await world.scheduler.runJob('digest')).toMatchObject({
      outcome: 'failed',
      message: expect.stringContaining('scheduled Agent is unavailable'),
    });
    expect(world.dispatches).toEqual([]);
    expect(world.turns).toEqual([]);
  });

  test("a member without the Project's execute permission: the run is refused, while the operator's job in the same Project runs", async () => {
    const world = runWorld(await membershipWorld());
    await world.addJob('members-job', { userId: member.id });
    await world.addJob('operators-job', {
      userId: LOCAL_OPERATOR_PRINCIPAL_ID,
    });

    const refused = await world.scheduler.runJob('members-job');
    // A member's job is refused before its Project permission is asked: an
    // Agent answers only its owner.
    expect(refused).toMatchObject({
      outcome: 'failed',
      message: expect.stringContaining('An Agent answers only its owner'),
    });
    // Nothing was created, started or sent for the member.
    expect(world.graph.listTasks()).toEqual([]);
    expect(world.dispatches).toEqual([]);
    expect(world.turns).toEqual([]);

    // The control: the operator holds what the member lacks, so the same
    // Project's run starts, as the operator.
    const ran = await world.scheduler.runJob('operators-job');
    expect(ran).toMatchObject({ outcome: 'completed' });
    expect(world.dispatches).toEqual([
      expect.objectContaining({ ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID }),
    ]);
  });

  test('a reused Project slug cannot receive the scheduled Task', async () => {
    const project = await membershipWorld();
    const world = runWorld(project);
    await world.addJob('digest', { userId: LOCAL_OPERATOR_PRINCIPAL_ID });
    const atlas = project.projects.getProject('atlas');
    // The catalog still names the admitted Project, but the current
    // workspace has changed hands before the Task can be committed.
    vi.spyOn(project.projects, 'getProject').mockReturnValue({
      ...atlas,
      id: 'different-project',
    });
    expect(await world.scheduler.runJob('digest')).toMatchObject({
      outcome: 'failed',
      message: expect.stringContaining('Task creation is no longer authorized'),
    });
    expect(world.graph.listTasks()).toEqual([]);
    expect(world.dispatches).toEqual([]);
  });

  test("a run's Task is titled with the job's display name; the agent's message names the slug", async () => {
    const world = runWorld(await membershipWorld());
    await world.addJob(
      'monday-digest',
      { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
      'Monday digest',
    );

    const ran = await world.scheduler.runJob('monday-digest');

    expect(ran).toMatchObject({ outcome: 'completed' });
    expect(world.graph.listTasks()).toEqual([
      expect.objectContaining({
        title: 'Scheduled: Monday digest',
        projectId: 'atlas',
      }),
    ]);
    // Station Control tools address a job by its slug, so the framing the
    // agent reads keeps it.
    expect(world.turns).toEqual([
      expect.objectContaining({ jobName: 'monday-digest' }),
    ]);
  });

  // Changed: this used to run a member's job as the member, on the
  // owner's engines. An Agent answers only its owner, so a job anybody else
  // set up starts nothing, even where they may execute.
  test('a member who may execute there: their job starts no Agent run, and says why', async () => {
    const project = await membershipWorld();
    await project.makeContributor();
    const world = runWorld(project);
    await world.addJob('members-job', { userId: member.id });

    const refused = await world.scheduler.runJob('members-job');

    expect(refused).toMatchObject({
      outcome: 'failed',
      message: expect.stringContaining('An Agent answers only its owner'),
    });
    expect(world.graph.listTasks()).toEqual([]);
    expect(world.dispatches).toEqual([]);
    expect(world.turns).toEqual([]);
  });

  test("an operator-created job's run is the operator's Task, acting for the operator", async () => {
    const world = runWorld(await membershipWorld());
    await world.addJob('digest', { userId: LOCAL_OPERATOR_PRINCIPAL_ID });

    const ran = await world.scheduler.runJob('digest');

    expect(ran).toMatchObject({ outcome: 'completed' });
    expect(world.dispatches).toEqual([
      expect.objectContaining({
        ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
        fullAccessGrant: null,
        runtimeConfig: { modelOptions: { approvalMode: 'ask' } },
      }),
    ]);
    expect(world.dispatches[0]).not.toHaveProperty('ownerAttribution');
    expect(world.turns[0]?.createdBy).toEqual({
      userId: LOCAL_OPERATOR_PRINCIPAL_ID,
    });
  });

  test.each([
    ['a verified agent', 'verified-bound'],
    ['an unverified agent', 'unattributed-agent'],
  ] as const)(
    "a job %s created replays that agent's attribution",
    async (_label, ownerAttribution) => {
      const world = runWorld(await membershipWorld());
      const createdBy = {
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        ownerAttribution,
      };
      await world.addJob('agents-job', createdBy);

      await world.scheduler.runJob('agents-job');

      expect(world.dispatches).toEqual([
        expect.objectContaining({
          ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
          ownerAttribution,
        }),
      ]);
      expect(world.turns[0]?.createdBy).toEqual(createdBy);
    },
  );

  test('an ownerless Project job starts no Task and carries ownerNeeded', async () => {
    const world = runWorld(await membershipWorld());
    await world.addJob('ownerless');
    const listed = await world.scheduler.listJobs();
    expect(listed[0]).toMatchObject({
      projectId: world.projectId,
      ownerNeeded: PROJECT_JOB_OWNER_NEEDED_REASON,
    });

    const refused = await world.scheduler.runJob('ownerless');

    expect(refused).toMatchObject({
      outcome: 'failed',
      message: expect.stringContaining(PROJECT_JOB_OWNER_NEEDED_REASON),
    });
    expect(world.graph.listTasks()).toEqual([]);
    expect(world.dispatches).toEqual([]);
    expect(world.turns).toEqual([]);
  });
});
