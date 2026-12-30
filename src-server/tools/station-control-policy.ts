/**
 * #2377 slice A: the ONE station-control authority table.
 *
 * Every tool the station-control MCP server registers has exactly one entry
 * here: the Station routes it reaches, the caller assurance and role it
 * needs, its approval class, and whether only a person may take the action.
 * Three consumers read it and none keeps its own copy:
 *
 * - `runtime/tools/runtime-control-tools.ts` derives the auto-approve and
 *   platform-mutation classification lists from `toolClass`;
 * - the central server guard (`security/station-control-authority-guard.ts`)
 *   enforces it for every request the auth boundary stamped `kind:'internal'`
 *   (the per-boot internal token), and fails closed for any route this table
 *   does not name;
 * - `StationControlToolRegistry` (`station-control-mcp-server.ts`) refuses
 *   early, with the same typed code, before a tool makes its call.
 *
 * The server guard is the enforcement point. The tool-side check exists so an
 * agent learns what to do without a round trip; it can never widen anything.
 *
 * Dependency-free on purpose: the stdio station-control child bundles this
 * file, so it imports no service — only the reserved operator-id constants
 * from the contracts package, which import nothing themselves, and the owner
 * comparison (`operator-owner.ts`), which needs nothing but those constants.
 * In the stdio child nothing registers the operator's devices there, so ids
 * compare exactly; the server guard gives the full answer.
 *
 * What the guard enforces centrally:
 *  - caller presence (decision 4, slice D: every station-control tool call
 *    carries a verified caller, Station's own engine included, so a
 *    caller-less internal request is refused whatever it asks for),
 *    assurance, the operator role (decisions 1 and 2), and person-only
 *    actions;
 *  - for `role: 'self'` and `role: 'project'` (slice B): a verified caller
 *    whose session has a recorded owner. The SCOPE itself is enforced where
 *    the data is: the guard records who the request acts for
 *    (`security/station-control-request-authority.ts`), the orchestration
 *    principal resolver answers with the session's recorded owner instead of
 *    the operator, and every session, conversation, Project and plugin read
 *    already keys on that principal (decision 2).
 *
 * An entry whose owner-decided policy a later slice still owes names it
 * (`tightenedBy`); the classification test refuses a `self`/`project` role
 * the guard cannot evaluate, so the table cannot carry a label nothing
 * computes.
 */

import {
  LOCAL_OPERATOR_PROVIDER,
  LOCAL_OPERATOR_SUBJECT,
} from '@kontourai/station-contracts/principal';
import { sameOwner } from '../services/identity/operator-owner.js';

/**
 * The Station operator's principal id on a personal host — the same
 * derivation as `LOCAL_OPERATOR_PRINCIPAL_ID` (`principal-resolver.ts`), from
 * the same reserved contract constants, so the tool side can tell the
 * operator from another person without importing a service. A test pins the
 * two equal.
 */
export const STATION_CONTROL_OPERATOR_PRINCIPAL_ID = `human:${LOCAL_OPERATOR_PROVIDER}:${LOCAL_OPERATOR_SUBJECT}`;

/** Decision 1 / 3 vocabulary: the weakest caller credential a tool accepts. */
export type StationControlAssuranceRequirement =
  /** Any verified caller: bound, delegated-custody or bearer-exposed. */
  | 'any'
  /** Bound or delegated-custody. */
  | 'delegated-custody'
  /** Bound only (the credential never left Station's process). */
  | 'bound';

/**
 * Whose authority the action needs.
 *
 * - `operator`: the caller's principal is the Station operator AND
 *   `elevationEligible` (a recorded session owner, never an inferred one).
 *   Enforced centrally in slice A.
 * - `project`: a Project action (`projectAction`) held by the principal the
 *   caller's session acts for. The guard requires that principal; the Project
 *   routes decide the action for it (slice B: `view`; slice C: `execute`).
 * - `self`: scoped to the caller's own session or principal. The guard
 *   requires that principal; the route reads as it (slice B).
 * - `none`: no principal requirement beyond the assurance, and nothing the
 *   route returns is principal-scoped, so any verified caller may read it,
 *   including a session with no recorded owner.
 */
export type StationControlRoleRequirement =
  | 'operator'
  | 'project'
  | 'self'
  | 'appearance'
  | 'none';

/** The approval class the auto-approve and platform-mutation gates read. */
export type StationControlToolClass =
  | 'read-only'
  | 'bounded-write'
  | 'mutating';

/**
 * Whether only a person may take this action (decision 1: anything that runs
 * code on the host or stores credentials becomes a person-approved step).
 * `when-trust-all-tools`: only when the request asks to run the job with
 * every tool trusted.
 */
export type StationControlPersonOnly =
  | 'never'
  | 'always'
  | 'when-trust-all-tools';

export type StationControlHttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

/**
 * A rule a ROUTE carries whatever tool reaches it, because the body decides
 * what the request does:
 *
 * - `approval-commands-need-bound-operator`: `POST
 *   /api/orchestration/commands` also carries the approval commands. It
 *   answers pending permission requests (`type: 'respondToRequest'`,
 *   including `acceptForSession`) and sets a session's approval posture
 *   (`type: 'setApprovalMode'`, any value — `auto` or a reset to the
 *   connection default loosen it as surely as `never`). An agent must not
 *   approve its own requests or loosen its own approvals, so both need a
 *   bound operator caller (decision 3 names bound + Project approve for
 *   respond, which slice C adds; until then only the operator).
 * - `thread-commands-stay-in-scope` (slices C1 and C2a, owner decisions
 *   recorded on #2377): the same leaf carries `steerTurn`, which injects
 *   input into a live turn, `adoptSession`, which copies another session's
 *   transcript and joins its posture, and (slice C3) `interruptTurn`,
 *   `stopSession` and `discardDraft` (`SCOPED_THREAD_COMMAND_FIELD`). All
 *   are held to the one
 *   scope rule every dispatch route applies (`stationControlScopeRefusal`):
 *   a bound operator keeps the operator's reach; anyone else only its own
 *   owner's sessions, with the owner's Project `execute` action, never
 *   remote; and a caller that is not bound stays in its own session's scope
 *   (the same Project, or both in the global space) and never reaches a
 *   session that runs `host`. The guard reads the thread (`commandThread`);
 *   a thread it cannot read refuses.
 * - `retarget-of-granted-job-is-person-only`: an unattended grant a person
 *   gave a scheduled job is keyed by the job, not by what it runs. Changing a
 *   granted job's prompt, agent, provider or monitor (a monitor dispatch runs
 *   under the job's principal) would hand the person's grants to
 *   work they never saw, so it is a person's step (the guard reads the grant
 *   store).
 * - `wake-up-stays-in-own-conversation`: a wake-up sends a turn into ONE
 *   conversation, and only the caller's own. A body that names another
 *   conversation, or a cancel of a wake-up recorded for another (or for
 *   none Station can read), is refused whoever asks (the guard reads the
 *   wake-up store, `wakeUpConversation`).
 * - `automation-target-stays-in-own-conversation`: an automation that runs
 *   in a conversation sends a turn there on every run, as its creator. An
 *   agent's job may target only the agent's own conversation; a body that
 *   names another, or a dedicated conversation of its own, is refused
 *   whoever asks. A body with no `target` is not constrained by this rule.
 */
export type StationControlRouteRule =
  | 'approval-commands-need-bound-operator'
  | 'thread-commands-stay-in-scope'
  | 'retarget-of-granted-job-is-person-only'
  | 'wake-up-stays-in-own-conversation'
  | 'automation-target-stays-in-own-conversation';

export interface StationControlRoute {
  readonly method: StationControlHttpMethod;
  readonly rules?: readonly StationControlRouteRule[];
  /**
   * A path pattern: literal segments and `:name` segments, each `:name`
   * matching exactly one non-empty segment. No wildcards: every leaf a tool
   * reaches is named.
   */
  readonly path: string;
}

export interface StationControlToolPolicy {
  readonly serverIds?: readonly ('station-control' | 'station-knowledge')[];
  readonly routes: readonly StationControlRoute[];
  readonly assurance: StationControlAssuranceRequirement;
  readonly role: StationControlRoleRequirement;
  /** For `role: 'project'`: the Project action the later slice enforces. */
  readonly projectAction?: 'view' | 'execute' | 'edit' | 'approve';
  readonly toolClass: StationControlToolClass;
  readonly personOnly: StationControlPersonOnly;
  /**
   * The later #2377 slice that tightens this entry. Present on every entry
   * that carries today's effective policy rather than the owner's decided
   * one: C = dispatch scoping and server-side cross-Station forwarding,
   * D = built-in engine identity. (Slice B, read scoping and log redaction,
   * is enforced and names no entry.)
   */
  readonly tightenedBy?: readonly ('C' | 'D')[];
  /**
   * `route`: the route handler already authorizes the verified caller itself
   * (`notify_user`'s `/api/notifications/agent`), so the central guard lets
   * the request reach it rather than answering first with a different body.
   */
  readonly enforcedBy?: 'route';
  /**
   * One line appended to an assurance, role or caller refusal of this tool,
   * naming a tool the agent CAN use instead.
   */
  readonly refusalHint?: string;
  /**
   * #4511: the tool's only effect is reading or writing the caller Session's
   * own Task, which its routes derive from the Session's room execution
   * binding (no argument names a Task). Only such a tool is admitted for a
   * caller holding the turn-scoped own-Task grant (`ownTaskId`), and only on
   * a route every tool of which is marked so.
   */
  readonly ownTask?: true;
}

const get = (path: string): StationControlRoute => ({ method: 'GET', path });
const post = (
  path: string,
  ...rules: StationControlRouteRule[]
): StationControlRoute => ({
  method: 'POST',
  path,
  ...(rules.length > 0 ? { rules } : {}),
});
const put = (
  path: string,
  ...rules: StationControlRouteRule[]
): StationControlRoute => ({
  method: 'PUT',
  path,
  ...(rules.length > 0 ? { rules } : {}),
});
const del = (
  path: string,
  ...rules: StationControlRouteRule[]
): StationControlRoute => ({
  method: 'DELETE',
  path,
  ...(rules.length > 0 ? { rules } : {}),
});

/**
 * Any verified caller may read, because nothing it returns is
 * principal-scoped. A caller-less request may not (decision 4, slice D).
 */
const READ: Pick<
  StationControlToolPolicy,
  'assurance' | 'role' | 'toolClass' | 'personOnly'
> = {
  assurance: 'any',
  role: 'none',
  toolClass: 'read-only',
  personOnly: 'never',
};

/** Decision 1: a Station-wide mutation needs a bound operator caller. */
const OPERATOR_MUTATION: Pick<
  StationControlToolPolicy,
  'assurance' | 'role' | 'toolClass' | 'personOnly'
> = {
  assurance: 'bound',
  role: 'operator',
  toolClass: 'mutating',
  personOnly: 'never',
};

/**
 * Decision 2: an operator-wide read (Station-wide data no single person's
 * view contains) needs a bound caller acting for the operator.
 */
const OPERATOR_READ: Pick<
  StationControlToolPolicy,
  'assurance' | 'role' | 'toolClass' | 'personOnly'
> = {
  assurance: 'bound',
  role: 'operator',
  toolClass: 'read-only',
  personOnly: 'never',
};

/**
 * Decision 2: a read scoped to the principal the caller's session acts for.
 * The route answers with that principal's view.
 */
const SELF_READ: Pick<
  StationControlToolPolicy,
  'assurance' | 'role' | 'toolClass' | 'personOnly'
