import type { PullRequestLinkIdentity } from './conversation-pull-request-links.js';
import type { DevicePairingOwnerChoice } from './environment-security.js';
import type {
  AllowedApprovalDecision,
  InputRequestUrl,
  InputRequestUrlBody,
} from './input-request.js';
import type { NotificationAction } from './notification.js';
import type { RequestAnswerability } from './orchestration.js';
import type {
  ProviderFailureCode,
  SessionFailureClassification,
} from './provider-failure.js';
import type { RequestOpenedEvent } from './runtime-events.js';
import { automationNeedsPerson, type SchedulerJob } from './scheduler.js';
import type { TaskStatus } from './task-graph.js';

/** The exact canonical open event behind one actionable approval/permission. */
export interface AttentionRequestReference {
  threadId: string;
  requestId: string;
  requestEventId: string;
}

/** Maximum attention snooze duration: 30 days. Longer requests are refused. */
export const ATTENTION_SNOOZE_MAX_MS = 30 * 24 * 60 * 60 * 1_000;

/** Only authored validation reasons may cross the HTTP boundary. */
export class AttentionSnoozeUntilError extends Error {
  constructor(
    readonly publicMessage:
      | 'until must be a valid ISO timestamp with a timezone'
      | 'until must be in the future'
      | 'until must be at most 30 days in the future',
  ) {
    super(publicMessage);
  }
}

/** Parse an ISO timestamp with a timezone; refuse invalid or out-of-range dates. */
export function parseAttentionSnoozeUntil(value: unknown, now: number): string {
  const match =
    typeof value === 'string'
      ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-](\d{2}):(\d{2}))$/.exec(
          value,
        )
      : null;
  const until = typeof value === 'string' ? Date.parse(value) : NaN;
  if (
    !match ||
    !Number.isFinite(until) ||
    Number(match[2]) < 1 ||
    Number(match[2]) > 12 ||
    Number(match[3]) < 1 ||
    Number(match[3]) >
      new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate() ||
    Number(match[4]) > 23 ||
    Number(match[5]) > 59 ||
    Number(match[6]) > 59 ||
    (match[8] !== undefined && (Number(match[8]) > 23 || Number(match[9]) > 59))
  ) {
    throw new AttentionSnoozeUntilError(
      'until must be a valid ISO timestamp with a timezone',
    );
  }
  if (!Number.isFinite(now) || until <= now) {
    throw new AttentionSnoozeUntilError('until must be in the future');
  }
  if (until > now + ATTENTION_SNOOZE_MAX_MS) {
    throw new AttentionSnoozeUntilError(
      'until must be at most 30 days in the future',
    );
  }
  return new Date(until).toISOString();
}

export const ATTENTION_REQUEST_MAX_BYTES = 65_536;
export const ATTENTION_REQUEST_ID_MAX_CHARS = 1_024;
export const ATTENTION_DECISION_BODY_MAX_CHARS = 1_600;

export type AttentionRequestInspection =
  | {
      state: 'open';
      reference: AttentionRequestReference;
      requestType: 'approval' | 'permission';
      provider: string;
      title: string;
      guardianReason?: string;
      body?: string;
      /** The tool the request gates, as one bounded display line. */
      toolName?: string;
      /**
       * One bounded, redacted line naming which command or file the call
       * touches (`toolRequestPreview`); an aid to recognising the call, not
       * a full disclosure of it.
       */
      preview?: string;
      /** Complete, safely displayable command or tool arguments for inline approval. */
      decisionBody?: string;
      openedAt: string;
      answerability: RequestAnswerability;
      canRespond: boolean;
      requiresAnswers?: boolean;
      /** Identifies the full request binding required for an allow. */
      approvalContentDigest?: string;
      approvalOnceUnavailable?: true;
      allowedDecisions?: AllowedApprovalDecision[];
    }
  | {
      state: 'changed' | 'resolved' | 'unavailable';
      reference: AttentionRequestReference;
      message: string;
    };

export interface AttentionItemBase {
  id: string;
  /**
   * Present on each Needs-you request with a known instance. Absent on update
   * kinds and older Stations. Immutable for one request opening.
   */
  requestInstanceId?: string;
  title: string;
  body?: string;
  createdAt: string;
  updatedAt: string;
  sessionId?: string;
  /**
   * The conversation `sessionId` runs in, only when its id is a different one.
   * One conversation can have run in several Sessions, and it is one chat.
   */
  conversationId?: string;
  /**
   * Set when the user dismisses this current attention fact without deleting
   * any underlying activity. Presence means the user acknowledged THIS EXACT
   * `updatedAt` version, via
   * `AttentionProjectionService.acknowledge` (`conversation-acknowledgements.json`
   * store pattern, keyed by this item's own `id`). An acked item is dropped
   * from `AttentionProjection.pendingCount` but never removed from `items` —
   * acknowledgement is history, not deletion. A later re-derivation of the
   * same id with a NEWER `updatedAt` (a fresh failure) naturally reads as
   * unacknowledged again, because the stored version no longer matches.
   */
  acknowledgedAt?: string;
  /**
   * Active, user-scoped snooze of this `updatedAt` version. The item remains
   * in `items` but is excluded from pending counts. Omitted once now >= until
   * or a newer source version appears, so fresh failures resurface immediately.
   * Snoozing never resolves the source or acknowledges the item.
   */
  snoozedUntil?: string;
  /**
   * `false`: the reader sees what stands open and can do nothing about it, so
   * it waits for somebody else. The Station decides it for each reader. Absent
   * when they can, or when the Station is older and doesn't say.
   */
  viewerCanAct?: false;
  /**
   * The agent asks a question that is answered with a form, however the
   * request arrived. `title` is then the question itself.
   */
  asksQuestion?: true;
  /**
   * The name of the engine the person connected, where the chat's provider
   * alone says nothing (`acp`).
   */
  engineName?: string;
  /**
   * It failed before this Station counted failures under "Needs you". It
   * stays listed, apart, and is in no count.
   */
  earlier?: true;
  /**
   * The same on every entry of the chats one restart cut off, which a list
   * shows as one row. Each of them still counts. Only to compare, never to
   * show; absent when it stands alone.
   */
  restart?: string;
  /**
   * #2064 (D4): the project this item belongs to, when the projection could
   * derive one from the item's own source — a session's `projectSlug`, a
   * gate's run binding, a proposed change's `projectId`, a review session's
   * `projectSlug`. It is the ONLY input to the per-project counts
   * (`attentionProjectCounts`), so the sidebar's "1 needs you" and the
   * footer bell's total are two readings of one array rather than two
   * numbers that happen to agree.
   *
   * ABSENT means the projection could not derive a project, not that the
   * item is global: an `approval` notification created through the generic
   * `/notifications` API carries no project metadata at all, and a
   * project-less session has no project to name. Such an item counts toward
   * the bell and toward no project row. Nothing may fill this in on the
   * client — a consumer-side guess about which project an item belongs to is
   * exactly the label-nothing-derives shape this field exists to avoid.
   */
  projectSlug?: string;
}

