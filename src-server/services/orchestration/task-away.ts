import { createHash } from 'node:crypto';
import type {
  ProjectSupervisionIntent,
  TaskAwayView,
} from '@kontourai/station-contracts/project-supervision';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { taskPlan } from '@kontourai/station-contracts/task-review';
import { sameOwner } from '../identity/operator-owner.js';
import type { EventStore } from './event-store.js';
import type { ProjectSupervisionStore } from './project-supervision.js';

export type TaskPlanRead = (
  taskId: string,
  request: Request,
) => Promise<{ kind: string; revision?: string; text?: string }> | undefined;

/** A handoff limits coordinator wakes. It never confers execution authority. */
export function createTaskAway(input: {
  events: EventStore;
  store: ProjectSupervisionStore;
  readPlan?: TaskPlanRead;
  sourceBinding(task: TaskRecord): string | undefined;
  sourceGrant(task: TaskRecord): string;
  currentSession(conversation: string): string;
  owner(session: string): string | undefined;
  active(session: string): boolean;
}) {
  const { events, store } = input;
  const memory = events.taskMemoryStore();
  const read = (task: TaskRecord, owner: string) => {
    const incarnation = { taskId: task.id, taskCreatedAt: task.createdAt };
    const questions = memory
      .listOpenQuestions(incarnation)
      .map(({ record }) => record.text);
    const designation = events.coordinatorStore().designation(owner);
    const conversation =
      task.sessionId &&
      (events.conversationForSession(task.sessionId)?.conversationId ??
        task.sessionId);
    const lead = conversation && input.currentSession(conversation);
    const coordinator =
      designation && input.currentSession(designation.conversationId);
    const source = input.sourceBinding(task);
    const planRevision = store.planRevision(task.projectId, task.id);
    const revision = createHash('sha256')
      .update(
        JSON.stringify([
          task.projectId,
          task.id,
          task.createdAt,
          task.title,
          task.description,
          task.agentId,
          task.createdBy,
          owner,
          lead,
          source,
          input.sourceGrant(task),
          designation?.conversationId,
          designation?.designatedAt,
          planRevision,
        ]),
      )
      .digest('hex');
    let blocked: string | undefined;
    // readTaskView returns the stored Task. Only the API projection adds automation.
    const automated = task.createdBy === 'automation-rule' || !!task.automation;
    if (!task.sessionId && !automated)
      blocked = 'Handoff requires a Task started with Dispatch.';
    else if (
      !lead ||
      !source ||
      automated ||
      !sameOwner(input.owner(lead), owner)
    )
      blocked = 'Start a lead chat for this Task in your own workspace.';
    else if (
      !designation ||
      !coordinator ||
      conversation === designation.conversationId ||
      !sameOwner(input.owner(coordinator), owner)
    )
      blocked = 'Choose a separate chat as your coordinator.';
    else if (!['in_progress', 'verification', 'review'].includes(task.status))
      blocked = 'This Task needs to be in progress or in review.';
    else if (questions.length)
      blocked = 'Answer the open questions in Plan first.';
    return {
      revision,
      planRevision,
      blocked,
      questions,
      conversation,
      lead,
      designation,
      coordinator,
      incarnation,
    };
  };
  return {
    current(
      task: TaskRecord,
      intent: Pick<ProjectSupervisionIntent, 'ownerUserId' | 'away'>,
    ) {
      if (!intent.away) return true;
      const current = read(task, intent.ownerUserId);
      return !current.blocked && current.revision === intent.away.revision;
    },
    async view(
      task: TaskRecord,
      owner: string,
      request: Request,
      mayRead: (conversationId: string) => boolean,
    ): Promise<TaskAwayView> {
      const document = await input.readPlan?.(task.id, request);
      const state = read(task, owner);
      const { lead, coordinator, designation, incarnation, conversation } =
        state;
      const view: TaskAwayView = {
        questions: state.questions,
        decisions: memory
          .listStandingRecords(incarnation)
          .decisions.map((record) => record.text),
        summary: memory.readSummary(incarnation)?.text,
        working:
          !!lead &&
          !!conversation &&
          mayRead(conversation) &&
          input.active(lead),
      };
      if (
        document?.kind !== 'available' ||
        typeof document.text !== 'string' ||
        document.revision !== state.planRevision
      )
        return {
          ...view,
          blocked: 'Reload the saved plan before handing off.',
        };
      const source = document.text || task.description;
      if (source.length > 16000)
        return {
          ...view,
          blocked: 'Shorten the plan to 16,000 characters to hand it off.',
        };
      const { goal, checklist } = taskPlan(source);
      const readableLead = lead && conversation && mayRead(conversation);
      const readableCoordinator =
        coordinator && designation && mayRead(designation.conversationId);
      return {
        ...view,
        blocked:
          state.blocked ??
          (!readableLead || !readableCoordinator
            ? 'Check access to both chats.'
            : !goal || !checklist.length
              ? 'Add a goal and a Done when list in Plan.'
              : undefined),
        plan: {
          revision: state.revision,
          goal,
          requirements: checklist.map((item) => item.text),
          lead: readableLead
            ? (events.conversationTitle([conversation, lead]) ??
              task.agentId ??
              lead)
            : 'Unavailable',
          coordinator: readableCoordinator
            ? (events.conversationTitle([
                designation.conversationId,
                coordinator,
              ]) ?? designation.conversationId)
            : 'Unavailable',
        },
      };
    },
  };
}
