import type { PersistedChatAttachment } from './chat-attachment.js';
import type { ChatHostImageSource } from './chat-host-images.js';
import type { ChildWorkDelta } from './child-work.js';
import type { ClaudeArtifactLink } from './claude-artifact.js';
import type { ClientOrigin } from './client-origin.js';
import type { CoordinatorForegroundTurnContext } from './coordinator.js';
import type { CustomAppearanceProposalReference } from './custom-appearance.js';
import type { HtmlReplyReference } from './html-reply.js';
import type { AllowedApprovalDecision } from './input-request.js';
import type { PrincipalRef } from './principal.js';
import {
  type ApprovalMode,
  type EngineApprovalReviewer,
  type EngineId,
  isAcpFamilyEngine,
  PROVIDER_CODEX,
} from './provider.js';
import type { ProviderFailure } from './provider-failure.js';
import type {
  RuntimeEventContentRef,
  RuntimeEventSpilledContent,
  SpillableText,
} from './runtime-event-content.js';
import type {
  SessionLifecycleState,
  SessionTransitionReason,
  SessionTransitionSource,
} from './session-lifecycle.js';
import type { StationControlRefusalView } from './station-control-refusal.js';
import type { UsageTerminalOutcome } from './usage-export.js';
import type { PricingSnapshot, UsageReceipt } from './usage-rollup.js';
import type {
  WorkflowNextActionStatus,
  WorkflowPhase,
  WorkflowTaskStatus,
} from './workflow.js';

/**
 * Server-side EventBus channel names (server → SSE → UI). Centralized so emit
 * and subscribe sides share one set — a typo becomes a compile error instead of
 * a silent no-op. (Distinct from the per-session CanonicalRuntimeEvent methods
 * below, which describe agent-runtime events, not EventBus channels.)
 */
/** A committed attached continuation changed the exact session detail read. */
export const ATTACHED_SESSION_CONTINUATION_REFRESH =
  'attached-session-continuation';

export const SERVER_EVENTS = {
  /** Exact answer assessment changed; identity-bearing and intentionally scoped. */
  ANSWER_ASSESSMENT_UPDATED: 'answer.assessment.updated',
  /** Exact retained-narrative association changed; Session-scoped. */
  ANSWER_NARRATIVE_UPDATED: 'answer.narrative.updated',
  ACP_STATUS: 'acp:status',
  AGENTS_CHANGED: 'agents:changed',
  APPROVAL_OPENED: 'approval:opened',
  APPROVAL_RESOLVED: 'approval:resolved',
  BUILD_UPDATED: 'build:updated',
  CONFIG_CHANGED: 'config:changed',
  CORE_UPDATED: 'core:updated',
  DATA_CHANGED: 'data:changed',
  /**
   * Station's own signal — never a
   * `CanonicalRuntimeEvent` — that an internal-machinery stop's suppressed
   * turn ultimately did NOT get re-dispatched (the credential-profile
   * restart itself failed). The generic turn-completion push pipeline
   * cannot reliably learn this in time to decide whether to suppress: the
   * adapter's orphaned-turn `runtime.error` is observed essentially
   * synchronously with the stop, well before the retry's own async result
   * is known (proven live — see `turn-completion-notifications.ts`'s
   * `wireInternalStopRedispatchFailureNotifications`).
   *
   * SESSION-SCOPED, NOT SAFE TO BROADCAST: the payload is
   * `{threadId, turnId, provider}` — the exact `threadId`/`turnId` pair
   * `canUserReadSession`/`sessionOwnerUserId` gate everywhere else they are
   * read. Its topology (emitted, no src-server subscriber other than the one
   * listener above) resembles `RUNTIME_HEALTH_CHANGED`, but that channel
   * carries only `{provider, status}` — no session identifier — which is
   * exactly why broadcasting IT on the identity-free `/events` route is
   * safe. This one is tagged `'scoped'` in `SERVER_EVENT_BROADCAST_SAFETY`
   * below (archive#3567) for the opposite reason
   * (archive#3525: an earlier version of this comment's "mirrors
   * RUNTIME_HEALTH_CHANGED" claim was exactly what let it broadcast verbatim
   * on that route before the mistake was caught — decide a new
   * channel's route eligibility by payload sensitivity, never by topological
   * resemblance to an already-safe one). Before station#3567 that route ran
   * a hand-maintained denylist of channel names; it now derives the same
   * refusal from this tag, so a future channel like this one is denied by
   * default without the route file needing to change at all.
   */
  INTERNAL_STOP_REDISPATCH_FAILED:
    'orchestration:internal-stop-redispatch-failed',
  NOTIFICATION_DELIVERED: 'notification:delivered',
  NOTIFICATION_UPDATED: 'notification:updated',
  NOTIFICATION_DISMISSED: 'notification:dismissed',
  NOTIFICATION_CLEARED: 'notification:cleared',
  OPERATIONAL_EVENT: 'operational:event',
  ORCHESTRATION_EVENT: 'orchestration:event',
  /** Committed inbox transition; conversation read authority required. */
  ORCHESTRATION_INBOX_CHANGED: 'orchestration:inbox-changed',
  ORCHESTRATION_PROMPT_SUGGESTION: 'orchestration:prompt-suggestion',
  /** Empty wire invalidation for the captured pre-deletion read audience only. */
  ORCHESTRATION_SESSIONS_CHANGED: 'orchestration:sessions-changed',
  /** A live session projection changed without creating a runtime event. */
  ORCHESTRATION_SESSION_PROJECTION_UPDATED:
    'orchestration:session-projection-updated',
  /**
   * #4568: a person's engine start began or stopped waiting for the one
   * engine-start slot. Non-durable; the wire frame is
   * `OrchestrationEngineStartWaitFrame`, relayed only to readers its
   * producer authorizes.
   */
  ORCHESTRATION_ENGINE_START_WAIT_CHANGED: 'orchestration:engine-start-wait',
  /**
   * A Project's plugin draft built a new revision (epic #2323 S3). Payload is
   * `{ projectSlug, draftId, generation }`. Deliberately NOT under the
   * `plugins:` namespace: that namespace is gated by installed-plugin
   * visibility, and a draft is not an installed plugin. It is gated by
   * Project read authority instead.
   */
  PLUGIN_DRAFTS_REBUILT: 'plugin-drafts:rebuilt',
  /**
   * #3075: a person's read marker moved forward. The bus payload carries the
   * person key so the orchestration stream can deliver it to that person's
   * own clients only; the wire frame carries nothing ("re-read").
   */
  READ_MARKERS_CHANGED: 'read-markers:changed',
  PLUGINS_INSTALLED: 'plugins:installed',
  PLUGINS_REMOVED: 'plugins:removed',
  PLUGINS_UPDATED: 'plugins:updated',
  PLUGINS_SETTINGS_CHANGED: 'plugins:settings-changed',
  PLUGINS_GRANTS_CHANGED: 'plugins:grants-changed',
  PLUGINS_UPDATES_AVAILABLE: 'plugins:updates-available',
  /**
   * The operator turned one plugin's browser code off or on (S3 SQ-6,
   * authority model E-7). Payload is `{ name }`, so the `plugins:` relay
   * gate delivers it only to viewers who may see that plugin. Every shell
   * that receives it rebuilds its plugin registry, which unloads a plugin
   * that is now off from windows that already loaded it.
   */
  PLUGINS_BROWSER_ADMISSION_CHANGED: 'plugins:browser-admission-changed',
  RUNTIME_HEALTH_CHANGED: 'runtime:health-changed',
  /**
   * The server's own update state changed (#3851): availability, staging
   * progress, the apply-when-idle intent, or the download policy. Payload is
   * `ServerUpdateState` (`@kontourai/station-contracts/system-status`).
   */
  SERVER_UPDATE_CHANGED: 'server-update:changed',
  SYSTEM_STATUS_CHANGED: 'system:status-changed',
  UI_NAVIGATE: 'ui:navigate',
} as const;

export type ServerEventName =
  (typeof SERVER_EVENTS)[keyof typeof SERVER_EVENTS];

/**
 * Whether a `SERVER_EVENTS` channel's payload is safe to relay verbatim to
 * every connected client on the identity-free broadcast route
 * (`src-server/routes/orchestration/events.ts`).
 *
 * - `'broadcast'` — the payload carries only ambient facts about this
 *   Station that name no one's work (a version, a status enum, fixed cache
 *   categories). Safe for any listener, another person and another Station
 *   included.
 * - `'operator'` — the payload carries the Station owner's own facts (their
 *   engines' sign-in health, their Agents, their update administration)
 *   but no one's work. Relayed to the operator's streams only (RD-7).
 * - `'scoped'` — the payload carries a `threadId`, `turnId`, `sessionId`, a
 *   user id, a project/file path, prompt/message content, or anything else
 *   that identifies a particular user's work. NOT safe to broadcast; the
 *   route relays it only through a channel-specific identity gate it
 *   recognizes by name (today: the notification family, the approval
 *   family, and `UI_NAVIGATE`), and denies it by default otherwise.
 */
export type BroadcastSafety = 'broadcast' | 'operator' | 'scoped';

/**
 * station#3567: the route used to decide relay-or-deny with a hand-maintained
 * denylist at the route itself — the default for anything NOT named there was
 * broadcast. A new session-scoped channel (station#3525) reached every
 * connected client because adding it to `SERVER_EVENTS` was, by itself,
 * enough; nobody had to touch the route, and the route's own guard test
 * (`events.routes.test.ts`) iterated `SERVER_EVENTS` and *certified* the
 * omission as correct.
 *
 * This map inverts that default. It is written as `{ [K in ServerEventName]:
 * BroadcastSafety }` — a mapped type over the exact union of channel names —
 * so TypeScript rejects the file if any `SERVER_EVENTS` member is missing an
 * entry here (`Property '...' is missing`) or if an entry here names a
 * channel `SERVER_EVENTS` doesn't have (excess-property check on a literal
 * assigned to an exact mapped type). A new `SERVER_EVENTS` member therefore
 * cannot compile without this map being updated in the same commit — the
 * decision is unavoidable at the definition site, not remembered at the
 * route.
 *
 * The route (`createEventRoutes`) reads this map first, for every channel,
 * to decide broadcast-vs-not — that half cannot drift, because the map is
 * exhaustive by construction. It does **not** read only this map: a
 * `'scoped'` channel still reaches a client only through one of the route's
 * own hand-maintained per-channel lists (today: `isApprovalEvent`,
 * `isNotificationEvent`, `isUiNavigateEvent`) that decide which dedicated
 * identity gate applies — the route file's own header comment says the same
 * thing. A `'scoped'` channel this route recognizes no gate for is denied,
 * never forwarded; that default (not "there is no second list") is what this
 * map fixes. Separately, the route's connect-time ACP status snapshot writes
 * `SERVER_EVENTS.ACP_STATUS` to every client without consulting this map at
 * all — safe only because that status is host-global/ambient, not because
 * this map governs it; a channel added there later would need its own
 * review.
 *
 * This does not, and cannot, replace judgment about what a payload actually
 * carries — a member tagged `'broadcast'` whose payload later grows a
 * `threadId` is still a leak. It closes the OTHER half: a channel that is
 * *never classified at all*.
 */