/**
 * A `request.opened` event's `requestType` (station#1185) — the real signal
 * behind a `needs_input`/`review_pending` lifecycle flag, distinguishing "a
 * tool call is waiting" (`approval`/`permission`) from "the agent asked a
 * question" (`input`/`confirmation`). Re-exported here rather than
 * redeclared so the two vocabularies can never drift.
 */
export type AttentionRequestType = RequestOpenedEvent['requestType'];

/**
 * Unlike every other attention kind, an `approval` item is projected from a
 * plain `Notification` (see `AttentionProjectionService.projectApproval`),
 * which can be created through the generic `/notifications` API without any
 * session metadata attached. When the metadata does not resolve to a real
 * session/deep-link target, `openHref` is omitted rather than falling back
 * to a dead link — the UI renders no "Open session" action in that case.
 */
export interface ApprovalAttentionItem extends AttentionItemBase {
  kind: 'approval';
  guardianReason?: string;
  requestReference?: AttentionRequestReference;
  source: { notificationId: string; notificationSource: string };
  actions: NotificationAction[];
  allowedDecisions?: AllowedApprovalDecision[];
  openHref?: string;
}

/**
 * `title`/`body` are projected from the thread's open `request.opened`
 * event when one is resolvable (station#1185) — `title` names the requestType
 * plus the request's own ask, `body` carries its description and a bounded,
 * secret-safe summary of the request's payload (never raw tool args).
 * `requestType` is OPTIONAL and omitted when a session has no resolvable open
 * request: a
 * session that is genuinely `needs_input`/`review_pending` with no
 * resolvable open request still gets an item (never regresses to nothing),
 * but with a truthful, minimal title/body that does not imply request
 * detail it doesn't have.
 *
 * station#3227 B1: this kind is the WAITING-ON-YOU kind, not a 1:1 echo of
 * `lifecycleState: 'needs_input'` — a `blocked` session projects it too
 * (title "Session blocked", body from the recorded `blockedReason` when the
 * session has no resolvable open request). The client fold
 * (`sessionAttentionDisposition`, `session-attention.ts`) files both states
 * under the same Needs-attention adjudication; a parallel session-blocked
 * kind would re-split what that shared fold deliberately joins, and the
 * existing `gate-blocked` kind is a Flow-gate verdict with a run/gate
 * source shape a session-level block does not have.
 */
export interface NeedsInputAttentionItem
  extends AttentionItemBase,
    AttentionSessionEnvironment {
  kind: 'needs_input';
  /** Exact input question; never an approval/permission decision. */
  inputReference?: AttentionRequestReference;
  source: { threadId: string };
  openHref: string;
  requestType?: AttentionRequestType;
  /**
   * The turn was cut off and nobody is asking anything. It leaves when the
   * person continues or writes in the conversation, or marks it done. Opening
   * the conversation is not enough.
   */
  interrupted?: { conversationId: string };
}

/**
 * Where the task behind a session-derived waiting item runs, when that is a
 * PAIRED Station rather than this one. Read off the session's own
 * `OrchestrationDelegationContext` (`environmentKind`/`environmentName`), the
 * same record the Activity detail decides "peer" from, so the inbox and the
 * detail cannot disagree.
 *
 * A peer item's `source.threadId` names this Station's compact lifecycle
 * record of the task, not a session that can take input: a local reply or a
 * chat opened against it reaches nothing. A consumer that sees
 * `environmentKind: 'peer'` must not offer a local reply; the item's
 * `openHref` then lands on the Activity detail, which says where the task is
 * answered.
 *
 * ABSENT means this Station runs the task — or the server predates the
 * field. Such a server still refuses a local turn on a peer record ("Peer
 * delegation Activity records are read-only."), so a reply sent through an
 * older server fails visibly rather than reaching another session.
 */
export interface AttentionSessionEnvironment {
  environmentKind?: 'peer';
  /** The paired Station's saved Environment name, when the record carries one. */
  environmentName?: string;
  /**
   * The open request the paired Station last reported for this task
   * (`OrchestrationDelegationContext.peerPendingRequest`). It names the
   * request ON THE PAIRED STATION: a consumer answers it only through
   * `POST /api/orchestration/delegations/:taskId/respond` with
   * `environmentId`, never through the local request inspection route or a
   * local `respondToRequest`. Absent when the paired Station reported no open
   * request, or this Station has not observed one (an older record, or a
   * status read that has not run yet).
   */
  peerRequestReference?: AttentionPeerRequestReference;
  /**
   * Whether the caller this read answers passes the two gates this Station
   * applies before that respond route's handler: the HTTP boundary
   * (credential and pairing scope for that path) and the station-control
   * dispatch scope with `approve`. The handler can still refuse (an inbound
   * delegation peer, hosted mode, an environment it cannot resolve or that
   * is not the task's recorded host), and so can the paired Station. Absent
   * means not evaluated, and fails closed.
   */
  viewerCanRespond?: boolean;
}

/** See `AttentionSessionEnvironment.peerRequestReference`. */
export interface AttentionPeerRequestReference {
  /** Immutable identity assigned by the observing Station for this opening. */
  instanceId?: string;
  environmentId: string;
  taskId: string;
  requestId: string;
  requestType?: AttentionRequestType;
  /**
   * `delegatedInputAnswers`: the paired Station's Session and event id for
   * the request, so an answer to an `input` request can be bound to it
   * (`expectedInputRequest` on the delegated `continue`). Absent when the
   * paired Station did not report them; no bound answer is then possible.
   */
  threadId?: string;
  requestEventId?: string;
  /**
   * The paired Station's own check of this Station's credential on the
   * route that answers the request. `false` means it would refuse; absent
   * means it did not say (an older Station).
   */
  callerCanRespond?: boolean;
  approvalOnceUnavailable?: true;
  allowedDecisions?: AllowedApprovalDecision[];
}

/** See `NeedsInputAttentionItem` — same request-evidence projection, review_pending kind. */
export interface ReviewPendingAttentionItem
  extends AttentionItemBase,
    AttentionSessionEnvironment {
  kind: 'review_pending';
  requestReference?: AttentionRequestReference;
  source: { threadId: string };
  openHref: string;
  requestType?: AttentionRequestType;
}

/**
 * Common source for every Flow-gate-derived item: the run, the gate, and the
 * project workspace the run lives in (the flow-console deep link needs all
 * three), and the session the run is bound to.
 */
export interface GateAttentionSource {
  /** Absent for a run found by its Project: no chat has to stand behind it. */
  threadId?: string;
  runId: string;
  gateId: string;
  projectSlug: string;
}

/**
 * A gate asked for rework at an earlier step (`@kontourai/flow`'s
 * `routeBackDecision` returned `status: 'route-back'`, including the
 * recovery-step-escalation case). Copy uses verdict vocabulary — "route
 * back" — never "approval": a gate evaluates evidence, it does not allow an
 * action (docs/glossary.md, Evidence, reviews and gates).
 */
export interface GateRouteBackAttentionItem extends AttentionItemBase {
  kind: 'gate-route-back';
  source: GateAttentionSource;
  openHref: string;
  routeBackTo?: string;
  attempt?: number;
  maxAttempts?: number;
}

