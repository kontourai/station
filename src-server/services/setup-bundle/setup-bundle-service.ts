import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import {
  agentId,
  isStationAgentIdentity,
} from '@kontourai/station-contracts/agent-identity';
import { LAYOUT_TYPE_REGISTRY_KEYS } from '@kontourai/station-contracts/layout';
import {
  type AgentOwnershipRef,
  validateProjectAgentScope,
} from '@kontourai/station-contracts/project-reference-integrity';
import {
  type SchedulerAutomationCreator,
  type SchedulerJob,
  sameDedicatedScheduleTarget,
} from '@kontourai/station-contracts/scheduler';
import {
  InvalidSetupBundleError,
  parseSetupBundleExportOptions,
  SETUP_BUNDLE_MAX_BYTES,
  type SetupBundle,
  type SetupBundleAgent,
  type SetupBundleApplyResult,
  type SetupBundleConflictPolicy,
  type SetupBundleLayout,
  type SetupBundlePlan,
  type SetupBundlePlanEntry,
} from '@kontourai/station-contracts/setup-bundle';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import type { AgentConfigurationMutationRunner } from '../../runtime/types.js';
import type { Logger } from '../../utils/logger.js';
import type { AgentService } from '../agents/agent-service.js';
import type { SkillListing, SkillService } from '../agents/skill-service.js';
import { reviewEvidenceId } from '../evidence/review-evidence-identity.js';
import { requireFeaturePreview } from '../feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewRegistry } from '../feature-previews/feature-preview-registry.js';
import { sameOwner } from '../identity/operator-owner.js';
import type { ProjectService } from '../projects/project-service.js';
import {
  describeShortNameRemains,
  type ShortNameRemains,
} from '../projects/project-short-names.js';
import type { SchedulerService } from '../scheduling/scheduler-service.js';

import {
  portableText,
  scheduleSettings,
  validateBundle,
  validatePortableText,
} from './setup-bundle-content.js';

const PREVIEW_LABEL = 'Portable setup bundles';

interface SetupBundleOwners {
  featurePreviews: FeaturePreviewRegistry;
  projects: ProjectService;
  layouts: Pick<
    IStorageAdapter,
    'listLayouts' | 'getLayout' | 'layoutRevision' | 'projectRevision'
  >;
  agents: AgentService;
  applyAgentConfigurationMutation: AgentConfigurationMutationRunner;
  skills: SkillService;
  scheduler: SchedulerService;
  homeDir: string;
  logger: Logger;
  dedicatedSchedulesAvailable: boolean;
}

interface ImportOptions {
  conflictPolicy?: SetupBundleConflictPolicy;
  expectedPlanDigest?: string;
  /** Bring earlier Projects back under their short names, with what they left. */
  takeBack?: boolean;
  creator: SchedulerAutomationCreator;
  assertCurrent(): Promise<void>;
}

interface Operation {
  entry: SetupBundlePlanEntry;
  write?: () => Promise<unknown>;
}

function selection<T>(
  names: string[] | undefined,
  records: ReadonlyMap<string, T>,
): T[] {
  return (names ?? []).map((name) => {
    const record = records.get(name);
    if (!record)
      throw new InvalidSetupBundleError(
        'A selected resource is unavailable for export.',
      );
    return record;
  });
}