export const SERVER_EVENT_BROADCAST_SAFETY: {
  readonly [K in ServerEventName]: BroadcastSafety;
} = {
  // `{connected, connections:[{id, status}]}`: the owner's engine connection
  // ids. The owner's alone.
  [SERVER_EVENTS.ACP_STATUS]: 'operator',
  // `{count}`: how many Agents the owner has. The owner's alone.
  [SERVER_EVENTS.AGENTS_CHANGED]: 'operator',
  [SERVER_EVENTS.ANSWER_ASSESSMENT_UPDATED]: 'scoped',
  [SERVER_EVENTS.ANSWER_NARRATIVE_UPDATED]: 'scoped',
  // Approval lifecycle payloads carry an approvalId bound to a specific
  // pending request; relayed only through `canRelayApprovalEvent`'s identity
  // gate, never unconditionally.
  [SERVER_EVENTS.APPROVAL_OPENED]: 'scoped',
  [SERVER_EVENTS.APPROVAL_RESOLVED]: 'scoped',
  // `{timestamp}`: a new build of this Station's app exists.
  [SERVER_EVENTS.BUILD_UPDATED]: 'broadcast',
  // `{source: 'config'}`: something in the configuration changed; no value.
  [SERVER_EVENTS.CONFIG_CHANGED]: 'broadcast',
  // `{hash}`: the Station's core was updated to this build.
  [SERVER_EVENTS.CORE_UPDATED]: 'broadcast',
  // `{ keys: string[] }` — fixed invalidation categories ('agents',
  // 'projects', ...), never an id.
  [SERVER_EVENTS.DATA_CHANGED]: 'broadcast',
  // `{threadId, turnId, provider}` — see the member's own docblock above.
  [SERVER_EVENTS.INTERNAL_STOP_REDISPATCH_FAILED]: 'scoped',
  // Notification payloads carry notification content (title/body/actions)
  // scoped to whoever it was delivered to; relayed only through
  // `canRelayNotificationEvent`'s identity gate.
  [SERVER_EVENTS.NOTIFICATION_DELIVERED]: 'scoped',
  [SERVER_EVENTS.NOTIFICATION_UPDATED]: 'scoped',
  [SERVER_EVENTS.NOTIFICATION_DISMISSED]: 'scoped',
  // `{clearedCount, retainedCount}` — no content, no id, unlike its three
  // siblings above. Still scoped to whoever's notification list was cleared,
  // so it is gated through the same `canRelayNotificationEvent` identity
  // check as the rest of the family, not broadcast.
  [SERVER_EVENTS.NOTIFICATION_CLEARED]: 'scoped',
  // Wraps an arbitrary internal operational-work event; consumed only by the
  // capability-scoped dispatcher, never this route.
  [SERVER_EVENTS.OPERATIONAL_EVENT]: 'scoped',
  // Wraps a `CanonicalRuntimeEvent` — threadId/turnId/prompt/output content.
  // Gated elsewhere (`canUserReadSession`); never this route.
  [SERVER_EVENTS.ORCHESTRATION_EVENT]: 'scoped',
  [SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED]: 'scoped',
  [SERVER_EVENTS.ORCHESTRATION_INBOX_CHANGED]: 'scoped',
  [SERVER_EVENTS.ORCHESTRATION_PROMPT_SUGGESTION]: 'scoped',
  // `{threadId}` names one session, so this follows the same ownership gate
  // as canonical orchestration events on the dedicated stream.
  [SERVER_EVENTS.ORCHESTRATION_SESSION_PROJECTION_UPDATED]: 'scoped',
  // #4568: names the thread a person is starting; readable only by that
  // start's owner (or the Session's readers once one exists).
  [SERVER_EVENTS.ORCHESTRATION_ENGINE_START_WAIT_CHANGED]: 'scoped',
  // #2067: these six were 'broadcast', which in the SSE relay means relayed
  // to EVERY listener unconditionally. Each payload names a plugin, so a
  // collaborator who merely held the stream open watched the instance's
  // plugin inventory change by name — the same enumeration
  // `GET /api/plugins` was projected to withhold, spread over time instead of
  // returned in one response. 'scoped' means DENIED unless a named gate in
  // `routes/orchestration/events.ts` recognizes the channel; that gate is the
  // per-principal plugin projection.
  // Names a Project by slug. Relayed only to subscribers who may read that
  // Project, through the events route's dedicated plugin-draft gate.
  [SERVER_EVENTS.PLUGIN_DRAFTS_REBUILT]: 'scoped',
  [SERVER_EVENTS.READ_MARKERS_CHANGED]: 'scoped',
  [SERVER_EVENTS.PLUGINS_INSTALLED]: 'scoped',
  [SERVER_EVENTS.PLUGINS_REMOVED]: 'scoped',
  [SERVER_EVENTS.PLUGINS_UPDATED]: 'scoped',
  // Settings payload deliberately excludes every field the plugin manifest
  // marks `secret` (see the emit site) — what remains is meant to be
  // non-secret configuration, not per-user content. `field.secret` is
  // manifest-author-controlled, though, so the emit site (station#3576,
  // `emittedPluginSettings` in `plugin-config-routes.ts`) checks two more
  // axes before broadcasting: a field whose KEY NAME matches the redaction
  // module's secret-field classifier is withheld even when the author never
  // marked it `secret` (an author who names a field `apiKey`/`clientSecret`/
  // etc. and forgets the boolean is still covered — at the cost of some
  // false positives on ordinary OAuth-shaped field names, see that
  // function's docblock); a field whose VALUE merely looks credential-shaped
  // under a non-secret name is logged but still emitted, since that signal
  // alone is too unreliable to justify a silent drop.
  [SERVER_EVENTS.PLUGINS_SETTINGS_CHANGED]: 'scoped',
  [SERVER_EVENTS.PLUGINS_GRANTS_CHANGED]: 'scoped',
  [SERVER_EVENTS.PLUGINS_UPDATES_AVAILABLE]: 'scoped',
  // Names one plugin; the `plugins:` relay gate projects it per subscriber.
  [SERVER_EVENTS.PLUGINS_BROWSER_ADMISSION_CHANGED]: 'scoped',
  // `{provider, status}`: whether one of the owner's engine accounts needs
  // signing in again. The owner's alone.
  [SERVER_EVENTS.RUNTIME_HEALTH_CHANGED]: 'operator',
  // `ServerUpdateState`: this install's versions, release-check result,
  // update progress (launcher reason codes and the staging installer's last
  // error line) and the apply-when-idle version. No thread, session, user or
  // conversation: the same install facts the `/api/system/core-update` read
  // routes serve. The running turns a restart would interrupt are NOT in it;
  // they carry titles and are read per caller from `/core-update/running-turns`.
  // RD-7: the owner's update policy and administration, including how many
  // of their turns a restart waits for. The owner's alone.
  [SERVER_EVENTS.SERVER_UPDATE_CHANGED]: 'operator',
  // `{source: 'config'}`: the system status may have changed; no value.
  [SERVER_EVENTS.SYSTEM_STATUS_CHANGED]: 'broadcast',
  // `{ path: string }` — not identity-carrying content by itself, but every
  // recipient ACTS on it (their own UI navigates). A hosted deployment has
  // no destination identity in this payload to route it to one tenant's
  // connections, so broadcasting it would drive every connected client's UI
  // regardless of who issued the command. Gated by `isUiNavigateEvent` /
  // its dedicated identity gate (archive#3567): delivered in
  // personal mode (this route reaches only the one user's own tabs/devices
  // there — the feature as designed), denied in hosted mode.
  [SERVER_EVENTS.UI_NAVIGATE]: 'scoped',
} as const;

/**
 * SSE frame `event:` names used only on the orchestration `/api/orchestration/events`
 * stream itself, not `EventBus` channels (`orchestration:snapshot` stays a bare
 * string literal at its existing call sites — this only adds the new one,
 * station#1092). Centralized so the server route and client hooks share one
 * literal for the ordering-safe "replay/snapshot done, now live" marker.
 */
export const ORCHESTRATION_STREAM_CAUGHT_UP_EVENT = 'orchestration:caughtUp';
/** Trailing current activity after a coalesced live burst; carries no cursor. */
export const ORCHESTRATION_STREAM_ACTIVITY_EVENT = 'orchestration:activity';

export type SessionState =
  | 'created'
  | 'configured'
  | 'idle'
  | 'running'
  | 'awaiting-approval'
  | 'review_pending'
  | 'completed'
  | 'aborted'
  | 'errored'
  | 'exited';

export type ApprovalStatus = 'approved' | 'denied' | 'cancelled' | 'expired';

export type RuntimeSeverity = 'error' | 'warning';