/**
 * A gate is blocking the run (`status: 'block'`) with retry budget still
 * available — a routine in-progress block, not yet a pending human decision.
 */
export interface GateBlockedAttentionItem extends AttentionItemBase {
  kind: 'gate-blocked';
  source: GateAttentionSource;
  openHref: string;
}

/**
 * A gate's retry budget is exhausted (`status: 'block'` with
 * `limit_exceeded`, `on_exceeded: 'block'`) — a human exception decision is
 * genuinely pending. Distinct from `gate-blocked`: this is the point a
 * person, not another retry, has to move the run forward.
 */
export interface GateExceptionAttentionItem extends AttentionItemBase {
  kind: 'gate-exception';
  source: GateAttentionSource;
  openHref: string;
  limitExceeded: true;
  /** What the gate still asks for, in the Flow definition's own words. */
  missing?: { description?: string; more: number };
  /** `label` only when the definition names the step beyond its id. */
  step?: { id: string; label?: string };
  /** `title` and `subject` only when they say more than an id. */
  run?: { id: string; title?: string; subject?: string };
  /** When the last attempt failed. Absent when the run records no date. */
  stoppedAt?: string;
  /**
   * Whether this reader is a person whom the run's exception route admits. A
   * reader who may not accept is not sent the item. Absent means unknown:
   * offer no decision.
   */
  viewerCanAccept?: boolean;
}

/**
 * The session ended in `failed` — a runtime error, a crashed adapter, a
 * manual terminal transition. station#1548: this kind exists because
 * #1296's own test asserted, in a comment, that "the UI still shows
 * attention via `lifecycleState === 'failed'` itself", and **nothing
 * implemented it**. That unchecked premise is what made zeroing
 * `pendingReview` on a failed session read as safe, and the result was a
 * session that died mid-approval producing no attention item at all.
 *
 * It is projected from the lifecycle state alone, deliberately NOT from
 * `pendingReview`, so it stays true if the flag is ever zeroed upstream
 * again. A failed session that also carries an open request projects the
 * more specific `review_pending`/`needs_input` item instead — a concrete
 * request outranks the coarser lifecycle state, as everywhere else in this
 * projection.
 *
 * `body` carries the session's `blockedReason` (the last `runtime.error`
 * message) when one is recorded, and is simply absent otherwise rather than
 * implying a cause that was never captured.
 *
 * station#3203: `title` is the SESSION's own name, not a second copy of the
 * kind. It used to be the literal string `'Session failed'`, which the UI
 * already renders as the row's eyebrow via `attentionKindLabel`, so a failed
 * session announced itself with the same three words twice and three failures
 * from three different sessions were byte-identical rows. It is now the
 * session's `displayTitle`, falling back to `UNTITLED_CHAT_TITLE` — never a
 * thread id (station#3139).
 */
export interface SessionFailedAttentionItem
  extends AttentionItemBase,
    Pick<AttentionSessionEnvironment, 'environmentKind' | 'environmentName'> {
  kind: 'session-failed';
  source: { threadId: string };
  code?: ProviderFailureCode;
  turnId?: string;
  openHref: string;
  /**
   * station#3203 identity decoration, so three failed sessions are tellable
   * apart. Each field is present ONLY when the session summary recorded it;
   * absence is rendered as absence, never as a placeholder.
   *
   * `engine` is the raw `ProviderSession.provider` id, deliberately NOT a
   * display label: `engineDisplayLabel` (engine-capability-matrix.ts)
   * owns that table for every other surface, and re-deriving it server-side
   * is exactly the drift #3139 was. The UI labels it; a provider this build
   * does not know renders as its own id, which is what that helper's `null`
   * branch already asks callers to do.
   */
  engine?: string;
  /** The engine's name, for one the person connected themselves. */
  engineName?: string;
  failureCode?: string;
  /** Delegation target, else the assigned agent slug — whichever the session recorded. */
  agent?: string;
  /**
   * The engine's own classification of the failure that ended the session,
   * from the same terminal `runtime.error` that supplied `body`. Absent when
   * the engine did not classify it (older records, plugin engines, exits);
   * `body` stays the readable fallback.
   */
  failure?: SessionFailureClassification;
  /**
   * Failed earlier Sessions of this item's conversation, folded into this
   * item rather than listed beside it. Absent (never 0) when there are none.
   */
  earlierFailureCount?: number;
  /** Readable failed threads whose stored turn notifications this row also represents. */
  earlierFailureThreadIds?: string[];
  /**
   * The engine refuses its sign-in, so no agent can work on it, and this
   * viewer runs the Station. The row stands for the engine, not for its chat.
   */
  signInNeeded?: true;
}

/**
 * A pending inbound device-pairing request (#765 D5) — another device asked
 * to pair with this Station and is waiting on an approve/deny decision, so it
 * belongs in the needs-attention bucket, not passive activity history.
 *
 * Projected straight from the pairing service's own pending-request list
 * (`DevicePairingService.listRequests`), never from the mirror notification:
 * the service is the source of truth for whether the request is still
 * decidable, so an approved/denied/expired request stops projecting on the
 * next read with no notification-poll lag.
 *
 * The item carries NO grant authority. Its Approve/Deny affordances call the
 * existing `/api/pairing/requests/:requestId/confirm` (POST) and
 * `/api/pairing/requests/:requestId` (DELETE) routes, where the HTTP
 * boundary's pairing-family authorization decides — operator credential,
 * an `access:approve`-promoted device, or the documented attested-local
 * floor for provably off-box requests (`DevicePairingService.confirmRequest`).
 */
