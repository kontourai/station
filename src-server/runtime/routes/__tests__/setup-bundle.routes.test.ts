import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  SETUP_BUNDLE_API_PATH,
  type SetupBundle,
  type SetupBundleApplyResult,
  type SetupBundlePlan,
} from '@kontourai/station-contracts/setup-bundle';
import type { WorkspaceIsolationMode } from '@kontourai/station-contracts/workspace-isolation';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { automationOperatorProof } from '../../../routes/operations/automation-operator-proof.js';
import { AgentService } from '../../../services/agents/agent-service.js';
import { SkillService } from '../../../services/agents/skill-service.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import { stationShortNames } from '../../../services/projects/project-short-names.js';
import { createSchedulerLedger } from '../../../services/scheduling/scheduler-ledger.js';
import { SchedulerService } from '../../../services/scheduling/scheduler-service.js';
import { SetupBundleService } from '../../../services/setup-bundle/setup-bundle-service.js';
import { createLogger } from '../../../utils/logger.js';
import { StationRuntime } from '../../bootstrap/station-runtime.js';
import { createSetupBundleRoutes } from '../setup-bundle-routes.js';

const makeTempDir = trackTempDirs();
const creator = { userId: 'test-operator' };
const starter: SetupBundle = {
  schemaVersion: 1,
  kind: 'station.setup-bundle',
  metadata: { name: 'Dispatch starter', createdAt: '2026-01-01T00:00:00.000Z' },
  projects: [
    {
      slug: 'dispatch',
      name: 'Dispatch',
      goal: 'Route requests',
      starterBrief: 'Start with the queue.',
      agents: [agentId('helper')],
      layouts: [{ slug: 'triage', name: 'Triage', type: 'tasks' }],
    },
  ],
  agents: [
    {
      slug: 'helper',
      name: 'Helper',
      description: 'Queue triage',
      prompt: 'Review the queue.',
      project: 'dispatch',
      skills: ['guide'],
      tools: ['read'],
    },
  ],
  skills: [
    {
      name: 'guide',
      description: 'Dispatch protocol',
      body: '# Guide\nCheck the queue.',
    },
  ],
  schedules: [
    {
      name: 'daily',
      agent: 'helper',
      prompt: 'Summarize.',
      schedule: { kind: 'every', everyMs: 60_000 },
    },
  ],
};

function fileSnapshot(home: string) {
  return readdirSync(home, { recursive: true, encoding: 'utf8' })
    .sort()
    .map((name) => {
      const path = join(home, name);
      return [
        name,
        lstatSync(path).isFile() ? readFileSync(path).toString('base64') : null,
      ];
    });
}

