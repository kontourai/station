/**
 * How the runtime composes what an agent schedules for itself (wake-ups) and
 * proposes (scheduled jobs): the person behind a UI request, the fire-time
 * scope decision, the delivery onto the conversation's inbox, the routes and
 * the scheduler's proposal approval. Kept out of `runtime-routes.ts` so the
 * production wiring itself is what the authority tests drive.
 */
import type {
  ConversationAutomation,
  ConversationUsageLimitResume,
} from '@kontourai/station-contracts/agent-schedule';
import type { RunSummary } from '@kontourai/station-contracts/runs';
import type {
  SchedulerAutomationCreator,
  SchedulerAutomationTarget,
  SchedulerJob,
  SchedulerLogEntry,
} from '@kontourai/station-contracts/scheduler';
import type { TenantExecutionContext } from '@kontourai/station-contracts/tenancy';
import type { Context } from 'hono';
import type {
  AutomationJobAdmission,
  AutomationTargetAdmission,
  JobProposalApproval,
  JobTakeOver,
} from '../../routes/operations/scheduler.js';
import {
  type AgentScheduleActor,
  type AgentSchedulePerson,
  type AgentScheduleRoutesDeps,
  createJobProposalApproval,
  personMayEnd,
} from '../../routes/orchestration/agent-schedule.js';
import type {
  AutomationProposalOperator,
  AutomationProposalRoutesDeps,
} from '../../routes/orchestration/automation-proposals.js';
import {
  isOperatorAtHostNotAgent,
  requestMayBeAnAgent,
} from '../../security/coding-authority.js';
import { isNarrowedDeviceRequest } from '../../security/narrowed-operator-device.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import {
  type AutomationProposalStore,
  agentDefinitionDigest,
  automationProposalForSurface,
} from '../../services/automation/automation-proposals.js';
import type { SteppedEngineCheck } from '../../services/automation/stepped-engine.js';
import { isOperatorOwner } from '../../services/identity/operator-owner.js';
import {
  type AgentScheduleStore,
  AgentWakeUpDelivery,
  type WakeUpRecord,
} from '../../services/orchestration/agent-schedule.js';
import type { SessionReadScope } from '../../services/orchestration/orchestration-service.js';
import {
  SOMEBODY_ELSES_PART_CODE,
  SOMEBODY_ELSES_PART_COPY,
} from '../../services/orchestration/somebody-elses-part.js';
import type { ThreadInboxDelivery } from '../../services/orchestration/thread-inbox.js';
import type { ProjectPrincipalAction } from '../../services/projects/project-principal-permission.js';
import { stationControlScopeRefusal } from '../../tools/station-control-policy.js';
import { callerActsForRecordedOwner } from '../../tools/station-control-shared.js';
import { errorMessage } from '../../utils/error-message.js';
import type {
  StationControlDispatchScope,
  StationControlResolvedDispatchTarget,
} from '../mcp/station-control-dispatch-scope.js';

/** The orchestration reads the composition needs, and nothing else. */
export interface AgentScheduleOrchestrationReads {
  canUserReadConversation(
    conversationId: string,
    authority: SessionReadScope,
  ): boolean;
  canUserMutateSession(
    threadId: string,
    userId: string | undefined,
    tenant: TenantExecutionContext | undefined,
    narrowed: boolean,
  ): boolean;
  canUserEndSession(
    threadId: string,
    userId: string | undefined,
    tenant: TenantExecutionContext | undefined,
    narrowed: boolean,
  ): boolean;
  ownerWritesInSomebodyElses(
    threadId: string,
    userId: string | undefined,
  ): boolean;
  currentConversationSessionId(conversationId: string): string;
  readUsageLimitRecovery(threadId: string): Promise<
    | {
        readonly outcome: string;
        readonly dueAt?: string;
        readonly autoResume?: boolean;
      }
    | null
    | undefined
  >;
}