export interface DevicePairingAttentionItem extends AttentionItemBase {
  /** Verified Tailscale login and choice for a caller allowed to review it. */
  requesterLogin?: string;
  deviceOwner?: DevicePairingOwnerChoice;
  /** As on the pairing request: its own device would act as the owner. */
  ownDeviceActsAsOwner?: true;
  ownerHostLogin?: true;
  kind: 'device-pairing';
  source: {
    /** The pairing request the approve/deny routes act on. */
    requestId: string;
    /**
     * The mirror `device-pairing` notification, when one is currently
     * active — lets inbox surfaces suppress the duplicate activity row
     * while this item is pending (same dedupe `approval` items get).
     */
    notificationId?: string;
  };
  /** The requesting device's display name, as recorded on the request. */
  deviceName: string;
  /**
   * The space-delimited scope the device asked for (or its offer carried),
   * so the approval surface can list it and let the approver untick any
   * before approving. Optional because an older Station does not send it.
   * Sent only to a viewer who can decide the request, and never for a
   * delegation: a client that has this field offers the approver choices to
   * untick, and the approve route refuses a scope override for a delegation,
   * so a client built before {@link delegationScope} would offer an edit that
   * can only fail.
   */
  requestedScope?: string;
  /**
   * With {@link requestedScope}: what Approve grants while the approver has
   * changed nothing. Optional because an older Station does not send it; a
   * client then leaves the elevated extras off itself.
   */
  unchosenScope?: string;
  /**
   * A delegation only: the scope Approve would grant, to be described and
   * never edited. It is a separate field from {@link requestedScope} because an
   * older client reads that one as a list the approver may trim. Sent only to a
   * viewer who can decide the request. Optional because an older Station does
   * not send it.
   */
  delegationScope?: string;
  /**
   * What the request is for: `delegation` is another Station's grant, which is
   * approved exactly as asked (no trimming) and never by a host-issued browser.
   * Optional because an older Station does not send it.
   */
  requestKind?: 'device' | 'delegation';
  /**
   * A delegation whose owner is looking, on a Station that takes a
   * `shareMachineLoad` choice with the approval. An older Station refuses
   * that field, so send it only when this is present.
   */
  offersLoadSharing?: true;
  /**
   * Whether THE CALLER OF THIS READ could approve THIS request, derived at the
   * HTTP seam with the approve route's own caller and kind rules (a delegation,
   * or access that includes running commands, is not every decider's to
   * approve). Optional because an older Station does not send it: read it as
   * `viewerCanDecide` then.
   */
  viewerCanApprove?: boolean;
  /** Where the viewer can enter the number, exposed only when they can approve. */
  numberEntry?: 'here' | 'passkey-page';
  /** The same for Deny, with the deny route's own caller and kind rules. */
  viewerCanDeny?: boolean;
  /** Review must continue in pairing management when account binding is required. */
  requiresAccountBinding?: true;
  /**
   * Whether THE CALLER OF THIS READ could actually act on those approve/deny
   * routes — derived per response at the HTTP seam from the same two gates
   * the middleware applies to the request, in the same order: the pairing
   * family's authority boundary (`EnvironmentSecurityService.
   * credentialMayDecidePairingRequests`: operator credential or an
   * `access:approve`-promoted device) and then the scope table's tier for
   * the approval leaves (`requiredPairingScope`). The attested internal
   * principal bypasses both gates and is therefore also `true`.
   *
   * This field exists because the affordance and the authority live in
   * different tiers: a paired browser session can READ this item
   * (`orchestration:read`) while `access:approve` is operator-promotion-only
   * (in no preset, never in the default grant), so without a derivation the
   * UI renders Approve/Deny buttons that can only ever answer
   * `authentication_required` (#765 D5 live verification). `false` means the
   * surface must render the remedy — approve from a trusted Station session —
   * instead of dead buttons. Consumers that construct items outside the HTTP
   * seam must fail closed (`false`): no caller identity, no claim.
   */
  viewerCanDecide: boolean;
  openHref: string;
}

/**
 * An Agent the person authored on Station's own engine cannot run at all — the
 * managed engine resolves no model connection (#1536 D8). The optional
 * built-in Station Agent never projects this item (#4388): without a provider
 * it is informational on the Agents page and in the picker, not attention.
 *
 * Notifications said "All caught up · Nothing needs you right now" on a fresh
 * home whose New Chat picker, one surface away, marked the Station row
 * "Needs: No enabled LLM provider connection is configured." Both were reading
 * real state; only one of them was reading THIS state, because nothing
 * projected it. `body` is that same sentence, from the same derivation
 * (`resolveManagedAvailabilityReason`) the picker's row renders — never a
 * second wording of the same requirement.
 *
 * It is a live PRECONDITION rather than an event: it stops projecting the
 * moment a connection resolves, so `createdAt`/`updatedAt` are the time the
 * projection observed it, and the surfaces do not offer to dismiss it —
 * acknowledging the only row that says why chat cannot start would leave the
 * inbox claiming nothing needs you while the same thing still does.
 */
export interface SetupIncompleteAttentionItem extends AttentionItemBase {
  kind: 'setup-incomplete';
  source: {
    /** What is missing. One member today; a discriminator, not a label. */
    requirement: 'model-connection';
    /** The Agent the requirement was evaluated for. */
    agentSlug: string;
  };
  openHref: string;
}

/**
 * #2064 (D4): an AI-proposed change is pending a human approve/reject
 * decision. It was reachable only from the global `/review-queue` page, which
 * neither the bell badge nor any project row could see; "what needs me" had
 * two disjoint answers.
 *
 * Projected from `ProposedChangeService.list({ status: ['pending'] })`, the
 * same read `/review-queue` performs, so a decision made anywhere stops
 * projecting on the very next read. The item carries NO decision authority:
 * its Approve/Reject affordances call the existing
 * `POST /api/proposed-changes/:id/approve|reject` routes — the same two the
 * Review page calls — and the change service's own transition rules decide.
 *
 * `path`, `contentKind` and `sourceRuntime` are the change's own recorded
 * fields, carried so a row can say WHICH file and WHERE it came from rather
 * than three identical "Change pending" lines.
 */
export interface ProposedChangeAttentionItem extends AttentionItemBase {
  kind: 'proposed-change';
  source: { proposedChangeId: string; projectSlug: string };
  /** The change's own `path`; the row's headline. */
  path: string;
  /** The change's recorded `contentKind` and `sourceRuntime`. */
  contentKind: string;
  sourceRuntime: string;
  openHref: string;
}

/**
 * #2064 (D4): a paused Survey/Flow gate review session with unresolved items
 * — a human has to read and decide before the run continues.
 *
 * Projected from the SAME `SurveyFlowReviewService` aggregate the Review page
 * reads, and ONLY when `summary.unresolved > 0`: a review session whose items
 * are all resolved is finished work, not an ask. That threshold is the whole
 * derivation — nothing in the store marks a session "needs attention", and a
 * stored flag would be a label the count could contradict.
 *
 * There is no decide-here affordance, deliberately. The Review page makes no
 * mutation for these sessions either (`ReviewQueueView` renders the session
 * and nothing more); the continuation endpoint
 * (`POST /api/projects/:slug/flow/runs/:runId/reviews/continue`) is driven
 * from the review workbench, not from an inbox row. The item's action is to
 * open the exact review.
 *
 * It is projected when `pendingDecisions > 0` — see that field for why the
 * obvious-looking `summary.unresolved` is the wrong number.
 */
export interface GateReviewAttentionItem extends AttentionItemBase {
  kind: 'gate-review';
  source: {
    /** The exact review session the open action deep-links to. */
    reviewSessionRef: string;
    projectSlug: string;
    workflowSubjectRef: string;
  };
  /**
   * Review items with no recorded decision — the number keeping
   * `continuePausedGate` from running, derived by the continuation's own
   * `deriveServerReviewSessionApplyResult` (see
   * `SurveyFlowReviewQueueItem.pendingDecisions`).
   *
   * Deliberately not named or sourced from Survey's `summary.unresolved`
   * (#2064 review MED-2): that field buckets an undecided `escalated` item
   * under `escalated`, so a gate whose remaining items were all escalated
   * blocked its run while reporting `unresolved: 0` and projecting no item at
   * all.
   */
  pendingDecisions: number;
  openHref: string;
}