function fixture(home: string) {
  const logger = createLogger({ name: 'setup-bundle-test' });
  const loader = new ConfigLoader({ projectHomeDir: home });
  const storage = new FileStorageAdapter(home);
  const settings: { isolation: WorkspaceIsolationMode } = {
    isolation: 'shared',
  };
  /** What a deleted Project left. */
  const earlier = {
    tasks: [] as { projectId: string }[],
    chats: [] as { chatId: string; projectSlug: string }[],
  };
  const projects = new ProjectService(
    storage,
    undefined,
    async () => settings.isolation,
    stationShortNames({
      homeDir: home,
      events: { chatProjects: () => earlier.chats },
      tasks: () => earlier.tasks,
      agents: () => agents.listAgents(),
    }),
  );
  const agents = new AgentService(
    loader,
    storage,
    new Map(),
    new Map(),
    new Map(),
    logger,
  );
  const skills = new SkillService(loader, logger);
  const scheduleReconciliation = vi.fn();
  const runtime: StationRuntime = Object.assign(
    Object.create(StationRuntime.prototype),
    {
      agentConfigurationPersistenceQueue: Promise.resolve(),
      agentConfigurationMutationsClosed: false,
      scheduleAgentConfigurationReconciliation: scheduleReconciliation,
    },
  );
  const scheduler = new SchedulerService({
    logger,
    builtin: {
      ledger: createSchedulerLedger({ directory: join(home, 'scheduler') }),
      conversationRuns: {
        run: async ({ onConversationStarted, onHandedOff }) => {
          const conversationId = 'first-dedicated-conversation';
          onConversationStarted(conversationId);
          onHandedOff();
          return { kind: 'completed', output: 'done', conversationId };
        },
      },
      turnAdapter: {
        invoke: async () => {
          throw new Error('Unexpected invocation');
        },
      },
    },
  });
  const featurePreviews = new FeaturePreviewRegistry(home, logger);
  const service = new SetupBundleService({
    featurePreviews,
    projects,
    layouts: storage,
    agents,
    applyAgentConfigurationMutation:
      runtime.applyAgentConfigurationMutation.bind(runtime),
    skills,
    scheduler,
    homeDir: home,
    logger,
    dedicatedSchedulesAvailable: true,
  });
  const routes = new Hono().route(
    SETUP_BUNDLE_API_PATH,
    createSetupBundleRoutes({
      service,
      logger,
      operator: automationOperatorProof({
        hosted: () => false,
        principalCurrent: () => true,
        membershipOperator: async () => {},
        operatorId: () => creator.userId,
      }),
      jobOwner: () => creator,
    }),
  );
  return {
    service,
    earlier,
    settings,
    scheduleReconciliation,
    pendingActivation: (slug: string) =>
      runtime['buildRuntimeContext']().isAgentConfigurationActivationPending?.(
        slug,
      ),
    routes,
    authorized: withOperatorPrincipal(routes),
    featurePreviews,
    projects,
    storage,
    agents,
    skills,
    scheduler,
  };
}

function request(app: Hono, action: string, data: unknown) {
  return app.request(`${SETUP_BUNDLE_API_PATH}/${action}`, {
    method: 'POST',
    body: JSON.stringify(data),
    headers: { 'Content-Type': 'application/json' },
  });
}

async function data<T>(response: Response): Promise<T> {
  expect(response.status, await response.clone().text()).toBe(200);
  const body = (await response.json()) as { data: T };
  return body.data;
}