export interface CanonicalRuntimeEventBase {
  eventId: string;
  provider: EngineId;
  threadId: string;
  createdAt: string;
  turnId?: string;
  /**
   * Server-owned invocation identity, supplied only with an originating
   * request/stream association. Attribution, never authority or a client key.
   */
  invocationId?: string;
  itemId?: string;
  requestId?: string;
  sessionState?: SessionLifecycleState;
  previousState?: SessionLifecycleState;
  transitionReason?: SessionTransitionReason;
  transitionSource?: SessionTransitionSource;
  /** Server-authenticated origin for the user action that created this fact. */
  clientOrigin?: ClientOrigin;
  /**
   * station#4075 stage 2: the principal Station attributes this fact to,
   * stamped at EMIT time (never inferred after the fact) for
   * `turn.started` and ownership-shaped (`session.started`/
   * `session.configured`) events. Additive and back-compat: every event
   * persisted before this field existed simply omits it, exactly like
   * `clientOrigin` above, which this mirrors — same propagation mechanism
   * (`ClientOriginTurnPropagation`, generalized to carry both), same
   * "server-authenticated, never client-supplied" contract. See
   * `packages/contracts/src/principal.ts` for what a `PrincipalRef` is and
   * is not (attribution, never authorization).
   */
  principal?: PrincipalRef;
  /**
   * Set only by EventStore when it stored one or more of this event's large
   * content values out of line (docs/design/event-content-spill.md). Those
   * fields then hold a `RuntimeEventContentRef`; resolve it before treating
   * the value as complete. Never accepted from a producer.
   */
  spilledContent?: RuntimeEventSpilledContent;
}

export interface SessionStartedEvent extends CanonicalRuntimeEventBase {
  method: 'session.started';
  sessionId: string;
  initialState?: SessionState;
  metadata?: Record<string, unknown>;
}

export interface SessionConfiguredEvent extends CanonicalRuntimeEventBase {
  method: 'session.configured';
  sessionId: string;
  model?: string;
  instructions?: string;
  cwd?: string;
  tools?: string[];
  metadata?: Record<string, unknown>;
}

/** A mode confirmed by the engine for the existing Session. */
export interface SessionEngineModeObservedEvent
  extends CanonicalRuntimeEventBase {
  method: 'session.engine-mode-observed';
  modeId: string;
}

/** An engine-owned setting observed within the current Session binding. */
export interface SessionApprovalReviewerObservedEvent
  extends CanonicalRuntimeEventBase {
  method: 'session.approval-reviewer-observed';
  reviewer: EngineApprovalReviewer;
}

/**
 * Station observed a terminal for this accepted turn but could not commit it.
 * Only an engine-opened turn has no originating invocation. This receipt is
 * neither a terminal result nor permission to repeat the turn.
 */
export interface TurnObservationLoss {
  boundaryId: string;
  providerTurnId: string;
  invocationId?: string;
}

export interface SessionStateChangedEvent extends CanonicalRuntimeEventBase {
  /** Station-owned. Never inferred from an adapter stream warning. */
  turnObservationLost?: TurnObservationLoss;
  method: 'session.state-changed';
  sessionId: string;
  from: SessionState;
  to: SessionState;
  reason?: string;
  sessionState?: SessionLifecycleState;
  previousState?: SessionLifecycleState;
  transitionReason?: SessionTransitionReason;
  transitionSource?: SessionTransitionSource;
  /**
   * Written ONLY by
   * `InterruptedTurnRecovery.consume()`, the boot-time
   * consumer of `SessionTurnBoundaryAuthority`'s crash-reconcile verdict.
   * `runtime-event-projection.ts`'s `[TURN_INTERRUPTED]` banner render gates
   * on THIS field's presence, not on the (sessionState:'needs_input',
   * transitionReason:'runtime_exit', transitionSource:'system_recovery')
   * vocabulary triple those other fields also carry — that triple is
   * ordinary enum vocabulary any future emitter could legitimately produce
   * for an unrelated reason, so gating on it alone would let a generic
   * transition mint a banner it never earned. This field is not: nothing
   * else in this codebase sets it, and it is documented here as reserved to
   * that one caller.
   */
  interruptedTurnBoundary?: {
    /** The `orchestration_turn_boundaries` row this interruption derives from. */
    boundaryId: string;
    /**
     * The row's state at consume time: `'accepted'` means the provider had
     * already accepted the turn when its owner died; `'indeterminate'`
     * means the crash-reconcile sweep flipped a dead `invoking` owner
     * itself (or a prior consume pass left it unresolved).
     */
    priorState: 'accepted' | 'indeterminate';
    /** The provider's own turn id, when the boundary had one (`accepted`). */
    providerTurnId?: string;
    /** The dead owner's id, carried for a future slice's own diagnostics. */
    ownerId: string;
    /** The boundary row's own `created_at`/`updated_at`, not this event's. */
    boundaryCreatedAt: string;
    boundaryUpdatedAt: string;
  };
}

export interface SessionExitedEvent extends CanonicalRuntimeEventBase {
  method: 'session.exited';
  sessionId: string;
  exitCode?: number;
  reason?: string;
}

/** Durable cancellation intent; it makes no assertion that an engine has stopped. */
export interface SessionCancellationRequestedEvent
  extends CanonicalRuntimeEventBase {
  method: 'session.cancellation-requested';
  sessionId: string;
  action: 'stop' | 'cancel';
}

/**
 * #4512: the server-classified cause of a turn, stamped on `turn.started`
 * when Station admits the send. Never accepted from a client or an engine.
 *
 * - `interactive`: a person's own send (an operator or paired-device
 *   client), and Station sends a person triggered: their memory-exhaustion
 *   Continue and their Task review send. Station's automatic continuation
 *   after a memory kill takes the killed turn's own origin, so continuing a
 *   person's turn stays `interactive`.
 * - `task-dispatch`: an entry Station itself queued on the conversation
 *   inbox with no more specific origin (a Task question wake, a check-back)
 *   and placed on a Session whose room
 *   execution binding names a Task. Off a Task's Session those are
 *   `unknown`.
 * - `delegation`: a delegated Session's first turn, a send carrying a
 *   delegation context Station derived or attested (Station Control
 *   `send_message`; a requester's own `direct-claim` context does not
 *   count) into a new conversation or one whose current Session is itself
 *   unattended (an agent messaging a person's own chat is `unknown`), and a delegated child's result delivered into a parent that is
 *   itself unattended: a Task's Session or a delegated child Station
 *   derived. A result delivered into anyone else's chat takes that chat's
 *   own classification (a person's chat stays `interactive`).
 * - `automation`: a scheduled Automation run, queued on its target
 *   conversation's inbox or starting its dedicated conversation, and an
 *   Automation action's inbox entry. Never `task-dispatch`, even on a Task's
 *   Session.
 * - `unknown`: coordinator and Project supervision wakes (a person's
 *   coordinator), anything else, and every turn persisted before the field.
 *
 * It is the claim of the Station that admitted the turn. A `turn.started`
 * mirrored from another Station carries that Station's classification, so
 * anything that acts on this field (restart recovery) must act only on this
 * Station's own Sessions.
 */
export const TURN_DISPATCH_ORIGINS = [
  'interactive',
  'task-dispatch',
  'delegation',
  'automation',
  'unknown',
] as const;
export type TurnDispatchOrigin = (typeof TURN_DISPATCH_ORIGINS)[number];

/**
 * The origin a `turn.started` payload records, or `unknown` when it records
 * none or a value this build does not know (a newer Station's), so a reader
 * never treats an unrecognised origin as one it acts on.
 */
export function turnDispatchOrigin(event: {
  dispatchOrigin?: unknown;
}): TurnDispatchOrigin {
  const value = event.dispatchOrigin;
  return typeof value === 'string' &&
    (TURN_DISPATCH_ORIGINS as readonly string[]).includes(value)
    ? (value as TurnDispatchOrigin)
    : 'unknown';
}

/** Admission policy recorded separately from the source actor's attribution. */
export const ENGINE_START_ADMISSION_INTENTS = [
  'interactive_user',
  'queued_background',
  'delegated_background',
  'webhook',
  'recovery',
] as const;
export type EngineStartAdmissionIntent =
  (typeof ENGINE_START_ADMISSION_INTENTS)[number];

export function turnResourceAdmissionIntent(event: {
  resourceAdmissionIntent?: unknown;
}): EngineStartAdmissionIntent | undefined {
  if (event.resourceAdmissionIntent === undefined) return undefined;
  return typeof event.resourceAdmissionIntent === 'string' &&
    (ENGINE_START_ADMISSION_INTENTS as readonly string[]).includes(
      event.resourceAdmissionIntent,
    )
    ? (event.resourceAdmissionIntent as EngineStartAdmissionIntent)
    : 'queued_background';
}

/**
 * Why a turn ran without the full access its chat has:
 * - `device`: the device that sent it, or left it with Station, can't use it;
 * - `outside`: nobody at this Station sent it (a webhook, a rule, Discord);
 * - `choice`: Station sent it by itself, and whoever chose full access here may
 *   no longer choose it.
 */
export const FULL_ACCESS_REFUSALS = ['device', 'outside', 'choice'] as const;
export type FullAccessRefusal = (typeof FULL_ACCESS_REFUSALS)[number];

