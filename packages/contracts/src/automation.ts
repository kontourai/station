/**
 * Station Automations: event sources, rules and their bounded outcomes
 * (epic kontourai/station#3439).
 *
 * An Automation turns an authenticated external event into at most one
 * bounded Station action: one Task, one Session, one budget. That action may
 * be declared as ordered steps; a later step is admitted only by a person's
 * recorded choice. This module holds the shapes and published ceilings only;
 * validation, storage and dispatch live in the server
 * (`src-server/services/automation/`).
 *
 * Authority follows the inbound-webhook rule: an omitted grant list is an
 * empty grant, never a wildcard. A rule is valid only when its source also
 * grants its action (the "two keys" rule), so neither a source nor a rule
 * alone can start work: a rule needs a source grant naming the same
 * `projectId` and `agentId` with the rule's action kind. A revoked or
 * disabled source grants nothing at run time, though its rules stay stored.
 * Sources are created disabled; rules are created in `observe` mode, which
 * records what they would do but never acts.
 *
 * There is no `notify` action (#4513): it was validated but never executed,
 * so it was removed rather than left as a promise nothing keeps.
 */

/** Current version of every persisted Automation record in this module. */
export const AUTOMATION_SCHEMA_VERSION = 1 as const;

/**
 * Event sources with a defined shape. `github-poll` observes GitHub without
 * any ingress; `github-webhook` receives GitHub's signed push deliveries.
 */
export const AUTOMATION_SOURCE_KINDS = [
  'github-poll',
  'github-webhook',
] as const;

export type AutomationSourceKind = (typeof AUTOMATION_SOURCE_KINDS)[number];

/**
 * Actions a source may grant. A rule's action is `dispatch-task`,
 * `post-to-thread`, or `isolated-repair`; `publish-branch` is granted for an
 * isolated repair's separate publication step and is never a rule's own action.
 */
export const AUTOMATION_ACTION_KINDS = [
  'dispatch-task',
  'post-to-thread',
  'isolated-repair',
  'publish-branch',
] as const;

export type AutomationActionKind = (typeof AUTOMATION_ACTION_KINDS)[number];

/**
 * One Project/Agent pair a source permits rules to act through. An omitted
 * or empty `actions` list grants nothing.
 */
export type AutomationGrant = Readonly<{
  projectId: string;
  agentId: string;
  actions: readonly AutomationActionKind[];
}>;

type AutomationSourceBase = Readonly<{
  /** Server-issued, opaque; a recreated source is a new identity. */
  id: string;
  name: string;
  /** `owner/repo`, compared with the event's repository ignoring ASCII case. */
  repository: string;
  /** Created `false`; only an operator surface may enable a source. */
  enabled: boolean;
  revokedAt?: string;
  /** Omitted means no authority: no rule on this source may act. */
  grants?: readonly AutomationGrant[];
}>;

/** Polls GitHub's REST API; needs no inbound route. */
export type GitHubPollAutomationSource = AutomationSourceBase &
  Readonly<{
    kind: 'github-poll';
    /** Exact existing secret-binding id; the token value is never stored here. */
    credentialSecretBinding?: string;
    /**
     * Interval between polls. Bounded by
     * `AUTOMATION_EXECUTION_LIMITS.minPollIntervalMs`/`maxPollIntervalMs`;
     * omitted means `defaultPollIntervalMs`.
     */
    pollIntervalMs?: number;
  }>;

/** Receives GitHub webhook deliveries signed with `X-Hub-Signature-256`. */
export type GitHubWebhookAutomationSource = AutomationSourceBase &
  Readonly<{
    kind: 'github-webhook';
    /**
     * Local-only HMAC secret, at least
     * `AUTOMATION_EXECUTION_LIMITS.minWebhookSecretLength` characters. Never
     * project it to an API response, event, ledger row or log; use
     * {@link AutomationSourceProjection}.
     */
    secret: string;
  }>;

export type AutomationSource =
  | GitHubPollAutomationSource
  | GitHubWebhookAutomationSource;

/**
 * The API-safe view of a source. The webhook secret is removed and replaced
 * by a presence flag, so a response can say a secret exists without
 * carrying it.
 */
export type AutomationSourceProjection =
  | GitHubPollAutomationSource
  | (Omit<GitHubWebhookAutomationSource, 'secret'> &
      Readonly<{ hasSecret: true }>);

/**
 * GitHub webhook events and actions Station normalizes. Anything else is
 * acknowledged and recorded as `ignored`, never matched.
 */
export const GITHUB_AUTOMATION_EVENT_ALLOWLIST = {
  workflow_run: ['completed'],
  check_suite: ['completed'],
  pull_request: [
    'opened',
    'synchronize',
    'closed',
    'reopened',
    'ready_for_review',
  ],
  issues: ['opened'],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** SDK consumers compile contracts for ES2020, which lacks `Object.hasOwn`. */
function hasOwnKey(value: object, key: string): boolean {
  return Object.getOwnPropertyDescriptor(value, key) !== undefined;
}

/** Normalized events accepted by Station from poll and webhook sources. */
export const AUTOMATION_EVENT_TYPES = [
  'github.workflow_run.completed',
  'github.check_suite.completed',
  'github.issue.opened',
  'github.pull_request.opened',
  'github.pull_request.synchronize',
  'github.pull_request.closed',
  'github.pull_request.reopened',
  'github.pull_request.ready_for_review',
] as const;

export type AutomationEventType = (typeof AUTOMATION_EVENT_TYPES)[number];

/**
 * Closed-schema internal telemetry events where Telltale strips all
 * actor-supplied free text. Safe for human-promoted / human-owned-thread
 * hold lifting; untrusted external-author events are never in this set.
 */
export const SANITIZED_TELEMETRY_EVENT_TYPES = [
  'github.workflow_run.completed',
  'github.check_suite.completed',
] as const satisfies readonly AutomationEventType[];

export function isSanitizedTelemetryEventType(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    (SANITIZED_TELEMETRY_EVENT_TYPES as readonly string[]).includes(value)
  );
}

/** Events that arrive only through signed GitHub push webhooks. */
export const GITHUB_WEBHOOK_ONLY_EVENT_TYPES = [
  'github.check_suite.completed',
  'github.pull_request.synchronize',
  'github.pull_request.closed',
  'github.pull_request.reopened',
  'github.pull_request.ready_for_review',
] as const satisfies readonly AutomationEventType[];

export function isGitHubWebhookOnlyEventType(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    (GITHUB_WEBHOOK_ONLY_EVENT_TYPES as readonly string[]).includes(value)
  );
}

export function isAutomationEventType(
  value: unknown,
): value is AutomationEventType {
  return typeof value === 'string' && hasOwnKey(AUTOMATION_EVENT_FIELDS, value);
}

/**
 * The poll-only GitHub item events, one entry per type: the stream that
 * finds it (`resource`, Telltale's name and the ledger's), the matcher field
 * every rule of the type must name, the path segment of the item's link, and
 * the fields a normalized item may leave out. Every other field in
 * {@link AUTOMATION_EVENT_FIELDS} is required.
 */
export const GITHUB_NEW_ITEM_EVENTS = {
  'github.issue.opened': {
    resource: 'issue',
    associationField: 'issue.author_association',
    urlPath: 'issues',
    optionalFields: [],
  },
  'github.pull_request.opened': {
    resource: 'pull_request',
    associationField: 'pull_request.author_association',
    urlPath: 'pull',
    optionalFields: [
      'pull_request.base_ref',
      'pull_request.head_repository_id',
    ],
  },
} as const satisfies Readonly<
  Record<
    'github.issue.opened' | 'github.pull_request.opened',
    Readonly<{
      resource: string;
      associationField: string;
      urlPath: string;
      optionalFields: readonly string[];
    }>
  >
>;

export type GitHubNewItemEventType = keyof typeof GITHUB_NEW_ITEM_EVENTS;