> = {
  assurance: 'any',
  role: 'self',
  toolClass: 'read-only',
  personOnly: 'never',
};

/** Decision 1: host code or stored credentials — a person does it. */
const PERSON_ONLY: Pick<
  StationControlToolPolicy,
  'assurance' | 'role' | 'toolClass' | 'personOnly'
> = {
  assurance: 'bound',
  role: 'operator',
  toolClass: 'mutating',
  personOnly: 'always',
};

/**
 * The routes the cross-Station dispatch code (`station-control-delegation.ts`)
 * reaches on THIS Station when its target is the current Station. Every
 * dispatch-family tool can reach any of them, because the path it takes
 * depends on the target and on the task's persisted binding, not on the
 * tool name. The dispatch routes among them decide the caller's scope
 * themselves (`refuseOutOfScopeDispatch`, slice C2a).
 */
export const DISPATCH_ROUTES: readonly StationControlRoute[] = [
  get('/api/connections/agents'),
  get('/api/connections/:id'),
  get('/api/agents'),
  get('/api/agents/:id'),
  get('/api/projects/:slug'),
  post('/api/orchestration/chat'),
  post('/api/orchestration/chat/delegated'),
  post('/api/orchestration/chat/background'),
  post('/api/orchestration/chat/:conversationId/continue'),
  post('/api/orchestration/delegations'),
  // #2377 slice C2b: a tool's listing on a saved Environment goes through
  // this Station's route (which refuses a remote target for anyone but a
  // bound operator, then forwards).
  get('/api/orchestration/delegations'),
  get('/api/orchestration/delegations/:taskId'),
  get('/api/orchestration/delegations/:taskId/events'),
  post('/api/orchestration/delegations/:taskId/continue'),
  post('/api/orchestration/delegations/:taskId/interrupt'),
  post(
    '/api/orchestration/commands',
    'approval-commands-need-bound-operator',
    'thread-commands-stay-in-scope',
  ),
  get('/api/orchestration/sessions/read-model'),
  get('/api/orchestration/sessions/:threadId'),
  get('/api/orchestration/sessions/:threadId/event-page'),
];

/**
 * Dispatch admits any VERIFIED caller at the table (a caller-less request is
 * refused, decision 4: dispatch is not a read); the dispatch ROUTES then
 * hold it to its scope (slice C2a, `stationControlScopeRefusal`), and a
 * remote target needs a bound operator, decided by the route before it
 * forwards (slice C2b: a tool only ever calls this Station's routes; the
 * route forwards a saved Environment through `RemoteStationForwarder`, so no
 * tool reaches another Station, an SSH connect, or a peer bearer).
 */
const DISPATCH: Omit<StationControlToolPolicy, 'routes'> = {
  assurance: 'any',
  role: 'none',
  toolClass: 'mutating',
  personOnly: 'never',
  tightenedBy: ['C'],
};

const NAVIGATE_ROUTE = post('/api/ui');

/** What an agent refused `add_job` can do instead. */
const SCHEDULING_HINT =
  'To check back in this chat later, use schedule_wake_up. To ask the person for a scheduled job, use propose_job.';

const DEVICE_AGENT = {
  assurance: 'bound',
  role: 'project',
  projectAction: 'edit',
  toolClass: 'mutating',
  personOnly: 'never',
  enforcedBy: 'route',
  routes: [post('/api/device-agent/:operation')],
} as const satisfies StationControlToolPolicy;

/**
 * Computer access: the operator's own sessions only, re-derived and
 * re-checked by the route on every call (`computer-agent.ts`).
 */
const COMPUTER_AGENT = {
  ...DEVICE_AGENT,
  routes: [post('/api/computer-agent/:operation')],
} as const satisfies StationControlToolPolicy;