export interface TurnStartedEvent
  extends CanonicalRuntimeEventBase,
    CoordinatorForegroundTurnContext {
  method: 'turn.started';
  turnId: string;
  prompt?: SpillableText;
  /**
   * The idempotency key of the send this turn came from
   * (`OrchestrationSendTurnInput.clientTurnId`), stamped by Station when the
   * accepted send produced this event — never by an adapter. Lets the sending
   * client match its own message to the turn exactly. Absent on events
   * persisted before it existed, on steers, and on turns no keyed send
   * produced (an engine-opened turn, another app's transcript).
   */
  clientTurnId?: string;
  /**
   * #4512: who caused this turn, as Station classified it when it admitted
   * the send — never an adapter's or a client's claim (an adapter-supplied
   * value is dropped and replaced, like `clientTurnId`). Absent on events
   * persisted before it existed, on steers, and on turns no send produced;
   * read it through {@link turnDispatchOrigin}, which reports those as
   * `unknown`.
   */
  dispatchOrigin?: TurnDispatchOrigin;
  /** Server-owned admission policy; adapter/client values are replaced at dispatch. */
  resourceAdmissionIntent?: EngineStartAdmissionIntent;
  /**
   * #4827: the turn's `prompt` is not text the sender typed. `mcp-prompt`:
   * the server-verified expansion of an MCP prompt (a slash command the
   * person chose), which an MCP server authored. Stamped by Station from the
   * verified prompt origin it admitted the send with; an adapter-supplied
   * value is dropped, like `dispatchOrigin`. Absent means the prompt is the
   * sender's own input.
   */
  promptSource?: 'mcp-prompt';
  /**
   * #4827: the prompt is text a person typed into one of Station's own
   * clients (the chat composer's send or steer, or that send queued on the
   * conversation inbox). Stamped by Station only, at those entry points; an
   * adapter-supplied value is dropped, like `dispatchOrigin`. Absent means
   * not known to be the person's: a peer Station, a delegated or background
   * send, a handoff, a bridge, voice, a webhook, a Task, an Automation, an
   * agent's tool call, the CLI, and every turn recorded before this field.
   */
  authoredBy?: 'person';
  /**
   * This chat has full access, but whoever sent this turn can't use it, so
   * the turn ran with the normal approvals. Only Station sets it.
   */
  fullAccessRefused?: FullAccessRefusal;
  /** Distinguishes input appended inside an already-running turn. */
  inputKind?: 'steer';
  /**
   * A steer the engine had no additive channel for: Station delivered it by
   * cancelling the in-flight prompt — and any tool that prompt was running —
   * then re-prompting on the same turn (`acp-steer.ts` cancel + re-prompt).
   * Stated so a client can say why a running step shows as cancelled.
   */
  steerInterruptedRun?: true;
  /**
   * Durable, session-scoped user inputs used to reconstruct transcript media.
   * Persisted without their bytes (station#3374) — see
   * {@link PersistedChatAttachment} for which of `dataUrl`/`blobRef` a given
   * read carries, and `dispatchableChatAttachments` before sending any of
   * these back to a model.
   */
  attachments?: PersistedChatAttachment[];
  /**
   * The uncomposed ambient text used with `prompt` at dispatch time. This is
   * canonical turn context, not recovery state: replay routes it through the
   * normal send-turn composition choke point instead of persisting a second
   * copy of the composed model input.
   */
  ambientContext?: SpillableText;
  metadata?: Record<string, unknown>;
}

/** Plain, single-line text only. A suggestion must never invoke a composer command or conceal part of a send. */
export function normalizePromptSuggestion(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const text = value.trim();
  if (
    !text ||
    text.length > 160 ||
    !/^\p{L}/u.test(text) ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>[\]{}]/u.test(text)
  )
    return;
  return text;
}

export interface TurnCompletedEvent extends CanonicalRuntimeEventBase {
  method: 'turn.completed';
  turnId: string;
  finishReason?: 'stop' | 'tool-calls' | 'max-tokens' | 'cancelled' | 'other';
  /**
   * #354: the engine's own stop reason, carried only when `finishReason`'s
   * shared vocabulary cannot express it (it then reads `'other'`). Opaque
   * engine text: an ACP agent reports `refusal` or `max_turn_requests` here,
   * which would otherwise be indistinguishable from any other `'other'`
   * stop. Older rows carry this field on the terminal completion; current
   * ACP producers report unsuccessful stops as runtime.error with the
   * same bounded reason in details.stopReason.
   */
  stopReason?: string;
  outputText?: SpillableText;
  /**
   * station#1182: additive, back-compat (absent on every event persisted
   * before this field existed). Carries `reportedModel` when an adapter can
   * confirm what the runtime actually ran for this turn (e.g. the Claude
   * Agent SDK's per-turn assistant-message model) — see
   * `effective-model-metadata.ts` for the requested-vs-reported contract.
   */
  metadata?: Record<string, unknown>;
}

export interface TurnAbortedEvent extends CanonicalRuntimeEventBase {
  method: 'turn.aborted';
  turnId: string;
  reason: string;
  /**
   * Set ONLY by `InterruptedTurnRecovery.consume()` (station#2235). Marks
   * this abort as synthesized crash recovery, not the engine's own terminal
   * fact for the turn. The boundary-retirement machinery
   * (the Monument boundary's `observe()` and the event store's
   * `reconcileSessionTurnTerminalsFromEvents`) ignores a marked abort, so
   * the recovery's own boundary row survives until its explicit resolve and
   * the crash-window retry chain (banner, FileMemory marker, explicit
   * close) keeps its guarantees. Every turn fold still reads a marked abort
   * as a terminal fact for `turnId` — that is the point: without it a
   * crashed turn leaves `turn.started` as its last turn fact and
   * `hasActiveTurn` reads true forever. Nothing else in this codebase sets
   * this field; matching on prose (`reason`) instead would be the
   * label-vs-derivation defect in a new place.
   */
  recoveryTerminal?: true;
  /** #2324: carries `trigger` for a provider-triggered turn's abort. */
  metadata?: Record<string, unknown>;
}

/**
 * The result of Station's cooperative stop protocol. This is not an engine
 * assertion: OrchestrationService emits it only after its local
 * acknowledgement/deadline race has settled.
 */
export interface SessionStopSettledEvent extends CanonicalRuntimeEventBase {
  method: 'session.stop-settled';
  turnId: string;
  outcome: 'cooperative' | 'forced';
  /**
   * station#2959: who invoked the cooperative-stop protocol for this turn —
   * a user Stop request (#2806, the original protocol) or Station's own
   * turn-stall detection noticing no progress within the agent's window.
   * Set from the initiator parameter `interruptUserTurnCooperatively` was
   * actually called with, never inferred afterward from `outcome` or
   * `reason` text. Optional only because every event persisted before this
   * field existed has neither value; every stop this service emits going
   * forward sets it.
   */
  initiatedBy?: 'user' | 'stall';
  /**
   * Set by the command route when its person check
   * (`personCredentialRequest`) passes for the Stop request. A
   * delegation-kind device or an agent-originated request does not count: it
   * is still `initiatedBy: 'user'` but carries no `byPerson`. An automation
   * reads it to tell a person's Stop from its own budget interrupt.
   */
  byPerson?: true;
}

/**
 * #2436: a user's approval-posture decision, recorded by Station (never by an
 * engine) when it receives a `setApprovalMode` command or a send that carries
 * one. Its global sequence orders it against every other decision; the latest
 * one across the conversation is what the server applies at the next session
 * start and turn start (`OrchestrationService.resolveApprovalMode`). It is a
 * decision, not a report: what the engine actually applied is still reported
 * on `session.configured` / `turn.started` metadata.
 *
 * `'connection-default'` records a Default pick. The server resolves it to a
 * concrete posture at application time; the event does not claim one.
 */
export interface SessionApprovalModeSetEvent extends CanonicalRuntimeEventBase {
  method: 'session.approval-mode-set';
  sessionId: string;
  approvalMode: ApprovalMode;
  /**
   * #1796: set only on the Ask Station records when the operator revokes a
   * device's full access (`approval:full-access` removed, or the device
   * revoked). Names the device whose grant this undoes; the decision it
   * supersedes stays in history.
   */
  revocation?: {
    reason: 'device-full-access-revoked';
    deviceId: string;
    cause: 'scope-removed' | 'device-revoked';
  };
  /**
   * #4518: set when the decision records a person's saved personal default
   * for a new chat (`recordPersonalApprovalDefault`), not a pick anyone made.
   * The server applies such a decision as a default: under a managed approval
   * ceiling it is lowered to the ceiling in force at each start and turn,
   * never refused. Absent on every pick, and on events from before it existed.
   */
  source?: 'personal-default';
}

export interface ContentTextDeltaEvent extends CanonicalRuntimeEventBase {
  method: 'content.text-delta';
  /**
   * The CONTENT ITEM this delta belongs to — one assistant text block, one
   * reasoning block — and therefore STABLE across every delta of that item.
   * It is deliberately not per-chunk identity: `eventId` identifies this one
   * chunk, so two deltas of the same item share an `itemId` and never share
   * an `eventId`.
   *
   * An adapter mints it from the engine's own item id where the engine has
   * one (Codex's `params.itemId`, ACP's `update.messageId`, Claude's
   * message id plus content-block index); where the engine has none, it
   * mints one value when the item opens and reuses that value for the
   * item's whole run. Minting inside the streaming loop is the defect this
   * contract exists to rule out (station#3457).
   *
   * It matters because consumers may GROUP OR MERGE by it. Batching or
   * coalescing deltas keyed on `itemId` degrades to a silent no-op against
   * an adapter that re-mints per chunk, and merges unrelated content
   * against an adapter that collapses distinct items onto one turn-wide
   * value. So: distinct items — including a text item and a reasoning item
   * within one turn — must carry distinct values, and a value must not
   * repeat across turns.
   */
  itemId: string;
  delta: string;
}

/**
 * Images the turn's reply named by host path, copied into the attachment
 * store once the turn settled (the Chat images from the host setting; see
 * `chat-host-images.ts`). Station writes this event itself after the turn's
 * `turn.completed`; one from an engine is discarded.
 *
 * `attachments` carry data URLs only on the way in: the EventStore stores
 * the bytes, binds each to this thread and persists `blobRef` instead, as
 * for a `tool.completed`'s images. `sources` maps each named path to an
 * attachment or to the reason it was not kept.
 */
export interface ContentHostImagesEvent extends CanonicalRuntimeEventBase {
  method: 'content.host-images';
  turnId: string;
  attachments?: PersistedChatAttachment[];
  sources: ChatHostImageSource[];
}

export interface ContentReasoningDeltaEvent extends CanonicalRuntimeEventBase {
  method: 'content.reasoning-delta';
  /**
   * The reasoning CONTENT ITEM this delta belongs to, stable across every
   * delta of that item; per-chunk identity is `eventId`. The full contract —
   * including why a consumer may group or merge by this field, and why a
   * reasoning item must not share a value with a text item in the same turn
   * — is documented on {@link ContentTextDeltaEvent.itemId}.
   */
  itemId: string;
  delta: string;
}

/**
 * The engine's own category for a tool call, when it reports one. This is the
 * Agent Client Protocol `ToolKind` vocabulary verbatim: ACP engines send it on
 * `tool_call`/`tool_call_update` so a client can pick an icon and a verb
 * without guessing from `toolName`. That matters because an ACP call with no
 * programmatic name reports its human `title` as `toolName` — for OpenCode's
 * shell tool that is the whole command line, which no name heuristic can
 * classify.
 */
export type EngineToolKind =
  | 'read'
  | 'edit'
  | 'delete'
  | 'move'
  | 'search'
  | 'execute'
  | 'think'
  | 'fetch'
  | 'switch_mode'
  | 'other';