/** The stream a new item event is polled from. */
export type GitHubNewItemResource =
  (typeof GITHUB_NEW_ITEM_EVENTS)[GitHubNewItemEventType]['resource'];

export function isGitHubNewItemEventType(
  value: unknown,
): value is GitHubNewItemEventType {
  return typeof value === 'string' && hasOwnKey(GITHUB_NEW_ITEM_EVENTS, value);
}

/**
 * The GitHub author associations of people inside the repository. Any other
 * value (`CONTRIBUTOR`, `FIRST_TIME_CONTRIBUTOR`, `FIRST_TIMER`, `NONE`,
 * `MANNEQUIN`) is an outside author.
 */
export const GITHUB_TRUSTED_AUTHOR_ASSOCIATIONS: readonly string[] = [
  'OWNER',
  'MEMBER',
  'COLLABORATOR',
];

/** Whether an item's author association names someone outside the repository. */
export function isOutsideGitHubAuthor(association: unknown): boolean {
  return (
    typeof association !== 'string' ||
    !GITHUB_TRUSTED_AUTHOR_ASSOCIATIONS.includes(association)
  );
}

/**
 * Whether a GitHub item/PR rule's conditions admit an outside author: a run of
 * such a rule asks before every tool call and marks the conversation untrusted.
 * False for sanitized telemetry (`workflow_run`, `check_suite`) rules.
 */
export function admitsOutsideGitHubAuthors(
  type: unknown,
  where: Readonly<Record<string, unknown>>,
): boolean {
  if (isGitHubNewItemEventType(type)) {
    const associations = where[GITHUB_NEW_ITEM_EVENTS[type].associationField];
    return (Array.isArray(associations) ? associations : [associations]).some(
      isOutsideGitHubAuthor,
    );
  }
  if (typeof type === 'string' && type.startsWith('github.pull_request.')) {
    const associations = where['pull_request.author_association'];
    if (associations === undefined) return true;
    return (Array.isArray(associations) ? associations : [associations]).some(
      isOutsideGitHubAuthor,
    );
  }
  return false;
}

/**
 * #5869: whether a chat is held. A chat an automation rule started is held,
 * and so is a chat its Agent delegated to. Another chat's Agent cannot read
 * its transcript, events, digest, turn or Task basis, search hits (knowledge
 * search included), knowledge records, monitoring rows, delegated task or
 * that task's events, cannot wait on it, cannot write an assessment or
 * narrative of its turns, and cannot send it work or a thread command;
 * another Session's Task brief shows its line without its last request; a
 * coordinator's wake names it without its title; an outside Agent does not
 * find it. Its own Agent and its delegates' Agents cannot send work into,
 * start, interrupt, rename or delete another chat, and start no scheduled
 * job or review whose work lands outside their chat. Fork, side chat, edit
 * and resend, New Task, Add to Task, share and Continue on another Station
 * are refused. Chat titles and state in lists, the session inventory, and
 * what its own Agent writes to its Task, Project memory, the library and
 * notifications are not held.
 */
export interface AutomationChatHold {
  held: boolean;
}

/**
 * The one sentence every client shows for a held chat, beside the
 * "Automation chat" chip and as the reason a refused action is unavailable.
 */
export const AUTOMATION_CHAT_HELD_REASON =
  'This chat is part of an automation rule’s run, so its work stays here.';

/** The refusal code of a request that would copy a held chat elsewhere. */
export const AUTOMATION_CHAT_HELD_CODE = 'automation_chat_held' as const;

/** The refusal's sentence, the same on every route that gives it. */
export const AUTOMATION_CHAT_HELD_MESSAGE =
  'An automation rule started this chat, and its approval applies only here, so it can’t be copied.';

/** The same refusal, given to another chat's Agent that asked to read it or send it work. */
export const AUTOMATION_CHAT_HELD_READ_MESSAGE =
  'That chat is part of an automation rule’s run, and its approval applies only there, so another chat’s Agent can’t read it or send it work.';

/** The same refusal, given to a held chat's own Agent that sent work into another chat. */
export const AUTOMATION_CHAT_HELD_SEND_MESSAGE =
  'This chat is part of an automation rule’s run, and its approval applies only here, so its Agent can’t send work into another chat.';

/** The same refusal, given to a held chat's own Agent that asked to delete another chat or write an assessment or narrative of its turn. */
export const AUTOMATION_CHAT_HELD_CHANGE_MESSAGE =
  'This chat is part of an automation rule’s run, and its approval applies only here, so its Agent can’t change another chat.';

/** The same refusal, given to a held chat's own Agent that asked to start or schedule work outside it. */
export const AUTOMATION_CHAT_HELD_START_MESSAGE =
  'This chat is part of an automation rule’s run, and its approval applies only here, so its Agent can’t start or schedule work outside it.';

/** The fields an event of this new item type must carry. */
export function githubNewItemRequiredFields(
  type: GitHubNewItemEventType,
): readonly string[] {
  const optional: readonly string[] =
    GITHUB_NEW_ITEM_EVENTS[type].optionalFields;
  return AUTOMATION_EVENT_FIELDS[type].filter(
    (field) => !optional.includes(field),
  );
}

/**
 * The only fields a normalized event may carry, per event type. Matchers
 * and episode keys may name only these. Actor-supplied free text (commit
 * messages, display titles) is deliberately absent.
 */
export const AUTOMATION_EVENT_FIELDS = {
  'github.workflow_run.completed': [
    'repository',
    'workflow.path',
    'run.id',
    'run.run_attempt',
    'run.event',
    'run.conclusion',
    'run.head_branch',
    'run.head_repository',
    'run.head_repository_id',
    'run.cross_repository',
    'run.head_sha',
    'run.html_url',
  ],
  'github.check_suite.completed': [
    'repository',
    'check_suite.id',
    'check_suite.status',
    'check_suite.conclusion',
    'check_suite.head_sha',
    'check_suite.head_branch',
    'check_suite.app_id',
    'check_suite.app_slug',
    'check_suite.updated_at',
  ],
  'github.issue.opened': [
    'repository',
    'issue.id',
    'issue.number',
    'issue.html_url',
    'issue.author_association',
    'issue.created_at',
  ],
  'github.pull_request.opened': [
    'repository',
    'pull_request.id',
    'pull_request.number',
    'pull_request.html_url',
    'pull_request.author_association',
    'pull_request.created_at',
    'pull_request.draft',
    'pull_request.base_ref',
    'pull_request.head_sha',
    'pull_request.head_repository_id',
    'pull_request.cross_repository',
  ],
  'github.pull_request.synchronize': [
    'repository',
    'pull_request.id',
    'pull_request.number',
    'pull_request.html_url',
    'pull_request.author_association',
    'pull_request.created_at',
    'pull_request.draft',
    'pull_request.base_ref',
    'pull_request.head_sha',
    'pull_request.head_repository_id',
    'pull_request.cross_repository',
    'pull_request.merged',
  ],
  'github.pull_request.closed': [
    'repository',
    'pull_request.id',
    'pull_request.number',
    'pull_request.html_url',
    'pull_request.author_association',
    'pull_request.created_at',
    'pull_request.draft',
    'pull_request.base_ref',
    'pull_request.head_sha',
    'pull_request.head_repository_id',
    'pull_request.cross_repository',
    'pull_request.merged',
  ],
  'github.pull_request.reopened': [
    'repository',
    'pull_request.id',
    'pull_request.number',
    'pull_request.html_url',
    'pull_request.author_association',
    'pull_request.created_at',
    'pull_request.draft',
    'pull_request.base_ref',
    'pull_request.head_sha',
    'pull_request.head_repository_id',
    'pull_request.cross_repository',
    'pull_request.merged',
  ],
  'github.pull_request.ready_for_review': [
    'repository',
    'pull_request.id',
    'pull_request.number',
    'pull_request.html_url',
    'pull_request.author_association',
    'pull_request.created_at',
    'pull_request.draft',
    'pull_request.base_ref',
    'pull_request.head_sha',
    'pull_request.head_repository_id',
    'pull_request.cross_repository',
    'pull_request.merged',
  ],
} as const satisfies Readonly<Record<AutomationEventType, readonly string[]>>;