export const STATION_CONTROL_TOOL_POLICY = {
  computer_request_access: COMPUTER_AGENT,
  computer_status: COMPUTER_AGENT,
  computer_screenshot: COMPUTER_AGENT,
  computer_act: COMPUTER_AGENT,
  request_device_agent_access: {
    ...DEVICE_AGENT,
    routes: [post('/api/device-agent/request-access')],
  },
  device_list: DEVICE_AGENT,
  device_open: DEVICE_AGENT,
  device_screenshot: DEVICE_AGENT,
  device_capture_to_task: DEVICE_AGENT,
  device_logs: DEVICE_AGENT,
  device_record_to_task: DEVICE_AGENT,
  device_install_app: DEVICE_AGENT,
  device_launch_app: DEVICE_AGENT,
  device_terminate_app: DEVICE_AGENT,
  device_open_url: DEVICE_AGENT,
  device_snapshot: DEVICE_AGENT,
  device_input: DEVICE_AGENT,
  device_close: DEVICE_AGENT,

  // ── agents + conversations ─────────────────────────────────────────────
  list_agents: { ...READ, routes: [get('/agents')] },
  // Picks one agent out of the bare listing; no route serves `GET /agents/:slug`.
  get_agent: { ...READ, routes: [get('/agents')] },
  create_agent: { ...OPERATOR_MUTATION, routes: [post('/agents')] },
  update_agent: { ...OPERATOR_MUTATION, routes: [put('/agents/:slug')] },
  delete_agent: { ...OPERATOR_MUTATION, routes: [del('/agents/:slug')] },
  // The conversation routes read as the session's owner.
  list_conversations: {
    ...SELF_READ,
    routes: [
      get('/agents/:slug/conversations'),
      get('/api/conversations/work-state'),
    ],
  },
  get_conversation_messages: {
    ...SELF_READ,
    routes: [get('/agents/:slug/conversations/:conversationId/messages')],
  },
  // #3159: paged. The route admits the caller's own conversation, one its
  // scope admits, or one a PERSON referenced in its conversation, and reads
  // it as the session's owner (`routes/chat/conversation-reference-read.ts`).
  read_conversation: {
    ...SELF_READ,
    routes: [get('/api/conversations/:id/read')],
  },
  // Only the owner's own conversation, unless the caller is a bound
  // operator (`routes/chat/conversations.ts`).
  delete_conversation: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [del('/agents/:slug/conversations/:conversationId')],
  },

  // Reads the source as the session's owner and writes a new conversation,
  // so a Project `execute` action, as starting a Session is. The route holds
  // the caller to its scope twice (`refuseOutOfScopeDispatch`): the source
  // must be a conversation its scope admits (`view`), and the fork lands only
  // where it could start a Session (`execute`). A bound operator keeps the
  // operator's reach.
  fork_conversation: {
    assurance: 'any',
    role: 'project',
    projectAction: 'execute',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/agents/:slug/conversations/:conversationId/fork')],
  },

  search_conversations: {
    ...SELF_READ,
    routes: [get('/api/conversations/work/search')],
  },
  list_active_work: {
    ...SELF_READ,
    routes: [get('/api/orchestration/session-activity/active-work')],
  },

  // #176: search reads as the session's owner (`POST /api/search` answers
  // with that principal's transcripts and never another Station's). Renaming
  // is its own leaf, not the person's `PATCH`: it refuses a title a person set
  // and a runtime-managed conversation, and only the owner's own conversation
  // is reachable (a bound operator caller is not scoped, as for
  // `delete_conversation`).
  search_sessions: {
    ...SELF_READ,
    routes: [post('/api/search')],
  },
  rename_session: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/conversations/:id/agent-title')],
  },
  // The person's own Open and Settled inbox: the same route and preview the
  // inbox row uses, recorded for the person this session acts for.
  settle_conversation: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [put('/api/conversations/:id/work-state')],
  },

  // ── board ──────────────────────────────────────────────────────────────
  // A session face is the owner's when the owner may read the session; a
  // Task face follows the owner's Project access (`board-route-authorization.ts`).
  board_pin: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/board/pin')],
  },
  board_unpin: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/board/unpin')],
  },
  board_move: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/board/move')],
  },
  list_personal_boards: { ...SELF_READ, routes: [get('/api/me/layouts')] },
  get_personal_board: {
    ...SELF_READ,
    routes: [get('/api/me/boards/:layoutSlug')],
  },
  propose_personal_board: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/me/boards/:layoutSlug/proposal')],
  },
  board_read: {
    ...SELF_READ,
    routes: [get('/api/board')],
  },

  // ── appearance ─────────────────────────────────────────────────────────
  // The person's own custom appearance. An agent reads and proposes; the
  // route refuses it every other step (keep, save, dismiss, report).
  get_appearance: {
    ...SELF_READ,
    role: 'appearance',
    routes: [get('/api/me/appearance')],
  },
  propose_appearance: {
    assurance: 'any',
    role: 'appearance',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/me/appearance/proposal')],
  },

  // ── catalog (skills) ───────────────────────────────────────────────────
  list_skills: { ...READ, routes: [get('/api/system/skills')] },
  list_registry_skills: { ...READ, routes: [get('/api/registry/skills')] },
  install_skill: {
    ...OPERATOR_MUTATION,
    routes: [post('/api/registry/skills/install')],
  },
  uninstall_skill: {
    ...OPERATOR_MUTATION,
    routes: [del('/api/registry/skills/:id')],
  },
  update_skill: { ...OPERATOR_MUTATION, routes: [put('/api/skills/:name')] },
  // Slice B: a skill's run and outcome counters are one Station-wide tally
  // with no per-person state to scope, and they reveal nothing back but the
  // counts. Any verified caller may bump them.
  track_skill_run: {
    assurance: 'any',
    role: 'none',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/skills/:name/run')],
  },
  record_skill_outcome: {
    assurance: 'any',
    role: 'none',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/skills/:name/outcome')],
  },

  // ── operations: independent review ─────────────────────────────────────
  // The review reads sit behind the Project read guard, which admits an
  // account principal only to Projects it may view (`runtime-routes.ts`).
  run_independent_review: {
    assurance: 'any',
    role: 'project',
    projectAction: 'execute',
    toolClass: 'mutating',
    personOnly: 'never',
    tightenedBy: ['C'],
    routes: [
      post('/api/projects/:projectSlug/reviews'),
      get('/api/projects/:projectSlug/reviews/requests/:requestId'),
    ],
  },
  get_review_request: {
    ...SELF_READ,
    role: 'project',
    projectAction: 'view',
    routes: [get('/api/projects/:projectSlug/reviews/requests/:requestId')],
  },
  list_review_receipts: {
    ...SELF_READ,
    role: 'project',
    projectAction: 'view',
    routes: [get('/api/projects/:projectSlug/reviews')],
  },
  get_review_receipt: {
    ...SELF_READ,
    role: 'project',
    projectAction: 'view',
    routes: [get('/api/projects/:projectSlug/reviews/:receiptId')],
  },

  // ── operations: automations (#4513) ───────────────────────────────────
  // Station-wide operator configuration and its ledger: operator-wide reads.
  // No Automation mutation has a tool (the contract's `mcp` is null), so an
  // agent can never create, widen, enable or retry its own triggers.
  list_automation_sources: {
    ...OPERATOR_READ,
    routes: [get('/automations/sources')],
  },
  list_automation_rules: {
    ...OPERATOR_READ,
    routes: [get('/automations/rules')],
  },
  list_automation_deliveries: {
    ...OPERATOR_READ,
    routes: [get('/automations/deliveries')],
  },
  list_automation_episodes: {
    ...OPERATOR_READ,
    routes: [get('/automations/episodes')],
  },

  // ── operations: scheduler ──────────────────────────────────────────────
  list_jobs: {
    ...READ,
    routes: [
      get('/scheduler/jobs'),
      get('/api/runs'),
      get('/api/runs/:runId'),
      post('/api/runs/output'),
    ],
  },
  add_job: {
    ...OPERATOR_MUTATION,
    // Decision 1: a job that runs with every tool trusted runs host code
    // unattended, so asking for it is a person's step.
    personOnly: 'when-trust-all-tools',
    refusalHint: SCHEDULING_HINT,
    routes: [
      post('/scheduler/jobs', 'automation-target-stays-in-own-conversation'),
    ],
  },
  // Self-scoped scheduling for any verified caller: the routes read the
  // caller's own conversation from the verified credential, never the body
  // (`routes/orchestration/agent-schedule.ts`), and the route rule refuses a
  // request that names another conversation. A wake-up sends its turn with
  // the conversation's existing permissions; a job proposal creates nothing
  // until a person approves it through the scheduler route.
  coordinator_picture_read: {
    ...SELF_READ,
    routes: [get('/api/orchestration/station-control/coordinator-picture')],
  },
  coordinator_picture_update: {
    assurance: 'bound',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/orchestration/station-control/coordinator-picture')],
  },
  schedule_wake_up: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [
      post(
        '/api/orchestration/station-control/wake-ups',
        'wake-up-stays-in-own-conversation',
      ),
    ],
  },
  list_wake_ups: {
    ...SELF_READ,
    routes: [
      get('/api/orchestration/station-control/wake-ups'),
      get('/api/orchestration/agent-schedule/:conversationId'),
    ],
  },
  cancel_wake_up: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [
      del(
        '/api/orchestration/station-control/wake-ups/:wakeUpId',
        'wake-up-stays-in-own-conversation',
      ),
    ],
  },
  propose_job: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    // A job that trusts every tool is a person's own choice; it is never
    // proposable.
    personOnly: 'when-trust-all-tools',
    routes: [post('/api/orchestration/station-control/job-proposals')],
  },
  // #4830: an agent proposes Automation sources and rules; a person
  // confirms. The routes read the caller's own conversation from the
  // verified credential, refuse a Session that acts for no one or that an
  // automation started, refuse anything wider than the chat could dispatch
  // itself, and create nothing: Confirm is a person's leaf no tool maps.
  propose_automation_source: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [
      post('/api/orchestration/station-control/automation-proposals/sources'),
    ],
  },
  propose_automation_rule: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [
      post('/api/orchestration/station-control/automation-proposals/rules'),
    ],
  },
  list_automation_proposals: {
    ...SELF_READ,
    routes: [get('/api/orchestration/station-control/automation-proposals')],
  },
  // #3994: an agent's command in a terminal. The route keeps it to the
  // caller's own conversation, thread binding and session Project, and runs
  // nothing: a person approves each run (`/api/terminal/runs`), so the
  // request itself is a bounded write.
  terminal_run: {
    assurance: 'any',
    role: 'self',
    toolClass: 'bounded-write',
    personOnly: 'never',
    routes: [post('/api/orchestration/station-control/terminal-runs')],
  },
  terminal_read: {
    ...SELF_READ,
    routes: [get('/api/orchestration/station-control/terminal-runs/:runId')],
  },
  list_scheduler_providers: { ...READ, routes: [get('/scheduler/providers')] },
  get_scheduler_stats: { ...READ, routes: [get('/scheduler/stats')] },
  get_scheduler_status: { ...READ, routes: [get('/scheduler/status')] },
  preview_schedule: {
    ...READ,
    routes: [get('/scheduler/jobs/preview-schedule')],
  },
  // The route admits each receipt against the target recorded at claim.
  get_job_logs: {
    ...READ,
    routes: [get('/scheduler/jobs/:target/logs')],
  },
  update_job: {
    ...OPERATOR_MUTATION,
    // The same decision as `add_job`: without it, an agent could add an
    // ordinary job and then update it to trust every tool.
    personOnly: 'when-trust-all-tools',
    routes: [
      put(
        '/scheduler/jobs/:target',
        'retarget-of-granted-job-is-person-only',
        'automation-target-stays-in-own-conversation',
      ),
    ],
  },
  run_job: {
    ...OPERATOR_MUTATION,
    routes: [post('/scheduler/jobs/:target/run')],
  },
  enable_job: {
    ...OPERATOR_MUTATION,
    routes: [put('/scheduler/jobs/:target/enable')],
  },
  disable_job: {
    ...OPERATOR_MUTATION,
    routes: [put('/scheduler/jobs/:target/disable')],
  },
  delete_job: {
    ...OPERATOR_MUTATION,
    routes: [del('/scheduler/jobs/:target')],
  },

  // ── operations: system, models, logs, monitoring ───────────────────────
  system_status: { ...READ, routes: [get('/api/system/status')] },
  list_models: { ...READ, routes: [get('/api/models')] },
  // Decision 2: every caller reads the redacted rendering; only a bound
  // operator caller keeps the internal token's home-possession and so the
  // unredacted one (`withdrawInternalHomePossession`).
  read_logs: {
    ...READ,
    routes: [get('/api/diagnostics/logs')],
  },
  // The owner's own rows; another person's rows need a bound operator
  // (`routes/operations/monitoring.ts`).
  read_monitoring_events: {
    ...SELF_READ,
    routes: [get('/monitoring/events')],
  },
  // #4470: pure troubleshooting helpers. They answer from the tool (the
  // bundled playbook; a redacted, bounded issue-form link) and call nothing.
  storage_report: {
    ...OPERATOR_READ,
    routes: [get('/api/diagnostics/storage')],
  },
  get_troubleshoot_playbook: { ...READ, routes: [] },
  draft_troubleshoot_report: { ...READ, routes: [] },
  list_engine_setup: { ...SELF_READ, routes: [get('/acp/setup')] },
  open_engine_setup: {
    ...SELF_READ,
    routes: [get('/acp/setup'), NAVIGATE_ROUTE],
  },
  // Delivered only to the owner's own Station clients (`/events`).
  navigate_to: {
    ...SELF_READ,
    routes: [NAVIGATE_ROUTE],
  },

  // ── operations: projects ───────────────────────────────────────────────
  // The Projects the owner may view: an account principal sees its member
  // Projects, exactly as its own requests do (`runtime-routes.ts`).
  list_projects: {
    ...SELF_READ,
    routes: [get('/api/projects')],
  },
  get_project: {
    ...SELF_READ,
    role: 'project',
    projectAction: 'view',
    // Its leaf is also shared with dispatch (slice C), which reaches it with
    // any verified caller and so is only as strict as dispatch until then.
    tightenedBy: ['C'],
    routes: [
      get('/api/projects/:slug'),
      get('/api/projects/:slug/checkout-freshness'),
    ],
  },
  list_project_layouts: {
    ...SELF_READ,
    role: 'project',
    projectAction: 'view',
    routes: [get('/api/projects/:slug/layouts')],
  },

  // ── operations: dispatch (slice C) ─────────────────────────────────────
  send_message: {
    ...DISPATCH,
    routes: [...DISPATCH_ROUTES, NAVIGATE_ROUTE],
  },
  // Decision 2: the saved SSH environments are the operator's Station-wide
  // configuration (the same view `get_ssh_environment` gives), so listing
  // them is an operator-wide read. No other entry reaches the leaf. The
  // paired-Station list (secret-free summaries with readiness) is the same
  // operator-wide configuration, read at the same bound-operator tier.
  list_delegation_environments: {
    ...OPERATOR_READ,
    routes: [
      get('/api/environments/ssh'),
      get('/api/environments/peers'),
      get('/api/system/machine'),
    ],
  },
  list_delegation_targets: {
    // Local discovery shares dispatch's Project scope. A saved Environment
    // can reconnect an SSH host, so the route requires a bound operator
    // before it does any remote work.
    ...DISPATCH,
    routes: [post('/api/orchestration/delegations/options')],
  },
  list_delegated_tasks: { ...DISPATCH, routes: DISPATCH_ROUTES },
  delegate_task: {
    ...DISPATCH,
    routes: [...DISPATCH_ROUTES, NAVIGATE_ROUTE],
  },
  get_task: { ...DISPATCH, routes: DISPATCH_ROUTES },
  get_task_events: { ...DISPATCH, routes: DISPATCH_ROUTES },
  continue_task: { ...DISPATCH, routes: DISPATCH_ROUTES },
  respond_to_task_request: {
    // Decision 3: bound + Project approve (admin or owner). The guard holds
    // it to a bound caller with a recorded owner; the respond route decides
    // the owner's `approve` action in the task's Project, and in the global
    // space only the operator approves (slice C2a). It still shares the
    // dispatch plumbing leaves (slice C).
    assurance: 'bound',
    role: 'project',
    projectAction: 'approve',
    toolClass: 'mutating',
    personOnly: 'never',
    tightenedBy: ['C'],
    routes: [
      ...DISPATCH_ROUTES,
      post('/api/orchestration/delegations/:taskId/respond'),
    ],
  },
  interrupt_task: { ...DISPATCH, routes: DISPATCH_ROUTES },

  // ── operations: Session control (#3160) ────────────────────────────────
  // Each owns its leaf and shares none with dispatch. The guard holds the
  // caller to a recorded owner; the route then decides the target Session's
  // scope itself (`refuseOutOfScopeDispatch`: the owner's own sessions in the
  // caller's Project or global space, never `host`, never remote, with the
  // owner's Project `execute` action) before any effect. A bound operator
  // keeps the operator's reach, as everywhere else.
  send_to_session: {
    assurance: 'any',
    role: 'project',
    projectAction: 'execute',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/orchestration/session-control/send')],
  },
  cancel_coordination_subscription: {
    assurance: 'any',
    role: 'project',
    projectAction: 'execute',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/orchestration/session-control/cancel-subscription')],
  },
  watch_pull_request: {
    assurance: 'any',
    role: 'project',
    projectAction: 'execute',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/orchestration/station-control/watch-pull-request')],
  },
  watch_pull_request_status: {
    assurance: 'any',
    role: 'project',
    projectAction: 'execute',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/orchestration/session-control/watch-pull-request')],
  },
  watch_workflow_run: {
    assurance: 'any',
    role: 'project',
    projectAction: 'execute',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/orchestration/station-control/watch-workflow-run')],
  },
  interrupt_session: {
    assurance: 'any',
    role: 'project',
    projectAction: 'execute',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/orchestration/session-control/interrupt')],
  },
  // An owner-scoped read (decision 2): it observes any Session the owner may
  // read and changes none.
  wait_session: {
    ...SELF_READ,
    routes: [get('/api/orchestration/session-control/:sessionId/wait')],
  },

  // ── operations: Project activity (#3413) ───────────────────────────────
  // Owner-scoped reads (decision 2): each answers with what the caller's owner
  // may read. The routes then hold every other Session to the one scope rule
  // (`stationControlScopeRefusal`, Project `view`): a caller that is not bound
  // stays in its own Project or the global space, and another Project's
  // Sessions read as absent. The caller's own conversation is its own whatever
  // its scope. Each owns its leaf and shares none.
  list_walkthroughs: {
    ...SELF_READ,
    routes: [get('/api/projects/:projectSlug/walkthroughs')],
  },
  get_walkthrough: {
    ...SELF_READ,
    routes: [
      get('/api/projects/:projectSlug/walkthroughs/:id'),
      get('/api/projects/:projectSlug/walkthroughs/:id/frames/:frameId'),
    ],
  },
  list_project_activity: {
    ...SELF_READ,
    routes: [get('/api/orchestration/session-activity')],
  },
  get_session_digest: {
    ...SELF_READ,
    routes: [get('/api/orchestration/session-activity/:sessionId/digest')],
  },

  // ── operations: work claims (#3413 part B) ─────────────────────────────
  // A Session's own declaration of what it is on. Any verified caller with a
  // recorded owner; the routes take the claimant from the verified caller and
  // read another Session's claim as absent. Each writes a durable record, so
  // mutating (as `declare_pull_request`), not a bounded write. Each owns its
  // leaf and shares none.
  claim_work: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/orchestration/work-claims')],
  },
  renew_claim: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/orchestration/work-claims/:claimId/renew')],
  },
  release_claim: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/orchestration/work-claims/:claimId/release')],
  },

  // ── operations: SSH environments ───────────────────────────────────────
  create_ssh_environment: {
    ...OPERATOR_MUTATION,
    routes: [post('/api/environments/ssh')],
  },
  // Decision 2: a saved SSH environment is the operator's Station-wide
  // configuration. Its leaf is shared with `connect_ssh_environment` (slice
  // C), so the leaf stays as strict as that entry.
  get_ssh_environment: {
    ...OPERATOR_READ,
    routes: [get('/api/environments/ssh/:id')],
  },
  connect_ssh_environment: {
    ...OPERATOR_MUTATION,
    routes: [
      post('/api/environments/ssh/:id/connect'),
      get('/api/environments/ssh/:id'),
    ],
  },
  disconnect_ssh_environment: {
    ...OPERATOR_MUTATION,
    routes: [post('/api/environments/ssh/:id/disconnect')],
  },
  remove_ssh_environment: {
    ...OPERATOR_MUTATION,
    routes: [del('/api/environments/ssh/:id')],
  },

  // ── operations: config, analytics, knowledge ───────────────────────────
  get_config: { ...READ, routes: [get('/config/app')] },
  update_config: { ...OPERATOR_MUTATION, routes: [put('/config/app')] },
  // Decision 2: `GET /api/analytics/usage` answers from the Station-wide
  // usage aggregate (every person's totals and per-agent rows); it reads no
  // principal, so it is an operator-wide read. The owner-scoped leaf
  // (`/api/analytics/usage-rollup`) has a different shape; pointing the tool
  // at it is a follow-up.
  get_usage: {
    ...OPERATOR_READ,
    routes: [get('/api/analytics/usage')],
  },
  // Decision 2: achievements are computed from every person's lifetime
  // usage on this Station, an operator-wide aggregate.
  get_achievements: {
    ...OPERATOR_READ,
    routes: [get('/api/analytics/achievements')],
  },
  reindex_knowledge: {
    ...OPERATOR_MUTATION,
    routes: [post('/api/knowledge/index/rebuild')],
  },
  // Hits are filtered by their root before any record is read
  // (`runtime-routes.ts`, `mayReadHitRoot`): a conversation-backed root is
  // re-read record by record as the owner; a Project root needs the owner's
  // Project `view` (the same rule as the Project routes); the personal store
  // is the operator's, so only an operator-owned session reads it.
  search_knowledge: {
    serverIds: ['station-control', 'station-knowledge'],
    ...SELF_READ,
    routes: [post('/api/knowledge/index/search')],
  },
  list_knowledge_roots: {
    ...SELF_READ,
    serverIds: ['station-knowledge'],
    routes: [get('/api/knowledge/roots')],
  },
  list_project_s3_sources: {
    ...SELF_READ,
    serverIds: ['station-knowledge'],
    routes: [get('/api/knowledge/s3-sources/projects/:projectSlug')],
  },
  list_project_s3_objects: {
    ...SELF_READ,
    serverIds: ['station-knowledge'],
    routes: [
      get('/api/knowledge/s3-sources/projects/:projectSlug/:sourceId/objects'),
    ],
  },
  read_project_s3_object: {
    ...SELF_READ,
    serverIds: ['station-knowledge'],
    routes: [
      get('/api/knowledge/s3-sources/projects/:projectSlug/:sourceId/object'),
    ],
  },
  list_knowledge_records: {
    serverIds: ['station-knowledge'],
    ...SELF_READ,
    routes: [get('/api/knowledge/roots/:rootId/records')],
  },
  get_knowledge_record: {
    serverIds: ['station-knowledge'],
    ...SELF_READ,
    routes: [get('/api/knowledge/roots/:rootId/records/:id')],
  },
  add_knowledge_record: {
    serverIds: ['station-knowledge'],
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/knowledge/roots/:rootId/records')],
  },
  migrate_knowledge: {
    ...OPERATOR_MUTATION,
    routes: [post('/api/knowledge/migrate')],
  },

  // ── platform: integrations, providers, plugins ─────────────────────────
  list_integrations: { ...READ, routes: [get('/integrations')] },
  get_integration: { ...READ, routes: [get('/integrations/:id')] },
  create_integration: { ...PERSON_ONLY, routes: [post('/integrations')] },
  delete_integration: {
    ...OPERATOR_MUTATION,
    routes: [del('/integrations/:id')],
  },
  list_registry_integrations: {
    ...READ,
    routes: [get('/api/registry/integrations')],
  },
  install_registry_integration: {
    ...PERSON_ONLY,
    routes: [post('/api/registry/integrations/install')],
  },
  list_providers: { ...READ, routes: [get('/api/providers')] },
  create_provider: { ...PERSON_ONLY, routes: [post('/api/providers')] },
  // The plugins visible to the owner (`PluginVisibilityService`).
  list_plugins: {
    ...SELF_READ,
    routes: [get('/api/plugins')],
  },
  // Guidance only: it answers from the tool and calls nothing.
  install_plugin: {
    assurance: 'any',
    role: 'none',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [],
  },
  // A proposal is an ask a person completes; the route answers an agent
  // with only its id and status, and an update/remove proposal names only a
  // plugin visible to the owner (`plugin-proposal-routes.ts`).
  propose_plugin_install: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/plugin-proposals')],
  },
  validate_plugin: { ...READ, routes: [post('/api/plugins/validate')] },
  // Decision 2: the route is operator-only (`operatorOnly`): it lists every
  // installed plugin and runs `git fetch` in each. It keys on the operator's
  // principal id, which an operator-owned session at any assurance now
  // resolves to, so the table must hold it to a bound operator.
  check_plugin_updates: {
    ...OPERATOR_READ,
    routes: [get('/api/plugins/check-updates')],
  },
  update_plugin: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/plugin-proposals')],
  },
  remove_plugin: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/plugin-proposals')],
  },

  // ── basis + session inventory (MCP App tools) ──────────────────────────
  // Each reads its sessions and Tasks with the owner's session authority.
  get_answer_assessment_target: {
    ...SELF_READ,
    routes: [
      get(
        '/api/orchestration/sessions/:sessionId/turns/:turnId/assessment/target',
      ),
    ],
  },
  publish_answer_assessment: {
    ...SELF_READ,
    toolClass: 'mutating',
    routes: [
      put('/api/orchestration/sessions/:sessionId/turns/:turnId/assessment'),
    ],
  },
  remove_answer_assessment: {
    ...SELF_READ,
    toolClass: 'mutating',
    routes: [
      del('/api/orchestration/sessions/:sessionId/turns/:turnId/assessment'),
    ],
  },
  get_basis: {
    ...SELF_READ,
    routes: [
      get('/api/orchestration/sessions/:sessionId/turns/:turnId/basis'),
      get('/api/tasks/:taskId/basis'),
    ],
  },
  get_task_basis: {
    ...SELF_READ,
    routes: [
      post('/api/tasks/:taskId/basis/app-read'),
      del('/api/tasks/:taskId/basis/app-read'),
    ],
  },
  get_session_inventory: {
    ...SELF_READ,
    routes: [
      post('/api/orchestration/sessions/:sessionId/inventory/app-read'),
      del('/api/orchestration/sessions/:sessionId/inventory/app-read'),
      post('/api/tasks/:taskId/sessions/:sessionId/inventory/app-read'),
      del('/api/tasks/:taskId/sessions/:sessionId/inventory/app-read'),
    ],
  },

  // ── declared outputs ───────────────────────────────────────────────────
  read_pull_request_guide: {
    ...OPERATOR_READ,
    routes: [get('/api/pull-requests/:provider/:host/:owner/:repo/:ref/guide')],
  },
  write_pull_request_guides: {
    ...OPERATOR_MUTATION,
    routes: [
      post('/api/pull-requests/:provider/:host/:owner/:repo/:ref/guide'),
    ],
  },
  // #3161: records a pull request on the caller's OWN session and the turn it
  // is running, in the event store at that turn's completion. The route reads
  // the session from the verified caller, never the body, and holds it to the
  // one scope rule (`refuseOutOfScopeDispatch`). A candidate only: a person
  // keeps it onto a Task. Not a bounded write: it reads the forge and writes
  // a durable session record, so it keeps the mutating approval.
  declare_pull_request: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/orchestration/station-control/declare-pull-request')],
  },
  // The same for a file in the caller's own folder. Station reads it with its
  // own rights, so the route takes no path that leaves that folder.
  declare_file: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [post('/api/orchestration/station-control/declare-file')],
  },
  // Epic #4003: the brief for the caller's OWN Task. The route reads the
  // session from the verified caller and the Task from that session's
  // immutable room execution binding; the tool takes no arguments.
  get_task_brief: {
    ...SELF_READ,
    ownTask: true,
    routes: [get('/api/orchestration/station-control/task-brief')],
  },
  // #5067: the caller's OWN Project Library. The route reads the Project
  // Station recorded for the verified caller's Session; no argument names it.
  list_project_library: {
    ...SELF_READ,
    routes: [get('/api/orchestration/station-control/project-library')],
  },
  read_project_library_file: {
    ...SELF_READ,
    routes: [get('/api/orchestration/station-control/project-library/file')],
  },
  // #4003: write the Task memory of the caller's OWN Session's Task: one
  // summary revision, or one keyed record version. The routes read the
  // Session from the verified caller and the Task from its immutable room
  // execution binding, never the body, and hold it to the one scope rule.
  // Bounded writes: every bound is a refusal, every earlier revision or
  // version is kept, and neither reaches the room document or Task status.
  task_summary_update: {
    assurance: 'any',
    role: 'self',
    ownTask: true,
    toolClass: 'bounded-write',
    personOnly: 'never',
    routes: [post('/api/orchestration/station-control/task-summary')],
  },
  task_record: {
    assurance: 'any',
    role: 'self',
    ownTask: true,
    toolClass: 'bounded-write',
    personOnly: 'never',
    routes: [post('/api/orchestration/station-control/task-record')],
  },

  // #5065: the memory of the caller Session's OWN Project. The routes read
  // the Session from the verified caller and the Project from that Session's
  // start, never the arguments, and hold it to the one scope rule. list and
  // read are reads. remember is a bounded write: it appends one note, capped
  // in count and size, and never overwrites or deletes; a note is never an
  // instruction or a grant. forget deletes a note (possibly one a person
  // wrote), so it is mutating and keeps the normal approval posture.
  list_project_notes: {
    ...SELF_READ,
    routes: [get('/api/orchestration/station-control/project-memory')],
  },
  read_project_note: {
    ...SELF_READ,
    routes: [get('/api/orchestration/station-control/project-memory/:id')],
  },
  remember_project_note: {
    assurance: 'any',
    role: 'self',
    toolClass: 'bounded-write',
    personOnly: 'never',
    routes: [post('/api/orchestration/station-control/project-memory')],
  },
  forget_project_note: {
    assurance: 'any',
    role: 'self',
    toolClass: 'mutating',
    personOnly: 'never',
    routes: [del('/api/orchestration/station-control/project-memory/:id')],
  },

  task_thread_list: {
    ...SELF_READ,
    ownTask: true,
    routes: [get('/api/orchestration/station-control/task-threads')],
  },
  task_thread_reply: {
    assurance: 'any',
    role: 'self',
    ownTask: true,
    toolClass: 'bounded-write',
    personOnly: 'never',
    routes: [post('/api/orchestration/station-control/task-thread-reply')],
  },
  task_thread_resolve: {
    assurance: 'any',
    role: 'self',
    toolClass: 'bounded-write',
    personOnly: 'never',
    routes: [post('/api/orchestration/station-control/task-thread-resolve')],
  },

  // ── notify ─────────────────────────────────────────────────────────────
  html_render: {
    assurance: 'any',
    role: 'self',
    toolClass: 'bounded-write',
    personOnly: 'never',
    enforcedBy: 'route',
    routes: [post('/api/html-replies/render')],
  },
  html_preview: {
    assurance: 'any',
    role: 'self',
    toolClass: 'bounded-write',
    personOnly: 'never',
    enforcedBy: 'route',
    routes: [post('/api/html-replies/preview')],
  },
  notify_user: {
    assurance: 'any',
    role: 'self',
    toolClass: 'bounded-write',
    personOnly: 'never',
    enforcedBy: 'route',
    routes: [post('/api/notifications/agent')],
  },
  // The route answers only for the session the forwarded credential names
  // (its own scope's counters); without one it refuses.
  workload_status: {
    ...READ,
    enforcedBy: 'route',
    routes: [get('/api/system/workload/session')],
  },
} as const satisfies Record<string, StationControlToolPolicy>;