export interface ToolStartedEvent extends CanonicalRuntimeEventBase {
  method: 'tool.started';
  itemId: string;
  toolCallId: string;
  toolName: string;
  /** See {@link EngineToolKind}. Absent when the engine reported no kind. */
  toolKind?: EngineToolKind;
  /**
   * The engine's own display name for the tool ("Firecrawl scrape") and its
   * server ("Firecrawl"), when it sent them (Claude Code's `tool_use_meta`
   * for claude.ai connectors). Bounded, untrusted engine text: display only.
   */
  toolTitle?: string;
  toolServerTitle?: string;
  arguments?: unknown;
  /** Bounded, untrusted model-stated intent; never approval evidence. */
  purpose?: string;
}

export interface ToolProgressEvent extends CanonicalRuntimeEventBase {
  method: 'tool.progress';
  itemId: string;
  toolCallId: string;
  message: string;
  progress?: number;
  /**
   * Present only when Station intentionally narrowed engine-supplied tool
   * material before publishing it.  This is a receipt, never an artifact
   * reference: Station did not retain an omitted full value elsewhere.
   */
  outputReceipt?: ToolOutputReceipt;
}

/** Honest, bounded description of a tool-output projection. */
export interface ToolOutputReceipt {
  truncated: true;
  /** Closed vocabulary; values are safe for transport and telemetry. */
  reasons: Array<
    | 'bytes'
    | 'blocks'
    | 'depth'
    | 'properties'
    | 'cycle'
    | 'getter'
    | 'updates'
    | 'unsupported'
  >;
  /** Number of UTF-8 bytes retained in this bounded projection. */
  retainedBytes: number;
  /** Lower bound for bytes Station deliberately did not retain. */
  omittedBytesAtLeast: number;
  /** Number of redraw replacements dropped by the per-call update ceiling. */
  omittedUpdates: number;
  /** Projection rule used for this receipt; no source content is retained. */
  strategy: 'utf8-tail' | 'structural-omission';
  /** Full engine output is deliberately unavailable rather than stored elsewhere. */
  fullOutput: 'unavailable';
}

export interface ToolCompletedEvent extends CanonicalRuntimeEventBase {
  /** Bounded page display reference retained independently of output excerpts. */
  htmlReply?: HtmlReplyReference;
  /**
   * The claude.ai page a Claude Code `Artifact` publish produced, read by
   * the Claude adapter from the tool's structured output (never its text)
   * and admitted only as an https://claude.ai URL. See `claude-artifact.ts`.
   */
  claudeArtifact?: ClaudeArtifactLink;
  /**
   * A station-control tool's refusal, read from its whole result before a
   * history window cut it to an excerpt (which no longer parses). Bounded;
   * see `station-control-refusal.ts`.
   */
  stationControlRefusal?: StationControlRefusalView;
  /** Exact appearance proposal identity retained before output excerpts or spill. */
  appearanceProposal?: CustomAppearanceProposalReference;
  method: 'tool.completed';
  /** Station authors this for confirmed automatic delegation results. */
  stationDelivery?: {
    sessionId: string;
    requestKey: string;
    text: string;
    recipientAnchor?: false;
  };
  /** Station stamps this from an already-open tool definition, never from result metadata. */
  mcpAppResourceUri?: string;
  itemId: string;
  toolCallId: string;
  toolName: string;
  /** See {@link EngineToolKind}. Absent when the engine reported no kind. */
  toolKind?: EngineToolKind;
  purpose?: string;
  /**
   * The observed outcome of the call.
   *
   * Three of these assert what happened: `success` and `error` are the
   * engine's own verdict, and `cancelled` is a stop Station or the user
   * asked for — or one the engine itself reported for the call (Muse
   * publishes it when the tool's task reports `cancelled`, #2308). None of
   * those is a failure. `unresolved` (station#1558) asserts the opposite —
   * that no verdict will ever arrive. It is published for a tool call still
   * open when the ENGINE PROCESS that ran it is finished with, where the
   * call's fate is genuinely unknown: Station never saw a result, and cannot
   * tell whether the tool ran. For engines with a per-session process that
   * boundary is session end: every adapter that tracks its open calls
   * settles them this way when its session ends (station#1569 item 4
   * extended this past Claude to ACP, Codex and station-agent), with the
   * output "No result was reported before the session ended; whether the
   * tool ran is unknown." For an engine whose process lives ONE TURN (Muse:
   * one `muse exec` per turn) the boundary is turn end, and the output says
   * so: "No result was reported before the turn ended; whether the tool ran
   * is unknown." (`unresolved-tool-output.ts` holds both sentences.)
   *
   * A session SUPERSEDED by a restart on the same thread settles its own
   * calls too, on their OWN turns — every terminal carries the turnId that
   * issued the call and both folds attribute by turn — while withholding
   * what is thread-keyed rather than turn-keyed: `session.exited`, which a
   * client reads as "this thread's session ended" and which would close the
   * successor's still-running cards. For Claude that is an observed path
   * (`stopSession` removes the record before awaiting its drain, so a
   * restart during that window is real). Codex's transport takes the same
   * decision on the same shape, but as a defensive branch: its registration
   * lifecycle admits no restart mid-drain today, so nothing production
   * reaches it with an open call (station#1586 item 3; see
   * `codex-adapter-transport.ts`'s `finalizeUnexpectedExit`). It is
   * NOT a failure (nothing observed the tool fail) and NOT a cancellation
   * (nobody asked for it to stop); folding it into either would be a claim
   * Station cannot support. Without it, the row simply stayed "running"
   * forever.
   *
   * **Compatibility.** A client built before this member sees an
   * unrecognised string, and the two folds degrade differently. Neither
   * degrades *silently* only in the sense that the event's `output` carries
   * the explicit prose "No result was reported before the session ended;
   * whether the tool ran is unknown." — the enum itself is read wrongly in
   * both, and in one of them the row makes a positive claim:
   * - the durable projection (`runtime-event-projection.ts`) tested
   *   `status === 'error'` / `=== 'cancelled'` and fell through to
   *   `state: 'result'` with the sentence as the row's `result`. In an older
   *   `ToolCallDisplay` that combination satisfies `completedSuccessfully`
   *   (`state === 'result'`, no error, not cancelled), so the row renders
   *   the past-tense label with NO badge at all, and expanding it prints the
   *   status footer "Success". An older rehydrated transcript therefore
   *   presents an unresolved call as a successful one whose output happens
   *   to be that sentence;
   * - the live handler (`streamHandlers.ts`) mapped anything that was
   *   neither `success` nor `cancelled` to `state: 'error'`, so an older
   *   live client renders it as a failure carrying the same sentence.
   *
   * So the sentence, not the enum, is the only thing an older client gets
   * right, and a reader has to open the row to find it. That asymmetry is
   * the reason the text is written to stand alone. Publishers must not use
   * this status for any situation other than the two boundaries above.
   */
  status: 'success' | 'error' | 'cancelled' | 'unresolved';
  output?: unknown;
  error?: SpillableText;
  /** See {@link ToolProgressEvent.outputReceipt}. */
  outputReceipt?: ToolOutputReceipt;
  /**
   * Images the tool returned to the model — a `Read` of a PNG, an MCP
   * screenshot, Codex's `imageView` — in the same shape a user's pasted
   * attachment takes on `turn.started`.
   *
   * An adapter publishes them with inline `dataUrl` bytes; EventStore's
   * ingress replaces those with a content-addressed `blobRef` and binds the
   * blob to this thread before the event persists or reaches SSE, exactly as
   * it does for `turn.started`. Every read therefore carries `blobRef`
   * without `dataUrl`, and a client fetches the bytes from
   * `GET /api/attachments/:ref`. An entry with neither is an image whose
   * bytes could not be stored: it names what the tool returned and claims no
   * preview.
   *
   * Only the chat image allowlist within the chat attachment limits is ever
   * published here; an adapter says what it dropped in the tool's own output
   * text instead (see `model-image-attachments.ts`).
   */
  attachments?: PersistedChatAttachment[];
  /**
   * Set by, and only by, Station's pre-tool policy evaluator
   * (`pre-tool-policy.ts`'s `deny()` — the sole writer in the tree; both
   * engine adapters copy it verbatim and nothing infers it).
   *
   * It names the AUTHORITY that refused the call, not the verdict — which
   * is why the badge does too ("Blocked by Station"). Absence means "no
   * information", never "not denied".
   */
  policyDenied?: true;
}

/**
 * `turnId`, when present, names the turn that is itself waiting on this
 * request. An adapter stamps it only when it knows that: a request raised by
 * work that can outlive the turn (a background subagent) carries none. A
 * request that names a turn is settled, with no `request.resolved`, when
 * that turn is aborted (`@kontourai/station-shared/request-settlement`).
 */
export interface RequestOpenedEvent extends CanonicalRuntimeEventBase {
  /** Host-authored choices. Absent on older peers means unavailable. */
  allowedDecisions?: AllowedApprovalDecision[];
  /**
   * Set by Station itself, never by an adapter: its own log reader
   * (`server-log`), or the question it puts to a person before a chat's
   * default tools start work the chat was not given (`default-tools-target`,
   * #6067).
   */
  approvalOrigin?: 'server-log' | 'default-tools-target';
  method: 'request.opened';
  requestId: string;
  /** False for an asynchronous question; absent retains blocking behavior. */
  blocking?: boolean;
  requestType: 'approval' | 'permission' | 'confirmation' | 'input';
  title: string;
  /** Bounded quotation stamped by Station's approval guardian policy. */
  guardianReason?: string;
  description?: SpillableText;
  payload?: Record<string, unknown>;
  purpose?: string;
}

/**
 * #2880: what an adapter can report about a decision after Station records
 * it. A `request.resolved` that carries this records a decision; this says
 * whether any later `request.delivery` can follow. A `request.resolved`
 * without it can also be a request closed with no decision at all — see
 * {@link RequestResolvedEvent}.
 *
 * - `engine`: the engine closes the request on its own wire after Station's
 *   reply (Codex `serverRequest/resolved`, Muse `approval/resolved`). That is
 *   an acknowledgement the request was closed after a well-formed reply —
 *   never proof the engine applied the decision.
 * - `in-process`: Station's own engine consumes the decision in-process.
 * - `none`: the protocol has no acknowledgement (Claude Agent SDK
 *   `canUseTool`, ACP `session/request_permission`). Delivery is not
 *   reported; that is a capability, not a warning.
 */