/** A normalized, allow-listed event. It never carries the raw payload. */
export type AutomationEvent = Readonly<{
  schemaVersion: typeof AUTOMATION_SCHEMA_VERSION;
  eventId: string;
  sourceId: string;
  sourceKind: AutomationSourceKind;
  type: AutomationEventType;
  /** Transport delivery id (`X-GitHub-Delivery`); absent for polled events. */
  deliveryId?: string;
  /** Source-independent identity, e.g. `workflow_run:<id>:<attempt>:<action>`. */
  semanticKey: string;
  occurredAt: string;
  receivedAt: string;
  /**
   * Allow-listed fields, all strings. The normalizer writes a numeric value
   * (a run id, a run attempt) as its canonical decimal string, `String(n)`,
   * so a matcher compares `'123'` with `'123'` and never a number with a
   * string.
   */
  fields: Readonly<Record<string, string>>;
}>;

/**
 * Every `where` entry must hold; an array value matches when the field equals
 * any member. `repository` ignores ASCII case for every event type, as GitHub
 * does; every other field compares exactly. Values are strings because
 * event fields are (numbers arrive as canonical decimal strings). There is
 * no regex, glob, negation or expression form. `where` must name at least
 * one field: an empty `where` is refused rather than matching every event
 * of its type.
 */
export type AutomationMatcher = Readonly<{
  type: AutomationEventType;
  where: Readonly<Record<string, string | readonly string[]>>;
}>;

/** Per-action ceiling, enforced by the Task turn supervisor. */
export type AutomationBudget = Readonly<{
  maxTurns: number;
  maxTokens: number;
  maxWallRuntimeMs: number;
}>;

/** What a person may choose at a step's question, and what it does. */
export type AutomationStepChoice = Readonly<{
  /** A short lowercase slug, unique within the step. */
  id: string;
  /** The button's words; also recorded as the Task question's answer. */
  label: string;
  /** `continue` admits the next step; `stop` ends the run there. */
  next: 'continue' | 'stop';
}>;

/**
 * One step of a `dispatch-task` action (#5869). Steps are a fixed linear
 * list: there are no branches beyond continue or stop, no loops, no
 * expressions, and a step's output is never passed on as data. Every step
 * runs in the action's one Task and Session, under the action's one budget
 * and approval mode. Every step but the last ends in `ask`: the run then
 * waits, and only a person's recorded choice admits the next step. The last
 * step ends the run and cannot ask.
 */
export type AutomationStep = Readonly<{
  /** A short lowercase slug, unique within the action. */
  id: string;
  /** What the Agent is told when this step starts. */
  instructions: string;
  ask?: Readonly<{
    question: string;
    choices: readonly AutomationStepChoice[];
  }>;
}>;

/** A grant to a particular human in a shared Project. A new grant needs a new rule edit. */
export type AutomationTeamMember = Readonly<{
  principalId: string;
  revision: number;
}>;

/** The Project team responsible for a text-only, human-reviewed run. */
export type AutomationResponsibility = Readonly<{
  team: string;
  portableProjectId: string;
  owner: AutomationTeamMember;
  reviewer: AutomationTeamMember;
}>;

export type AutomationAction =
  | Readonly<{
      kind: 'dispatch-task';
      projectId: string;
      agentId: string;
      /** Operator instructions; event data is appended separately as untrusted. */
      instructions: string;
      /**
       * Ordered steps (#5869, the `githubAutomationTasks` setting). Absent: the
       * action is one prompt, as before. Present: `instructions` opens the
       * first turn, followed by the first step's own; each later step is
       * sent only after a person chose `continue` at the step before it.
       * Steps are authority, not an amendment: changing them stops a run.
       */
      steps?: readonly AutomationStep[];
      /** Operator assignment for stepped rules only. Changes revoke existing runs. */
      responsibility?: AutomationResponsibility;
      /**
       * The posture the Task's Agent starts under. Omitted means `ask`: an
       * Agent that cannot be told `ask` is refused before any Task is
       * created. `connection-default` (the delegation vocabulary's value)
       * sends no per-invocation setting, so the Agent's or its connection's
       * own approval settings apply; only a rule that states it runs so.
       */
      approvalMode?: 'ask' | 'auto' | 'connection-default';
      budget: AutomationBudget;
    }>
  | Readonly<{
      kind: 'post-to-thread';
      projectId: string;
      agentId: string;
      /** Existing persistent conversation/thread to post alerts into. */
      threadId: string;
      /** Operator instructions; event data is appended separately as untrusted. */
      instructions: string;
      /** Optional in-place message posted into `threadId` when `closeOn` closes the episode. */
      closeMessage?: string;
      approvalMode?: 'ask' | 'auto' | 'connection-default';
      budget: AutomationBudget;
    }>
  | Readonly<{
      kind: 'isolated-repair';
      projectId: string;
      agentId: string;
      profileId: string;
      instructions: string;
      /** Provider requests and wall time; this is not a token or turn limit. */
      budget: Readonly<{
        maxProviderRequests: number;
        maxWallRuntimeMs: number;
      }>;
    }>;

/** Names and scheduling limits at rule inspection or Task dispatch. */
export type AutomationRunFacts = Readonly<{
  ownerName: string;
  reviewerName: string;
  maxStartsPerHour: number;
  maxActivePerRule: number;
  maxConcurrentActions: number;
}>;

/**
 * The immutable authority an automation Task was started under (#4511),
 * captured once when the action creates its Task and never rewritten. Later
 * amendments are listed beside it, not folded into it. It carries the
 * allow-listed normalized event fields only, never a payload.
 */
export type AutomationTaskMandate = Readonly<{
  ruleId: string;
  /** The rule's name when the Task was created. */
  ruleName: string;
  sourceId: string;
  episodeId: string;
  /** Operator retries of the episode before this attempt; absent for the first. */
  retry?: number;
  /** The authority policy version (fingerprint) the Task started under. */
  policyFingerprint: string;
  capturedAt: string;
  event: Readonly<{
    type: AutomationEventType;
    semanticKey: string;
    occurredAt: string;
    fields: Readonly<Record<string, string>>;
  }>;
  action: AutomationActionIntent['action'];
  /** Server-resolved names and launch limits, kept even after a transfer. */
  teamRun?: AutomationRunFacts;
}>;

/**
 * Why a running automation action was stopped by a policy change (#4511).
 * A revocation stops automatic work; an amendment (instructions or budget
 * only) does not stop it.
 */
export const AUTOMATION_REVOCATION_CAUSES = [
  'rule-deleted',
  'rule-disabled',
  'rule-observing',
  'rule-changed',
  'source-deleted',
  'source-disabled',
  'source-revoked',
  'grant-removed',
  'preview-disabled',
  'project-unavailable',
  'team-access-changed',
  'team-policy-unavailable',
  /**
   * The `githubAutomationTasks` setting (formerly the `automation-steps`
   * preview) was turned off under a stepped run.
   */
  'steps-preview-disabled',
] as const;

export type AutomationRevocationCause =
  (typeof AUTOMATION_REVOCATION_CAUSES)[number];

/** One amendment adopted by a running or pending action (#4511). */
export type AutomationAmendment = Readonly<{
  at: string;
  policyFingerprint: string;
  /** Which amendable fields changed. */
  changed: readonly ('instructions' | 'budget')[];
}>;