export type StationControlToolName = keyof typeof STATION_CONTROL_TOOL_POLICY;

/**
 * Routes a station-control tool process reaches that belong to no single
 * tool. Each is authorized by its own handler (`enforcedBy: 'route'`):
 *
 * - the verified-caller projection (no production client since stdio
 *   children stopped carrying a caller token); it answers only from the
 *   forwarded credential, never widening anything;
 * - the browser-agent operations the station-browser tools use; that route
 *   already requires a bound, elevation-eligible caller (#122/#123) and is
 *   deliberately unchanged here.
 */
export const STATION_CONTROL_INFRASTRUCTURE_POLICY = {
  'station-control-caller': {
    ...READ,
    enforcedBy: 'route',
    routes: [get('/api/orchestration/station-control/caller')],
  },
  'station-browser': {
    assurance: 'bound',
    role: 'project',
    projectAction: 'edit',
    toolClass: 'mutating',
    personOnly: 'never',
    enforcedBy: 'route',
    routes: [post('/api/browser-agent/:operation')],
  },
} as const satisfies Record<string, StationControlToolPolicy>;

// ── typed refusals ─────────────────────────────────────────────────────────

const STATION_CONTROL_REFUSAL_CODES = [
  'station_control_caller_required',
  'station_control_assurance_insufficient',
  'station_control_role_required',
  'station_control_person_only',
  /** An internal request to a route no tool reaches: fail closed. */
  'station_control_route_unmapped',
  /**
   * #2377 slice C3b: a dispatch or follow-up that carries an approval posture
   * from a caller that is not a bound operator.
   */
  'station_control_posture_not_allowed',
  /**
   * A caller that is not bound aims a dispatch, steer or follow-up outside
   * its own scope (another Project, the global space, a Project it cannot
   * confirm, a Session that runs `host`, another Station). The refusal's
   * `reason` says which ({@link StationControlOutOfScopeReason}).
   */
  'station_control_out_of_scope',
  /**
   * #4769: a session whose network Station restricts calls a tool withheld
   * from such sessions (`RESTRICTED_NETWORK_STATION_CONTROL_TOOLS`).
   */
  'station_control_network_restricted',
] as const;
export type StationControlRefusalCode =
  (typeof STATION_CONTROL_REFUSAL_CODES)[number];