export type ApprovalAcknowledgement = 'engine' | 'in-process' | 'none';

/**
 * The request is closed. `approved` and `denied` record a decision.
 * `cancelled` and `expired` record that it closed with none: the session or
 * turn was stopped mid-request, the engine withdrew it, it timed out, or
 * (`expired`, `response.reason: 'turn-interrupted'`) Station restarted while
 * the turn that asked was running.
 */
export interface RequestResolvedEvent extends CanonicalRuntimeEventBase {
  method: 'request.resolved';
  requestId: string;
  /** False for an asynchronous question; absent retains blocking behavior. */
  blocking?: boolean;
  status: ApprovalStatus;
  response?: Record<string, unknown>;
  /**
   * #2880: the publishing adapter's acknowledgement capability for this
   * decision. Absent on events that predate the field and on settlements
   * Station makes without replying to the engine (a session stopped
   * mid-approval, or a request the engine closed on its own before Station
   * answered); both read as "delivery not reported".
   */
  acknowledgement?: ApprovalAcknowledgement;
}

/**
 * #2880: the engine-side fate of a recorded decision, published only by an
 * adapter whose `acknowledgement` is `engine`.
 *
 * - `acknowledged`: the engine closed the request after Station's
 *   well-formed reply. It supersedes an earlier `unacknowledged` for the
 *   same request (a late acknowledgement).
 * - `unacknowledged`: `no-acknowledgement` — nothing arrived within the
 *   adapter's bounded window (not a failure; Station did not re-send);
 *   `invalid-reply` — Station refused to write a reply that failed the
 *   engine's decision vocabulary, so the engine never received one.
 */
export interface RequestDeliveryEvent extends CanonicalRuntimeEventBase {
  method: 'request.delivery';
  requestId: string;
  outcome: 'acknowledged' | 'unacknowledged';
  /** Milliseconds from Station's reply (or refusal) to this observation. */
  waitedMs: number;
  reason?: 'no-acknowledgement' | 'invalid-reply';
  /**
   * The outcome the engine itself reported when closing the request, when
   * its acknowledgement carries one (Muse's `approval/resolved`). It may
   * differ from the recorded decision; Codex's acknowledgement carries none.
   */
  engineStatus?: ApprovalStatus;
}

/** Stored events and third-party plugins may predate failure classification. */
export interface RuntimeErrorEvent
  extends CanonicalRuntimeEventBase,
    Partial<ProviderFailure> {
  method: 'runtime.error';
  severity: Extract<RuntimeSeverity, 'error'>;
  message: string;
  code?: string;
  retriable?: boolean;
  details?: Record<string, unknown>;
  /**
   * #2324: carries `trigger` when this error ends a turn the engine opened
   * on its own (see {@link PROVIDER_TURN_TRIGGER}).
   */
  metadata?: Record<string, unknown>;
}

const ACP_STOP_FAILURE_CODES = [
  'acp-turn-refused',
  'acp-turn-request-limit',
  'acp-turn-outcome-unknown',
] as const;
const ACP_STOP_FAILURE_MESSAGES = [
  'Request declined.',
  'Request limit reached.',
  'Result unconfirmed.',
] as const;

type AcpCompletionEvidence = {
  provider: string;
  finishReason?: unknown;
  stopReason?: unknown;
};

function acpStopReasonIndex(stopReason: unknown): 0 | 1 | 2 {
  return stopReason === 'refusal'
    ? 0
    : stopReason === 'max_turn_requests'
      ? 1
      : 2;
}

function isHistoricalAcpStop(event: AcpCompletionEvidence): boolean {
  // Native OpenCode shares the id but does not supply an ACP stop reason.
  return (
    event.finishReason === 'other' &&
    isAcpFamilyEngine(event.provider) &&
    (event.provider === 'acp' || Boolean(event.stopReason))
  );
}

/** Fixed transcript copy for an inconclusive historical ACP completion. */
export function acpCompletionFailureMessage(
  event: AcpCompletionEvidence,
): string | undefined {
  if (isHistoricalAcpStop(event))
    return ACP_STOP_FAILURE_MESSAGES[acpStopReasonIndex(event.stopReason)];
}

/** Display-safe explanation for both wire shapes at the delegation and notice seams. */
export function describeAcpTurnStopFailure(event: {
  method?: unknown;
  provider?: unknown;
  finishReason?: unknown;
  stopReason?: unknown;
  code?: unknown;
}): { code: string; message: string } | undefined {
  if (typeof event.provider !== 'string') return undefined;
  let index: number | undefined;
  if (event.method === 'turn.completed') {
    if (isHistoricalAcpStop({ ...event, provider: event.provider }))
      index = acpStopReasonIndex(event.stopReason);
  } else if (
    event.method === 'runtime.error' &&
    isAcpFamilyEngine(event.provider)
  ) {
    index = ACP_STOP_FAILURE_CODES.findIndex((code) => code === event.code);
  }
  const code = index === undefined ? undefined : ACP_STOP_FAILURE_CODES[index];
  const message =
    index === undefined ? undefined : ACP_STOP_FAILURE_MESSAGES[index];
  return code && message ? { code, message } : undefined;
}

/**
 * Use the established runtime failure event for a non-successful ACP stop.
 * Read projections may interpret older rows through this same function
 * without modifying the raw event or honoring its former success stamp.
 */
export function interpretAcpTurnStop(
  event: TurnCompletedEvent,
  source?: 'acp-transport',
): TurnCompletedEvent | ProviderRuntimeErrorEvent {
  if (
    source === 'acp-transport'
      ? event.finishReason !== 'other'
      : !isHistoricalAcpStop(event)
  )
    return event;
  const index = acpStopReasonIndex(event.stopReason);
  const {
    finishReason: _finishReason,
    stopReason,
    outputText: _outputText,
    sessionState: _sessionState,
    previousState: _previousState,
    transitionReason: _transitionReason,
    transitionSource: _transitionSource,
    ...identity
  } = event;
  const unknownOutcome = index === 2;
  return {
    ...identity,
    code: ACP_STOP_FAILURE_CODES[index],
    message: ACP_STOP_FAILURE_MESSAGES[index],
    method: 'runtime.error',
    severity: 'error',
    kind: unknownOutcome ? 'indeterminate' : 'provider_error',
    failurePhase: unknownOutcome ? 'indeterminate' : 'failed',
    retryable: false,
    retriable: false,
    ...(stopReason ? { details: { stopReason } } : {}),
  };
}

/**
 * archive#3451: the ONE `runtime.error` publish this repo's own
 * audit documents as not proof the turn is over — codex's `'error'`
 * notification (`willRetry`) may resolve the SAME turn without a new
 * `turn.started`. Scoped to `provider === PROVIDER_CODEX` because other
 * publishers (station-agent-adapter's two `runtime.error` sites) hardcode
 * `retriable: true` for turns that are ALREADY terminal, so filtering on the
 * flag alone would treat those as still in flight.
 *
 * Lives here, not in `session-lifecycle-service.ts` (src-server) or
 * `eventHandlers.ts` (src-ui), because both need it and neither can import
 * the other — src-server and src-ui build as separate bundles, and this
 * package is the one thing both already depend on for the exact fields this
 * reads (`RuntimeErrorEvent.retriable`, `PROVIDER_CODEX`). Before this fix
 * the same condition existed as FIVE independent hand copies across both
 * sides; this is the one definition all of them now import.
 */
export function isDeferredRetriableTurnError(
  event: Pick<CanonicalRuntimeEvent, 'method'> & {
    provider?: EngineId;
    retriable?: boolean;
  },
): boolean {
  return (
    event.method === 'runtime.error' &&
    event.provider === PROVIDER_CODEX &&
    event.retriable === true
  );
}

/**
 * The one canonical turn-terminal classification (#3460). Live engine-turn
 * telemetry and the consented operational export both use it: a completed or
 * aborted turn, or a turn-scoped `runtime.error` that is not codex's deferred
 * retry arm. A deferred retry is not yet an outcome, so it is never counted as
 * a failure.
 */
export function canonicalTerminalOutcome(event: {
  method: string;
  turnId?: string;
  provider?: string;
  retriable?: boolean;
}): UsageTerminalOutcome | undefined {
  const { method, turnId, provider, retriable } = event;
  if (method === 'turn.completed') return 'completed';
  if (method === 'turn.aborted') return 'aborted';
  if (
    method === 'runtime.error' &&
    turnId &&
    !isDeferredRetriableTurnError({ method, provider, retriable })
  )
    return 'failed';
  return undefined;
}

/**
 * #2324: the `metadata.trigger` value an adapter stamps on the turn events of
 * a turn the ENGINE opened — a reply it produced on its own (for example after
 * background work finished) that no user or caller dispatched. Stamped on
 * that turn's `turn.started` and on its terminal (`turn.completed`,
 * `turn.aborted`, or the `runtime.error` a failed one ends with). Such a
 * turn has no prompt of its own.
 */
export const PROVIDER_TURN_TRIGGER = 'provider';

/**
 * #2324: whether a turn event belongs to a turn the engine opened on its own
 * (see {@link PROVIDER_TURN_TRIGGER}). The ONE derivation every consumer
 * reads — recovery (never replay one), message counts, inventory, delegation,
 * notifications — so "provider" is never inferred from a turn id's prefix or
 * from a missing prompt.
 */
export function isProviderTriggeredTurn(event: {
  method: string;
  metadata?: Record<string, unknown>;
}): boolean {
  return (
    (event.method === 'turn.started' ||
      event.method === 'turn.completed' ||
      event.method === 'turn.aborted' ||
      event.method === 'runtime.error') &&
    event.metadata?.trigger === PROVIDER_TURN_TRIGGER
  );
}

export interface RuntimeWarningEvent extends CanonicalRuntimeEventBase {
  method: 'runtime.warning';
  severity: Extract<RuntimeSeverity, 'warning'>;
  message: string;
  code?: string;
  details?: Record<string, unknown>;
}