/** Private durable dispatch record; it is never accepted as request authority. */
export interface AutomationActionIntent {
  intentId: string;
  sourceId: string;
  ruleId: string;
  episodeKey: string;
  episodeId: string;
  deliveryKey: string;
  /** Full authority fingerprint, amendable fields included. */
  policyFingerprint: string;
  /**
   * Authority fingerprint without the amendable fields (instructions and
   * budget). Absent on intents retained before #4511: those treat every
   * change as a revocation.
   */
  authorityFingerprint?: string;
  /** Operator `retry-episode` count; absent (0) for the episode's first intent. */
  retry?: number;
  event: AutomationEvent;
  action: Extract<
    AutomationAction,
    { kind: 'dispatch-task' | 'post-to-thread' | 'isolated-repair' }
  >;
  state:
    | 'pending'
    | 'invoking'
    | 'queued'
    | 'running'
    /**
     * A stepped action's step ended and its question is open (#5869). No
     * turn runs and none is admitted but a person's own; the run holds its
     * episode but no concurrency slot.
     */
    | 'waiting'
    | 'completed'
    | 'failed'
    /**
     * A person stopped the Agent's turn (their Stop, not the budget, an
     * engine failure, a restart or a revocation). The Agent ran, so the
     * attempt is used, as for `failed`.
     */
    | 'stopped'
    | 'indeterminate'
    | 'refused';
  createdAt: number;
  updatedAt: number;
  deadlineAt?: number;
  taskId?: string;
  taskCreatedAt?: string;
  sessionId?: string;
  conversationId?: string;
  turnId?: string;
  reason?: string;
  /** Captured once, with `taskId`; see {@link AutomationTaskMandate}. */
  mandate?: AutomationTaskMandate;
  amendments?: readonly AutomationAmendment[];
  /** Set when a policy revocation stopped the action (#4511). */
  revocation?: Readonly<{
    at: string;
    cause: AutomationRevocationCause;
    message: string;
  }>;
  /**
   * A person sent a turn into this action's Session (#4511). From then on the
   * Session is the person's: the action's budget supervisor no longer applies
   * to it, and no automation turn is admitted into it.
   */
  personTakeoverAt?: string;
  /**
   * The action's first turn, written once (#5869). `turnId` follows the
   * turn the action is waiting on now (a later step's, an amendment
   * notice's); the turn and token budgets count from this one, so they span
   * steps and restarts.
   */
  firstTurnId?: string;
  /** Zero-based index of the step being run; absent (0) before any wait. */
  stepIndex?: number;
  /** The open wait after `stepIndex`, present exactly while `waiting`. */
  wait?: AutomationStepWait;
  /**
   * Every choice a person recorded, oldest first: one `continue` per step
   * already left, and, once the run has settled at a wait, that wait's
   * answer too (a `stop`, or a `continue` the run never acted on). The
   * settlement writes it in its own transaction, so the choice outlives
   * the wait whatever happened to the Task's copy of it.
   */
  stepAnswers?: readonly AutomationStepAnswer[];
  /**
   * Set once on an `indeterminate` run whose Session is quiescent: it no
   * longer holds an execution slot. The run stays `indeterminate` and is
   * never replayed.
   */
  slotReleasedAt?: string;
  /**
   * The engine a stepped run started on (#5869), written before its Session
   * starts and never after. Every later step must resolve to the same
   * engine, or the run fails `step_engine_unsupported`. It records what is
   * needed to refuse a run whose engine changed and nothing about why the
   * engine was admitted.
   */
  stepEngine?: AutomationStepEngine;
}

/** The engine a stepped run started on (#5869). */
export type AutomationStepEngine = Readonly<{
  /** The engine adapter the run's Session runs on. */
  provider: string;
  /**
   * For an Agent on Station's own engine: the saved model provider the
   * Session answers from, a digest of that provider as it was saved then,
   * and the model resolved against it.
   */
  modelProviderId?: string;
  modelProviderDigest?: string;
  modelId?: string;
}>;

/** A person's recorded choice at one step's question (#5869). */
export type AutomationStepAnswer = Readonly<{
  stepIndex: number;
  /** The wait it answered ({@link AutomationStepWait.id}). */
  waitId: string;
  choiceId: string;
  /** The operator or the assigned reviewer proved by the answer route. */
  principalId: string;
  at: string;
}>;

/** A stepped action's open wait for a person (#5869). */
export type AutomationStepWait = Readonly<{
  /**
   * Opaque, minted when the wait is entered. An answer names it: choice ids
   * are unique only within one question, so the id is what ties an answer
   * to this question and no other.
   */
  id: string;
  stepIndex: number;
  /** The Task question's key ({@link automationStepQuestionKey}). */
  questionKey: string;
  openedAt: string;
  /** Recorded by the answer route; the next tick applies it. */
  answer?: Omit<AutomationStepAnswer, 'stepIndex' | 'waitId'>;
}>;

/**
 * The Task question key for the wait `waitId` after step `stepIndex`
 * (zero-based): `automation-step-<n>-<first 12 characters of the wait id>`.
 * The key is only a name. What makes the question the run's own is the mark
 * the automation runtime's write puts on it (`TaskMemoryRecord.automation`),
 * never the shape of its key.
 */
export function automationStepQuestionKey(
  stepIndex: number,
  waitId: string,
): string {
  return `automation-step-${stepIndex + 1}-${waitId.slice(0, 12)}`;
}

/**
 * The read-only "Started by automation" view of a Task (#4511), derived by
 * the server from the private intent bound to the Task's exact incarnation.
 * It is returned by the Task read API and never accepted as input.
 */
export type AutomationTaskProjection = Readonly<{
  mandate: AutomationTaskMandate;
  state: AutomationActionIntent['state'];
  amendments: readonly AutomationAmendment[];
  revocation?: AutomationActionIntent['revocation'];
  personTakeoverAt?: string;
  /** Present for a stepped action (#5869). */
  steps?: AutomationTaskStepsProjection;
}>;

/** Where a stepped automation Task stands, for the person reading it. */
export type AutomationTaskStepsProjection = Readonly<{
  /** The run to name when answering (`answer-step`). */
  runId: string;
  /** Zero-based index of the step being run or waited on. */
  stepIndex: number;
  stepCount: number;
  /**
   * Every recorded choice, oldest first, with the choice's label from the
   * run's mandate. Kept after the run settles, so a Stop still reads as
   * who chose what and when.
   */
  answers?: readonly AutomationStepAnswerProjection[];
  /** The open question, while the run waits for a person. */
  question?: Readonly<{
    /** Names this question in an answer ({@link AutomationStepWait.id}). */
    waitId: string;
    text: string;
    choices: readonly AutomationStepChoice[];
    openedAt: string;
    /** When the wait ends the run if nobody answers. */
    expiresAt: string;
    /** Set once a choice is recorded and not yet applied. */
    answeredChoiceId?: string;
  }>;
}>;

/** One recorded choice, as the Task read shows it. */
export type AutomationStepAnswerProjection = Readonly<{
  stepIndex: number;
  choiceId: string;
  label: string;
  next: AutomationStepChoice['next'];
  principalId: string;
  at: string;
}>;

/** `POST /automations/runs/:target/answer` result (#5869). */
export type AutomationStepAnswerResult = Readonly<{
  runId: string;
  /** The wait the answer was recorded on. */
  waitId: string;
  stepIndex: number;
  choiceId: string;
  next: AutomationStepChoice['next'];
}>;

/**
 * Groups related events into one episode so a failure that keeps recurring
 * starts at most `maxAttempts` actions until `closeOn` resolves it.
 */
export type AutomationEpisodePolicy = Readonly<{
  /** Event fields whose values, with the rule id, form the episode key. */
  keyFields: readonly string[];
  closeOn?: AutomationMatcher;
  /** Reuse this rule’s existing Task for subsequent episodes. */
  recurringTaskId?: string;
  /** Recovery is the completion criterion for this triage-only Task. */
  completeOnRecovery?: boolean;
  maxAttempts: number;
}>;