/**
 * Why the scope rule refused a caller that is not bound
 * (`station_control_out_of_scope`). Each has fixed copy; none names a
 * Project, so a refusal never tells the caller more about a Session than
 * that it is outside the caller's own scope, and in which direction.
 */
export const STATION_CONTROL_OUT_OF_SCOPE_REASONS = [
  /** The caller runs in a Project; the target is in another Project. */
  'other-project',
  /** The caller runs in a Project; the target is in the global space. */
  'global-space',
  /** The caller runs in the global space; the target is in a Project. */
  'project-from-global',
  /**
   * The target's Project is not one the caller's owner can use here: Station
   * cannot confirm it (no such Project, a folder missing, moved or outside
   * it), or, for a new Session, the owner may not dispatch in the Project
   * named. One reason for both, so a refusal never tells whether a Project
   * the owner is not a member of exists.
   */
  'target-unavailable',
  /** Station cannot confirm the caller's own Project. */
  'unreadable-caller',
  /** The target, or a Session of its conversation, runs unconfined. */
  'host',
  /** The target is on another Station. */
  'remote',
  /** A wake-up names, or belongs to, a conversation that is not the caller's own. */
  'other-conversation',
  /**
   * #6067: a chat's default tools asked for work that needs the person's
   * go-ahead (outside the chat's own Project and folder, the reserved Station
   * Agent a Project named, or an Agent set to ask first). Station put the
   * question on the chat and nobody has answered it yet.
   */
  'default-tools-needs-approval',
  /** #6067: the person answered that question with no. */
  'default-tools-declined',
  /** #6067: Station could not put that question on the chat. */
  'default-tools-approval-unavailable',
  /**
   * #6067: a chat's default tools, on an engine whose credential is a header
   * token, aimed outside the chat's own Project and folder. That credential
   * is held to the chat's own scope, with or without the person's approval.
   */
  'default-tools-own-project',
  /**
   * #6067: a chat's default tools named the reserved Station Agent, which
   * holds Station Control, where no Project's Agent list names it.
   */
  'default-tools-agent',
  /**
   * #6067: a chat's default tools named no place to work, and Station has no
   * folder on record for the chat to start the task beside.
   */
  'default-tools-no-folder',
  /**
   * The Agent a delegation names is not available in the Project (or the
   * global space) the task would run in: another Project owns it, or the
   * Project's Agent list leaves it out (`agentAvailableInProject`).
   */
  'agent-unavailable',
  /** #6067: a chat's default tools named a chat it did not start. */
  'default-tools-conversation',
  /**
   * #6067: what a chat's default tools asked to start is no longer what
   * Station decided on: the owner's access, the Project's Agent list or the
   * chat's own Agent setting changed while the person was being asked, or
   * before the engine started.
   */
  'default-tools-changed',
] as const;
export type StationControlOutOfScopeReason =
  (typeof STATION_CONTROL_OUT_OF_SCOPE_REASONS)[number];

export interface StationControlRefusal {
  readonly code: StationControlRefusalCode;
  readonly message: string;
  /** Only on `station_control_out_of_scope`, when the rule knows why. */
  readonly reason?: StationControlOutOfScopeReason;
}

/** The body both the server guard and the tool-side check return. */
export function stationControlRefusalBody(refusal: StationControlRefusal): {
  success: false;
  code: StationControlRefusalCode;
  error: string;
  reason?: StationControlOutOfScopeReason;
} {
  return {
    success: false,
    code: refusal.code,
    error: refusal.message,
    ...(refusal.reason ? { reason: refusal.reason } : {}),
  };
}

const REFUSAL_MESSAGES: Record<StationControlRefusalCode, string> = {
  station_control_caller_required:
    'Station tools need a verified calling session, and this request does not carry one. They work only from inside a Station session.',
  station_control_assurance_insufficient:
    "This action needs a credential that stayed inside Station. This engine's station-control credential could have been copied by another process, so Station will not take this action on its word. Ask the person to do it in Station, or run it from an engine Station hosts in-process.",
  station_control_role_required:
    'Only an agent acting for the Station operator may do this. The person this session acts for is not the operator (or Station has no recorded owner for the session), so ask the operator to do it in Station.',
  station_control_person_only:
    "A person must do this in Station: it runs code on this host or stores credentials. Ask the person to do it in Station's UI; no agent tool can.",
  station_control_route_unmapped:
    'No station-control tool reaches this Station route, so Station refuses it for internal callers.',
  station_control_posture_not_allowed:
    "An agent may not choose the approval mode of a Session it starts or continues. Send the request without one. Without an approval mode, the Session uses the conversation's recorded mode; a new delegated task starts at your own chat's approval level, and any other new Session at its Agent's saved default, else this Station's default. Ask the person to change the mode in Station if it needs to differ.",
  // The copy when the reason is not known (the spawn-side recheck, whose
  // refusal crosses the dispatch as a code only).
  station_control_network_restricted:
    "This Session's network is restricted, and this tool would have Station act outside its sandbox for it (a device, Station's browser or preview, another Session, or an operator setting). Ask the person to do it in Station.",
  station_control_out_of_scope:
    'That Session would run outside your own scope, or its folder is no longer the one Station admitted. An agent that Station does not host in-process may start or steer Sessions only in its own Project (or, from the global space, only in the global space), on this Station, and never one that runs unconfined. To start a new Session in your own Project, omit projectSlug and projectPath; otherwise ask the person to do it in Station.',
};

/** The bound ("Station hosts it in-process") rule, said once for every reason. */
const SCOPE_RULE =
  'An agent that Station does not host in-process may start or steer Sessions only in its own scope.';

const OUT_OF_SCOPE_MESSAGES: Record<StationControlOutOfScopeReason, string> = {
  'other-project': `That Session is outside your Project: it runs in another Project. ${SCOPE_RULE} To start a new Session in your own Project, omit projectSlug and projectPath. Otherwise ask the person to do it in Station.`,
  'global-space': `That Session is outside your Project: it runs in the global space (no Project). ${SCOPE_RULE} To start a new Session in your own Project, omit projectSlug and projectPath. Otherwise ask the person to do it in Station.`,
  'project-from-global': `You run in the global space (no Project), and that Session is in a Project. ${SCOPE_RULE} From the global space, name a folder that no Project contains, or omit projectSlug and projectPath. Otherwise ask the person to do it in Station.`,
  'target-unavailable':
    "That Session's Project isn't one this Session can use: it doesn't exist on this Station, the person this Session acts for may not do this there, or the folder is missing, moved or outside that Project. Omit projectSlug and projectPath to use your own Project, or ask the person to do it in Station.",
  'unreadable-caller': `Station cannot confirm which Project your own Session belongs to, so it cannot tell whether that Session is in your scope. ${SCOPE_RULE} Ask the person to do it in Station.`,
  host: 'That Session runs unconfined (host), so only the person, or an agent Station hosts in-process, can steer it. Ask the person to do it in Station.',
  'other-conversation':
    'You can only schedule or cancel check-backs in your own chat.',
  remote:
    'That would run on another Station (a saved Environment, or a portable Project another Station offers). Only the person, or an agent Station hosts in-process acting for the operator, may reach another Station. Omit environmentId and name a Project on this Station (or none, for your own Project), or ask the person to do it in Station.',
  'default-tools-needs-approval':
    "Nothing was started. This needs the person's approval. Station asked them in this chat and nobody answered while it waited, so the question is closed. Tell them, and make the same call again when they are ready: Station asks them again then.",
  'default-tools-declined':
    'Nothing was started. The person declined this in Station. Tell them it was not started, and do not ask again unless they say to.',
  'default-tools-approval-unavailable':
    "Nothing was started. This needs the person's approval, and Station could not ask them in this chat. Ask the person to start it in Station.",
  'default-tools-own-project':
    "Nothing was started. On this engine, this chat's Station tools start work only in the chat's own Project, or its own folder when it has no Project. Omit projectSlug, projectPath and environmentId to work here, or ask the person to start it in Station.",
  'default-tools-agent':
    "This chat's Station tools hand work to Station Assistant only in a Project whose Agent list names it, and then only after the person approves. Pick another Agent from list_delegation_targets, or ask the person to do it in Station.",
  'default-tools-no-folder':
    'Nothing was started. Station has no folder on record for this chat, so it cannot start a task beside it. Name a Project with projectSlug, or ask the person to start it in Station.',
  'agent-unavailable':
    "That Agent isn't available where this task would run: another Project owns it, or that Project's Agent list leaves it out. Pick an Agent from list_delegation_targets for that Project, or ask the person to change the Project's Agents in Station.",
  'default-tools-conversation':
    "This chat's Station tools can settle or reopen only this chat and the tasks it delegated. Ask the person to do it in Station.",
  'default-tools-changed':
    'Nothing was started. Where this would run, or who may run it there, changed while Station was checking. Make the same call again; Station asks the person again if it still needs their approval.',
};