export interface TokenUsageUpdatedEvent extends CanonicalRuntimeEventBase {
  method: 'token-usage.updated';
  servedModelObservation?: UsageReceipt['servedModelObservation'];
  /** Separate reported reasoning tokens; tariff rules decide whether output already includes them. */
  reasoningTokens?: number;
  /** Contemporaneous route observation, never reconstructed from the current connection. */
  servingRoute?: UsageReceipt['route'];
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** Provider-reported cache writes with the five-minute ephemeral TTL. */
  cacheWriteTokens5m?: number;
  /** Provider-reported cache writes with the one-hour ephemeral TTL. */
  cacheWriteTokens1h?: number;
  /** Opaque provider-reported service tier; Station does not enumerate it. */
  serviceTier?: string;
  /** Provider-reported tokens currently occupying the context window. */
  contextTokens?: number;
  /** Provider-reported total context-window capacity in tokens. */
  contextWindowTokens?: number;
  /**
   * A price catalog observation captured at event ingestion. It is optional
   * because many engines report neither a catalog nor a price. Consumers
   * must never fill it later from a live catalog: this is the historical
   * estimate's immutable provenance.
   */
  pricingSnapshot?: PricingSnapshot;
  /**
   * Cost in USD **as the provider reported it** (station#1299 item 4).
   *
   * The provider is the authority on what it charged, so this is carried
   * verbatim and is never recomputed from token counts against a local
   * price table. Absent means the engine reported no cost at all — which
   * is different from a reported zero, and every consumer must keep those
   * apart (see `SessionUsageAggregate.reportedCostUsd`).
   *
   * The figure's SCOPE — per-turn versus cumulative-since-this-engine-
   * process-started — is not encoded in the event; it is declared per
   * provider by `PROVIDER_COST_SCOPE` in
   * `@kontourai/station-shared/usage-fold`, because two providers can
   * report tokens and cost on the same event with different scopes (Claude
   * Code does exactly that). An adapter that starts emitting this field
   * must declare its scope there.
   *
   * A currency other than USD has no home here: an adapter whose engine
   * reports, say, EUR must not convert (Station has no rate policy). Such a
   * cost, and any cost whose scope is the engine's own (ACP `usage_update`
   * reports a cumulative session cost in any currency), rides
   * `reportedCost` instead.
   */
  reportedCostUsd?: number;
  /**
   * A cost the engine reported in its own unit (an ISO currency, USD
   * included, or a vendor unit such as Kiro's `credit`), carried as reported
   * and never converted or added to `reportedCostUsd`. `scope` says what it covers: `turn` is this turn alone
   * (the latest report for a turn replaces earlier ones); `session` is the
   * engine session's running total. Absent means none was reported, which
   * is different from a reported zero.
   */
  reportedCost?: EngineReportedCost;
  /**
   * The engine's own reading of how full its context window is, 0-100. An
   * engine that reports this rarely reports the token pair, so it is kept
   * apart from `contextTokens`/`contextWindowTokens` and never derived from
   * them.
   */
  contextPercent?: number;
}

export interface EngineReportedCost {
  amount: number;
  /** As the engine spelled it: `USD`, `EUR`, `credit`. */
  unit: string;
  scope: 'turn' | 'session';
}

/**
 * The engine moved work onto a different model than the one asked for (a
 * refusal or availability fallback). Reported after the fact; Station does
 * not second-guess it. `scope: 'session'` means the engine pinned `toModel`
 * as the session's model, so the current model changes; `turn` means the next
 * turn starts on the requested model again.
 */
export interface ModelReroutedEvent extends CanonicalRuntimeEventBase {
  method: 'model.rerouted';
  fromModel: string;
  /** Absent when the engine did not say where it went. */
  toModel?: string;
  trigger: 'refusal' | 'availability' | 'other';
  scope: 'turn' | 'session';
  /** The child work (engine subagent) the reroute happened in, if any. */
  childWorkId?: string;
}

/**
 * `configured`: the engine's own configuration enables the server, and the
 * engine reports no connection state for it (Muse Code, whose stable
 * protocol has no MCP status). Never a claim that it started or connected.
 */
export type EngineMcpServerState =
  | 'starting'
  | 'ready'
  | 'failed'
  | 'needs-auth'
  | 'disabled'
  | 'configured';

/** One MCP server as the engine reports it. Engine-attributed, never Station's own view. */
/** The longest MCP server name an engine status names; a longer one is dropped. */
export const ENGINE_MCP_SERVER_NAME_MAX_CHARS = 128;
/** The most MCP servers one status report carries; the rest are dropped. */
export const ENGINE_MCP_STATUS_MAX_SERVERS = 64;
/** The longest engine error text one server carries; adapters shorten longer text. */
export const ENGINE_MCP_ERROR_MAX_CHARS = 512;

export interface EngineMcpServerStatus {
  /** At most {@link ENGINE_MCP_SERVER_NAME_MAX_CHARS} characters. */
  name: string;
  state: EngineMcpServerState;
  toolCount?: number;
  /** Engine-supplied text, bounded by the adapter. */
  error?: string;
  /**
   * A sign-in link the engine reported. Passive: the engine may no longer be
   * listening for its callback, so a sign-in asks the engine to start one.
   */
  authUrl?: string;
  /** `session`: Station passed this server; `engine-config`: the engine's own. */
  scope: 'session' | 'engine-config';
}

/**
 * The engine's MCP servers. `complete: true` lists every server and replaces
 * the previous list; `complete: false` updates only the servers named.
 */
export interface EngineMcpStatusEvent extends CanonicalRuntimeEventBase {
  method: 'engine-mcp.status';
  servers: EngineMcpServerStatus[];
  complete: boolean;
  /**
   * `true` when this session's engine can reconnect one of these servers on
   * request (and start its sign-in); absent otherwise. Set by the adapter
   * from what the engine declared, never guessed from the engine's name.
   */
  reconnect?: true;
}

/**
 * How far a Flow run's gate evaluation has actually got, as distinct from how
 * recently its state file was written. `state.updated_at` moves on every save
 * — attach, evidence attach, projection sync — so a run that has never had a
 * gate evaluated still carries a fresh-looking stamp. Surfaces that render
 * `updated_at` as progress therefore overstate it by construction; these
 * fields are derived only from records a gate evaluation itself produced.
 */
export interface FlowRunFreshness {
  /**
   * ISO timestamp of the most recent gate evaluation, or `null` when no gate
   * has ever been evaluated on this run (or Flow recorded no timestamp for
   * the evaluations it has). Never borrowed from `state.updated_at`.
   */
  lastEvaluatedAt: string | null;
  /**
   * Present when the run cannot advance through evaluation at all because its
   * current step declares no gate: Flow's `evaluate` throws `no gate for
   * current step`, and Station's only automated evaluator (the completion
   * gate) turns that into a `wait`. The run is stuck, not in progress.
   */
  blockedReason?: 'ungated-step';
  /** Gate outcomes recorded on the run. `0` means never evaluated. */
  gateOutcomeCount: number;
  /** Evidence entries attached to the run's manifest. */
  evidenceCount: number;
}

/**
 * Emitted by the orchestration layer (not provider adapters) when a session
 * started in a Flow workspace is bound to a Flow run. The last such event in
 * a session's history is the authoritative session -> Flow run binding.
 */
export interface FlowRunAttachedEvent extends CanonicalRuntimeEventBase {
  method: 'flow.run-attached';
  runId: string;
  definitionId: string;
  cwd: string;
  /** True when an existing run was re-attached instead of newly created. */
  resumed: boolean;
  /** The run's step at attach time — names the step in "no gate on step X". */
  currentStep?: string;
  /**
   * Freshness at attach time, so a surface that only sees this event (the
   * chat chip and transcript marker) states what the run has actually
   * evaluated instead of implying progress from the binding alone.
   */
  freshness?: FlowRunFreshness;
}

export type FlowGateVerdict =
  | 'pass'
  | 'route-back'
  | 'block'
  | 'wait'
  | 'not-evaluated';

/** The older empty-outcome fallback looked like a pass without naming a gate. */
export function isUnevaluatedFlowGateObservation(event: {
  verdict?: unknown;
  gateId?: unknown;
  summary?: unknown;
}): boolean {
  return (
    event.verdict === 'not-evaluated' ||
    (event.verdict === 'pass' &&
      event.gateId === undefined &&
      event.summary === 'all gates passed')
  );
}

export interface FlowGateDiagnosticDetails {
  claims: Array<{
    expectationId?: string;
    reason?: string;
    specificReason?: string;
    surfaceGaps?: Array<{ type?: string; message?: string }>;
  }>;
  truncated?: true;
}

export interface FlowGateReevaluationDetails {
  gateId: string;
  verdict: 'route-back' | 'block' | 'wait';
  missing: string[];
  diagnostics?: FlowGateDiagnosticDetails;
}

/**
 * Emitted by the orchestration layer when a Flow-bound session requests
 * completion. A holding verdict carries the actionable guidance.
 * A not-evaluated observation records a completed run without asserting a gate ran.
 */
export interface FlowGateVerdictEvent extends CanonicalRuntimeEventBase {
  method: 'flow.gate-verdict';
  runId: string;
  verdict: FlowGateVerdict;
  gateId?: string;
  diagnostics?: FlowGateDiagnosticDetails;
  summary?: string;
  /** Flow's `state.next_action` text — assistant-visible guidance. */
  nextAction?: string;
  /** Route-back contract (verdict 'route-back'). */
  routeBackTo?: string;
  attempt?: number;
  maxAttempts?: number;
  /** Missing expectation ids (verdicts 'wait' and 'block'). */
  missing?: string[];
  /** Workspace-relative report paths for an observed completed run. */
  reportPaths?: { json: string; markdown: string };
  /** True when only a human-accepted exception can unblock (verdict 'block'). */
  exceptionRequired?: boolean;
  /**
   * @deprecated Historical Station-side producer-pin overlay payload. Flow 5.1
   * owns producer and authority policy; Station does not emit this for new
   * verdicts. Its absence is not an assessment result.
   */
  readonly producerPin?: {
    violations?: Array<{
      gate_id: string;
      expectation_id: string;
      evidence_id: string;
      producer: string | null;
      claim_type: string;
      allowed_producers: string[];
      reason: 'untrusted_producer';
    }>;
    unevaluated?: Array<{ gate_id: string; reason: string }>;
  };
  /**
   * Result of the automatic Veritas readiness attach attempt (S1c). Present
   * only when the evaluation was missing readiness-type expectations at
   * completion time: 'attached' means readiness evidence was auto-attached
   * and the run re-evaluated once; the other outcomes mean the original
   * verdict stands and `reason` says why.
   */
  autoReadiness?: {
    outcome: 'attached' | 'not-ready' | 'not-configured' | 'error';
    reason?: string;
  };
  /** The run's step after this evaluation. */
  currentStep?: string;
  /**
   * The run's freshness AFTER this evaluation, derived server-side from the
   * same run state the flow-run view reads. Carried on the event so a client
   * holding a persisted binding refreshes it from the one authority instead
   * of inferring evaluation state from the verdict payload — inference that
   * cannot see how many gates Flow actually recorded, and would disagree with
   * the server about a `wait` (which advances no transition and so records no
   * timestamp). Absent when the post-evaluation read failed.
   */
  freshness?: FlowRunFreshness;
}