/**
 * #2323 S5: an agent asked a person to install, update or remove a plugin.
 * Station's agent tools cannot perform those changes (the routes refuse
 * their caller class), so this row is where the ask lands.
 *
 * Projected from the open records of the plugin lifecycle proposal store, so
 * completing the change through Plugins, or dismissing the proposal, stops
 * it projecting on the next read. The item carries NO decision authority:
 * `openHref` opens Plugins with the ordinary preview → consent → install
 * flow (or the ordinary update / remove confirmation), and the person's
 * answer there is the decision.
 */
export interface PluginLifecycleProposalAttentionItem
  extends AttentionItemBase {
  kind: 'plugin-lifecycle-proposal';
  source: { proposalId: string };
  proposalKind: 'install' | 'update' | 'remove';
  /** Install: the proposed source. Update/remove: absent. */
  pluginSource?: string;
  /** Update/remove: the installed plugin's name. Install: absent. */
  pluginName?: string;
  /**
   * The agent's rationale, verbatim. Carried separately from `body` so no
   * surface renders it as Station's own sentence: the row quotes and
   * attributes it (#2323 S5 review L1).
   */
  rationale: string;
  /**
   * The proposal's recorded author: `principal` is server-derived; the agent
   * and conversation are the tool call's report (display provenance only).
   */
  author: {
    principal: 'agent' | 'person';
    agentSlug?: string;
    conversationId?: string;
    /** Whether the agent/conversation were runtime-verified or self-reported. */
    reportedBy?: 'runtime' | 'caller';
  };
  openHref: string;
}

/**
 * Pull request agent feedback stopped reaching a chat's agent and needs a
 * person: it paused (rounds on one head, messages in a day, or the same
 * checks failing on several pushes), or the chat's agent stopped with
 * feedback still waiting (`docs/decisions/pull-request-agent-feedback.md`).
 *
 * Projected from the feedback store on every read, only for a Session the
 * reader may read. Send again, turning feedback off, or a new head with
 * different feedback resolves the source; acknowledging it only sets it
 * aside until it pauses again (`updatedAt` is when this pause began, or when
 * the oldest waiting feedback was recorded).
 */
export interface PullRequestFeedbackAttentionItem extends AttentionItemBase {
  kind: 'pull-request-feedback';
  source: {
    /** The chat that owns the pull request's feedback. */
    conversationId: string;
    identity: PullRequestLinkIdentity;
    /** The push notification for this pause, while it is active. */
    notificationId?: string;
  };
  /** `fix-budget` (#5066): a watching Task's pull request used every fix attempt. */
  reason: 'round-limit' | 'repeated-failure' | 'fix-budget' | 'agent-stopped';
  /** round-limit: rounds on one head, or messages in 24 hours. */
  cap?: 'head' | 'day';
  headSha?: string;
  /** The failing check names it paused on, when checks were failing. */
  failing?: string[];
  /** agent-stopped: how many items of feedback are waiting. */
  waiting?: number;
  pullRequestUrl?: string;
  openHref: string;
  /**
   * Whether the reader could send again or turn feedback off: a person with
   * write access to the owning chat, derived per response at the HTTP seam
   * from the feedback routes' own writer rule. `false` means the surface
   * shows the remedy instead of the buttons.
   */
  viewerMayChange: boolean;
}

/**
 * Automations that are on but won't run, because somebody other than the
 * Station's owner set them up (`SchedulerJob.wontRun`). One entry for all of
 * them, and only for the owner, who alone can take them over. It goes once each
 * is taken over, paused or deleted.
 */
export interface AutomationsHeldAttentionItem extends AttentionItemBase {
  kind: 'automations-held';
  source: { jobIds: string[] };
  openHref: string;
}

/**
 * A Tailscale login that something on this Station came under, and that nobody
 * has answered for: "Is <login> you?" One entry per login, only for the owner.
 * The answer covers its devices, chats, automations and access tokens.
 */
export interface LoginOwnerAttentionItem extends AttentionItemBase {
  kind: 'login-owner';
  source: { login: string; ownLogin?: true };
  openHref: string;
}

/**
 * A device connected with a code that waits for "This is my device"
 * (`ownerConfirmation`), so it can open none of the owner's Projects or chats.
 * One under a Tailscale sign-in is answered with that sign-in instead. One
 * entry per device, and only for a viewer the Devices page lets answer
 * (`viewerCanAnswerOwner`): nobody else learns its name from here. Answered
 * with the same buttons, second question and route as on that page; it goes
 * with the answer.
 */
export interface DeviceOwnerAttentionItem extends AttentionItemBase {
  kind: 'device-owner';
  source: {
    deviceId: string;
    deviceName: string;
    /** When it was added, as Devices with access says it. */
    addedAt: number;
    /** Who approved it: "the Station owner", or a device's name. */
    approvedBy?: string;
    /** It was last used over Tailscale, though no sign-in is on record. */
    lastUsedOverTailscale?: true;
    /** What it was given: what it may do once it is the owner's. */
    scope: string;
  };
  openHref: string;
}

/**
 * Access tokens that stopped working until the owner confirms them
 * (`tokenWaitsForOwner`). One entry for all of them, and only for the owner. It
 * goes once each is kept or revoked.
 */
/** One waiting access token, as the owner is asked to keep it. */
export interface WaitingTokenToKeep {
  id: string;
  name: string;
  /** Whose it is: who anything that holds it acts as. */
  ownerPrincipalId: string;
  /** What it was made with, and may do again once kept. */
  scope: string;
  /** The device that made it, while Station still knows its name. */
  madeBy?: string;
  createdAt: number;
  /** `null`: never used. */
  lastUsedAt: number | null;
  /** `null`: never expires. */
  expiresAt: number | null;
}

export interface AccessTokensWaitingAttentionItem extends AttentionItemBase {
  kind: 'access-tokens-waiting';
  /** Full names in source.tokenIds order. Older Stations put names in the body. */
  tokenNames?: string[];
  /**
   * The first of them, for a viewer Station takes "Keep" from (the Station
   * app's own access, or the operator credential): asked one at a time, with
   * what it is. Absent: the entry names where they can be kept.
   */
  nextToKeep?: WaitingTokenToKeep;
  source: { tokenIds: string[] };
  openHref: string;
}

/**
 * An automation whose runs stop at a tool nobody is there to allow, so each
 * next one will too until its owner decides. Projected from the automation
 * itself (`SchedulerJob.stoppedAtTool`), only for a reader who may open it:
 * moving, changing or pausing it, or a run that worked, resolves it.
 */
export interface AutomationStoppedAttentionItem extends AttentionItemBase {
  kind: 'automation-stopped';
  source: { jobName: string; jobId?: string };
  openHref: string;
}

/** What the Station keeps a Task's personal state under, beside the chats'. */
export const taskWorkKey = (taskId: string) => `task:${taskId}`;

export interface ToolRequestAttentionItem extends AttentionItemBase {
  kind: 'tool-request';
  source: { requestId: string };
  openHref: string;
}

/**
 * A follow-up somebody planned, and its time has come. It leaves when it is
 * marked done or moved to a later date, not when it is opened: a reminder that
 * goes after one look is soon forgotten.
 */