/**
 * What a rule does with a matching event (#4509).
 *
 * - `off`: the rule is ignored, as a disabled rule always was.
 * - `observe`: intake checks the rule's episode, concurrency, active and
 *   hourly-start limits against current `live` load and records a per-rule
 *   decision (`would-start` or `suppressed`) on the delivery. It never
 *   retains a dispatchable intent, opens a real episode, claims an action or
 *   consumes an attempt, so neither action consumer can start work for it.
 *   The rule's own earlier `would-start`s count toward its hourly limit but
 *   never as active work: the limits do not model what the rule would be
 *   running had it been `live`.
 * - `live`: the rule acts, subject to the source grant, the
 *   `githubAutomationTasks` / `isolatedGitHubRepairs` settings and the
 *   other admission checks.
 *
 * Switching a rule from `observe` to `live` acts only on events that arrive
 * afterwards; earlier observed events are never replayed.
 */
export const AUTOMATION_RULE_MODES = ['off', 'observe', 'live'] as const;

export type AutomationRuleMode = (typeof AUTOMATION_RULE_MODES)[number];

export type AutomationRule = Readonly<{
  /** Server-issued; a recreated rule is a new `automation-rule` principal. */
  id: string;
  name: string;
  /**
   * Created `observe`; only an operator surface may set `live`. A stored
   * rule written before #4509 carries `enabled: boolean` instead; the
   * server reads `false` as `off` and `true` as `live`, and writes `mode`.
   */
  mode: AutomationRuleMode;
  sourceId: string;
  match: AutomationMatcher;
  episode?: AutomationEpisodePolicy;
  action: AutomationAction;
  rateLimit: Readonly<{ maxStartsPerHour: number }>;
}>;

/** Private Station-home configuration holding every source and rule. */
export type AutomationConfiguration = Readonly<{
  schemaVersion: typeof AUTOMATION_SCHEMA_VERSION;
  sources: readonly AutomationSource[];
  rules: readonly AutomationRule[];
}>;

/**
 * Every recorded outcome for one delivery. The list is closed. There is no
 * `received` outcome (#4513): intake records a delivery and its evaluation
 * in one transaction, so no row is ever only received.
 */
export const AUTOMATION_DELIVERY_OUTCOMES = [
  'duplicate',
  'refused',
  'ignored',
  'no-match',
  'matched',
  'suppressed',
  'started',
  'failed',
  /** A person stopped the turn the delivery started; see the intent state. */
  'stopped',
  'indeterminate',
] as const;

export type AutomationDeliveryOutcome =
  (typeof AUTOMATION_DELIVERY_OUTCOMES)[number];

/**
 * Outcomes of a delivery that was authenticated and accepted for
 * evaluation. Only these take part in semantic dedupe, so a refused (for
 * example forged, with a guessable run id) or transiently refused delivery
 * can never turn the genuine delivery that follows it into a duplicate.
 */
export const AUTOMATION_SEMANTIC_DEDUPE_OUTCOMES = [
  'ignored',
  'no-match',
  'matched',
  'suppressed',
  'started',
  'failed',
  'stopped',
  'indeterminate',
] as const satisfies readonly AutomationDeliveryOutcome[];

/** Why a delivery was `refused`. */
export const AUTOMATION_REFUSAL_REASONS = [
  'disabled',
  'unknown_source',
  'revoked_source',
  'invalid_signature',
  'wrong_repository',
  'stale_event',
  'malformed_request',
  'rate_limited',
  'policy_unavailable',
  /** The rule, its source or its grant changed before the action started. */
  'policy_changed',
  /**
   * The rule's Project (by id or slug) names no current Project, so no Task
   * started. The delivery's decision keeps the value as the rule names it.
   */
  'project_unavailable',
  /** A consumer's admission (inbox placement, repair setup) refused the action. */
  'admission_refused',
  /**
   * A new GitHub item was dated further after this Station's clock than the
   * tolerated skew, so the clock is probably behind. The item was passed.
   */
  'clock_behind',
  /** The chat it was to write in never gave it a turn while it was fresh. */
  'no_turn',
  /** Repairs in Docker don't work on this Station's computer: it runs Windows. */
  'docker_repairs_on_windows',
] as const;

export type AutomationRefusalReason =
  (typeof AUTOMATION_REFUSAL_REASONS)[number];

/**
 * Why a matched delivery started nothing (yet). On an `observe` rule's
 * decision, `rule-active-limit` and `concurrency-limit` mean "would have
 * waited at the time of evaluation". On a `live` delivery row (#4513) the
 * action consumer records the reason its claim was held: `rate-limited`,
 * `rule-active-limit`, `concurrency-limit` and `episode-active` are
 * transient (the action waits and the row moves on when it starts);
 * `episode-exhausted`, `episode-indeterminate` and `step-wait-limit` are
 * final for that intent. `step-wait-limit` (#5869): a stepped run was not
 * started because its rule, or the Station, already has as many stepped
 * runs open as it may (`maxWaitingRunsPerRule`, `maxWaitingRuns`).
 */
export const AUTOMATION_SUPPRESSION_REASONS = [
  'episode-active',
  'episode-exhausted',
  'episode-indeterminate',
  'rate-limited',
  'rule-active-limit',
  'concurrency-limit',
  'step-wait-limit',
] as const;

export type AutomationSuppressionReason =
  (typeof AUTOMATION_SUPPRESSION_REASONS)[number];

/**
 * What intake decided for one matched rule on one delivery (#4509).
 *
 * - `would-start`: an `observe` rule passed every admission check intake can
 *   evaluate. Only `observe` rules record it.
 * - `suppressed`: the rule matched but would not (observe) or could not
 *   (live) start; `reason` says why.
 * - `intent-retained`: a `live` rule's dispatchable intent was retained for
 *   its action consumer. Whether it then starts is decided later, by that
 *   consumer, and is reflected in the delivery's `outcome`, not here.
 */
export const AUTOMATION_RULE_DECISION_OUTCOMES = [
  'would-start',
  'suppressed',
  'intent-retained',
] as const;

export type AutomationRuleDecisionOutcome =
  (typeof AUTOMATION_RULE_DECISION_OUTCOMES)[number];

/**
 * One rule's decision for one delivery, with a bounded snapshot of the
 * action it names. Recorded for every matched `observe` or `live` rule with
 * a `dispatch-task` or `isolated-repair` action; `notify` rules record none.
 * It carries no instructions, event fields or payload.
 */
export type AutomationRuleDecision = Readonly<{
  ruleId: string;
  /** The rule's name when the decision was recorded. */
  ruleName: string;
  mode: Exclude<AutomationRuleMode, 'off'>;
  outcome: AutomationRuleDecisionOutcome;
  /** Present only when `outcome` is `suppressed`. */
  reason?: AutomationSuppressionReason;
  actionKind: Extract<
    AutomationActionKind,
    'dispatch-task' | 'post-to-thread' | 'isolated-repair'
  >;
  projectId: string;
  agentId: string;
  /** The episode this event belongs to, e.g. the first failing run id. */
  episodeId: string;
  decidedAt: string;
}>;

/**
 * Bounded, payload-free view of one recorded delivery, as the ledger keeps it
 * and `GET /automations/deliveries` returns it. It holds no payload, secret
 * or delivery GUID: `deliveryKey` is a sha256 of the source id and transport
 * id.
 */
export type AutomationDeliveryRecord = Readonly<{
  deliveryKey: string;
  sourceId: string;
  /** e.g. `workflow_run:<id>:<attempt>:completed`. */
  semanticKey: string;
  eventType: string;
  receivedAt: string;
  updatedAt: string;
  outcome: AutomationDeliveryOutcome;
  /**
   * Why: a refusal or suppression reason, or for `failed`, the start
   * failure a person can act on when one is known (#5869). For
   * `indeterminate`, that a repair stopped while it was running.
   */
  reason?:
    | AutomationRefusalReason
    | AutomationSuppressionReason
    | AutomationStartFailure
    | AutomationUnknownResult;
  ruleId?: string;
  episodeId?: string;
  taskId?: string;
  sessionId?: string;
  /**
   * Per-rule decisions, ordered by rule id; omitted when none was recorded.
   * The delivery's own `ruleId`, `outcome` and `episodeId` describe one rule
   * (a `live` rule when any matched); these describe every matched rule.
   */
  decisions?: readonly AutomationRuleDecision[];
}>;