describe('Setup Bundle operator routes', () => {
  let home: string;
  let station: ReturnType<typeof fixture>;

  beforeEach(() => {
    home = makeTempDir('station-setup-bundle-');
    vi.stubEnv('STATION_HOME', home);
    station = fixture(home);
  });
  afterEach(async () => {
    await station?.scheduler.stop();
    vi.unstubAllEnvs();
  });

  test.each(['export', 'preview', 'import'])(
    'POST %s requires the operator and refuses an off preview before reading bytes',
    async (action) => {
      const before = fileSnapshot(home);
      const anonymous = await request(station.routes, action, null);
      expect(anonymous.status).toBe(403);
      const off = await request(station.authorized, action, null);
      expect(off.status).toBe(404);
      expect(await off.json()).toMatchObject({
        code: 'feature_preview_disabled',
        previewId: 'setup-bundles',
      });
      expect(fileSnapshot(home)).toEqual(before);
    },
  );

  test.each([
    { projects: [{ slug: '../outside', name: 'Escaping' }] },
    {
      projects: [
        {
          slug: 'dispatch',
          name: 'Dispatch',
          layouts: [{ slug: 'C:\\escape', name: 'Escaping', type: 'tasks' }],
        },
      ],
    },
    { skills: [{ name: '..\\escape', body: '' }] },
    { skills: [{ name: 'NUL', body: '' }] },
    {
      skills: [
        { name: 'guide', body: '', headers: { Authorization: 'fixture' } },
      ],
    },
    {
      agents: [
        {
          slug: 'helper',
          name: 'Helper',
          prompt: `api_key=${'fixture-value'}`,
        },
      ],
    },
    {
      agents: [
        {
          slug: 'helper',
          name: 'Helper',
          prompt: '-----BEGIN TEST PRIVATE KEY-----\nfixture-key-bytes',
        },
      ],
    },
  ])(
    'refuses invalid portable content before applying any record %#',
    async (patch) => {
      await station.featurePreviews.setEnabled('setup-bundles', true);
      const before = fileSnapshot(home);
      const response = await request(station.authorized, 'import', {
        bundle: { ...starter, ...patch },
      });
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain('fixture-value');
      expect(fileSnapshot(home)).toEqual(before);
    },
  );

  test('preview leaves files intact, apply matches the plan, and repeated imports preserve edits', async () => {
    await station.featurePreviews.setEnabled('setup-bundles', true);
    const before = fileSnapshot(home);
    const plan = await data<SetupBundlePlan>(
      await request(station.authorized, 'preview', { bundle: starter }),
    );
    expect(plan.entries).toEqual([
      {
        kind: 'project',
        name: 'dispatch',
        action: 'create',
        brief: {
          name: 'Dispatch',
          goal: 'Route requests',
          instructions: 'Start with the queue.',
          replaces: false,
        },
      },
      { kind: 'skill', name: 'guide', action: 'create' },
      {
        kind: 'agent',
        name: 'helper',
        availableTools: ['read'],
        action: 'create',
      },
      { kind: 'layout', name: 'triage', project: 'dispatch', action: 'create' },
      { kind: 'schedule', name: 'daily', action: 'create' },
    ]);
    expect(fileSnapshot(home)).toEqual(before);
    const applied = await data<SetupBundleApplyResult>(
      await request(station.authorized, 'import', { bundle: starter }),
    );
    expect(applied).toEqual({
      ...plan,
      complete: true,
      completed: plan.entries,
    });
    expect(station.pendingActivation('helper')).toBe(true);
    expect(station.scheduleReconciliation).toHaveBeenCalledTimes(1);
    expect(
      station.projects.getProject('dispatch').defaultWorkspaceIsolation,
    ).toBeUndefined();
    expect(station.projects.getProject('dispatch')).toMatchObject({
      goal: 'Route requests',
      instructions: 'Start with the queue.',
      agents: ['helper'],
    });
    expect(station.storage.getLayout('dispatch', 'triage')).toMatchObject({
      type: 'tasks',
    });
    expect(await station.agents.getAgent('helper')).toMatchObject({
      tools: { available: ['read'] },
      project: 'dispatch',
      skills: ['guide'],
    });
    expect((await station.skills.getSkill('guide')).body?.trim()).toBe(
      starter.skills[0].body,
    );
    expect(await station.scheduler.listBuiltinJobs()).toEqual([
      expect.objectContaining({
        name: 'daily',
        enabled: false,
        createdBy: creator,
      }),
    ]);

    await station.projects.updateProject('dispatch', { name: 'Private edits' });
    await station.agents.updateAgent('helper', {
      prompt: 'Revised instructions.',
    });
    expect(
      (
        await station.skills.updateLocalSkill(
          'guide',
          { body: 'A local revision.' },
          home,
        )
      ).success,
    ).toBe(true);
    const edited = fileSnapshot(home);
    const repeated = await data<SetupBundleApplyResult>(
      await request(station.authorized, 'import', { bundle: starter }),
    );
    expect(repeated.entries.map(({ action }) => action)).toEqual(
      Array(5).fill('skip-existing'),
    );
    expect(
      repeated.entries.find(({ kind }) => kind === 'project'),
    ).not.toHaveProperty('brief');
    expect(repeated).toMatchObject({ complete: true, completed: [] });
    expect(fileSnapshot(home)).toEqual(edited);

    const overwrite = { bundle: starter, conflictPolicy: 'overwrite' };
    const overwritePlan = await data<SetupBundlePlan>(
      await request(station.authorized, 'preview', overwrite),
    );
    const overwritten = await data<SetupBundleApplyResult>(
      await request(station.authorized, 'import', overwrite),
    );
    expect(overwritten).toMatchObject({ ...overwritePlan, complete: true });
    expect(overwritten.completed.map(({ kind }) => kind)).toEqual([
      'project',
      'skill',
      'agent',
    ]);
    expect(station.scheduleReconciliation).toHaveBeenCalledTimes(2);
    expect(station.projects.getProject('dispatch').name).toBe('Dispatch');
    expect((await station.agents.getAgent('helper')).prompt).toBe(
      'Review the queue.',
    );
    expect((await station.skills.getSkill('guide')).body?.trim()).toBe(
      starter.skills[0].body,
    );
  });

  test('brings a deleted Project back with what it left only when asked to', async () => {
    await station.featurePreviews.setEnabled('setup-bundles', true);
    station.earlier.tasks.push(
      { projectId: 'dispatch' },
      { projectId: 'dispatch' },
    );
    station.earlier.chats.push({ chatId: 'c1', projectSlug: 'dispatch' });
    const sentence =
      '“Dispatch” was here before. Its 2 Tasks and 1 chat will belong to it again.';
    const project = (plan: SetupBundlePlan) =>
      plan.entries.find((entry) => entry.kind === 'project');

    const refused = await data<SetupBundleApplyResult>(
      await request(station.authorized, 'import', { bundle: starter }),
    );
    expect(project(refused)).toMatchObject({
      action: 'conflict',
      reason: sentence,
    });
    expect(refused).toMatchObject({ complete: false, completed: [] });
    expect(station.projects.listProjects()).toEqual([]);

    const preview = await data<SetupBundlePlan>(
      await request(station.authorized, 'preview', {
        bundle: starter,
        takeBack: true,
      }),
    );
    expect(project(preview)?.action).toBe('create');
    expect(preview.warnings).toContain(sentence);
    const applied = await data<SetupBundleApplyResult>(
      await request(station.authorized, 'import', {
        bundle: starter,
        takeBack: true,
        expectedPlanDigest: preview.digest,
      }),
    );
    expect(applied.complete).toBe(true);
    expect(station.projects.getProject('dispatch').name).toBe('Dispatch');
  });

  test('a preview lists the goal and starter brief and flags replaced instructions', async () => {
    await station.featurePreviews.setEnabled('setup-bundles', true);
    await station.projects.createProject({
      slug: 'dispatch',
      name: 'Dispatch',
      instructions: 'Start with unanswered requests.',
    });
    const plan = await data<SetupBundlePlan>(
      await request(station.authorized, 'preview', {
        bundle: starter,
        conflictPolicy: 'overwrite',
      }),
    );
    expect(plan.entries.find((entry) => entry.kind === 'project')).toEqual({
      kind: 'project',
      name: 'dispatch',
      action: 'overwrite',
      brief: {
        name: 'Dispatch',
        goal: 'Route requests',
        instructions: 'Start with the queue.',
        replaces: true,
      },
    });
    expect(station.projects.getProject('dispatch').instructions).toBe(
      'Start with unanswered requests.',
    );
  });

  test('a missing reference blocks the entire import before any record is written', async () => {
    await station.featurePreviews.setEnabled('setup-bundles', true);
    const bundle = { ...starter, skills: [] };
    const before = fileSnapshot(home);
    const plan = await data<SetupBundlePlan>(
      await request(station.authorized, 'preview', { bundle }),
    );
    expect(plan.entries).toContainEqual({
      kind: 'agent',
      name: 'helper',
      availableTools: ['read'],
      action: 'conflict',
      reason: 'An Agent Skill reference is missing.',
    });
    expect(
      await data<SetupBundleApplyResult>(
        await request(station.authorized, 'import', { bundle }),
      ),
    ).toEqual({ ...plan, complete: false, completed: [] });
    expect(fileSnapshot(home)).toEqual(before);
  });

  test('reuses destination Agent ownership when a bundled Agent is skipped', async () => {
    await station.featurePreviews.setEnabled('setup-bundles', true);
    await station.projects.createProject({ slug: 'other', name: 'Other' });
    await station.agents.createAgent({
      slug: 'helper',
      name: 'Other Helper',
      prompt: 'Stay in the other Project.',
      project: 'other',
    });
    const before = fileSnapshot(home);
    const plan = await data<SetupBundleApplyResult>(
      await request(station.authorized, 'import', { bundle: starter }),
    );
    expect(plan.complete).toBe(false);
    expect(plan.entries).toContainEqual(
      expect.objectContaining({
        kind: 'project',
        name: 'dispatch',
        action: 'conflict',
        reason: expect.stringContaining('owned by project'),
      }),
    );
    expect(fileSnapshot(home)).toEqual(before);
  });

  test('warns when a new Project needs a shared workspace on a worktree Station', async () => {
    await station.featurePreviews.setEnabled('setup-bundles', true);
    station.settings.isolation = 'worktree';
    const plan = await data<SetupBundlePlan>(
      await request(station.authorized, 'preview', { bundle: starter }),
    );
    expect(plan.warnings).toContainEqual(
      expect.stringContaining('Station defaults to worktrees'),
    );
    const applied = await data<SetupBundleApplyResult>(
      await request(station.authorized, 'import', {
        bundle: starter,
        expectedPlanDigest: plan.digest,
      }),
    );
    expect(applied).toMatchObject({ ...plan, complete: true });
    expect(
      station.projects.getProject('dispatch').defaultWorkspaceIsolation,
    ).toBe('shared');
  });

  test('a reviewed digest refuses changes to the file, policy, and planned actions', async () => {
    await station.featurePreviews.setEnabled('setup-bundles', true);
    const plan = await data<SetupBundlePlan>(
      await request(station.authorized, 'preview', { bundle: starter }),
    );
    const changed = {
      ...starter,
      agents: [{ ...starter.agents[0], prompt: 'A changed prompt' }],
    };
    const outcomes = [
      await data<SetupBundleApplyResult>(
        await request(station.authorized, 'import', {
          bundle: changed,
          expectedPlanDigest: plan.digest,
        }),
      ),
      await data<SetupBundleApplyResult>(
        await request(station.authorized, 'import', {
          bundle: starter,
          conflictPolicy: 'overwrite',
          expectedPlanDigest: plan.digest,
        }),
      ),
    ];
    expect(station.projects.listProjects()).toEqual([]);
    await station.projects.createProject({
      slug: 'dispatch',
      name: 'Another Project',
    });
    outcomes.push(
      await data<SetupBundleApplyResult>(
        await request(station.authorized, 'import', {
          bundle: starter,
          expectedPlanDigest: plan.digest,
        }),
      ),
    );
    for (const refusal of outcomes) {
      expect(refusal).toMatchObject({ complete: false, completed: [] });
      expect(refusal.warnings).toContainEqual(
        expect.stringContaining('plan changed'),
      );
    }
    expect(await station.agents.findAgent('helper')).toBeNull();
  });

  test('reports completed records when a later domain write fails', async () => {
    await station.featurePreviews.setEnabled('setup-bundles', true);
    vi.spyOn(station.skills, 'createLocalSkillIfAbsent').mockRejectedValueOnce(
      new Error('Fixture storage unavailable'),
    );
    const result = await data<SetupBundleApplyResult>(
      await request(station.authorized, 'import', { bundle: starter }),
    );
    expect(result).toMatchObject({
      complete: false,
      completed: [{ kind: 'project', name: 'dispatch', action: 'create' }],
    });
    expect(result.warnings).toContainEqual(
      expect.stringContaining('Could not write skill guide'),
    );
    expect(station.projects.getProject('dispatch').name).toBe('Dispatch');
    expect(await station.agents.findAgent('helper')).toBeNull();
    expect(await station.scheduler.listBuiltinJobs()).toEqual([]);
  });

  test('overwriting a dedicated schedule preserves its conversation for the same target', async () => {
    await station.featurePreviews.setEnabled('setup-bundles', true);
    const target = {
      kind: 'dedicated' as const,
      agent: 'helper',
      workspace: { kind: 'project' as const, projectSlug: 'dispatch' },
    };
    const bundle: SetupBundle = {
      ...starter,
      schedules: [{ ...starter.schedules[0], agent: undefined, target }],
    };
    expect(
      (
        await data<SetupBundleApplyResult>(
          await request(station.authorized, 'import', { bundle }),
        )
      ).complete,
    ).toBe(true);
    const [job] = await station.scheduler.listBuiltinJobs();
    await station.scheduler.enableJob('daily', job);
    await station.scheduler.runJob('daily', job);
    expect(
      (await station.scheduler.listBuiltinJobs())[0].target?.conversationId,
    ).toBe('first-dedicated-conversation');
    const edited = {
      ...bundle,
      schedules: [{ ...bundle.schedules[0], prompt: 'New summary format.' }],
    };
    const result = await data<SetupBundleApplyResult>(
      await request(station.authorized, 'import', {
        bundle: edited,
        conflictPolicy: 'overwrite',
      }),
    );
    expect(result).toMatchObject({
      complete: true,
      completed: [{ kind: 'schedule', name: 'daily', action: 'overwrite' }],
    });
    expect((await station.scheduler.listBuiltinJobs())[0]).toMatchObject({
      enabled: false,
      prompt: 'New summary format.',
      target: { ...target, conversationId: 'first-dedicated-conversation' },
    });
  });

  test('export projects approved declarations and redacts credential-shaped authored text', async () => {
    await station.featurePreviews.setEnabled('setup-bundles', true);
    expect(
      (
        await data<SetupBundleApplyResult>(
          await request(station.authorized, 'import', { bundle: starter }),
        )
      ).complete,
    ).toBe(true);
    const project = station.projects.getProject('dispatch');
    await station.storage.saveConversation({
      id: 'private-conversation',
      projectId: project.id,
      title: 'Private transcript marker',
      agentSlug: 'helper',
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    });
    await station.agents.updateAgent('helper', {
      prompt: `Authorization: ${'Bearer'} ${'fixture-auth-value'}`,
      tools: {
        mcpServers: ['private-server-name'],
        available: ['read'],
        autoApprove: ['private-tool-name'],
      },
    });
    await station.skills.updateLocalSkill(
      'guide',
      { body: `-----BEGIN TEST PRIVATE KEY-----\n${'fixture-private-pem'}` },
      home,
    );
    const [job] = await station.scheduler.listBuiltinJobs();
    await station.scheduler.editJob(
      'daily',
      { prompt: `password=${'fixture-schedule-secret'}` },
      job,
    );
    const exported = await data<SetupBundle>(
      await request(station.authorized, 'export', {
        name: 'Portable',
        projects: ['dispatch'],
        agents: ['helper'],
        skills: ['guide'],
        schedules: ['daily'],
      }),
    );
    const serialized = JSON.stringify(exported);
    for (const excluded of [
      home,
      project.id,
      creator.userId,
      'private-server-name',
      'private-tool-name',
      'private-conversation',
      'Private transcript marker',
      'fixture-auth-value',
      'fixture-private-pem',
      'fixture-schedule-secret',
    ])
      expect(serialized).not.toContain(excluded);
    expect(exported).toMatchObject({
      projects: [{ slug: 'dispatch', starterBrief: 'Start with the queue.' }],
      agents: [{ slug: 'helper', prompt: '[REDACTED]', tools: ['read'] }],
      skills: [{ name: 'guide', body: '[REDACTED]' }],
      schedules: [{ name: 'daily', prompt: '[REDACTED]' }],
    });
  });
});