export interface AgentScheduleCompositionDeps {
  readonly store: AgentScheduleStore | undefined;
  /**
   * Whether a stored principal id is the operator's: the operator, a device
   * of theirs, or a removed one (`isOperatorOwnerId`). A job one of the
   * operator's devices made stays the operator's. Absent: ids compare exactly.
   */
  readonly isOperatorOwnerId?: (principalId: string) => boolean;
  /** The Agent that answers in a chat, by its public id, if Station knows. */
  agentOfConversation?(conversationId: string): Promise<string | undefined>;
  /** Absent (hosted, or it could not start): check-backs are unavailable. */
  readonly threadInbox: Pick<ThreadInboxDelivery, 'submit'> | undefined;
  readonly scope: StationControlDispatchScope | undefined;
  readonly orchestration: AgentScheduleOrchestrationReads;
  /** A hosted Station: no scheduler, so no proposals. */
  readonly hosted: boolean;
  isInternalRequest(request: Request): boolean;
  /** The request's principal is current (not revoked or signed out). */
  isRequestPrincipalCurrent(request: Request): boolean;
  /** The person's user id for a current UI request. */
  requestUserId(c: Context): string;
  readAuthorityFor(c: Context, userId: string): SessionReadScope;
  tenantFor(c: Context): TenantExecutionContext | undefined;
  /** Who a dispatch from this request would act as (`resolveDispatchActor`). */
  dispatchActor(c: Context): AgentScheduleActor;
  /** The Project an Agent belongs to (`undefined`: global); throws when none. */
  agentProject(agentSlug: string): Promise<string | undefined>;
  /** #5070: whether a job proposal may name a Project. */
  projectSchedulesEnabled?(): boolean;
  readProposalReceipt?(
    proposalId: string,
    personId: string,
    key: string,
  ): { name: string; jobId: string } | undefined;
  projectExists?(projectId: string): boolean;
  principalMayInProject?(
    principalId: string,
    projectId: string,
    action: ProjectPrincipalAction,
  ): boolean;
  /**
   * The automations whose runs land in a conversation. Absent (hosted, no
   * scheduler): the chat's schedule lists none.
   */
  conversationAutomations?(
    conversationId: string,
    context: Context,
  ): Promise<readonly ConversationAutomation[]>;
  /** #4830: agent-proposed Automation sources and rules. */
  readonly automationProposals?: AutomationProposalCompositionDeps;
  readonly logger: {
    warn(message: string, meta?: Record<string, unknown>): void;
  };
  now?: () => number;
}

/** What #4830's proposals need beyond the schedule's own reads. */
export interface AutomationProposalCompositionDeps {
  /** Absent (hosted, or no event store): proposals are unavailable. */
  readonly store: AutomationProposalStore | undefined;
  readonly automations: AutomationProposalRoutesDeps['automations'];
  /** The slug of the Project with this `ProjectConfig.id`, if any. */
  projectSlugForId(projectId: string): string | undefined;
  projectName(projectId: string): string | undefined;
  /**
   * The Agent's whole stored definition, read once per check; its `project`
   * is the Agent's own Project slug. Throws when there is no such Agent.
   */
  agentDefinition(agentSlug: string): Promise<{ readonly project?: string }>;
  agentIncarnation(agentSlug: string, initialize: boolean): string | undefined;
  withAgentIdentity<T>(operation: () => Promise<T>): Promise<T>;
  /** `proposingTurnId` over the Session's inferred calling turn (#4882). */
  proposingTurn(sessionId: string): string | undefined;
  untrustedContent(conversationId: string): Promise<boolean>;
  operator(request: Request): Promise<AutomationProposalOperator | undefined>;
  /** #5869: whether the `automation-steps` preview is on; absent means off. */
  stepsEnabled?(): boolean;
  observationsPreview?: AutomationProposalRoutesDeps['observationsPreview'];
  actionsPreview?: AutomationProposalRoutesDeps['actionsPreview'];
  newItemsPreview?: AutomationProposalRoutesDeps['newItemsPreview'];
  conversationSessionIds?: AutomationProposalRoutesDeps['conversationSessionIds'];
  ruleChatRefusal?: AutomationProposalRoutesDeps['ruleChatRefusal'];
  /** #5869: whether a rule's Agent runs on an engine that may run steps. */
  steppedEngine?: SteppedEngineCheck;
}

/** The conversation a recorded wake-up belongs to; the guard's read. */
export function agentWakeUpConversation(
  store: AgentScheduleStore | undefined,
  wakeUpId: string,
): string | undefined {
  return store?.wakeUp(wakeUpId)?.conversationId;
}