export type AutomationPollOutcome =
  | 'ok'
  | 'partial'
  | 'unauthorized'
  | 'unavailable';

export type AutomationPollStream = 'workflow_run' | GitHubNewItemResource;

/**
 * What a `github-poll` source looks at: workflow runs, then the stream of
 * each new item event, in {@link GITHUB_NEW_ITEM_EVENTS} order.
 */
export const AUTOMATION_POLL_STREAMS: readonly AutomationPollStream[] = [
  'workflow_run',
  ...Object.values(GITHUB_NEW_ITEM_EVENTS).map(({ resource }) => resource),
];

/** The stream an event type is polled from. */
function automationPollStreamOf(
  type: AutomationEventType,
): AutomationPollStream {
  return isGitHubNewItemEventType(type)
    ? GITHUB_NEW_ITEM_EVENTS[type].resource
    : 'workflow_run';
}

/**
 * Whether a source authorizes a rule's action right now. A disabled or
 * revoked source grants nothing. Every dispatch path must ask this, never
 * the stored grant list directly.
 */
export function sourceGrantsRuleAction(
  source: AutomationSource | AutomationSourceProjection,
  rule: AutomationRule,
): boolean {
  if (!source.enabled || source.revokedAt !== undefined) return false;
  const action = rule.action;
  return (source.grants ?? []).some(
    (grant) =>
      grant.projectId === action.projectId &&
      grant.agentId === action.agentId &&
      grant.actions.includes(action.kind),
  );
}

/**
 * The streams a `github-poll` source looks at now: each stream with a rule
 * that is not off and that the source grants, the new item streams only
 * while their preview is on. A stream outside this list keeps its last
 * record but is not looked at, so its record says nothing of the source's
 * health. Empty for a source that is not `github-poll`.
 */
export function armedAutomationPollStreams(
  source: AutomationSource | AutomationSourceProjection,
  rules: readonly AutomationRule[],
  newItemsEnabled: boolean,
): AutomationPollStream[] {
  if (source.kind !== 'github-poll') return [];
  return AUTOMATION_POLL_STREAMS.filter(
    (stream) =>
      (stream === 'workflow_run' || newItemsEnabled) &&
      rules.some(
        (rule) =>
          rule.sourceId === source.id &&
          rule.mode !== 'off' &&
          automationPollStreamOf(rule.match.type) === stream &&
          sourceGrantsRuleAction(source, rule),
      ),
  );
}

/**
 * Why a stream's last look was not `ok`: `unavailable`, a request failed; `incomplete`, the look ended before the newest (more
 * runs than one page, or the request allowance ran out); `not_yet`, an item
 * is dated after Station's clock and waits for it; `clock_behind`, an item
 * was dated so far after Station's clock that it was refused and passed,
 * so this Station's clock is probably behind;
 * `invalid_cursor` and `repository_changed`, the stream has stopped until a
 * person starts it again from now (or turns its rules off and on again);
 * `rate_limited` and `forbidden` (new item streams), GitHub answered 403 or
 * 429: `rate_limited` when the answer said the request allowance was used up
 * (`x-ratelimit-remaining: 0`, a `retry-after` header, or a 403 whose message
 * names a rate limit), otherwise `forbidden`, which usually means the
 * credential cannot read the repository's issues or pull requests;
 * `not_found`, GitHub answered 404: the repository does not exist, or the
 * credential cannot see it; `unauthorized`, GitHub refused the credential,
 * and `credential_unresolved`, the source's credential binding could not be
 * resolved, so no request was sent.
 */
export const AUTOMATION_POLL_STREAM_REASONS = [
  'unauthorized',
  'credential_unresolved',
  'not_found',
  'unavailable',
  'rate_limited',
  'forbidden',
  'incomplete',
  'not_yet',
  'clock_behind',
  'invalid_cursor',
  'repository_changed',
] as const;

export type AutomationPollStreamReason =
  (typeof AUTOMATION_POLL_STREAM_REASONS)[number];

/** One stream's last look. Typed values only; a surface writes the words. */
export interface AutomationPollStreamRecord {
  stream: AutomationPollStream;
  lastPolledAt: string;
  lastOutcome: AutomationPollOutcome;
  /** Present exactly when `lastOutcome` is not `ok`. */
  reason?: AutomationPollStreamReason;
  /**
   * The earliest time Station looks again, from the last look and the
   * source's current interval (at least 15 minutes for a new item stream
   * without a credential); the first scheduler tick at or after it looks.
   * A changed interval applies at once. Absent when the stream has stopped
   * (`invalid_cursor`, `repository_changed`) or the settings are unreadable.
   */
  nextDueAt?: string;
  /**
   * With `reason: 'incomplete'` on a new item stream: how many numbers, up
   * to the newest found, were still to be classified when the look ended.
   * Absent when unknown.
   */
  behind?: number;
  /**
   * With `reason: 'rate_limited'`: when GitHub said the allowance returns
   * (`x-ratelimit-reset`, or `retry-after` from the answer). Absent when the
   * answer gave neither.
   */
  retryAt?: string;
}

export interface AutomationPollRecord {
  sourceId: string;
  /** The newest look of any stream. */
  lastPolledAt: string;
  /** The workflow-run stream's coverage cursor. */
  cursorAt?: string;
  /**
   * The most severe of the streams' last outcomes (`unavailable`, then
   * `unauthorized`, then `partial`), so a failing stream is not hidden by
   * a newer successful look of another.
   */
  lastOutcome: AutomationPollOutcome;
  /** Each stream this source has looked at. Absent from an older Station. */
  streams?: AutomationPollStreamRecord[];
}

export interface AutomationDeliveryPage {
  deliveries: AutomationDeliveryRecord[];
  polls: AutomationPollRecord[];
}

/**
 * Episode lifecycle. `open` may still act; `exhausted` used every allowed
 * attempt; `indeterminate` had an action whose result is unknown and is
 * never replayed; `closed` was resolved by `closeOn`.
 */
export type AutomationEpisodeState =
  | 'open'
  | 'exhausted'
  | 'indeterminate'
  | 'closed';

/** One episode as `GET /automations/episodes` returns it. */
export type AutomationEpisodeRecord = Readonly<{
  ruleId: string;
  episodeId: string;
  state: AutomationEpisodeState;
  attemptCount: number;
  maxAttempts: number;
  openedAt: string;
  updatedAt: string;
  /**
   * The episode's latest start failed before its Agent started (nothing was
   * invoked). The episode is still `open`; `retry-episode` accepts it.
   */
  startFailed?: true;
  /** Why, when known (see {@link AutomationStartFailure}). */
  startFailure?: AutomationStartFailure;
  /**
   * Retrying the rule unchanged would be refused the same way: change the
   * rule's approval setting or its Agent first.
   */
  retryNeedsRuleChange?: true;
}>;

/**
 * Why an open episode's start failed before its Agent started:
 * `agent-option-unsupported`, the rule's stated approval mode cannot be
 * applied to its Agent; `agent-own-approval-required`, the rule states no
 * mode (so `ask`) and its Agent cannot be told `ask`; `task-not-canceled`,
 * the Task it created could not be canceled and is still there;
 * `step-wait-limit` (#5869), the rule or the Station already had as many
 * stepped runs open as it may, so this one was not started;
 * `untrusted-marks-unavailable` (#5869), the rule accepts items from outside
 * contributors and Station could not mark the Task's conversation as having
 * read untrusted content, so its Agent was not started;
 * `repair-not-started`, an isolated repair stopped before any model request,
 * so its Task says why and the next event is not held back.
 */
export type AutomationStartFailure =
  | 'repair-not-started'
  | 'agent-option-unsupported'
  | 'agent-own-approval-required'
  | 'task-not-canceled'
  | 'step-wait-limit'
  | 'untrusted-marks-unavailable';

/** Why a delivery's result is unknown: a repair stopped while it was running. */
export type AutomationUnknownResult = 'repair-result-unknown';