export interface FollowUpDueAttentionItem extends AttentionItemBase {
  kind: 'follow-up-due';
  source: { followUpId: string };
  due: string;
  /** Free text: who said they would do it. */
  owner?: string;
  openHref: string;
}

/**
 * A question an agent left open on a Task, sent only to a person who may
 * answer it. Read from the Task's memory on every read, so answering or
 * retiring it anywhere takes it away. The id names one asking: a question
 * asked again is a new item, which an earlier snooze doesn't hide.
 */
export interface TaskQuestionAttentionItem extends AttentionItemBase {
  kind: 'task-question';
  source: { taskId: string; key: string; version: number };
  openHref: string;
}

/** The notice a Station lists for as long as its scheduler stands still. */
export const AUTOMATIONS_NOT_RUNNING = 'automations-not-running';

/**
 * Something that needs the person, of a kind without a form of its own here:
 * what it says, and where it leads if it says so (`readAttentionItem`).
 */
export interface NoticeAttentionItem extends AttentionItemBase {
  kind: 'notice';
  /** The kind the Station gave it. */
  source: { kind: string };
  openHref?: string;
}

/**
 * Messages the reader wrote in one chat that did not get to its agent. One
 * entry for the chat, however many there are, for their writer only and
 * without their text. It is there until each was sent again, edited or
 * removed; a message Station still sends by itself is not in it.
 *
 * `updatedAt` is when Station gave up the newest one, so a message that fails
 * later ends an earlier snooze and nothing else does. `sessionId` and
 * `conversationId` are always present.
 */
export interface MessageDeliveryAttentionItem extends AttentionItemBase {
  kind: 'message-delivery';
  sessionId: string;
  conversationId: string;
  /** All messages this entry stands for. */
  count: number;
  /**
   * How many of them were not sent. A second count can join it here for
   * messages Station cannot tell about, so read `count` for the total.
   */
  notSent: number;
  /** `clientTurnIds`: the keys the reader's devices sent the messages with. */
  source: { threadId: string; clientTurnIds: string[] };
  openHref: string;
}

export type AttentionItem =
  | NoticeAttentionItem
  | MessageDeliveryAttentionItem
  | TaskQuestionAttentionItem
  | FollowUpDueAttentionItem
  | DeviceOwnerAttentionItem
  | ToolRequestAttentionItem
  | AutomationStoppedAttentionItem
  | ApprovalAttentionItem
  | PluginLifecycleProposalAttentionItem
  | SetupIncompleteAttentionItem
  | NeedsInputAttentionItem
  | ReviewPendingAttentionItem
  | SessionFailedAttentionItem
  | GateRouteBackAttentionItem
  | GateBlockedAttentionItem
  | GateExceptionAttentionItem
  | ProposedChangeAttentionItem
  | GateReviewAttentionItem
  | DevicePairingAttentionItem
  | AutomationsHeldAttentionItem
  | AccessTokensWaitingAttentionItem
  | LoginOwnerAttentionItem
  | PullRequestFeedbackAttentionItem;

/**
 * Kinds that are STANDING notices rather than per-event facts (#1536 D8; delta
 * review DM3 moved this here from the server projection).
 *
 * A standing notice is continuously true until a configuration changes and has
 * no event of its own. Two consequences follow from that one property, on two
 * sides of the wire, and declaring it in the contract is what keeps them from
 * drifting:
 *
 *  - it sorts BELOW live per-event attention, because its observation time says
 *    only when the projection last looked. Ordering it by recency put "Station
 *    cannot run yet" above every live approval on every read — an artefact of
 *    the timestamp, not a priority anyone chose.
 *  - it cannot be acknowledged, because it is still true after the dismissal.
 *    The server refuses the acknowledgement and the surfaces offer no dismiss;
 *    without the refusal, "Dismiss all" acked it and the row only came back
 *    because the next read moved its `updatedAt`.
 */
export const STANDING_ATTENTION_KINDS: ReadonlySet<AttentionItem['kind']> =
  new Set<AttentionItem['kind']>(['setup-incomplete']);

/** See {@link STANDING_ATTENTION_KINDS}. */
export function isStandingAttentionKind(kind: AttentionItem['kind']): boolean {
  return STANDING_ATTENTION_KINDS.has(kind);
}

/**
 * Kinds whose RESOLUTION IS THE DECISION (#2064 product decision (a)), so
 * acknowledgement would be a lie rather than a dismissal.
 *
 * A standing notice (above) cannot be acknowledged because it stays true. These
 * are the opposite case and reach the same refusal from the other side: a
 * pending proposed change and a paused gate review each have exactly one way to
 * stop being true — someone decides. Acking one would drop a live, blocking ask
 * out of the bell and out of its project's count while the change stayed
 * undecided and the run stayed paused, and nothing would ever bring it back,
 * because the item is re-derived with the same `updatedAt` on every read.
 *
 * It is a DERIVATION of the kind, not a stored flag: the server's refusal, the
 * per-row dismiss affordance and "Dismiss all" all read this one declaration,
 * exactly as they read `STANDING_ATTENTION_KINDS`.
 *
 * Kinds NOT listed stay acknowledgeable as before — `needs_input`,
 * `review_pending`, `gate-exception` and `device-pairing` are asks a user can
 * legitimately set aside, and `session-failed` is the kind acknowledgement was
 * built for.
 */
export const DECISION_RESOLVED_ATTENTION_KINDS: ReadonlySet<
  AttentionItem['kind']
> = new Set<AttentionItem['kind']>([
  'proposed-change',
  'gate-review',
  // #2323 S5: resolved by completing the change or dismissing the proposal.
  'plugin-lifecycle-proposal',
  'tool-request',
  // Resolved by taking each over, pausing or deleting it.
  'automations-held',
  // Resolved by the owner's answer.
  'login-owner',
  'device-owner',
  // Resolved at the automation: moved, changed or paused.
  'automation-stopped',
  // Resolved by its answer.
  'task-question',
  'follow-up-due',
  'notice',
  // Resolved by sending, editing or removing the message.
  'message-delivery',
]);

/**
 * Whether this item can be acknowledged away — the ONE predicate the server's
 * refusal and both client dismiss affordances read. Two disjoint reasons an
 * item cannot be: it is still true afterwards ({@link STANDING_ATTENTION_KINDS}),
 * or a decision is the only thing that resolves it
 * ({@link DECISION_RESOLVED_ATTENTION_KINDS}).
 */
export function isAcknowledgeableAttentionKind(
  kind: AttentionItem['kind'],
): boolean {
  return (
    !isStandingAttentionKind(kind) &&
    !DECISION_RESOLVED_ATTENTION_KINDS.has(kind)
  );
}

/**
 * A source this read could not fully cover (#2064 review (c)).
 *
 * The gate-review aggregate degrades per project: a workspace Station cannot
 * read contributes zero items. Without this, that project's paused reviews
 * read as "nothing needs you" — absence-as-success on the one surface whose
 * job is saying what needs you. `projectSlug` is absent when the whole
 * aggregate failed and no project can be named.
 */