function agentSettings(
  input: SetupBundleAgent,
  current?: AgentSpec,
): Partial<AgentSpec> {
  const { name, description, prompt, model, project, skills, tools } = input;
  return {
    name,
    prompt,
    ...(description !== undefined ? { description } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(project !== undefined ? { project } : {}),
    ...(skills !== undefined ? { skills } : {}),
    ...(tools !== undefined
      ? { tools: { mcpServers: [], ...current?.tools, available: tools } }
      : {}),
  };
}

function changes<T extends object>(current: T, update: Partial<T>): boolean {
  return Object.entries(update).some(
    ([key, value]) => !isDeepStrictEqual(current[key as keyof T], value),
  );
}

function planEntries(operations: Operation[], overwrite: boolean) {
  return (
    subject: Pick<
      SetupBundlePlanEntry,
      'kind' | 'name' | 'project' | 'availableTools' | 'brief'
    >,
    existing: boolean,
    reason: string | undefined,
    create: () => Promise<unknown>,
    replace: () => Promise<unknown>,
    same = false,
  ) => {
    const action =
      existing && (!overwrite || same)
        ? 'skip-existing'
        : reason
          ? 'conflict'
          : existing
            ? 'overwrite'
            : 'create';
    const { brief, ...identity } = subject;
    operations.push({
      entry: {
        ...identity,
        action,
        ...(brief && (action === 'create' || action === 'overwrite')
          ? {
              brief: {
                ...brief,
                replaces: action === 'overwrite' && brief.replaces,
              },
            }
          : {}),
        ...(action === 'conflict' ? { reason } : {}),
      },
      write:
        action === 'create'
          ? create
          : action === 'overwrite'
            ? replace
            : undefined,
    });
  };
}

type PlanEntries = ReturnType<typeof planEntries>;

export class SetupBundleService {
  private readonly selector;

  constructor(private readonly owners: SetupBundleOwners) {
    this.selector = owners.featurePreviews.bind({
      id: 'setup-bundles',
      label: PREVIEW_LABEL,
      description:
        'Copy selected setup and no-code reviews with the CLI. Imported schedules start disabled and review copies stay inactive.',
    });
  }

  assertEnabled(): void {
    requireFeaturePreview(this.selector, 'setup-bundles', PREVIEW_LABEL);
  }

  async exportBundle(
    input: unknown,
    creator: SchedulerAutomationCreator,
  ): Promise<SetupBundle> {
    this.assertEnabled();
    const options = parseSetupBundleExportOptions(input);
    validatePortableText(options);
    const { projects, layouts, agents, skills, scheduler } = this.owners;
    const selectedProjects = selection(
      options.projects,
      new Map(
        options.projects?.length
          ? projects.listProjects().map((project) => [project.slug, project])
          : [],
      ),
    );
    const selectedAgents = selection(
      options.agents,
      new Map(
        options.agents?.length
          ? (await agents.listAgents()).map((agent) => [agent.slug, agent])
          : [],
      ),
    );
    const selectedSkills = selection(
      options.skills,
      new Map(
        options.skills?.length
          ? skills.listSkills().map((skill) => [skill.name, skill])
          : [],
      ),
    );
    const selectedSchedules = selection(
      options.schedules,
      new Map(
        options.schedules?.length
          ? (await scheduler.listBuiltinJobs())
              .filter(
                (job) =>
                  !job.createdBy ||
                  sameOwner(job.createdBy.userId, creator.userId),
              )
              .map((job) => [job.name, job])
          : [],
      ),
    );
    const bundle = validateBundle({
      schemaVersion: 1,
      kind: 'station.setup-bundle',
      metadata: {
        name: options.name,
        description: options.description,
        createdAt: new Date().toISOString(),
      },
      projects: selectedProjects.map(({ slug }) => {
        const { name, description, goal, instructions, agents } =
          projects.getProject(slug);
        return {
          slug,
          name: portableText(name),
          description: portableText(description),
          goal: portableText(goal),
          starterBrief: portableText(instructions),
          agents,
          layouts: layouts.listLayouts(slug).flatMap(({ slug: layoutSlug }) => {
            const { name, description, type, config, catalogContribution } =
              layouts.getLayout(slug, layoutSlug);
            if (
              catalogContribution ||
              Object.keys(config).length ||
              !['custom', ...LAYOUT_TYPE_REGISTRY_KEYS].includes(type)
            )
              return [];
            return [
              {
                slug: layoutSlug,
                type,
                name: portableText(name),
                description: portableText(description),
              },
            ];
          }),
        };
      }),
      agents: await Promise.all(
        selectedAgents.map(async ({ slug }) => {
          const spec = await agents.findAgent(slug);
          if (
            !spec ||
            isStationAgentIdentity(slug) ||
            agents.isPluginOwnedAgent(slug)
          )
            throw new InvalidSetupBundleError(
              'A selected Agent is unavailable for portable export.',
            );
          const { name, description, prompt, model, project, skills, tools } =
            spec;
          return {
            slug,
            name: portableText(name),
            description: portableText(description),
            prompt: portableText(prompt),
            model,
            project,
            skills,
            tools: tools?.available,
          };
        }),
      ),
      skills: await Promise.all(
        selectedSkills.map(async ({ name }) => {
          const { description, body, category, tags } =
            await skills.getSkill(name);
          return {
            name,
            description: portableText(description),
            body: portableText(body ?? ''),
            category: portableText(category),
            tags: tags?.map(portableText),
          };
        }),
      ),
      schedules: selectedSchedules.map((job) => {
        const settings = scheduleSettings(job);
        if (!settings)
          throw new InvalidSetupBundleError(
            'A selected schedule is unavailable for portable export.',
          );
        return {
          ...settings,
          displayName: portableText(settings.displayName),
          prompt: portableText(settings.prompt),
        };
      }),
    });
    if (
      Buffer.byteLength(
        JSON.stringify({
          bundle,
          conflictPolicy: 'overwrite',
          expectedPlanDigest: '0'.repeat(64),
        }),
      ) > SETUP_BUNDLE_MAX_BYTES
    )
      throw new InvalidSetupBundleError('Setup Bundle exceeds the byte limit.');
    return bundle;
  }

  async previewImport(
    input: unknown,
    options: ImportOptions,
  ): Promise<SetupBundlePlan> {
    this.assertEnabled();
    const { plan } = await this.planImport(validateBundle(input), options);
    return plan;
  }

  async applyImport(
    input: unknown,
    options: ImportOptions,
  ): Promise<SetupBundleApplyResult> {
    this.assertEnabled();
    const { plan, operations } = await this.planImport(
      validateBundle(input),
      options,
    );
    const completed: SetupBundlePlanEntry[] = [];
    if (
      options.expectedPlanDigest !== undefined &&
      options.expectedPlanDigest !== plan.digest
    ) {
      return {
        ...plan,
        completed,
        complete: false,
        warnings: [
          ...plan.warnings,
          'The import plan changed. Preview again before applying.',
        ],
      };
    }
    if (plan.entries.some(({ action }) => action === 'conflict'))
      return { ...plan, completed, complete: false };
    for (const { entry, write } of operations) {
      if (!write) continue;
      this.assertEnabled();
      await options.assertCurrent();
      try {
        await write();
        completed.push(entry);
      } catch (error) {
        this.owners.logger.warn('Setup Bundle resource write failed', {
          resourceKind: entry.kind,
          error,
        });
        return {
          ...plan,
          completed,
          complete: false,
          warnings: [
            ...plan.warnings,
            `Could not write ${entry.kind} ${entry.name}. Preview again before retrying.`,
          ],
        };
      }
    }
    return { ...plan, completed, complete: true };
  }

  private async planImport(bundle: SetupBundle, options: ImportOptions) {
    const { projects, agents, skills, scheduler } = this.owners;
    const overwrite = options.conflictPolicy === 'overwrite';
    const operations: Operation[] = [];
    const warnings: string[] = [];
    const currentProjects = new Set(
      projects.listProjects().map(({ slug }) => slug),
    );
    const currentAgents = new Map(
      (await agents.listAgents()).map(({ slug, project }) => [
        slug,
        { slug: agentId(slug), project },
      ]),
    );
    const currentSkills = new Map(
      skills.listSkills().map((skill) => [skill.name, skill]),
    );
    const currentSchedules = new Map(
      (bundle.schedules.length ? await scheduler.listBuiltinJobs() : []).map(
        (job) => [job.name, job],
      ),
    );
    const knownProjects = new Set([
      ...currentProjects.keys(),
      ...bundle.projects.map(({ slug }) => slug),
    ]);
    const knownAgents = new Map<string, AgentOwnershipRef>(currentAgents);
    for (const { slug, project } of bundle.agents) {
      if (!knownAgents.has(slug))
        knownAgents.set(slug, { slug: agentId(slug), project });
    }
    const knownSkills = new Set([
      ...currentSkills.keys(),
      ...bundle.skills.map(({ name }) => name),
    ]);
    const add = planEntries(operations, overwrite);
    const pinShared =
      bundle.projects.some(({ slug }) => !currentProjects.has(slug)) &&
      (await projects.workspaceIsolationFor()) === 'worktree';
    if (pinShared)
      warnings.push(
        'New Projects will use a shared workspace because the Station defaults to worktrees and bundles carry no checkout.',
      );
    await this.planProjects(bundle.projects, {
      add,
      overwrite,
      warnings,
      takeBack: options.takeBack === true,
      currentProjects,
      knownAgents: knownAgents.values(),
      pinShared,
    });
    await this.planSkills(bundle.skills, { add, overwrite, currentSkills });
    await this.planAgents(bundle.agents, {
      add,
      overwrite,
      currentAgents,
      knownProjects,
      knownSkills,
      assertCurrent: options.assertCurrent,
    });
    this.planLayouts(bundle.projects, { add, overwrite, currentProjects });
    this.planSchedules(bundle.schedules, {
      add,
      currentSchedules,
      knownAgents,
      knownProjects,
      creator: options.creator,
    });
    if (
      operations.some(
        ({ entry }) =>
          entry.kind === 'schedule' &&
          (entry.action === 'create' || entry.action === 'overwrite'),
      )
    )
      warnings.push('Schedules in this plan will be saved disabled.');
    const entries = operations.map(({ entry }) => entry);
    const digest = reviewEvidenceId({
      bundle,
      conflictPolicy: options.conflictPolicy ?? 'skip',
      entries,
      warnings,
    });
    return { plan: { digest, entries, warnings }, operations };
  }

  private async planProjects(
    declarations: SetupBundle['projects'],
    {
      add,
      overwrite,
      warnings,
      takeBack,
      currentProjects,
      knownAgents,
      pinShared,
    }: {
      add: PlanEntries;
      overwrite: boolean;
      warnings: string[];
      takeBack: boolean;
      currentProjects: ReadonlySet<string>;
      knownAgents: Iterable<AgentOwnershipRef>;
      pinShared: boolean;
    },
  ): Promise<void> {
    const agentOwnership = [...knownAgents];
    const { projects } = this.owners;
    for (const {
      slug,
      name,
      description,
      goal,
      starterBrief,
      agents: refs,
    } of declarations) {
      const instructions = starterBrief?.trim() ? starterBrief : '';
      const update = {
        name,
        ...(description !== undefined ? { description } : {}),
        ...(goal !== undefined ? { goal } : {}),
        ...(starterBrief !== undefined ? { instructions } : {}),
        ...(refs !== undefined ? { agents: refs } : {}),
      };
      const listed = currentProjects.has(slug);
      const existing =
        overwrite && listed ? projects.getProject(slug) : undefined;
      const earlier = listed
        ? undefined
        : await this.earlierProject(slug, name, takeBack);
      if (earlier?.takesBack) warnings.push(earlier.sentence);
      const reason =
        (earlier && !earlier.takesBack ? earlier.sentence : undefined) ??
        this.pathAlias(currentProjects, slug) ??
        validateProjectAgentScope(
          { slug, agents: refs },
          { knownAgents: agentOwnership },
        )[0]?.message;
      add(
        {
          kind: 'project',
          name: slug,
          brief: {
            name,
            ...(goal !== undefined ? { goal: goal.trim() } : {}),
            ...(starterBrief !== undefined ? { instructions } : {}),
            replaces:
              !!existing &&
              ((!!existing.name && existing.name !== name) ||
                (!!existing.goal &&
                  goal !== undefined &&
                  existing.goal !== goal.trim()) ||
                (!!existing.instructions &&
                  starterBrief !== undefined &&
                  existing.instructions !== instructions)),
          },
        },
        listed,
        reason,
        () =>
          projects.createProject(
            {
              slug,
              ...update,
              ...(pinShared ? { defaultWorkspaceIsolation: 'shared' } : {}),
            },
            undefined,
            takeBack ? 'take-back' : 'chosen',
          ),
        () => projects.updateProject(slug, update),
        !!existing && !changes(existing, update),
      );
    }
  }

  /**
   * What a deleted Project of this short name left, in words. Nobody gets it by
   * accident: without `takeBack` the bundle isn't applied.
   */
  private async earlierProject(
    slug: string,
    name: string,
    takeBack: boolean,
  ): Promise<{ sentence: string; takesBack: boolean } | undefined> {
    const { shortNames } = this.owners.projects;
    if (!shortNames) return undefined;
    let remains: ShortNameRemains;
    try {
      remains = await shortNames.remains(slug);
    } catch {
      return {
        sentence: `Station can’t tell now what an earlier “${name}” left. Try again later.`,
        takesBack: false,
      };
    }
    if (remains.deleting)
      return {
        sentence: `An earlier “${name}” is still being deleted. Try again later.`,
        takesBack: false,
      };
    const sentence = describeShortNameRemains(name, remains);
    return sentence ? { sentence, takesBack: takeBack } : undefined;
  }

  private async planSkills(
    declarations: SetupBundle['skills'],
    {
      add,
      overwrite,
      currentSkills,
    }: {
      add: PlanEntries;
      overwrite: boolean;
      currentSkills: ReadonlyMap<string, SkillListing>;
    },
  ): Promise<void> {
    const { skills, homeDir } = this.owners;
    for (const skill of declarations) {
      const { name, tags, ...fields } = skill;
      const update = {
        name,
        ...fields,
        ...(tags !== undefined ? { tags: [...tags] } : {}),
      };
      const existing = currentSkills.get(name);
      const alias = !existing && skills.hasSkillNamedLike(name);
      const same =
        overwrite &&
        existing?.writable &&
        !changes(await skills.getSkill(name), update);
      add(
        { kind: 'skill', name },
        !!existing,
        alias
          ? 'A Skill holds an equivalent file name.'
          : existing && !existing.writable
            ? 'The existing Skill is read-only.'
            : undefined,
        async () => {
          const result = await skills.createLocalSkillIfAbsent(update, homeDir);
          if (!result.success) throw new Error('Skill already exists.');
        },
        async () => {
          const result = await skills.updateLocalSkill(name, update, homeDir);
          if (!result.success) throw new Error('Skill update refused.');
        },
        same,
      );
    }
  }

  private async planAgents(
    declarations: SetupBundle['agents'],
    {
      add,
      overwrite,
      currentAgents,
      knownProjects,
      knownSkills,
      assertCurrent,
    }: {
      add: PlanEntries;
      overwrite: boolean;
      currentAgents: ReadonlyMap<string, AgentOwnershipRef>;
      assertCurrent(): Promise<void>;
      knownProjects: ReadonlySet<string>;
      knownSkills: ReadonlySet<string>;
    },
  ): Promise<void> {
    const { agents, applyAgentConfigurationMutation } = this.owners;
    for (const agent of declarations) {
      const { slug, project, skills: refs } = agent;
      const listed = currentAgents.has(slug);
      const existing =
        overwrite && listed ? await agents.findAgent(slug) : undefined;
      const reason =
        slug === 'default' ||
        isStationAgentIdentity(slug) ||
        (listed && overwrite && (!existing || agents.isPluginOwnedAgent(slug)))
          ? 'The Agent identity is reserved or read-only.'
          : existing && project !== undefined && existing.project !== project
            ? 'An overwrite cannot move an existing Agent to another Project.'
            : project && !knownProjects.has(project)
              ? 'The Agent’s Project is missing.'
              : refs?.some((name) => !knownSkills.has(name))
                ? 'An Agent Skill reference is missing.'
                : undefined;
      const activation = {
        activationMode: 'defer' as const,
        resolveAgentSlug: () => slug,
      };
      add(
        {
          kind: 'agent',
          name: slug,
          ...(agent.tools ? { availableTools: agent.tools } : {}),
        },
        listed,
        reason,
        () =>
          applyAgentConfigurationMutation(async (beginMutation) => {
            this.assertEnabled();
            await assertCurrent();
            beginMutation();
            return agents.createAgent({ slug, ...agentSettings(agent) });
          }, activation),
        () =>
          applyAgentConfigurationMutation(async (beginMutation) => {
            this.assertEnabled();
            await assertCurrent();
            const current = await agents.findAgent(slug);
            if (
              !current ||
              agents.isPluginOwnedAgent(slug) ||
              (project !== undefined && project !== current.project)
            )
              throw new Error('Agent ownership changed.');
            const update = agentSettings(agent, current);
            if (!changes(current, update)) return current;
            this.assertEnabled();
            await assertCurrent();
            beginMutation();
            return agents.updateAgent(slug, update);
          }, activation),
        !!existing && !changes(existing, agentSettings(agent, existing)),
      );
    }
  }

  private planLayouts(
    declarations: SetupBundle['projects'],
    {
      add,
      overwrite,
      currentProjects,
    }: {
      add: PlanEntries;
      overwrite: boolean;
      currentProjects: ReadonlySet<string>;
    },
  ): void {
    const { layouts } = this.owners;
    for (const project of declarations) {
      if (!project.layouts?.length) continue;
      const existingLayouts = new Map(
        (currentProjects.has(project.slug)
          ? layouts.listLayouts(project.slug)
          : []
        ).map((layout) => [layout.slug, layout]),
      );
      for (const layout of project.layouts) {
        const { slug, name, description, type } = layout;
        const listed = existingLayouts.has(slug);
        const existing =
          overwrite && listed
            ? layouts.getLayout(project.slug, slug)
            : undefined;
        const update = {
          name,
          type,
          ...(description !== undefined ? { description } : {}),
        };
        const reason =
          this.pathAlias(existingLayouts, slug) ??
          (existing &&
          (existing.catalogContribution || Object.keys(existing.config).length)
            ? 'The existing Layout has destination-specific configuration.'
            : undefined);
        add(
          { kind: 'layout', name: slug, project: project.slug },
          listed,
          reason,
          () => this.createLayout(project.slug, layout),
          async () => {
            const revision = layouts.layoutRevision(project.slug, slug);
            if (
              revision.value.catalogContribution ||
              Object.keys(revision.value.config).length
            )
              throw new Error('Layout configuration changed.');
            await revision.replace({
              ...revision.value,
              ...update,
              updatedAt: new Date().toISOString(),
            });
          },
          !!existing && !changes(existing, update),
        );
      }
    }
  }

  private planSchedules(
    declarations: SetupBundle['schedules'],
    {
      add,
      currentSchedules,
      knownAgents,
      knownProjects,
      creator,
    }: {
      add: PlanEntries;
      currentSchedules: ReadonlyMap<string, SchedulerJob>;
      knownAgents: ReadonlyMap<string, AgentOwnershipRef>;
      knownProjects: ReadonlySet<string>;
      creator: SchedulerAutomationCreator;
    },
  ): void {
    const { scheduler } = this.owners;
    for (const schedule of declarations) {
      const { name, displayName, agent, target, prompt } = schedule;
      const existing = currentSchedules.get(name);
      const targetAgent = target?.agent ?? agent;
      const project = target?.workspace?.projectSlug;
      const existingSettings = existing && scheduleSettings(existing);
      const reason =
        existing &&
        (!sameOwner(existing.createdBy?.userId, creator.userId) ||
          (existing.target?.conversationId &&
            !sameDedicatedScheduleTarget(existing.target, target)) ||
          !existingSettings)
          ? 'The existing schedule belongs to another owner or has a nonportable target.'
          : target && !this.owners.dedicatedSchedulesAvailable
            ? 'Dedicated schedule targets are unavailable on this Station.'
            : targetAgent && !knownAgents.has(targetAgent)
              ? 'The schedule’s Agent target is missing.'
              : project && !knownProjects.has(project)
                ? 'The schedule’s Project target is missing.'
                : undefined;
      const update = {
        schedule: schedule.schedule,
        agent,
        prompt,
        ...(displayName !== undefined ? { displayName } : {}),
      };
      add(
        { kind: 'schedule', name },
        !!existing,
        reason,
        () =>
          scheduler.createJob({
            name,
            ...update,
            target,
            createdBy: creator,
            enabled: false,
          }),
        () =>
          scheduler.editJob(
            name,
            { ...update, target: target ?? null, enabled: false },
            existing,
          ),
        !!existingSettings &&
          !existing?.enabled &&
          !changes(existingSettings, update) &&
          (sameDedicatedScheduleTarget(existingSettings.target, target) ||
            (!existingSettings.target && !target)),
      );
    }
  }

  private pathAlias(
    records: ReadonlySet<string> | ReadonlyMap<string, unknown>,
    name: string,
  ): string | undefined {
    return !records.has(name) &&
      [...records.keys()].some(
        (key) => key.toLowerCase() === name.toLowerCase(),
      )
      ? 'A resource holds an equivalent file name.'
      : undefined;
  }

  private createLayout(
    project: string,
    layout: SetupBundleLayout,
  ): Promise<void> {
    const now = new Date().toISOString();
    return this.owners.layouts
      .projectRevision(project)
      .createLayout(layout.slug, {
        ...layout,
        projectSlug: project,
        config: {},
        id: randomUUID(),
        createdAt: now,
        updatedAt: now,
      });
  }
}