/**
 * Why no automation Task can start right now, while that lasts: the
 * Project list cannot be read, or the action runtime could not check
 * authority. Absent once it can act again.
 */
export type AutomationActionsUnavailable = Readonly<{
  reason: 'projects-unreadable' | 'unavailable';
  since: string;
  /** What failed, as reported (bounded, control characters removed). */
  detail?: string;
}>;

/** `GET /automations/episodes`. */
export type AutomationEpisodeList = Readonly<{
  episodes: readonly AutomationEpisodeRecord[];
  actionsUnavailable?: AutomationActionsUnavailable;
}>;

/** `POST /automations/sources`: a disabled `github-poll` source (#4513). */
export type AutomationPollSourceInput = Readonly<{
  kind: 'github-poll';
  name: string;
  repository: string;
  credentialSecretBinding?: string;
  pollIntervalMs?: number;
  grants?: readonly AutomationGrant[];
}>;

/**
 * The editable fields of a `dispatch-task` rule (#4513). `POST
 * /automations/rules` adds `sourceId`; `PUT /automations/rules/:target`
 * adds `expectedFingerprint`. A rule's id, source and mode are never edited
 * here: only enable and disable change its mode.
 */
export type AutomationDispatchRuleInput = Readonly<{
  name: string;
  match: AutomationMatcher;
  episode?: AutomationEpisodePolicy;
  action: Extract<AutomationAction, { kind: 'dispatch-task' }>;
  rateLimit: Readonly<{ maxStartsPerHour: number }>;
}>;

/** `POST /automations/episodes/:target/retry` result. */
export type AutomationEpisodeRetry = Readonly<{
  ruleId: string;
  episodeId: string;
  /** The operator retry count this attempt carries. */
  retry: number;
}>;

/** The configuration fingerprint a mutation names as `expectedFingerprint`. */
export type AutomationRuleList = Readonly<{
  configurationFingerprint: string;
  rules: readonly AutomationRule[];
  /** Current assignments by rule. A missing entry on a team rule means access could not be verified. */
  teamRuns?: Readonly<Record<string, AutomationRunFacts>>;
  /**
   * By rule id, why a rule that writes in a chat writes nothing there now.
   * Decided at each read, so it goes once the reason does.
   */
  chatRefusals?: Readonly<Record<string, AutomationRuleChatRefusal>>;
}>;

/**
 * Why a rule may not write into the chat it names: the chat is gone, it is not
 * the Station owner's own (a chat answers only its owner), or Station cannot
 * tell right now, which settles nothing.
 */
export type AutomationRuleChatRefusal =
  | 'chat-missing'
  | 'chat-not-owners'
  | 'chat-unknown';

export type AutomationSourceList = Readonly<{
  configurationFingerprint: string;
  sources: readonly AutomationSourceProjection[];
}>;

/**
 * Self-imposed ceilings. Published so consumers can explain refusals;
 * changing a value is an explicit contract change.
 */
export const AUTOMATION_EXECUTION_LIMITS = {
  /** Automation actions one Station process runs at once. */
  maxConcurrentActions: 2,
  /** Actions one rule may have running at once. */
  maxActivePerRule: 1,
  defaultMaxStartsPerHour: 2,
  maxStartsPerHour: 12,
  defaultEpisodeMaxAttempts: 1,
  maxEpisodeAttempts: 3,
  maxSources: 64,
  maxRules: 256,
  maxGrantsPerSource: 32,
  maxInstructionsLength: 8_192,
  maxNameLength: 128,
  maxMatcherValues: 16,
  maxEpisodeKeyFields: 8,
  /** Matches the inbound-webhook secret floor. */
  minWebhookSecretLength: 32,
  minPollIntervalMs: 60_000,
  defaultPollIntervalMs: 300_000,
  maxPollIntervalMs: 86_400_000,
  /** Transport dedupe outlives GitHub's three-day redelivery window. */
  deliveryRetentionMs: 7 * 24 * 60 * 60 * 1000,
  /** Signed events older than this are refused as `stale_event`. */
  maxEventAgeMs: 72 * 60 * 60 * 1000,
  /**
   * Retained delivery rows outside the semantic-dedupe outcomes (refused,
   * received, duplicate); the oldest beyond this are pruned. Accepted rows
   * are bounded only by `deliveryRetentionMs`.
   */
  maxRetainedDeliveries: 50_000,
  /** Closed episodes older than this are pruned. */
  closedEpisodeRetentionMs: 31 * 24 * 60 * 60 * 1000,
  /** Byte ceiling for the stored configuration file. */
  maxConfigurationBytes: 1_048_576,
  /** Ids, Project/Agent ids and secret-binding ids. */
  maxIdLength: 128,
  maxRepositoryLength: 200,
  maxWebhookSecretLength: 256,
  /** Each matcher value and each episode key field value. */
  maxMatcherValueLength: 256,
  maxBudget: {
    maxTurns: 20,
    maxTokens: 2_000_000,
    maxWallRuntimeMs: 4 * 60 * 60 * 1000,
  },
  /** Steps one `dispatch-task` action may declare (#5869). */
  maxSteps: 4,
  /** Choices one step's question may offer. */
  maxStepChoices: 4,
  maxStepQuestionLength: 500,
  maxStepChoiceLabelLength: 64,
  /** A step id or choice id: a lowercase slug. */
  maxStepIdLength: 32,
  /**
   * How long a stepped run may wait for a person at one question. After it
   * the run fails with `step_wait_ceiling`.
   */
  stepWaitCeilingMs: 7 * 24 * 60 * 60 * 1000,
  /**
   * Stepped runs one rule may have open at once: waiting for a person, or
   * running a step that will ask. A run past it is refused at start with
   * `step-wait-limit`.
   */
  maxWaitingRunsPerRule: 5,
  /** Stepped runs the whole Station may have open at once. */
  maxWaitingRuns: 20,
} as const;

/**
 * Operator-facing Automation verbs. API, SDK and CLI must expose this exact
 * set. Station-control MCP exposes only the read verbs: an agent must never
 * create, widen or enable its own triggers, so a mutation's `mcp` is `null`.
 * Every mutation is refused unless a person makes it in person (never an
 * agent session or Station Control).
 * An agent may instead PROPOSE a source or rule (#4830,
 * {@link AutomationProposal}); only a person's confirmation creates it.
 */
export const AUTOMATION_OPERATOR_OPERATIONS = [
  'list-sources',
  'create-source',
  'enable-source',
  'disable-source',
  'delete-source',
  'list-rules',
  'create-rule',
  'update-rule',
  'enable-rule',
  'disable-rule',
  'delete-rule',
  'deliveries',
  'episodes',
  'retry-episode',
  'answer-step',
  'reset-stream',
] as const;

export type AutomationOperatorOperation =
  (typeof AUTOMATION_OPERATOR_OPERATIONS)[number];

/** Stable adapter names used by parity ratchets. */
export const AUTOMATION_OPERATOR_SURFACE: Readonly<
  Record<
    AutomationOperatorOperation,
    Readonly<{ cli: string; mcp: string | null; method: string; path: string }>
  >