export interface AgentScheduleComposition {
  /** What `createAgentScheduleRoutes` is mounted with. */
  readonly routeDeps: AgentScheduleRoutesDeps;
  readonly jobProposals: JobProposalApproval;
  /** The scheduler create/edit routes' rule for a job `target`. */
  readonly admitAutomationTarget: AutomationTargetAdmission;
  /** #2377 slice D: who an untargeted job created by this request runs as. */
  readonly jobOwner: (c: Context) => SchedulerAutomationCreator | undefined;
  maySetProjectJob(projectId: string, creatorId: string): boolean;
  /** Whether a request acts for the Station's owner: they, or their Agent. */
  readonly actsForOwner: (c: Context) => boolean;
  /** The owner in person takes over a job that won't run. */
  readonly mayTakeOver: (c: Context) => boolean;
  readonly takeOver: JobTakeOver;
  /** The scheduler routes' rule for acting on a job with a stored target. */
  readonly admitAutomationJob: AutomationJobAdmission;
  readonly mayReadAutomationRun: (
    c: Context,
    job: SchedulerJob,
    run: Pick<SchedulerLogEntry, 'jobId' | 'runTarget'>,
  ) => boolean;
  readonly mayReadAutomationJob: (
    c: Context,
    job: import('@kontourai/station-contracts/scheduler').SchedulerJob,
  ) => boolean;
  scheduleRunReadFilter(
    c: Context,
    jobs: readonly SchedulerJob[],
  ): (run: RunSummary) => boolean;
  readonly delivery: AgentWakeUpDelivery | undefined;
  /** What `createAutomationProposalRoutes` is mounted with. */
  readonly automationProposalRouteDeps: AutomationProposalRoutesDeps;
  /** For the guard's `wake-up-stays-in-own-conversation` rule. */
  wakeUpConversation(wakeUpId: string): string | undefined;
  person(c: Context): AgentSchedulePerson | undefined;
}

/**
 * The scope rule decided again when a wake-up fires, for the conversation
 * as it is now and the caller as it was recorded. A person's approval
 * answers the `host` refusal it was approved for; anything else refuses.
 */
export function admitWakeUpAtFire(
  scope: StationControlDispatchScope | undefined,
  record: WakeUpRecord,
): boolean {
  if (!record.caller) return false;
  const refusal = stationControlScopeRefusal(
    record.caller,
    scope?.target({
      kind: 'conversation',
      conversationId: record.conversationId,
      remote: false,
    }),
  );
  if (!refusal) return true;
  return refusal.reason === 'host' && record.approvedBy !== undefined;
}

const TARGET_OUT_OF_SCOPE = {
  ok: false,
  status: 403,
  code: 'automation_target_out_of_scope',
  error: 'An agent may only run an automation in its own conversation.',
} as const;

/**
 * Who may point an automation at a conversation, and as whom its runs act.
 *
 * - An agent's request (Station's internal principal): only its own
 *   conversation, and its runs act as the agent's dispatch actor (its user,
 *   owner attribution and principal), never stronger. A dedicated
 *   conversation is a person's choice. The guard's
 *   `automation-target-stays-in-own-conversation` rule refuses the same
 *   first; this repeats it at the route.
 * - A person: one who may send to the conversation now, the same rule the
 *   inbox applies again when each run is placed. Its runs act as the person.
 */