export function stationControlRefusal(
  code: StationControlRefusalCode,
): StationControlRefusal {
  return { code, message: REFUSAL_MESSAGES[code] };
}

/** `station_control_out_of_scope` with the fixed copy for its reason. */
export function stationControlOutOfScopeRefusal(
  reason: StationControlOutOfScopeReason,
): StationControlRefusal {
  return {
    code: 'station_control_out_of_scope',
    message: OUT_OF_SCOPE_MESSAGES[reason],
    reason,
  };
}

/**
 * `agent-unavailable`, naming the Agent and where it is not available in the
 * person's nouns. Said only to a caller the scope rule has already admitted
 * to that Project, which named both itself.
 */
export function stationControlAgentUnavailableRefusal(
  agentName: string,
  projectName: string | undefined,
): StationControlRefusal {
  const where = projectName ?? 'chats outside a Project';
  return {
    code: 'station_control_out_of_scope',
    message: `${agentName} isn't available in ${where}. Pick an Agent from list_delegation_targets for that Project, or ask the person to change the Project's Agents in Station.`,
    reason: 'agent-unavailable',
  };
}

// ── evaluation ─────────────────────────────────────────────────────────────

/** The verified-caller facts evaluation reads; the rest is irrelevant here. */
export interface StationControlPolicyCaller {
  readonly assurance: 'bound' | 'delegated-custody' | 'bearer-exposed';
  /** Its own session, and that session's conversation when it has one. */
  readonly sessionId?: string;
  readonly conversationId?: string;
  readonly appearanceOwnerId?: string;
  /** The turn-scoped own-Task grant; see `StationControlToolPolicy.ownTask`. */
  readonly ownTaskId?: string;
  readonly principal?: {
    readonly id: string;
    readonly elevationEligible: boolean;
    /** RD-1: see `StationControlCallerPrincipal.narrowed`. */
    readonly narrowed?: true;
  };
  /** Its own session's Project; authority needs `session-record`. */
  readonly localProjectId?: string;
  readonly projectIdSource?: 'session-record' | 'slug-lookup';
  /** Display only; its presence without a record makes the scope unreadable. */
  readonly projectSlug?: string;
  /** #6067: see `StationControlCaller.defaultSet`. */
  readonly defaultSet?: true;
}

/**
 * #2377 slice C: the scope a session runs in (owner decision 2026-09-27).
 *
 * - `project`: its session-record Project (`ProjectConfig.id`, stamped when
 *   it started).
 * - `global`: it has no Project at all; the operator's "global space", a
 *   scope of its own. A plain folder (`{kind:'directory'}`) is global only
 *   when no Project's working directory contains it; otherwise it is that
 *   Project's (`stationControlDirectoryScope`), so a global agent never
 *   reaches into a Project implicitly.
 * - `unreadable`: it names a Project Station cannot confirm as a session
 *   record (a slug looked up now, a refused stamp, a slug with no Project).
 *   It matches nothing, so it refuses.
 */
export type StationControlScope =
  | { readonly kind: 'project'; readonly id: string }
  | { readonly kind: 'global' }
  | { readonly kind: 'unreadable' };

/** The Project facts of a session record, as the caller resolver reads them. */
export interface StationControlSessionProjectFacts {
  readonly localProjectId?: string;
  readonly projectIdSource?: 'session-record' | 'slug-lookup';
  readonly projectSlug?: string;
}

/** The one derivation of a session's {@link StationControlScope}. */
export function stationControlSessionScope(
  facts: StationControlSessionProjectFacts,
): StationControlScope {
  if (facts.projectIdSource === 'session-record' && facts.localProjectId)
    return { kind: 'project', id: facts.localProjectId };
  if (facts.localProjectId || facts.projectIdSource || facts.projectSlug)
    return { kind: 'unreadable' };
  return { kind: 'global' };
}

/** Whether two scopes are the same Project, or both the global space. */
export function sameScope(
  a: StationControlScope,
  b: StationControlScope,
): boolean {
  if (a.kind === 'unreadable' || b.kind === 'unreadable') return false;
  if (a.kind === 'global' || b.kind === 'global') return a.kind === b.kind;
  return a.id === b.id;
}

/**
 * What the server's records say about the thread or new session a
 * station-control dispatch, steer or adopt reaches (#2377 slice C).
 */
export interface StationControlDispatchTarget {
  /** Its recorded owner; absent when it has none. */
  readonly ownerId?: string;
  readonly scope: StationControlScope;
  /** Whether it runs `host` (unconfined): its start stamp or a recorded `never`. */
  readonly host: boolean;
  /** Whether it lives on another Station (a saved peer or SSH Environment). */
  readonly remote: boolean;
  /**
   * Whether the owner holds the Project action the call needs there
   * (`execute` to dispatch, `approve` to answer a worker's request). Absent
   * when the call needs none (a dispatch in the global space).
   */
  readonly ownerHoldsAction?: boolean;
}

/**
 * #2377 slices C1 and C2a: the ONE scope rule for everything a
 * station-control caller aims at a session: a steer, an adoption, a new
 * dispatch, a follow-up. `undefined` means allowed; `target` absent means
 * the server could not read it, which refuses.
 *
 * - A bound operator caller keeps the operator's reach (decision 3); the
 *   route's own session authorization still limits it.
 * - Everyone else: only its own owner's sessions, never another Station
 *   (decision 3: remote needs bound + operator), and only with the Project
 *   action the call needs held by the owner (`ownerHoldsAction`).
 * - Beyond that a bound caller is free; any other caller stays in its own
 *   session's scope (same Project, or both global) and never reaches a
 *   thread that runs `host`.
 *
 * The refusal names what would have admitted it:
 * `station_control_assurance_insufficient` when only a bound caller acting
 * for the same person would pass and the rule may not say more (a target it
 * cannot read, or another owner's, reads the same as one that does not
 * exist); `station_control_role_required` when no credential would; and
 * `station_control_out_of_scope`, with its reason, when the caller's own
 * owner holds the target but it lies outside the caller's scope: another
 * Station, a Project Station cannot confirm, a Session that runs `host`, or
 * another Project or the global space. That one the agent can act on: stay
 * in its own scope, or ask the person.
 */
export function stationControlScopeRefusal(
  caller: StationControlPolicyCaller | null,
  target: StationControlDispatchTarget | undefined,
  isOperatorPrincipal?: (principalId: string) => boolean,
): StationControlRefusal | undefined {
  if (!caller) return stationControlRefusal('station_control_caller_required');
  const operator = isOperatorCaller(caller, { caller, isOperatorPrincipal });
  const bound = caller.assurance === 'bound';
  if (operator && bound) return undefined;
  const notOperatorEnough = operator
    ? stationControlRefusal('station_control_assurance_insufficient')
    : operatorRoleRefusal(
        caller.principal,
        isOperatorPrincipal ?? isStationControlOperator,
      );
  if (!target || !ownsThread(caller, target)) return notOperatorEnough;
  // Another Station needs a bound operator (decision 3): a non-operator has
  // no credential that would reach it.
  if (target.remote)
    return operator
      ? stationControlOutOfScopeRefusal('remote')
      : notOperatorEnough;
  // A Project Station cannot confirm holds no action for anyone (bound or
  // not). A new Session in a named Project the owner may not dispatch in
  // arrives here as unreadable too (`newTarget`), so the two read alike.
  if (target.scope.kind === 'unreadable')
    return stationControlOutOfScopeRefusal('target-unavailable');
  if (target.ownerHoldsAction === false)
    return stationControlRefusal('station_control_role_required');
  if (bound) return undefined;
  // `host` is decided before the scope comparison, so a Session that runs
  // unconfined reads as `host` even in the caller's own scope (and a host
  // Session in another scope reads as `host`, not as another Project).
  if (target.host) return stationControlOutOfScopeRefusal('host');
  const own = stationControlSessionScope(caller);
  if (sameScope(own, target.scope)) return undefined;
  if (own.kind === 'unreadable')
    return stationControlOutOfScopeRefusal('unreadable-caller');
  if (own.kind === 'global')
    return stationControlOutOfScopeRefusal('project-from-global');
  return stationControlOutOfScopeRefusal(
    target.scope.kind === 'global' ? 'global-space' : 'other-project',
  );
}

export interface StationControlPolicyContext {
  /** `null` when the request carried no verified caller. */
  readonly caller: StationControlPolicyCaller | null;
  /**
   * Whether this principal is the Station operator. Defaults to the personal
   * host's operator id ({@link STATION_CONTROL_OPERATOR_PRINCIPAL_ID}); the
   * server guard injects its own composition.
   */
  readonly isOperatorPrincipal?: (principalId: string) => boolean;
  /** The parsed JSON request body, for body-dependent person-only rules. */
  readonly body?: unknown;
  /**
   * For `retarget-of-granted-job-is-person-only`: whether this request changes
   * what a job that holds unattended grants runs. Only the server can know
   * (it reads the grant store); absent means it does not.
   */
  readonly retargetsGrantedJob?: boolean;
  /**
   * For `thread-commands-stay-in-scope`: what the server's records say about
   * the thread a scoped command names. Only the server can
   * know it; absent means the guard could not read it, which refuses.
   */
  readonly commandThread?: StationControlDispatchTarget;
  /**
   * For `wake-up-stays-in-own-conversation`: the conversation the request
   * names. `undefined` when it names none (the caller's own is used);
   * `null` when it names a wake-up Station cannot find, which refuses.
   */
  readonly wakeUpConversationId?: string | null;
  /**
   * For `automation-target-stays-in-own-conversation`: the conversation a
   * job body's `target` names. `undefined` when the body has no target;
   * `null` when it names none an agent may use (a dedicated conversation).
   */
  readonly automationTargetConversationId?: string | null;
}

const ASSURANCE_RANK = {
  'bearer-exposed': 0,
  'delegated-custody': 1,
  bound: 2,
} as const;
const REQUIREMENT_RANK: Record<StationControlAssuranceRequirement, number> = {
  any: 0,
  'delegated-custody': 1,
  bound: 2,
};

export function personOnlyApplies(
  policy: Pick<StationControlToolPolicy, 'personOnly'>,
  body: unknown,
): boolean {
  if (policy.personOnly === 'always') return true;
  if (policy.personOnly === 'when-trust-all-tools')
    return (
      !!body &&
      typeof body === 'object' &&
      (body as { trustAllTools?: unknown }).trustAllTools === true
    );
  return false;
}