export interface AttentionSourceUnavailable {
  source: 'gate-reviews';
  projectSlug?: string;
  /** The source's own reported reason, never a rewording of it. */
  reason: string;
}

export interface AttentionProjection {
  items: AttentionItem[];
  pendingCount: number;
  /** Pending decisions for this viewer. Older Stations omit this field. */
  needsYouCount?: number;
  /** Pending decisions for this viewer by Project slug. Older Stations omit this field. */
  needsYouCountByProject?: Record<string, number>;
  /**
   * Automations that need this person (`automationNeedsPerson`), on top of
   * `needsYouCount`: they are listed from their own read, not as items.
   * Absent when none was read, or from an older Station.
   */
  automationsNeedingYou?: number;
  /**
   * Absent when the read covered every source, so a consumer cannot read an
   * empty array as "nothing was reported". See {@link AttentionSourceUnavailable}.
   */
  unavailableSources?: AttentionSourceUnavailable[];
}

/**
 * The ONE predicate that decides what "pending" means, in the contract so the
 * server's `pendingCount`, the client's narrowed recount
 * (`pendingAttentionItems`) and Needs you counts share the same pending rule.
 * Acknowledged and actively snoozed items remain in
 * `items`, out of every pending count (see {@link AttentionItemBase.acknowledgedAt}).
 */
type AttentionPendingFields = Pick<
  AttentionItem,
  'acknowledgedAt' | 'snoozedUntil'
>;

export function isPendingAttentionItem(item: AttentionPendingFields): boolean {
  return !item.acknowledgedAt && !item.snoozedUntil;
}

/** Kinds that ask a person for a decision or an answer. */
const ASKS_BY_KIND = {
  approval: true,
  'tool-request': true,
  'automation-stopped': true,
  needs_input: true,
  'device-pairing': true,
  'proposed-change': true,
  'plugin-lifecycle-proposal': true,
  'gate-review': true,
  'automations-held': true,
  'access-tokens-waiting': true,
  'login-owner': true,
  'device-owner': true,
  'gate-exception': true,
  'task-question': true,
  review_pending: true,
  'session-failed': false,
  'setup-incomplete': false,
  'gate-route-back': false,
  'gate-blocked': false,
  'pull-request-feedback': false,
  'message-delivery': false,
  'follow-up-due': false,
  notice: false,
} satisfies Record<AttentionItem['kind'], boolean>;

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';
const NO_TIME = new Date(0).toISOString();
const isTime = (value: unknown): value is string =>
  isText(value) && !Number.isNaN(Date.parse(value));

/**
 * An item as this build can show it. A Station may be newer than the app and
 * list a kind the app has no words for. That becomes a plain `notice`, which is
 * listed, counted and snoozed like the rest: an entry that needs the person
 * must never vanish, nor break the list for the others.
 */
export function readAttentionItem(item: AttentionItem): AttentionItem {
  if (Object.keys(ASKS_BY_KIND).includes(item.kind)) return item;
  // What such an item holds is only known once it is looked at.
  const raw: Partial<Record<keyof NoticeAttentionItem, unknown>> = item;
  const { title, body, createdAt, projectSlug, openHref } = raw;
  const { acknowledgedAt, snoozedUntil } = raw;
  const at = [raw.updatedAt, createdAt].find(isTime) ?? NO_TIME;
  return {
    id: item.id,
    kind: 'notice',
    title: isText(title) ? title : 'Something needs you',
    ...(isText(body) ? { body } : {}),
    createdAt: isTime(createdAt) ? createdAt : at,
    updatedAt: at,
    ...(isText(projectSlug) ? { projectSlug } : {}),
    ...(isText(acknowledgedAt) ? { acknowledgedAt } : {}),
    ...(isText(snoozedUntil) ? { snoozedUntil } : {}),
    source: { kind: String(raw.kind) },
    // Only a place inside the app, never an address from elsewhere.
    ...(isText(openHref) && /^\/(?![/\\])/.test(openHref) ? { openHref } : {}),
  };
}

/**
 * Whether the item is a request: something waits for this person's answer, so
 * it can't be marked done without one. Work that was cut off asks nothing.
 */
export function isAttentionRequest(
  item: AttentionPendingFields &
    Pick<AttentionItem, 'kind'> &
    Pick<NeedsInputAttentionItem, 'interrupted'>,
): boolean {
  return (
    ASKS_BY_KIND[item.kind] && !item.interrupted && isPendingAttentionItem(item)
  );
}

/**
 * THE rule behind every "Needs you" number: the Inbox heading, the bell, a
 * Project's badge and the app icon's. It counts requests and also what failed
 * or stopped, and a chat only once (`needsYouKey`).
 *
 * Something counts only for whoever can do what it asks for: answer, allow,
 * continue or repair it (`viewerCanAct`).
 *
 * An entry leaves once it is answered, opened, continued, marked done or
 * snoozed. Two kinds never count: a standing notice, which nobody can finish
 * from here, and a failure from before this Station counted them (`earlier`).
 */
export function isNeedsYouAttentionItem(
  item: AttentionPendingFields &
    Pick<AttentionItem, 'kind' | 'earlier' | 'viewerCanAct'>,
): boolean {
  return (
    isPendingAttentionItem(item) &&
    item.viewerCanAct !== false &&
    !item.earlier &&
    !isStandingAttentionKind(item.kind)
  );
}

/**
 * Whether a person may mark a pending item done without deciding anything:
 * something that failed, an update, or work that was cut off.
 */
export function canMarkAttentionItemDone(item: AttentionItem): boolean {
  return (
    isPendingAttentionItem(item) &&
    isAcknowledgeableAttentionKind(item.kind) &&
    !isAttentionRequest(item as Parameters<typeof isAttentionRequest>[0])
  );
}

/** An engine's sign-in names the chat it was found in, which asks nothing. */
export const isEngineRequest = (request: AttentionItem): boolean =>
  request.kind === 'session-failed' && request.signInNeeded === true;

/** An engine's sign-in belongs to the Station, not to one of its Projects. */
const needsYouInItsProject = (item: AttentionItem): boolean =>
  isNeedsYouAttentionItem(item) && !isEngineRequest(item);

/**
 * What an entry counts as, and what a list groups by, so that a number and the
 * rows under it agree: its chat, however many things are open in it, else the
 * entry itself (a device that wants to connect, an engine's sign-in). A
 * question left on a Task belongs with the Task's own chat.
 */
export function needsYouKey(item: AttentionItem): string {
  return requestChat(item) ?? item.id;
}

const countEntries = (items: readonly AttentionItem[]): number =>
  new Set(items.map(needsYouKey)).size;

/**
 * The automations that need the person and have no entry of their own. One
 * that stopped at a tool has: that entry says why and leads to the run. So do
 * those that won't run, all in one entry for the owner. An entry stands for its
 * automations while it is snoozed, too.
 */
export function automationsNeedingPerson<
  Job extends Parameters<typeof automationNeedsPerson>[0] &
    Pick<SchedulerJob, 'name' | 'wontRun'>,