> = {
  'list-sources': {
    cli: 'sources',
    mcp: 'list_automation_sources',
    method: 'GET',
    path: '/automations/sources',
  },
  'create-source': {
    cli: 'source-create',
    mcp: null,
    method: 'POST',
    path: '/automations/sources',
  },
  'enable-source': {
    cli: 'source-enable',
    mcp: null,
    method: 'PUT',
    path: '/automations/sources/:target/enable',
  },
  'disable-source': {
    cli: 'source-disable',
    mcp: null,
    method: 'PUT',
    path: '/automations/sources/:target/disable',
  },
  'delete-source': {
    cli: 'source-delete',
    mcp: null,
    method: 'DELETE',
    path: '/automations/sources/:target',
  },
  'list-rules': {
    cli: 'rules',
    mcp: 'list_automation_rules',
    method: 'GET',
    path: '/automations/rules',
  },
  'create-rule': {
    cli: 'rule-create',
    mcp: null,
    method: 'POST',
    path: '/automations/rules',
  },
  'update-rule': {
    cli: 'rule-update',
    mcp: null,
    method: 'PUT',
    path: '/automations/rules/:target',
  },
  'enable-rule': {
    cli: 'enable',
    mcp: null,
    method: 'PUT',
    path: '/automations/rules/:target/enable',
  },
  'disable-rule': {
    cli: 'disable',
    mcp: null,
    method: 'PUT',
    path: '/automations/rules/:target/disable',
  },
  'delete-rule': {
    cli: 'delete',
    mcp: null,
    method: 'DELETE',
    path: '/automations/rules/:target',
  },
  deliveries: {
    cli: 'deliveries',
    mcp: 'list_automation_deliveries',
    method: 'GET',
    path: '/automations/deliveries',
  },
  episodes: {
    cli: 'episodes',
    mcp: 'list_automation_episodes',
    method: 'GET',
    path: '/automations/episodes',
  },
  'retry-episode': {
    cli: 'retry-episode',
    mcp: null,
    method: 'POST',
    path: '/automations/episodes/:target/retry',
  },
  'answer-step': {
    cli: 'answer-step',
    mcp: null,
    method: 'POST',
    path: '/automations/runs/:target/answer',
  },
  'reset-stream': {
    cli: 'stream-reset',
    mcp: null,
    method: 'POST',
    path: '/automations/sources/:target/streams/:stream/reset',
  },
};

/**
 * #4830: an agent proposes, a person confirms. An agent in a person's chat
 * may ask for an Automation source or rule; Station validates it, renders a
 * plain description of what it would do, and creates nothing until a person
 * confirms it. What a proposal may name is narrower than what an operator may
 * create: a credential-free `github-poll` source, and a `dispatch-task` rule
 * that never pins `auto` approval. Every Project/Agent it names must be one
 * the proposing chat could dispatch work to itself.
 */
export const AUTOMATION_PROPOSAL_KINDS = ['source', 'rule'] as const;

export type AutomationProposalKind = (typeof AUTOMATION_PROPOSAL_KINDS)[number];

/**
 * `open` waits for a person; `confirmed` created the source or rule
 * (`createdId`); `declined` created nothing.
 */
export type AutomationProposalState = 'open' | 'confirmed' | 'declined';

/** The source an agent may propose: polling or webhook, never carrying a secret. */
export type AutomationSourceProposalInput =
  | Readonly<{
      kind: 'github-poll';
      name: string;
      repository: string;
      pollIntervalMs?: number;
      /** Each grant may list only `dispatch-task` or `post-to-thread`. */
      grants?: readonly AutomationGrant[];
    }>
  | Readonly<{
      kind: 'github-webhook';
      name: string;
      repository: string;
      /** Each grant may list only `dispatch-task` or `post-to-thread`. */
      grants?: readonly AutomationGrant[];
    }>;

/**
 * The rule an agent may propose. It names exactly one of an existing
 * `sourceId` or a source proposal from the same chat (`sourceProposalId`),
 * which must be confirmed first.
 */
export type AutomationRuleProposalInput = Readonly<{
  name: string;
  sourceId?: string;
  sourceProposalId?: string;
  match: AutomationMatcher;
  episode?: AutomationEpisodePolicy;
  action:
    | Readonly<{
        kind: 'dispatch-task';
        projectId: string;
        agentId: string;
        instructions: string;
        /**
         * Only `ask`; omitted also runs as `ask` (an Agent that cannot be told
         * `ask` is refused). An agent cannot propose `auto` or
         * `connection-default`.
         */
        approvalMode?: 'ask';
        budget: AutomationBudget;
        /** Ordered steps (#5869); needs the `githubAutomationTasks` setting. */
        steps?: readonly AutomationStep[];
      }>
    | Readonly<{
        kind: 'post-to-thread';
        projectId: string;
        agentId: string;
        threadId: string;
        instructions: string;
        closeMessage?: string;
        approvalMode?: 'ask';
        budget: AutomationBudget;
      }>;
  rateLimit: Readonly<{ maxStartsPerHour: number }>;
}>;

/**
 * Plain sentences Station renders from a validated proposal, so the person
 * confirms what will happen rather than reading JSON. `untrusted` is present
 * only when the proposing chat had read content written by others.
 */
export type AutomationProposalDescription = Readonly<{
  title: string;
  watches: string;
  opens: string;
  /**
   * #5869: for a rule in steps, Station's sentence about the steps and the
   * wait, kept apart from `opens` so a surface shows it only while the
   * `githubAutomationTasks` setting is on. `opens` alone is what the same rule
   * without steps would say.
   */
  opensSteps?: string;
  /**
   * #5869: for a rule in steps, what its runs may do (they answer in text
   * and have no approval mode), shown in place of `authority` only while
   * the `githubAutomationTasks` setting is on. `authority` alone is what the
   * same rule without steps would say.
   */
  authoritySteps?: string;
  wakes: string;
  authority: string;
  startsAs: string;
  /** What confirming with `enable: true` would do instead. */
  ifEnabled: string;
  untrusted?: string;
  /**
   * #5869: for a new item rule whose conditions admit people outside the
   * repository, who can start it, in words, and that the Agent reads what
   * they wrote in a chat that stays its own. A surface shows it as a
   * warning, whatever else the card shows.
   */
  outsideAuthors?: string;
}>;

type AutomationProposalBase = Readonly<{
  id: string;
  conversationId: string;
  description: AutomationProposalDescription;
  /**
   * The proposing chat had read untrusted content (#3483) when it proposed
   * this. Kept as recorded.
   */
  untrustedContent: boolean;
  /**
   * The chat is marked now, as read when this was listed. Absent when it was
   * not read. A person sees a warning when this or `untrustedContent` is set.
   */
  untrustedContentNow?: boolean;
  /** The chat's mark when a person confirmed it; present once confirmed. */
  untrustedContentAtConfirm?: boolean;
  rationale?: string;
  state: AutomationProposalState;
  /** The created source's or rule's id, once confirmed. */
  createdId?: string;
  createdAt: string;
  updatedAt: string;
}>;

export type AutomationProposal =
  | (AutomationProposalBase &
      Readonly<{ kind: 'source'; source: AutomationSourceProposalInput }>)
  | (AutomationProposalBase &
      Readonly<{ kind: 'rule'; rule: AutomationRuleProposalInput }>);

/**
 * A person's confirmation. `enable` defaults to false: the source is created
 * disabled, the rule in `observe` mode. `true` creates an enabled source, or
 * a `live` rule, in the same step.
 */
export type AutomationProposalConfirmation = Readonly<{ enable?: boolean }>;

/** Shown when the proposing chat had read untrusted content before proposing. */
export const AUTOMATION_PROPOSAL_UNTRUSTED_COPY =
  'This chat had read content written by others (such as email or web pages) before the agent proposed this. That content may have steered it: check it is what you asked for.';

/** Shown when the chat was marked only after the agent proposed this. */
export const AUTOMATION_PROPOSAL_UNTRUSTED_SINCE_COPY =
  'This chat has read content written by others (such as email or web pages) since the agent proposed this. Check it is still what you asked for.';

export const AUTOMATION_PROPOSAL_LIMITS = {
  maxOpenPerConversation: 3,
  maxCreatedPerHour: 10,
  maxRationaleLength: 2_000,
} as const;

export const AUTOMATION_PROPOSAL_REFUSAL_CODES = [
  'automation_proposal_invalid',
  'automation_proposal_exceeds_authority',
  'automation_proposal_unattended',
  'automation_proposal_limit_reached',
  'automation_proposal_rate_limited',
  'automation_proposal_unavailable',
] as const;

export type AutomationProposalRefusalCode =
  (typeof AUTOMATION_PROPOSAL_REFUSAL_CODES)[number];