function admitAutomationTargetFor(
  deps: Pick<AgentScheduleCompositionDeps, 'dispatchActor'>,
  person: (c: Context) => AgentSchedulePerson | undefined,
): AutomationTargetAdmission {
  return (c, target: SchedulerAutomationTarget) => {
    if (requestMayBeAnAgent(c.req.raw)) {
      const authority = stationControlRequestAuthority(c.req.raw);
      if (authority?.kind !== 'caller') return TARGET_OUT_OF_SCOPE;
      const own = authority.caller.conversationId ?? authority.caller.sessionId;
      if (target.kind !== 'conversation' || target.conversationId !== own)
        return TARGET_OUT_OF_SCOPE;
      const actor = deps.dispatchActor(c);
      return {
        ok: true,
        createdBy: {
          userId: actor.userId,
          ...(actor.principal ? { principal: actor.principal } : {}),
          ...(actor.ownerAttribution
            ? { ownerAttribution: actor.ownerAttribution }
            : {}),
        },
      };
    }
    const requester = person(c);
    if (!requester)
      return {
        ok: false,
        status: 403,
        code: 'automation_target_person_required',
        error: 'Sign in again to choose where this automation runs.',
      };
    if (
      target.kind === 'conversation' &&
      requester.writesInSomebodyElses?.(target.conversationId)
    )
      return {
        ok: false,
        status: 403,
        code: SOMEBODY_ELSES_PART_CODE,
        error: SOMEBODY_ELSES_PART_COPY,
      };
    if (
      target.kind === 'conversation' &&
      !requester.mayMutate(target.conversationId)
    )
      return {
        ok: false,
        status: 404,
        code: 'automation_target_not_found',
        error: 'Conversation not found.',
      };
    return {
      ok: true,
      createdBy: {
        userId: requester.userId,
        // RD-1: runs keep the standing of the device that created them.
        ...(isNarrowedDeviceRequest(c.req.raw)
          ? { standing: 'narrowed' as const }
          : {}),
      },
    };
  };
}

/**
 * #2377 slice D: who an untargeted job's runs act as. An agent's request
 * records its dispatch actor, as a targeted automation does; a person's
 * records that person. Neither resolved: no owner.
 */
function jobOwnerFor(
  deps: Pick<AgentScheduleCompositionDeps, 'dispatchActor'>,
  person: (c: Context) => AgentSchedulePerson | undefined,
): (c: Context) => SchedulerAutomationCreator | undefined {
  return (c) => {
    if (requestMayBeAnAgent(c.req.raw)) {
      if (stationControlRequestAuthority(c.req.raw)?.kind !== 'caller')
        return undefined;
      const actor = deps.dispatchActor(c);
      return {
        userId: actor.userId,
        ...(actor.principal ? { principal: actor.principal } : {}),
        ...(actor.ownerAttribution
          ? { ownerAttribution: actor.ownerAttribution }
          : {}),
      };
    }
    const requester = person(c);
    return requester
      ? {
          userId: requester.userId,
          // RD-1: runs keep the standing of the device that created them.
          ...(isNarrowedDeviceRequest(c.req.raw)
            ? { standing: 'narrowed' as const }
            : {}),
        }
      : undefined;
  };
}

/**
 * Who may edit, run, enable, disable or delete an existing automation that
 * targets a conversation, decided on its STORED target: its runs act as the
 * stored creator there, so a change by anyone who could not send to that
 * conversation would put words in someone else's chat.
 *
 * - An agent: only an automation targeting its own conversation (never a
 *   dedicated one, which is a person's).
 * - A person: one who may send to the target conversation now, or, to pause
 *   or delete it, one who may end what goes there; for a dedicated target whose conversation has not started yet, only its
 *   creator.
 */
function admitAutomationJobFor(
  person: (c: Context) => AgentSchedulePerson | undefined,
  sameOwner: SameOwner,
  isOwner: (principalId: string) => boolean,
): AutomationJobAdmission {
  return (c, job, ending = false) => {
    const conversationId = job.target?.conversationId;
    const owner = job.createdBy?.userId;
    if (requestMayBeAnAgent(c.req.raw)) {
      const authority = stationControlRequestAuthority(c.req.raw);
      if (authority?.kind !== 'caller') return TARGET_OUT_OF_SCOPE;
      // #2377 slice D: an untargeted job's runs act as its owner, so only
      // an agent acting for that same person may change or run it.
      if (!job.target)
        return owner !== undefined &&
          sameOwner(authority.caller.principal?.id, owner)
          ? { ok: true }
          : TARGET_OUT_OF_SCOPE;
      const own = authority.caller.conversationId ?? authority.caller.sessionId;
      return job.target?.kind === 'conversation' && conversationId === own
        ? { ok: true }
        : TARGET_OUT_OF_SCOPE;
    }
    const requester = person(c);
    if (!requester)
      return {
        ok: false,
        status: 403,
        code: 'automation_target_person_required',
        error: 'Sign in again to change this automation.',
      };
    // One that won't run is the owner's to sort out, wherever it was to land.
    if (job.wontRun && isOwner(requester.userId))
      return { ok: true, operatorOverride: true };
    // #2377 slice D, owner decision 2026-11-16: the operator in person (the
    // operator credential or home-possession, never an agent, never an owner
    // device) may manage ANY owned untargeted job. Its runs still act as the
    // job's recorded owner, never as the operator.
    if (
      conversationId === undefined &&
      !sameOwner(requester.userId, job.createdBy?.userId) &&
      !job.target &&
      isOperatorAtHostNotAgent(c.req.raw)
    )
      return { ok: true, operatorOverride: true };
    const allowed =
      conversationId !== undefined
        ? ending
          ? personMayEnd(requester, conversationId)
          : requester.mayMutate(conversationId)
        : sameOwner(requester.userId, owner);
    return allowed
      ? { ok: true }
      : {
          ok: false,
          status: 404,
          code: 'automation_not_found',
          error: 'Automation not found.',
        };
  };
}