/**
 * Whether a session whose credential has `assurance` could ever be allowed to
 * call this tool, judged from the tool's STATIC requirements only: a
 * person-only action (`personOnly: 'always'`) no agent can take, and an
 * assurance the credential's channel can never reach (the channel is fixed
 * when the token is minted). `tools/list` hides a tool this answers `false`
 * for, so an agent is not offered a tool it can only be refused.
 *
 * Deliberately NOT read here: the operator role and anything a target or
 * body decides. The session's recorded owner can appear after the engine
 * first lists its tools, and a target-dependent rule is a call-time answer,
 * so both stay call-time refusals. Hiding only ever removes a tool from the
 * list; the server guard still decides every request, listed or not.
 */
export function stationControlToolListable(
  policy: Pick<StationControlToolPolicy, 'assurance' | 'personOnly'>,
  assurance: StationControlPolicyCaller['assurance'],
): boolean {
  if (policy.personOnly === 'always') return false;
  return ASSURANCE_RANK[assurance] >= REQUIREMENT_RANK[policy.assurance];
}

/**
 * Decide one policy for one request. `undefined` means allowed.
 *
 * Order: a person-only action is refused whoever asks (no agent can take it,
 * so "ask the person" is the actionable answer even for a caller-less
 * request); then a caller-less request is refused (decision 4, slice D),
 * also for a route that decides the rest itself (`enforcedBy: 'route'`);
 * then the assurance; then a recorded owner for a principal-scoped action;
 * then the operator role.
 */
export function evaluateStationControlPolicy(
  policy: StationControlToolPolicy,
  context: StationControlPolicyContext,
): StationControlRefusal | undefined {
  const refusal = evaluatePolicyRequirements(policy, context);
  if (
    !refusal ||
    !policy.refusalHint ||
    refusal.code === 'station_control_person_only'
  )
    return refusal;
  return { ...refusal, message: `${refusal.message} ${policy.refusalHint}` };
}

function evaluatePolicyRequirements(
  policy: StationControlToolPolicy,
  context: StationControlPolicyContext,
): StationControlRefusal | undefined {
  if (personOnlyApplies(policy, context.body))
    return stationControlRefusal('station_control_person_only');
  const caller = context.caller;
  // Decision 4 (slice D): Station's own engine now calls as its session, so
  // a request with no verified caller is a copied internal token or a stray
  // child. It acts for no one and may do nothing.
  if (!caller) return stationControlRefusal('station_control_caller_required');
  if (policy.enforcedBy === 'route') return undefined;
  if (ASSURANCE_RANK[caller.assurance] < REQUIREMENT_RANK[policy.assurance])
    return stationControlRefusal('station_control_assurance_insufficient');
  // Decision 2: a principal-scoped action reads or writes as the principal
  // the session acts for; a session with no recorded owner acts for no one.
  // #4511: a Session that acts for no one, in the running turn a person
  // typed after taking it over, may use the tools that only read or write
  // its own Task, and nothing else on that account.
  if (
    !caller.principal &&
    !(policy.role === 'self' && policy.ownTask && caller.ownTaskId) &&
    (policy.role === 'self' ||
      policy.role === 'project' ||
      (policy.role === 'appearance' && !caller.appearanceOwnerId))
  )
    return {
      code: 'station_control_role_required',
      message:
        'This session has no verified person to act for. Ask from the original chat or have the person complete the action in Station.',
    };
  if (policy.role === 'operator') {
    const principal = caller.principal;
    const isOperator = context.isOperatorPrincipal ?? isStationControlOperator;
    if (!principal?.elevationEligible || !isOperator(principal.id))
      return operatorRoleRefusal(principal, isOperator);
  }
  return undefined;
}

/** The operator predicate a policy context falls back to. */
function isStationControlOperator(principalId: string): boolean {
  return principalId === STATION_CONTROL_OPERATOR_PRINCIPAL_ID;
}

/**
 * `station_control_role_required`, saying why when the session is the
 * operator's but this turn was sent from a device with limited access
 * (RD-1), so the agent and the chat show it rather than a refusal that
 * reads as someone else's session.
 */
export function operatorRoleRefusal(
  principal: StationControlPolicyCaller['principal'],
  isOperator: (id: string) => boolean,
): StationControlRefusal {
  return principal?.narrowed === true && isOperator(principal.id)
    ? {
        code: 'station_control_role_required',
        message: NARROWED_OPERATOR_TURN_MESSAGE,
      }
    : stationControlRefusal('station_control_role_required');
}

/** Owner decision RD-1: why a turn runs without the operator's powers. */
export const NARROWED_OPERATOR_TURN_MESSAGE =
  'This turn was sent from a device paired with limited access, so it runs without the Station operator’s elevated tools, Computer access or browser. Send it from the computer running Station, or from a device paired with standard access.';

const REFUSAL_STAGE: Record<StationControlRefusalCode, number> = {
  station_control_route_unmapped: 0,
  station_control_person_only: 1,
  station_control_caller_required: 2,
  station_control_assurance_insufficient: 3,
  station_control_role_required: 4,
  // Decided at the dispatch routes (and the scope route rule), never by the
  // table.
  station_control_posture_not_allowed: 5,
  station_control_out_of_scope: 5,
  // #4769: decided by the guard after the table, never by it.
  station_control_network_restricted: 6,
};

// ── route matching ─────────────────────────────────────────────────────────

interface IndexedRoute {
  readonly method: StationControlHttpMethod;
  readonly segments: readonly string[];
  readonly literalCount: number;
  readonly owners: readonly string[];
  readonly policies: readonly StationControlToolPolicy[];
  readonly rules: readonly StationControlRouteRule[];
}

function segmentsOf(path: string): string[] {
  return path.split('/').filter((segment) => segment.length > 0);
}

function buildRouteIndex(): readonly IndexedRoute[] {
  const byKey = new Map<
    string,
    {
      method: StationControlHttpMethod;
      segments: string[];
      owners: string[];
      policies: StationControlToolPolicy[];
      rules: StationControlRouteRule[];
    }
  >();
  const add = (owner: string, policy: StationControlToolPolicy) => {
    for (const route of policy.routes) {
      const segments = segmentsOf(route.path);
      // Parameter names do not distinguish routes; `:slug` and `:id` at the
      // same position are the same leaf to the router.
      const key = `${route.method} /${segments
        .map((segment) => (segment.startsWith(':') ? ':' : segment))
        .join('/')}`;
      const entry = byKey.get(key) ?? {
        method: route.method,
        segments,
        owners: [],
        policies: [],
        rules: [],
      };
      entry.owners.push(owner);
      entry.policies.push(policy);
      for (const rule of route.rules ?? [])
        if (!entry.rules.includes(rule)) entry.rules.push(rule);
      byKey.set(key, entry);
    }
  };
  for (const [name, policy] of Object.entries(STATION_CONTROL_TOOL_POLICY))
    add(name, policy);
  for (const [name, policy] of Object.entries(
    STATION_CONTROL_INFRASTRUCTURE_POLICY,
  ))
    add(name, policy);
  return [...byKey.values()].map((entry) => ({
    ...entry,
    literalCount: entry.segments.filter((segment) => !segment.startsWith(':'))
      .length,
  }));
}

let routeIndex: readonly IndexedRoute[] | undefined;

function matches(route: IndexedRoute, segments: readonly string[]): boolean {
  if (route.segments.length !== segments.length) return false;
  return route.segments.every(
    (pattern, index) => pattern.startsWith(':') || pattern === segments[index],
  );
}

export interface StationControlRouteMatch {
  /** Every tool (or infrastructure entry) that reaches this leaf. */
  readonly owners: readonly string[];
  readonly policies: readonly StationControlToolPolicy[];
  /** Body-dependent rules this leaf carries whichever tool reaches it. */
  readonly rules: readonly StationControlRouteRule[];
}

/**
 * The table leaf a request reaches, or `undefined` when no tool reaches it.
 * A literal segment outranks a parameter (`GET /api/connections/agents`
 * is not `GET /api/connections/:id`), the way the router resolves it.
 * `HEAD` is a `GET`.
 */
/**
 * #4511: whether every tool that reaches this route only reads or writes the
 * caller's own Task, so the own-Task grant may pass the scope rule there.
 */
export function stationControlOwnTaskRoute(
  method: string,
  path: string,
): boolean {
  const match = matchStationControlRoute(method, path);
  return (
    !!match &&
    match.policies.length > 0 &&
    match.policies.every((policy) => policy.ownTask === true)
  );
}

function bestIndexedRoute(
  method: string,
  path: string,
): IndexedRoute | undefined {
  routeIndex ??= buildRouteIndex();
  const normalized = method.toUpperCase() === 'HEAD' ? 'GET' : method;
  const segments = segmentsOf(path);
  if (
    UNMAPPED_LITERAL_ROUTES.some(
      (route) =>
        route.method === normalized && route.path === `/${segments.join('/')}`,
    )
  )
    return undefined;
  let best: IndexedRoute | undefined;
  for (const route of routeIndex) {
    if (route.method !== normalized || !matches(route, segments)) continue;
    if (!best || route.literalCount > best.literalCount) best = route;
  }
  return best;
}

export function matchStationControlRoute(
  method: string,
  path: string,
): StationControlRouteMatch | undefined {
  const best = bestIndexedRoute(method, path);
  return best
    ? { owners: best.owners, policies: best.policies, rules: best.rules }
    : undefined;
}

/**
 * #4853: leaves a delegated-result tool reaches that return no delegated
 * child's output: the catalog reads every dispatch tool shares and the
 * navigation `delegate_task` may request. A call to one of them carries no
 * child's untrusted read into the caller. Every other leaf those tools
 * reach still carries it, so a leaf added later carries until it is listed
 * here.
 */
const DELEGATED_RESULT_FREE_ROUTES: readonly StationControlRoute[] = [
  get('/api/connections/agents'),
  get('/api/connections/:id'),
  get('/api/agents'),
  get('/api/agents/:id'),
  get('/api/projects/:slug'),
  NAVIGATE_ROUTE,
];

/** #4853: whether the leaf `method path` resolves to returns no child's output. */
export function stationControlRouteReturnsNoDelegatedResult(
  method: string,
  path: string,
): boolean {
  const best = bestIndexedRoute(method, path);
  if (!best) return false;
  return DELEGATED_RESULT_FREE_ROUTES.some((route) => {
    if (route.method !== best.method) return false;
    const segments = segmentsOf(route.path);
    return (
      segments.length === best.segments.length &&
      segments.every((segment, index) => {
        const leaf = best.segments[index]!;
        return segment.startsWith(':')
          ? leaf.startsWith(':')
          : segment === leaf;
      })
    );
  });
}

/**
 * Literal leaves that a parameterized route in the table would otherwise
 * capture, but that no tool needs, so they stay unmapped (refused with
 * `station_control_route_unmapped`) like any leaf the table never names.
 *
 * - `GET /api/projects/run-locations` (#3391) matches `/api/projects/:slug`,
 *   which dispatch tools read. It names the directory every Project resolves
 *   to on this Station, including a manifest-bound execution root no other
 *   read returns; the start composer is its only consumer.
 */
const UNMAPPED_LITERAL_ROUTES: readonly { method: string; path: string }[] = [
  { method: 'GET', path: '/api/projects/run-locations' },
];

/**
 * Authorize one internal request against the table. Allowed when ANY tool
 * that reaches this leaf would allow it: the route cannot tell which tool
 * is calling, so a leaf shared by a stricter and a looser tool is only as
 * strict as the looser one (the classification test pins every such
 * sharing). A refusal reports the check that came closest to passing.
 */