export type PolicyHookProfile = 'minimal' | 'standard' | 'strict';

/**
 * Emitted by the orchestration layer (not provider adapters) when a session
 * starts in a workspace that opted into Flow Agents policy enforcement (the
 * workspace has a `.flow-agents/` directory). The last such event in a
 * session's history is the authoritative session -> policy binding, mirroring
 * the Flow run binding (S3).
 */
export interface PolicyHooksAttachedEvent extends CanonicalRuntimeEventBase {
  method: 'policy.hooks-attached';
  cwd: string;
  profile: PolicyHookProfile;
  /** 'native' when the canonical hook scripts loaded; 'typescript' when the built-in TypeScript guard runs otherwise. */
  engine: 'native' | 'typescript';
}

export type PolicyStopVerdict = 'pass' | 'warn' | 'block';

/**
 * Emitted by the orchestration layer when a policy-bound session requests
 * completion and the stop-goal-fit policy reports findings. Verdict 'block'
 * means the transition was rejected (strict mode); 'warn' means the
 * completion proceeded with the warnings recorded in session history.
 */
export interface PolicyStopVerdictEvent extends CanonicalRuntimeEventBase {
  method: 'policy.stop-verdict';
  policy: 'stop-goal-fit';
  verdict: PolicyStopVerdict;
  warnings: string[];
  /** True when strict enforcement was active for this check. */
  strict: boolean;
}

export type PlatformMutationOutcome =
  | 'allowed'
  | 'warned'
  | 'blocked'
  | 'failed';

/**
 * Emitted by the platform-mutation gate (S3 item 4) when an agent-driven
 * `station-control` mutating tool call executes — or is blocked — while the
 * Station workspace is policy-opted (`.flow-agents/` present). This is the
 * structured audit record for platform self-mutations: tool, args summary,
 * caller, outcome, and (when an active gated Flow run is bound) the run the
 * mutation was attached to as audit evidence. Non-opted workspaces never
 * produce this event.
 */
export interface PlatformMutationEvent extends CanonicalRuntimeEventBase {
  method: 'platform.mutation';
  /** Bare station-control tool name (e.g. `create_agent`). */
  tool: string;
  /** Truncated, secret-redacted JSON summary of the tool arguments. */
  argsSummary: string;
  agentSlug?: string;
  conversationId?: string;
  outcome: PlatformMutationOutcome;
  /** Policy decision that produced the outcome. */
  decision: 'allow' | 'warn' | 'block';
  profile: PolicyHookProfile;
  /** The policy-opted workspace the gate evaluated. */
  cwd: string;
  /** Bound Flow run when the mutation was gated (audit evidence attached). */
  runId?: string;
  /** Gate the audit evidence was attached to (when run-bound). */
  gateId?: string;
  /** Block/warn reason (assistant-visible for blocks). */
  reason?: string;
}

export type WorkflowStateTrigger =
  | 'session-start'
  | 'gate-verdict'
  | 'completion';

/** Which process is authorized to mutate a bound workflow sidecar. */
export type WorkflowSidecarOwnership = 'station-owned' | 'read-only-join';

/**
 * Emitted by the orchestration layer (not provider adapters) when a session
 * bound to a Flow Agents task slug (explicit `metadata.taskSlug` on
 * startSession, mirroring `metadata.flowDefinition`) creates or transitions
 * the durable `.flow-agents/<task-slug>/state.json` sidecar. The last such
 * event in a session's history is the authoritative session -> task binding.
 * The sidecar itself is the durable cross-runtime memory: a NEW session of
 * ANY runtime kind starting with the same taskSlug resumes the same state
 * (`resumed: true`).
 */
export interface WorkflowStateChangedEvent extends CanonicalRuntimeEventBase {
  method: 'workflow.state-changed';
  taskSlug: string;
  cwd: string;
  /** Durable mutation authority for every later lifecycle seam. */
  ownership: WorkflowSidecarOwnership;
  status: WorkflowTaskStatus;
  phase: WorkflowPhase;
  nextActionStatus: WorkflowNextActionStatus;
  nextActionSummary: string;
  /** Which orchestration seam produced the transition. */
  trigger: WorkflowStateTrigger;
  /** True when the sidecar already existed (cross-session/runtime resume). */
  resumed: boolean;
}

export type PlanEntryStatus = 'pending' | 'in_progress' | 'completed';

export interface PlanEntry {
  /** A single entry too large to keep inline is stored out of line
   * (docs/design/event-content-spill.md). */
  content: SpillableText;
  status: PlanEntryStatus;
}

/**
 * App-neutral plan surface (ADR-0008). Carries an agent app's current,
 * ordered plan entries as a full replace (not a delta) — mirrors ACP's own
 * `plan` session-update shape without leaking ACP vocabulary into the
 * canonical contract. First emitted by the ACP provider adapter (#148); no
 * renderer consumes it yet (#149).
 */
export interface PlanUpdatedEvent extends CanonicalRuntimeEventBase {
  method: 'plan.updated';
  entries: PlanEntry[] | RuntimeEventContentRef;
}

/**
 * Namespaced, app-specific payload carrying no canonical semantics
 * (ADR-0008). Lets one agent app (e.g. Kiro's `_kiro.dev/*` JSON-RPC
 * notification family) surface extra behavior without the canonical
 * contract absorbing that app's implementation details. `namespace` and
 * `type` are opaque identifiers the emitting adapter defines; `payload` is
 * intentionally `unknown` — the canonical contract must not assume any
 * shape for app-specific data. First emitted by the ACP provider adapter
 * (#148); no renderer consumes it yet (#149).
 */
export interface ExtensionEvent extends CanonicalRuntimeEventBase {
  method: 'extension.notification';
  namespace: string;
  type: string;
  payload: unknown;
}

/**
 * #2456: a change to the child work (engine subagents, Station delegates)
 * reported under `threadId`. The delta is folded with `applyChildWorkDelta`
 * from `@kontourai/station-contracts/child-work`; this event carries no
 * semantics beyond that fold.
 */
export interface ChildWorkUpdatedEvent extends CanonicalRuntimeEventBase {
  method: 'child-work.updated';
  delta: ChildWorkDelta;
}

/**
 * An immutable cross-conversation provenance fact. It is deliberately an
 * orchestration event (rather than conversation metadata) so every engine
 * family has one append-only source of truth.
 */
export interface ConversationForkedEvent extends CanonicalRuntimeEventBase {
  method: 'conversation.forked';
  sourceConversationId: string;
  targetConversationId: string;
  targetAgent: string;
  forkedAt: string;
  /** Completed assistant turn selected as the durable branch point. */
  branchPointTurnId?: string;
  /** Execution Session that produced the selected answer, when observed. */
  sourceSessionId?: string;
  /** Native provider fork is exceptional; Station transcript replay is explicit. */
  continuation?: 'native' | 'replay-seed';
  /** Immutable, actor-bound imported context in this EventStore; not a provider Session. */
  contextDigest?: string;
  /**
   * `side-chat`: the fork is a side chat of its source. Absent on an ordinary
   * fork and on every fork recorded before the marker existed. The fact is
   * built to check a side chat's saved context against; it is never appended
   * to the source's stream, so no `conversation.forked` event is published for
   * a side chat.
   */
  relation?: 'side-chat';
}

export type CanonicalRuntimeEvent =
  | SessionStartedEvent
  | SessionConfiguredEvent
  | SessionEngineModeObservedEvent
  | SessionApprovalReviewerObservedEvent
  | SessionStateChangedEvent
  | SessionExitedEvent
  | SessionCancellationRequestedEvent
  | TurnStartedEvent
  | TurnCompletedEvent
  | TurnAbortedEvent
  | SessionStopSettledEvent
  | SessionApprovalModeSetEvent
  | ContentTextDeltaEvent
  | ContentReasoningDeltaEvent
  | ContentHostImagesEvent
  | ToolStartedEvent
  | ToolProgressEvent
  | ToolCompletedEvent
  | RequestOpenedEvent
  | RequestResolvedEvent
  | RequestDeliveryEvent
  | RuntimeErrorEvent
  | RuntimeWarningEvent
  | TokenUsageUpdatedEvent
  | FlowRunAttachedEvent
  | FlowGateVerdictEvent
  | PolicyHooksAttachedEvent
  | PolicyStopVerdictEvent
  | PlatformMutationEvent
  | WorkflowStateChangedEvent
  | PlanUpdatedEvent
  | ExtensionEvent
  | ChildWorkUpdatedEvent
  | ConversationForkedEvent
  | ModelReroutedEvent
  | EngineMcpStatusEvent;

/** Built-in adapter writers must classify failures; legacy stored readers remain compatible. */
export type ProviderRuntimeErrorEvent = RuntimeErrorEvent & ProviderFailure;

/** A session-source fragment whose emitter supplies the common envelope. */
export type ProviderRuntimeErrorBody = Omit<
  ProviderRuntimeErrorEvent,
  'eventId' | 'provider' | 'threadId' | 'createdAt'
>;

export type ProviderRuntimeEvent =
  | Exclude<
      CanonicalRuntimeEvent,
      RuntimeErrorEvent | ContentHostImagesEvent | ToolCompletedEvent
    >
  | Omit<ToolCompletedEvent, 'stationDelivery'>
  | ProviderRuntimeErrorEvent;