/** Whether two stored principal ids are the same owner. */
type SameOwner = (a: string | undefined, b: string | undefined) => boolean;

export function composeAgentSchedule(
  deps: AgentScheduleCompositionDeps,
): AgentScheduleComposition {
  // RD-2: the operator's devices, current or removed, are the operator; a
  // person's id matches only itself.
  const sameOwner: SameOwner = (a, b) =>
    a !== undefined &&
    b !== undefined &&
    (a === b ||
      (deps.isOperatorOwnerId?.(a) === true &&
        deps.isOperatorOwnerId?.(b) === true));
  // A recorded id, not request authority: the shared answer for whose it is.
  const isOwner = (principalId: string) =>
    isOperatorOwner(principalId) ||
    deps.isOperatorOwnerId?.(principalId) === true;
  const person = (c: Context): AgentSchedulePerson | undefined => {
    if (!deps.isRequestPrincipalCurrent(c.req.raw)) return undefined;
    const userId = deps.requestUserId(c);
    const readAuthority = deps.readAuthorityFor(c, userId);
    const tenant = deps.tenantFor(c);
    const service = deps.orchestration;
    return {
      userId,
      // The conversation, not one Session of it: every Session of its
      // lineage must be readable.
      mayRead: (conversationId) =>
        service.canUserReadConversation(conversationId, readAuthority),
      writesInSomebodyElses: (conversationId) =>
        service.ownerWritesInSomebodyElses(conversationId, userId),
      mayMutate: (conversationId) =>
        service.canUserMutateSession(
          service.currentConversationSessionId(conversationId),
          userId,
          tenant,
          isNarrowedDeviceRequest(c.req.raw),
        ),
      mayEnd: (conversationId) =>
        service.canUserEndSession(
          service.currentConversationSessionId(conversationId),
          userId,
          tenant,
          isNarrowedDeviceRequest(c.req.raw),
        ),
    };
  };
  const jobOwner = jobOwnerFor(deps, person);
  const actsForOwner = (c: Context) => {
    const actor = jobOwner(c);
    return actor !== undefined && isOwner(actor.userId);
  };
  const takeOverOwner = (c: Context) => {
    if (requestMayBeAnAgent(c.req.raw) || isNarrowedDeviceRequest(c.req.raw))
      return undefined;
    const requester = person(c);
    return requester && isOwner(requester.userId) ? requester : undefined;
  };
  const takeOver: JobTakeOver = async (c, job) => {
    const requester = takeOverOwner(c);
    if (!requester) return { refused: 'not-the-owner' };
    const owner = { userId: requester.userId };
    const target = job.target;
    if (!target) return { owner };
    // Its own chat was somebody else's too, so it gets a new one.
    if (target.kind === 'dedicated') {
      const { conversationId: _theirs, ...fresh } = target;
      return { owner, runTarget: fresh };
    }
    if (requester.mayMutate(target.conversationId)) return { owner };
    const agent = await deps
      .agentOfConversation?.(target.conversationId)
      .catch(() => undefined);
    return agent
      ? { owner, runTarget: { kind: 'dedicated', agent } }
      : { refused: 'agent-unknown' };
  };
  const maySetProjectJob = (projectId: string, creatorId: string) =>
    deps.projectExists?.(projectId) === true &&
    deps.principalMayInProject?.(creatorId, projectId, 'execute') === true;
  const mayViewProjectJob = (c: Context, projectId: string) => {
    if (requestMayBeAnAgent(c.req.raw)) return false;
    const requester = person(c);
    return (
      !!requester &&
      (isOperatorAtHostNotAgent(c.req.raw) ||
        deps.principalMayInProject?.(requester.userId, projectId, 'view') ===
          true)
    );
  };
  // Approves a restart cut short are open again, with or without an inbox.
  // Synchronous, before any route is served, and bounded by this start
  // time, so it can never undo an Approve this process claimed.
  if (deps.store) {
    const startedAt = deps.now?.() ?? Date.now();
    try {
      const reopened = deps.store.reopenInterruptedApprovals(
        startedAt,
        startedAt,
      );
      if (reopened > 0)
        deps.logger.warn('reopened job proposals a restart left approving', {
          count: reopened,
        });
    } catch (error) {
      deps.logger.warn('could not reopen interrupted job proposal approvals', {
        error: errorMessage(error),
      });
    }
  }
  const inbox = deps.threadInbox;
  const delivery =
    inbox && deps.store
      ? new AgentWakeUpDelivery({
          store: deps.store,
          admit: (record) => admitWakeUpAtFire(deps.scope, record),
          submit: (input) => inbox.submit(input),
          logger: deps.logger,
          ...(deps.now ? { now: deps.now } : {}),
        })
      : undefined;
  const jobAgentTarget = async (
    agentSlug: string,
    ownerId: string | undefined,
  ): Promise<StationControlResolvedDispatchTarget | undefined> => {
    if (ownerId === undefined) return undefined;
    const project = await deps.agentProject(agentSlug);
    if (project === undefined)
      return { ownerId, scope: { kind: 'global' }, host: false, remote: false };
    return deps.scope?.target({
      kind: 'new',
      ownerId,
      projectSlug: project,
      remote: false,
    });
  };
  const proposals = deps.automationProposals;
  const proposalStore = deps.hosted ? undefined : proposals?.store;
  if (proposalStore) {
    const startedAt = deps.now?.() ?? Date.now();
    try {
      const automations = proposals?.automations;
      // An object an interrupted Confirm created is adopted; otherwise the
      // proposal is open again. Unreadable configuration reconciles nothing.
      const configuration = automations?.read();
      const settled = configuration
        ? proposalStore.reconcileInterrupted(
            startedAt,
            startedAt,
            (createdId) =>
              configuration.sources.some(({ id }) => id === createdId) ||
              configuration.rules.some(({ id }) => id === createdId),
          )
        : { confirmed: 0, reopened: 0 };
      if (settled.confirmed + settled.reopened > 0)
        deps.logger.warn(
          'settled automation proposals a restart left confirming',
          settled,
        );
    } catch (error) {
      deps.logger.warn('could not reopen interrupted automation proposals', {
        error: errorMessage(error),
      });
    }
  }
  /**
   * #4830: the Project/Agent pair resolved when the proposing chat could
   * start work for this Agent in this Project itself: the same scope rule a
   * dispatch answers, for the Project (with `execute`) and for the Agent's own
   * Project, as its recorded owner. An operator's bound caller reaches every
   * Project, so the Project and the Agent must also exist. The Agent is read
   * once under the identity fence. Confirm checks its Project, definition
   * digest and incarnation as well as the recorded caller's scope.
   */
  const bindAutomationTarget: AutomationProposalRoutesDeps['bind'] = async (
    caller,
    projectId,
    agentId,
    initialize,
  ) => {
    if (!proposals) return undefined;
    const ownerId = callerActsForRecordedOwner(caller.principal)
      ? caller.principal.id
      : undefined;
    const projectSlug = proposals.projectSlugForId(projectId);
    if (ownerId === undefined || projectSlug === undefined) return undefined;
    const projectTarget = deps.scope?.target(
      { kind: 'new', ownerId, projectSlug, remote: false },
      'execute',
    );
    if (stationControlScopeRefusal(caller, projectTarget)) return undefined;
    // Throws when the Agent does not exist, which refuses.
    const definition = await proposals.agentDefinition(agentId);
    const agentProject = definition.project ?? null;
    const agentTarget =
      agentProject === null
        ? {
            ownerId,
            scope: { kind: 'global' as const },
            host: false,
            remote: false,
          }
        : deps.scope?.target({
            kind: 'new',
            ownerId,
            projectSlug: agentProject,
            remote: false,
          });
    if (stationControlScopeRefusal(caller, agentTarget)) return undefined;
    const agentIncarnation = proposals.agentIncarnation(agentId, initialize);
    if (!agentIncarnation) return undefined;
    return {
      projectId,
      projectSlug,
      agentId,
      agentProject,
      agentDigest: agentDefinitionDigest(definition),
      agentIncarnation,
    };
  };
  const automationProposalRouteDeps: AutomationProposalRoutesDeps = {
    isInternalRequest: deps.isInternalRequest,
    store: proposalStore,
    automations: proposals?.automations,
    hosted: deps.hosted,
    bind: bindAutomationTarget,
    withAgentIdentity: (operation) =>
      proposals ? proposals.withAgentIdentity(operation) : operation(),
    // Unwired, fail closed: no caller may propose.
    proposingTurn: (sessionId) => proposals?.proposingTurn(sessionId),
    untrustedContent: async (conversationId) =>
      (await proposals?.untrustedContent(conversationId)) ?? true,
    projectName: (projectId) => proposals?.projectName(projectId),
    stepsEnabled: () => proposals?.stepsEnabled?.() === true,
    observationsPreview: proposals?.observationsPreview,
    actionsPreview: proposals?.actionsPreview,
    newItemsPreview: proposals?.newItemsPreview,
    ...(proposals?.conversationSessionIds
      ? { conversationSessionIds: proposals.conversationSessionIds }
      : {}),
    ...(proposals?.ruleChatRefusal
      ? { ruleChatRefusal: proposals.ruleChatRefusal }
      : {}),
    ...(proposals?.steppedEngine
      ? { steppedEngine: proposals.steppedEngine }
      : {}),
    person,
    operator: async (request) => proposals?.operator(request),
    logger: deps.logger,
    ...(deps.now ? { now: deps.now } : {}),
  };
  const routeDeps: AgentScheduleRoutesDeps = {
    isInternalRequest: deps.isInternalRequest,
    scope: deps.scope,
    store: deps.store,
    delivery,
    dispatchActor: deps.dispatchActor,
    person,
    jobAgentTarget,
    mayApproveProjectJob: maySetProjectJob,
    ...(deps.readProposalReceipt
      ? { readProposalReceipt: deps.readProposalReceipt }
      : {}),
    ...(deps.projectSchedulesEnabled
      ? { projectSchedulesEnabled: deps.projectSchedulesEnabled }
      : {}),
    // #5070: a Project schedule needs the same `execute` reach a dispatch
    // into the Project answers.
    jobProjectTarget: async (projectId, ownerId) => {
      const projectSlug = proposals?.projectSlugForId(projectId);
      if (ownerId === undefined || projectSlug === undefined) return undefined;
      return deps.scope?.target(
        { kind: 'new', ownerId, projectSlug, remote: false },
        'execute',
      );
    },
    hosted: deps.hosted,
    ...(proposalStore
      ? {
          // The mark as it is now beside the one recorded at proposal time:
          // a chat marked after its agent proposed still warns (#4830 review).
          // An unreadable mark reads as marked.
          automationProposals: async (conversationId: string) => {
            const open = proposalStore.openProposals(conversationId);
            if (open.length === 0) return open;
            let marked: boolean;
            try {
              marked =
                (await proposals?.untrustedContent(conversationId)) ?? true;
            } catch {
              marked = true;
            }
            // #5869: read at each listing. With the steps preview off a
            // rule in steps is described as the same rule without steps.
            const stepsEnabled = proposals?.stepsEnabled?.() === true;
            return open.map((proposal) => ({
              ...automationProposalForSurface(proposal, stepsEnabled),
              untrustedContentNow: marked,
            }));
          },
        }
      : {}),
    ...(deps.conversationAutomations
      ? { conversationAutomations: deps.conversationAutomations }
      : {}),
    // The conversation's current Session's stop, when it waits for a known
    // reset; the same projection the usage-limit banner reads.
    usageLimitResume: async (
      conversationId,
    ): Promise<ConversationUsageLimitResume | undefined> => {
      const threadId =
        deps.orchestration.currentConversationSessionId(conversationId);
      const recovery =
        await deps.orchestration.readUsageLimitRecovery(threadId);
      return recovery?.outcome === 'armed' && recovery.dueAt
        ? {
            threadId,
            dueAt: recovery.dueAt,
            autoResume: recovery.autoResume === true,
          }
        : undefined;
    },
    ...(deps.now ? { now: deps.now } : {}),
  };
  const composition: AgentScheduleComposition = {
    routeDeps,
    delivery,
    automationProposalRouteDeps,
    person,
    admitAutomationTarget: admitAutomationTargetFor(deps, person),
    jobOwner,
    actsForOwner,
    mayTakeOver: (c) => takeOverOwner(c) !== undefined,
    takeOver,
    maySetProjectJob,
    admitAutomationJob: admitAutomationJobFor(person, sameOwner, isOwner),
    mayReadAutomationJob: (c, job) => {
      if (job.projectId) return mayViewProjectJob(c, job.projectId);
      if (requestMayBeAnAgent(c.req.raw)) {
        const authority = stationControlRequestAuthority(c.req.raw);
        if (authority?.kind !== 'caller') return false;
        const own =
          authority.caller.conversationId ?? authority.caller.sessionId;
        return (
          !!job.target?.conversationId && job.target.conversationId === own
        );
      }
      const requester = person(c);
      if (!requester) return false;
      // What it would do, so that they can decide about it. Its runs, and the
      // chat they went to, stay with whoever may read those.
      if (job.wontRun && isOwner(requester.userId)) return true;
      // RD-7: an untargeted job is its owner's, and the operator's to
      // manage; another person never reads it.
      if (!job.target)
        return (
          sameOwner(requester.userId, job.createdBy?.userId) ||
          isOwner(requester.userId)
        );
      return job.target.conversationId
        ? requester.mayRead(job.target.conversationId)
        : sameOwner(requester.userId, job.createdBy?.userId);
    },
    mayReadAutomationRun: (c, job, run) => {
      if (run.jobId && run.jobId !== job.unattendedPrincipal?.jobId)
        return false;
      if (job.projectId && !mayViewProjectJob(c, job.projectId)) return false;
      const isAgent = requestMayBeAnAgent(c.req.raw);
      const requester = isAgent ? undefined : person(c);
      const byThem =
        !!requester && sameOwner(requester.userId, job.createdBy?.userId);
      // It went to no chat but to a file, or was skipped before it could: its
      // output and its error are for who set it up, and for the owner.
      if (
        run.runTarget === null ||
        (run.runTarget === undefined && !job.target)
      )
        return byThem || (!!requester && isOwner(requester.userId));
      if (run.runTarget === undefined)
        return (
          byThem &&
          (!job.target?.conversationId ||
            requester.mayRead(job.target.conversationId))
        );
      const target = run.runTarget;
      if (target.kind !== 'conversation' && target.kind !== 'dedicated')
        return false;
      if (isAgent) {
        const authority = stationControlRequestAuthority(c.req.raw);
        return (
          authority?.kind === 'caller' &&
          !!target.conversationId &&
          target.conversationId ===
            (authority.caller.conversationId ?? authority.caller.sessionId)
        );
      }
      return (
        !!requester &&
        (target.conversationId
          ? requester.mayRead(target.conversationId)
          : sameOwner(requester.userId, job.createdBy?.userId))
      );
    },
    scheduleRunReadFilter: (c, jobs) => (run) =>
      jobs.some(
        (job) =>
          job.name === run.sourceId &&
          job.provider === run.providerId &&
          composition.mayReadAutomationRun(c, job, {
            jobId:
              typeof run.metadata?.jobId === 'string'
                ? run.metadata.jobId
                : undefined,
            runTarget: run.metadata?.runTarget as
              | SchedulerJob['target']
              | null
              | undefined,
          }),
      ),
    jobProposals: createJobProposalApproval({
      store: deps.hosted ? undefined : deps.store,
      person,
      ...(deps.now ? { now: deps.now } : {}),
    }),
    wakeUpConversation: (wakeUpId) =>
      agentWakeUpConversation(deps.store, wakeUpId),
  };
  return composition;
}