export function authorizeStationControlRequest(
  method: string,
  path: string,
  context: StationControlPolicyContext,
): StationControlRefusal | undefined {
  const match = matchStationControlRoute(method, path);
  if (!match) return stationControlRefusal('station_control_route_unmapped');
  let closest: StationControlRefusal | undefined;
  for (const policy of match.policies) {
    const refusal = evaluateStationControlPolicy(policy, context);
    if (!refusal) return routeRuleRefusal(match.rules, context);
    if (!closest || REFUSAL_STAGE[refusal.code] > REFUSAL_STAGE[closest.code])
      closest = refusal;
  }
  return closest;
}

/** Commands that approve or loosen approvals (`/api/orchestration/commands`). */
const APPROVAL_COMMANDS: ReadonlySet<string> = new Set([
  'respondToRequest',
  'setApprovalMode',
]);

/** The `type` of an `/api/orchestration/commands` body, if it has one. */
function commandType(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const type = (body as { type?: unknown }).type;
  return typeof type === 'string' ? type : undefined;
}

/**
 * Whether this caller acts for the session's recorded owner: what reads and
 * owns as the owner. Unlike `elevationEligible`, a turn sent without owner
 * standing keeps it (RD-1 narrows powers, never ownership).
 */
export function callerActsForRecordedOwner<
  P extends {
    readonly id: string;
    readonly elevationEligible: boolean;
    readonly narrowed?: true;
  },
>(principal: P | undefined): principal is P {
  return principal?.elevationEligible === true || principal?.narrowed === true;
}

function isOperatorCaller(
  caller: StationControlPolicyCaller,
  context: StationControlPolicyContext,
): boolean {
  const isOperator = context.isOperatorPrincipal ?? isStationControlOperator;
  return (
    caller.principal?.elevationEligible === true &&
    isOperator(caller.principal.id)
  );
}

/** `approval-commands-need-bound-operator`. */
function approvalCommandRefusal(
  context: StationControlPolicyContext,
): StationControlRefusal | undefined {
  const type = commandType(context.body);
  if (type === undefined || !APPROVAL_COMMANDS.has(type)) return undefined;
  const caller = context.caller;
  if (!caller) return stationControlRefusal('station_control_caller_required');
  if (caller.assurance !== 'bound')
    return stationControlRefusal('station_control_assurance_insufficient');
  if (!isOperatorCaller(caller, context))
    return operatorRoleRefusal(
      caller.principal,
      context.isOperatorPrincipal ?? isStationControlOperator,
    );
  return undefined;
}

/**
 * The commands `thread-commands-stay-in-scope` holds to the caller's scope,
 * each with the body field that names its thread. The guard reads the thread
 * through this same map, so a command scoped here is always one it can read.
 *
 * Slice C3: `interruptTurn`, `stopSession` and `discardDraft` act on another
 * session as surely as a steer (stop its turn, end it, discard it), so they
 * stay in scope too, as do `steerTurnOnce` and `inspectSteerInput`. Every other command on the leaf is an approval command,
 * which needs a bound operator.
 */
export const SCOPED_THREAD_COMMAND_FIELD: Readonly<Record<string, string>> = {
  steerTurn: 'threadId',
  // The receipted steer (#3127) is a steer; inspecting a steer's input reads
  // another session's live turn.
  steerTurnOnce: 'threadId',
  steerChildWork: 'threadId',
  inspectSteerInput: 'threadId',
  adoptSession: 'sourceThreadId',
  interruptTurn: 'threadId',
  stopSession: 'threadId',
  discardDraft: 'threadId',
  releaseUnknownOwnedWork: 'threadId',
};

/** `thread-commands-stay-in-scope`: the shared scope rule, for these commands. */
function threadCommandRefusal(
  context: StationControlPolicyContext,
): StationControlRefusal | undefined {
  const type = commandType(context.body);
  if (type === undefined || !Object.hasOwn(SCOPED_THREAD_COMMAND_FIELD, type))
    return undefined;
  return stationControlScopeRefusal(
    context.caller,
    context.commandThread,
    context.isOperatorPrincipal,
  );
}

/** Only a recorded owner (`elevationEligible`) owns a session. */
function ownsThread(
  caller: StationControlPolicyCaller,
  target: StationControlDispatchTarget,
): boolean {
  return (
    callerActsForRecordedOwner(caller.principal) &&
    sameOwner(target.ownerId, caller.principal.id)
  );
}

const ROUTE_RULE_REFUSALS: Record<
  StationControlRouteRule,
  (context: StationControlPolicyContext) => StationControlRefusal | undefined
> = {
  'approval-commands-need-bound-operator': approvalCommandRefusal,
  'thread-commands-stay-in-scope': threadCommandRefusal,
  'retarget-of-granted-job-is-person-only': (context) =>
    context.retargetsGrantedJob
      ? stationControlRefusal('station_control_person_only')
      : undefined,
  'wake-up-stays-in-own-conversation': wakeUpConversationRefusal,
  'automation-target-stays-in-own-conversation': automationTargetRefusal,
};

/** `automation-target-stays-in-own-conversation`. */
function automationTargetRefusal(
  context: StationControlPolicyContext,
): StationControlRefusal | undefined {
  const named = context.automationTargetConversationId;
  if (named === undefined) return undefined;
  const caller = context.caller;
  if (!caller) return stationControlRefusal('station_control_caller_required');
  const own = caller.conversationId ?? caller.sessionId;
  return named === own
    ? undefined
    : stationControlOutOfScopeRefusal('other-conversation');
}

/** `wake-up-stays-in-own-conversation`. */
function wakeUpConversationRefusal(
  context: StationControlPolicyContext,
): StationControlRefusal | undefined {
  const named = context.wakeUpConversationId;
  if (named === undefined) return undefined;
  const caller = context.caller;
  if (!caller) return stationControlRefusal('station_control_caller_required');
  const own = caller.conversationId ?? caller.sessionId;
  return named === own
    ? undefined
    : stationControlOutOfScopeRefusal('other-conversation');
}

/**
 * The leaf's own body-dependent rules, applied after some tool's policy
 * admitted the request (so no tool reaching the leaf can loosen them).
 */
function routeRuleRefusal(
  rules: readonly StationControlRouteRule[],
  context: StationControlPolicyContext,
): StationControlRefusal | undefined {
  for (const rule of rules) {
    const refusal = ROUTE_RULE_REFUSALS[rule](context);
    if (refusal) return refusal;
  }
  return undefined;
}

/** The policy for a registered tool name (bare or loader-prefixed). */
export function stationControlToolPolicy(
  toolName: string,
): StationControlToolPolicy | undefined {
  return Object.hasOwn(STATION_CONTROL_TOOL_POLICY, toolName)
    ? STATION_CONTROL_TOOL_POLICY[toolName as StationControlToolName]
    : undefined;
}

/**
 * #4769: the station-control tools a session whose network Station restricts
 * may use. An allow-list, so a tool added later is withheld until it is
 * classified here. Each is a read, or a change to Station's own records
 * (boards, claims, wake-ups, Task records, knowledge records), or an action a
 * person completes or approves (`terminal_run`, `propose_job`,
 * `propose_automation_source`, `propose_automation_rule`,
 * `propose_plugin_install`, `request_device_agent_access`), or a notice to the person (`notify_user`).
 *
 * Withheld, because Station would act outside the session's sandbox for it:
 * device control (a simulator, emulator or phone with its own network);
 * `html_render` and `html_preview` (Station's Chromium); starting, steering
 * or reading other sessions (`send_message`, `delegate_task`,
 * `fork_conversation`, `run_independent_review` and the Task tools), whose
 * own network the policy does not decide; and the operator-scope changes a
 * session acting for the operator could otherwise make (`update_config`,
 * Agents, skills, jobs, integrations, providers, plugins, SSH environments,
 * knowledge reindexing and migration, pull-request guides).
 */
export const RESTRICTED_NETWORK_STATION_CONTROL_TOOLS: ReadonlySet<string> =
  new Set<StationControlToolName>([
    'list_agents',
    'get_agent',
    'list_conversations',
    'get_conversation_messages',
    'read_conversation',
    'delete_conversation',
    'search_conversations',
    'list_active_work',
    'search_sessions',
    'rename_session',
    'settle_conversation',
    'board_pin',
    'board_unpin',
    'board_move',
    'list_personal_boards',
    'get_personal_board',
    'propose_personal_board',
    'board_read',
    'get_appearance',
    'propose_appearance',
    'list_skills',
    'list_registry_skills',
    'track_skill_run',
    'record_skill_outcome',
    'get_review_request',
    'list_review_receipts',
    'get_review_receipt',
    'list_jobs',
    'coordinator_picture_read',
    'coordinator_picture_update',
    'schedule_wake_up',
    'list_wake_ups',
    'cancel_wake_up',
    'propose_job',
    'propose_automation_source',
    'propose_automation_rule',
    'list_automation_proposals',
    'terminal_run',
    'terminal_read',
    'list_scheduler_providers',
    'get_scheduler_stats',
    'get_scheduler_status',
    'preview_schedule',
    'get_job_logs',
    'system_status',
    'list_models',
    'read_logs',
    'read_monitoring_events',
    'get_troubleshoot_playbook',
    'storage_report',
    'draft_troubleshoot_report',
    'navigate_to',
    'list_projects',
    'get_project',
    'list_project_layouts',
    // #5065: the caller Session's own Project memory, bounded notes.
    'list_project_notes',
    'read_project_note',
    'remember_project_note',
    'forget_project_note',
    'wait_session',
    'list_walkthroughs',
    'get_walkthrough',
    'list_project_activity',
    'get_session_digest',
    'claim_work',
    'renew_claim',
    'release_claim',
    'get_config',
    'get_usage',
    'get_achievements',
    'search_knowledge',
    'list_knowledge_roots',
    'list_project_s3_sources',
    'list_project_s3_objects',
    'read_project_s3_object',
    'list_knowledge_records',
    'get_knowledge_record',
    'add_knowledge_record',
    'list_integrations',
    'get_integration',
    'list_registry_integrations',
    'list_providers',
    'list_plugins',
    'propose_plugin_install',
    'request_device_agent_access',
    'validate_plugin',
    'check_plugin_updates',
    'get_answer_assessment_target',
    'publish_answer_assessment',
    'remove_answer_assessment',
    'get_basis',
    'get_task_basis',
    'get_session_inventory',
    'read_pull_request_guide',
    'declare_pull_request',
    'declare_file',
    'get_task_brief',
    'list_project_library',
    'read_project_library_file',
    'task_summary_update',
    'task_record',
    'task_thread_list',
    'task_thread_reply',
    'task_thread_resolve',
    'notify_user',
    'workload_status',
  ]);

/**
 * #4769: the station-control tools to serve a restricted session: the
 * allow-list, narrowed to `selected` when the Agent selected tools.
 */
export function restrictedNetworkStationControlTools(
  selected?: readonly string[],
): string[] {
  return (selected ?? Object.keys(STATION_CONTROL_TOOL_POLICY)).filter((name) =>
    RESTRICTED_NETWORK_STATION_CONTROL_TOOLS.has(name),
  );
}

/**
 * #4769: whether a restricted session may reach `method` `path`: refused
 * when every tool that owns the route is withheld from such a session. A
 * route no tool owns is left to the other rules.
 */
export function restrictedNetworkRouteWithheld(
  method: string,
  path: string,
): boolean {
  const match = matchStationControlRoute(method, path);
  if (!match || match.owners.length === 0) return false;
  return match.owners.every(
    (owner) => !RESTRICTED_NETWORK_STATION_CONTROL_TOOLS.has(owner),
  );
}