>(jobs: readonly Job[], items: readonly AttentionItem[]): Job[] {
  const listed = new Set(
    items.flatMap((item) =>
      item.kind === 'automation-stopped' ? [item.source.jobName] : [],
    ),
  );
  const held = items.some(({ kind }) => kind === 'automations-held');
  return jobs.filter(
    (job) =>
      automationNeedsPerson(job) &&
      !listed.has(job.name) &&
      !(held && job.enabled && job.wontRun),
  );
}

/** #2064 (D4): what needs the viewer in one project. */
export function attentionCountForProject(
  items: readonly AttentionItem[],
  projectSlug: string,
): number {
  return countEntries(
    items.filter(
      (item) => item.projectSlug === projectSlug && needsYouInItsProject(item),
    ),
  );
}

/** Every project with at least one pending item. See {@link attentionCountForProject}. */
export function attentionProjectCounts(
  items: readonly AttentionItem[],
): Map<string, number> {
  const slugs = new Set(
    items.flatMap((item) =>
      item.projectSlug && needsYouInItsProject(item) ? [item.projectSlug] : [],
    ),
  );
  return new Map(
    [...slugs].map((slug) => [slug, attentionCountForProject(items, slug)]),
  );
}

/** The parts of an attention read that say what needs the reader. */
export type NeedsYouRead = Pick<AttentionProjection, 'items'> &
  Partial<
    Pick<
      AttentionProjection,
      'needsYouCount' | 'needsYouCountByProject' | 'automationsNeedingYou'
    >
  >;

/**
 * What needs the reader, from one attention read: the bell's number and
 * everything that must agree with it. A surface that says "Needs you" asks
 * this and nothing else. A Task that is blocked or ready for review, with
 * nothing asked, is "waiting": it isn't in here.
 */
export interface NeedsYou {
  /**
   * `false` until a read arrived. The numbers are then 0 because nothing is
   * known, so a surface must not say that nothing needs the reader.
   */
  known: boolean;
  /**
   * The bell's number: the chats that need the reader, each once, and what
   * needs them without being a chat. Automations that failed are in it.
   */
  requests: number;
  /** The same by Project slug. A Project without one has no entry. */
  requestsByProject: ReadonlyMap<string, number>;
  /**
   * The chats in `requests` alone, for a surface that leads to a list of
   * chats: some requests have no chat (a device that wants to connect).
   */
  chats: number;
  /**
   * Open requests of one chat or Task, by the ids `isRequestOf` takes. 0 means
   * it doesn't need the reader.
   */
  requestsOf(ids: Iterable<string | undefined>): number;
  /**
   * `chats`, among these chats and Tasks only: for the heading of a list that
   * a filter narrows. For a list of everything the two are the same number. A
   * Task and its own chat are one, a chat and its subagent's chat are two,
   * whether or not a list folds them into one row.
   */
  chatsOf(ids: Iterable<string | undefined>): number;
  /**
   * How many messages the reader wrote in one chat were not sent. The chat has
   * one open request for all of them (`MessageDeliveryAttentionItem`).
   */
  notSentOf(ids: Iterable<string | undefined>): number;
}

function requestOwnerIds(request: AttentionItem) {
  if (isEngineRequest(request)) return undefined;
  return request.kind === 'task-question'
    ? [request.source?.taskId]
    : [request.conversationId, request.sessionId];
}

/**
 * Whether a request is one chat's or Task's. `ids` are its conversation and
 * every Session it has run in, and for a Task also its own id. A question left
 * on a Task belongs to the Task and not to its chat.
 */
export function isRequestOf(
  request: AttentionItem,
  ids: Iterable<string | undefined>,
): boolean {
  const names = requestOwnerIds(request);
  if (!names) return false;
  for (const id of ids) if (id && names.includes(id)) return true;
  return false;
}

/** What a request counts as in `chats`. Undefined when it has no chat or Task. */
function requestChat(request: AttentionItem): string | undefined {
  if (isEngineRequest(request)) return undefined;
  return (
    request.conversationId ??
    request.sessionId ??
    (request.kind === 'task-question' ? request.source?.taskId : undefined)
  );
}

function countChats(requests: readonly AttentionItem[]): number {
  return new Set(requests.flatMap((request) => requestChat(request) ?? []))
    .size;
}

function indexRequests(open: readonly AttentionItem[]) {
  const byId = new Map<string, number[]>();
  for (const [position, request] of open.entries()) {
    for (const id of requestOwnerIds(request) ?? []) {
      if (!id) continue;
      const positions = byId.get(id);
      if (positions) positions.push(position);
      else byId.set(id, [position]);
    }
  }
  return byId;
}

export function needsYou(read: NeedsYouRead | undefined): NeedsYou {
  const open = (read?.items ?? []).filter(isNeedsYouAttentionItem);
  // Only lists need the index. Keep it local to this attention read.
  let byId: Map<string, number[]> | undefined;
  const of = (ids: Iterable<string | undefined>) => {
    byId ??= indexRequests(open);
    let matches: Set<number> | undefined;
    for (const id of ids) {
      const positions = id && byId.get(id);
      if (!positions) continue;
      matches ??= new Set();
      for (const position of positions) matches.add(position);
    }
    // Several ids can name one entry. Preserve repeated entries and read order.
    return matches
      ? [...matches].sort((a, b) => a - b).map((position) => open[position])
      : [];
  };
  return {
    known: read !== undefined,
    // The Station's own numbers win: older Stations don't send them.
    requests:
      (read?.needsYouCount ?? countEntries(open)) +
      (read?.automationsNeedingYou ?? 0),
    requestsByProject: read?.needsYouCountByProject
      ? new Map(Object.entries(read.needsYouCountByProject))
      : attentionProjectCounts(open),
    chats: countChats(open),
    requestsOf: (ids) => of(ids).length,
    chatsOf: (ids) => countChats(of(ids)),
    notSentOf: (ids) =>
      of(ids).reduce(
        (sum, request) =>
          sum + (request.kind === 'message-delivery' ? request.notSent : 0),
        0,
      ),
  };
}

/**
 * Whether a Task is "waiting": blocked or ready for review, with nothing
 * asked and nobody at work. With an open request (`NeedsYou.requestsOf`) it
 * needs the reader, and while its agent runs it is working. A Task is only
 * ever one of the three.
 */
export function isTaskWaiting(
  status: TaskStatus,
  { requests, running }: { requests: number; running: boolean },
): boolean {
  return (
    requests === 0 &&
    !running &&
    (status === 'blocked' || status === 'review' || status === 'verification')
  );
}

export type AttentionInputReplyContext =
  | {
      state: 'open';
      reference: AttentionRequestReference;
      agentId: string;
      executionAgentId?: string;
      expectedDefinitionFingerprint?: string;
      conversationId: string;
      provider: string;
      engineId: string;
      modelId?: string;
      capabilities: Array<'image-input' | 'file-input'>;
      /** URL request details. The link is present only for a caller who may answer. */
      linkRequest?: Omit<InputRequestUrl, 'body'> & {
        body: Omit<InputRequestUrlBody, 'url'> & { url?: string };
      };
    }
  | { state: 'unavailable'; reference: AttentionRequestReference };
