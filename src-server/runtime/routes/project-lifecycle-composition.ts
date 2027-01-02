/**
 * #5069 / #5070: composes Project lifecycle (Pause, Archive) and Project
 * schedules from the runtime's own services.
 *
 * - The lifecycle service is registered as an orchestration turn admission,
 *   so every turn in a paused or archived Project's chats is refused, and it
 *   interrupts through `OrchestrationService.interruptTurn`.
 * - The scheduler reads which Projects hold their schedules from the same
 *   records (`projectHold`).
 * - A Project job's run becomes a Task in its Project (`ScheduledProjectRuns`),
 *   acting as the job's creator (#5126).
 */
import { isStationEngine } from '@kontourai/station-contracts/connection';
import type { AgentService } from '../../services/agents/agent-service.js';
import type { FeaturePreviewRegistry } from '../../services/feature-previews/feature-preview-registry.js';
import {
  type BooleanSettingSwitch,
  booleanSettingSwitch,
} from '../../services/feature-previews/retired-preview-choices.js';
import type { EventStore } from '../../services/orchestration/event-store.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import { ProjectLifecycleService } from '../../services/projects/project-lifecycle-service.js';
import type { ProjectService } from '../../services/projects/project-service.js';
import type { AuthoredTaskDispatcher } from '../../services/projects/task-dispatcher.js';
import type { AuthoredTaskGraph } from '../../services/projects/task-graph-service.js';
import type { ScheduledProjectHold } from '../../services/scheduling/builtin-scheduler.js';
import type { ScheduledConversationRunner } from '../../services/scheduling/scheduled-conversation-runs.js';
import { ScheduledProjectRuns } from '../../services/scheduling/scheduled-project-runs.js';
import type { Logger } from '../../utils/logger.js';
import { runWithUnattendedPrincipal } from '../agents/unattended-principal-context.js';

export function composeProjectLifecycle(context: {
  featurePreviews: FeaturePreviewRegistry;
  configLoader: Parameters<typeof booleanSettingSwitch>[0];
  projectService: Pick<
    ProjectService,
    'getProject' | 'listProjects' | 'setProjectLifecycle'
  >;
  orchestrationService: Pick<
    OrchestrationService,
    | 'listActiveTurnThreadIds'
    | 'resolveSessionProjectSlug'
    | 'interruptTurn'
    | 'registerTurnAdmission'
  >;
}): {
  lifecycle: ProjectLifecycleService;
  projectHold: ScheduledProjectHold;
  /** Gates creating, proposing and running Project schedules. */
  schedulesSetting: BooleanSettingSwitch;
} {
  // The default-off `projectSchedules` setting replaced its preview.
  const schedulesSetting = booleanSettingSwitch(
    context.configLoader,
    'projectSchedules',
  );
  // Clients from before the retirement, and current ones, offer Project
  // schedules only while this entry reads as on.
  context.featurePreviews.keepGraduated({
    id: 'project-schedules',
    label: 'Project schedules',
    description:
      'Now a setting in Settings → Agent runs. This switch can no longer be changed.',
    enabled: () => schedulesSetting.enabled(),
  });
  const service = context.orchestrationService;
  const lifecycle = new ProjectLifecycleService({
    readProject: (slug) => context.projectService.getProject(slug),
    listProjects: () => context.projectService.listProjects(),
    writeLifecycle: (slug, next) =>
      context.projectService.setProjectLifecycle(slug, next),
    listActiveTurnThreadIds: () => service.listActiveTurnThreadIds(),
    resolveSessionProjectSlug: (threadId) =>
      service.resolveSessionProjectSlug(threadId),
    interruptTurn: (threadId) => service.interruptTurn(threadId),
  });
  service.registerTurnAdmission((input) => lifecycle.admitTurn(input));
  const projectHold: ScheduledProjectHold = {
    snapshot: () => {
      const projects = context.projectService.listProjects();
      const heldIds = lifecycle.heldProjectIds(projects);
      const ids = new Set<string>();
      const heldSlugs = new Set<string>();
      for (const project of projects) {
        ids.add(project.id);
        if (heldIds.has(project.id)) heldSlugs.add(project.slug);
      }
      return { ids, heldIds, heldSlugs };
    },
    projectExists: (projectId) =>
      context.projectService
        .listProjects()
        .some((project) => project.id === projectId),
    // Read at each claim: turning the setting off holds every Project job
    // (none is claimed, and Run now is refused) until it is on again.
    projectRunsEnabled: () => schedulesSetting.enabled(),
  };
  return { lifecycle, projectHold, schedulesSetting };
}

export function composeScheduledProjectRuns(context: {
  agentService: Pick<AgentService, 'listAgents'>;
  projectService: Pick<ProjectService, 'listProjects' | 'getProject'>;
  taskGraphService: Pick<AuthoredTaskGraph, 'by'>;
  taskDispatcher: AuthoredTaskDispatcher;
  eventStore: Pick<EventStore, 'conversationForSession' | 'taskMemoryStore'>;
  conversationRuns: ScheduledConversationRunner;
  /** #5126: whether a job's creator holds `execute` in the Project now. */
  creatorMayRunInProject(creatorId: string, projectId: string): boolean;
  /** Whether a job's creator is the Station owner (see the runner). */
  creatorIsStationOwner?(creatorId: string): boolean;
  logger: Logger;
}): ScheduledProjectRuns {
  return new ScheduledProjectRuns({
    createTask: (input, key, author) => {
      // Jobs and grants name the stable Project id. The Task workspace
      // opens by slug, which another Project can reuse after deletion.
      const project = context.projectService
        .listProjects()
        .find((candidate) => candidate.id === input.projectId);
      if (!project) throw new Error('The scheduled Project is unavailable.');
      return context.taskGraphService
        .by(author)
        .createTaskIdempotent(
          { ...input, projectId: project.slug, createdBy: 'scheduled-job' },
          'scheduled-job',
          key,
          undefined,
          () =>
            context.projectService.getProject(project.slug).id ===
            input.projectId,
        );
    },
    dispatchTask: ({ taskId, agentId, principal, owner, author, signal }) =>
      runWithUnattendedPrincipal(principal, principal.runId, async () => {
        // The catalog includes virtual Agents and the built-in Agent's
        // current engine binding. Its name alone cannot tell us the engine.
        const agent = await context.agentService
          .listAgents()
          .then((agents) => agents.find((entry) => entry.slug === agentId))
          .catch(() => undefined);
        if (!agent)
          return {
            kind: 'failed' as const,
            reason: 'The scheduled Agent is unavailable.',
          };
        return context.taskDispatcher.dispatch(taskId, {
          author,
          agentId,
          sourceSurface: 'scheduled-job',
          // A schedule acts for no request: it may not grant full access.
          fullAccessGrant: null,
          // #5126: the Session belongs to the job's creator and acts as
          // recorded: a person's job for that person, a verified agent's
          // for its owner (`verified-bound`), an unverified agent's for no
          // one (`unattributed-agent`). Its Station-control caller, Project
          // role and scope follow from that owner.
          ownerUserId: owner.userId,
          ...(owner.ownerAttribution
            ? { ownerAttribution: owner.ownerAttribution }
            : {}),
          signal,
          // Station's engine has no per-start approval setting. Pin the
          // provider so a rebind cannot start another engine without Ask.
          // An Agent on it names no engine, or names Station itself.
          ...(isStationEngine(agent.execution?.agentConnectionId ?? 'station')
            ? { provider: 'station-agent' }
            : { runtimeConfig: { modelOptions: { approvalMode: 'ask' } } }),
        });
      }),
    creatorMayRunInProject: context.creatorMayRunInProject,
    ...(context.creatorIsStationOwner
      ? { creatorIsStationOwner: context.creatorIsStationOwner }
      : {}),
    conversationForSession: (sessionId) =>
      context.eventStore.conversationForSession(sessionId)?.conversationId,
    conversationRuns: context.conversationRuns,
    recordSummary: ({ projectId, taskId, taskCreatedAt, sessionId, text }) => {
      const store = context.eventStore.taskMemoryStore();
      const current = store.readSummary({ taskId, taskCreatedAt });
      const result = store.updateSummary({
        taskId,
        taskCreatedAt,
        projectId,
        author: { kind: 'session', sessionId },
        text,
        baseRevision: current?.revision ?? 0,
      });
      if (result.kind !== 'updated')
        context.logger.warn('Scheduled run summary was not recorded', {
          taskId,
          outcome: result.kind,
        });
    },
  });
}
