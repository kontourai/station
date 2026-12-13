import {
  isAcknowledgeableAttentionKind,
  isPendingAttentionItem,
} from '@kontourai/station-contracts/attention';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { sessionFailureClassification } from '@kontourai/station-contracts/provider-failure';
import type {
  ApprovalAttentionItem,
  AttentionItem,
  NeedsInputAttentionItem,
  ReviewPendingAttentionItem,
  SessionFailedAttentionItem,
} from '@kontourai/station-sdk';
import { notificationCategoryLabel } from './notificationLabels';
import { describeProviderDefaultFailure } from './providerDefaultFailure';
import { clockTime } from './relativeTime';
import { NO_FAILURE_DETAIL_RECORDED } from './sessionFailure';

/**
 * Kinds whose `openHref` is the Flow run console. Do not link there while the
 * Flow preview is off (`useDeveloperFeatures().flow`).
 */
export function isFlowGateKind(kind: AttentionItem['kind']): boolean {
  return (
    kind === 'gate-route-back' ||
    kind === 'gate-blocked' ||
    kind === 'gate-exception'
  );
}

/**
 * Single source of truth for attention-item badge copy. Gate kinds use
 * verdict vocabulary — route-back / gate blocked / exception pending — and
 * must never say "approval": an approval request allows an action, a review
 * decides on output, a gate verdict evaluates evidence (root CONTEXT.md
 * ~624). Shared between AttentionCard and AttentionHistoryItem so the two
 * surfaces can't drift.
 */
export function attentionKindLabel(kind: AttentionItem['kind']): string {
  return notificationCategoryLabel(kind);
}

/**
 * An `approval` item is genuinely still pending exactly when it carries
 * live actions, or a reference to its still-open request (a form is
 * answered on its own card, so its notification carries no actions) — the
 * agent is waiting on the decision, so dismissal must be the visually-quiet
 * secondary affordance. Whether a session deep link
 * (`openHref`) resolves is orthogonal: ACP tool approvals, for instance,
 * never carry one but are absolutely live (archive#750 finding).
 * Only an action-less item is terminal, where a plain, equally-prominent
 * dismiss is appropriate. Shared between AttentionCard and
 * AttentionHistoryItem so the two surfaces can't drift.
 */
export function isApprovalLivePending(item: ApprovalAttentionItem): boolean {
  return item.actions.length > 0 || item.requestReference !== undefined;
}

/**
 * Whether this item can be ACKNOWLEDGED away (#1536 D8, review M1).
 *
 * A standing notice cannot: it is still true after the dismissal, and the
 * server refuses the acknowledgement for that reason. Delta review DM3 moved
 * the membership into the contract (`isStandingAttentionKind`), so this
 * predicate and the server's refusal and ordering band are three readings of
 * ONE declaration rather than three lists that agree today. Imported from the
 * CONTRACT rather than through the SDK barrel: the barrel is mocked wholesale
 * by a dozen suites, so routing a pure predicate through it makes every one of
 * them declare an export it does not care about. Both the per-row
 * dismiss and "Dismiss all" read this — without it, dismiss-all posted an
 * acknowledgement the server now refuses, and before the refusal it cleared the
 * only row saying why chat could not start until the next poll happened to move
 * the row's timestamp.
 */
export function isAcknowledgeableAttentionItem(item: AttentionItem): boolean {
  // #2064 (a) added a SECOND refusal beside the standing-notice one — a
  // proposed change and a paused gate review resolve by being decided, not by
  // being dismissed. Both memberships live in the contract and are joined
  // there, so this predicate, the server's refusal and "Dismiss all" remain
  // three readings of one declaration rather than three lists.
  return isAcknowledgeableAttentionKind(item.kind);
}

/**
 * archive#3214: the client-side mirror of the ONE predicate that decides what
 * "pending" means — `AttentionProjectionService.list`'s
 * `items.filter((item) => !item.acknowledgedAt)`
 * (`src-server/services/projects/attention-projection.ts:230`), whose result
 * ships as `AttentionProjection.pendingCount` and is what the header bell
 * badge renders.
 *
 * It exists only because a client-side NARROWING produces a subset the server
 * cannot know about, so the subset's pending count has to be recomputed here.
 * Nothing may use it to re-derive the unnarrowed total: that number is read
 * off `pendingCount` (see `useAttentionInbox`), so the page and the badge
 * cannot disagree by construction rather than by two predicates coincidentally
 * agreeing.
 *
 * archive#3222 promoted the filter itself to `pendingAttentionItems`: the
 * notification tray renders the pending SUBSET rather than counting it, and a
 * second `!item.acknowledgedAt` spelled in the component is the drift this
 * module exists to prevent.
 */
export function pendingAttentionItems(items: AttentionItem[]): AttentionItem[] {
  // #2064: the predicate itself moved to the contract, where the server's
  // `pendingCount` and the per-project counts read it too — three surfaces,
  // one declaration, instead of three `!item.acknowledgedAt` spellings that
  // agree today.
  return items.filter(isPendingAttentionItem);
}

/** See `pendingAttentionItems` — the same one predicate, counted. */
export function countPendingAttention(items: AttentionItem[]): number {
  return pendingAttentionItems(items).length;
}

/**
 * How many items still need the person right now: the projection's
 * `pendingCount` (the badge's own population) less the rows already marked
 * done and held behind their Undo, which read as gone everywhere. The bell
 * badge, the bell list's heading and the Inbox page's heading all take their
 * number from here, so the three agree at every moment, the Undo window
 * included (slice 4.15). Undo puts the row back and the number follows.
 */
export function pendingAttentionTotal(
  items: AttentionItem[],
  pendingCount: number,
  isMarkedDone: (item: AttentionItem) => boolean,
): number {
  const held = countPendingAttention(
    pendingAttentionItems(items).filter(isMarkedDone),
  );
  return Math.max(0, pendingCount - held);
}

/**
 * Activity notifications that merely restate an attention item already on the
 * projection, suppressed in ONE place (#765 D5, archive#1780).
 *
 * A pending approval and a pending device-pairing request each project as an
 * attention item AND keep the stored notification they were raised from.
 * Rendering both shows one fact twice: an actionable row under "Needs
 * attention" beside a passive copy in "Recent activity". The inbox page and
 * the bell popover both suppress these mirrors, so the membership lives here
 * instead of as a kind list in each component — a third projected kind must
 * not have to be remembered at two call sites.
 *
 * Callers apply this BEFORE narrowing (the page's filter bar, the popover's
 * row budget), so a suppressed row cannot consume a slot the reader was
 * promised.
 */
export function suppressMirroredNotifications<T extends { id: string }>(
  notifications: T[],
  items: AttentionItem[],
): T[] {
  const mirrored = new Set<string>();
  for (const item of items) {
    if (item.kind === 'approval') {
      mirrored.add(item.source.notificationId);
    } else if (
      (item.kind === 'device-pairing' ||
        item.kind === 'pull-request-feedback') &&
      item.source.notificationId
    ) {
      mirrored.add(item.source.notificationId);
    }
  }
  return notifications.filter((notification) => !mirrored.has(notification.id));
}

/**
 * archive#3214: the parenthesised count beside "Needs attention", and the
 * whole point of this being a function is that the number has to name its own
 * scope.
 *
 * The page used to print the count of the FILTERED list under the same label
 * the bell badge wears for the FULL pending set, so applying any filter made
 * the header contradict the badge the reader had just clicked. Neither number
 * was wrong; the label was, because it did not say which population it meant.
 *
 * So: with nothing narrowed there is one population and one number, which is
 * the badge's own `pendingCount`. With the shown set narrowed there are two,
 * and both are shown as a pair — matching the "Showing X of Y items" summary
 * this page already renders directly above the heading. The pair is rendered
 * whenever the shown set is narrower, including when the two agree: a bare
 * "(3)" that silently means either "3 in total" or "3 in this view" depending
 * on state the reader cannot see is exactly the defect being removed.
 *
 * `narrowed` is deliberately not named `filtered`: archive#3222 brought the
 * notification tray onto this helper, and the tray narrows by TRUNCATION (it
 * has room for five rows under a badge that may read nine), not by a filter
 * bar. Both are the same fact — the rows on screen are not the whole pending
 * set — and both must produce the pair, so the parameter names the fact rather
 * than one mechanism that causes it.
 *
 * `null` means render the bare label: nothing narrowed and nothing pending,
 * which is also when the badge itself disappears.
 *
 * `pendingVisible` is deliberately NOT clamped to `pendingTotal`. Within one
 * `/api/attention` response the two are computed from the same array by the
 * same predicate, so a pair reading "(5 of 3)" could only mean the server's
 * definition of pending had drifted from `countPendingAttention`'s — a clamp
 * would hide that behind a plausible number instead of showing it.
 */
export function attentionCountLabel({
  narrowed,
  pendingTotal,
  pendingVisible,
}: {
  narrowed: boolean;
  pendingTotal: number;
  pendingVisible: number;
}): string | null {
  if (narrowed) return `${pendingVisible} of ${pendingTotal}`;
  return pendingTotal > 0 ? `${pendingTotal}` : null;
}

/**
 * What a failed session says when nothing recorded WHY it failed. One
 * constant, imported by the attention surfaces, the session detail pane and
 * the chat dock alike, so the notification and the session it opens cannot
 * describe the same absence with two different sentences.
 *
 * archive#3213 moved the declaration to `sessionFailure.ts` and re-exports it
 * here unchanged: the dock's eagerly-loaded composer pane needs the failure
 * fold, and importing it through this module would have hoisted these
 * attention helpers (and `sessionDisplay` behind them) into the entry chunk.
 * The definition stays single; only its home moved to the leaf.
 */
export { NO_FAILURE_DETAIL_RECORDED } from './sessionFailure';

/**
 * archive#3203: the cause line for a `session-failed` row. The projection
 * omits `body` entirely when the session recorded no `blockedReason`, and the
 * honest render of that is to SAY so — the reported symptom was a row whose
 * every line read "Session failed", which told the owner nothing and did not
 * even distinguish "no reason was captured" from "the reason is missing here".
 * Never a guess: this only ever returns the recorded reason or the absence.
 */
export function sessionFailureCause(item: SessionFailedAttentionItem): string {
  return item.body ?? NO_FAILURE_DETAIL_RECORDED;
}

/**
 * What a failed-session row shows: plain words for a cause Station can name,
 * with the recorded text kept under Details and, where one step fixes it, that
 * step. A cause nobody has named renders as recorded, with no Details.
 */
export interface SessionFailureExplanation {
  cause: string;
  /** The recorded text, only when `cause` is a translation of it. */
  details?: string;
  action?: { label: string; href: string };
}

export function explainSessionFailure(
  item: SessionFailedAttentionItem,
): SessionFailureExplanation {
  const provider = item.body ? describeProviderDefaultFailure(item.body) : null;
  if (!provider || !item.body) {
    if (
      item.body &&
      /^Claude model "[^"]+" failed: Claude Code process exited with code \d+$/.test(
        item.body,
      )
    ) {
      return {
        cause: 'Claude Code stopped before finishing its reply.',
        details: item.body,
      };
    }
    return { cause: sessionFailureCause(item) };
  }
  return {
    cause: provider.summary,
    details: item.body,
    action: { label: provider.actionLabel, href: provider.actionHref },
  };
}

/** Provider limits whose recorded retry instant is worth showing as a reset. */
const RESET_FAILURE_KINDS = new Set(['quota_exhausted', 'rate_limited']);

/**
 * Short facts a failed-session row shows under its cause: when a usage or
 * rate limit resets, read only from the provider's own retry instant (never
 * parsed from the message), and how many times this chat has failed when
 * earlier Sessions' failures were folded into this one.
 */
export function sessionFailureFacts(
  item: SessionFailedAttentionItem,
  now: number,
): string[] {
  const facts: string[] = [];
  const failure = sessionFailureClassification(item.failure);
  const retryAt = failure?.retryAfter ? Date.parse(failure.retryAfter) : NaN;
  if (
    failure &&
    RESET_FAILURE_KINDS.has(failure.kind) &&
    Number.isFinite(retryAt)
  ) {
    facts.push(
      `${retryAt <= now ? 'Reset' : 'Resets'} ${clockTime(retryAt, now)}`,
    );
  }
  if (item.earlierFailureCount && item.earlierFailureCount > 0) {
    facts.push(`Failed ${item.earlierFailureCount + 1} times in this chat`);
  }
  return facts;
}

/**
 * archive#3203: the identity line that makes three failed sessions tellable
 * apart — the engine that ran it and the agent it was assigned to, both read
 * straight off the projection. `engine` arrives as the raw provider id and is
 * labelled HERE, through the same `engineDisplayLabel` every other engine
 * chip uses, falling back to the observed id for a provider this build does
 * not know (that helper's `null` contract).
 *
 * `null` when the projection carried neither, so a row with no recorded
 * engine or agent renders nothing rather than an empty separator asserting
 * structure the data does not have.
 */
export function sessionFailedIdentity(
  item: SessionFailedAttentionItem,
): string | null {
  const parts = [
    item.engine ? (engineDisplayLabel(item.engine) ?? item.engine) : null,
    item.agent ?? null,
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * A waiting item whose task runs on a PAIRED Station. The server derives
 * `environmentKind` from the session's own delegation record — the same
 * field `isPeerDelegationRecord` reads in the Activity detail — so the inbox
 * and the detail apply one rule. Its thread id names this Station's lifecycle
 * record only, so no surface may offer a local reply for it.
 */
export function isPeerHostedAttentionItem(item: AttentionItem): item is (
  | NeedsInputAttentionItem
  | ReviewPendingAttentionItem
) & {
  environmentKind: 'peer';
} {
  return (
    (item.kind === 'needs_input' || item.kind === 'review_pending') &&
    item.environmentKind === 'peer'
  );
}

/** Where a peer-hosted item is answered. Shared by the inbox, bell and detail. */
export function peerAttentionElsewhereText(environmentName?: string): string {
  return environmentName
    ? `Answer this on ${environmentName}, the paired Station that runs the task.`
    : 'Answer this on the paired Station that runs the task.';
}

type PeerRequestReference = NonNullable<
  (NeedsInputAttentionItem | ReviewPendingAttentionItem)['peerRequestReference']
>;

/**
 * What the inbox may offer for a paired-Station item:
 * - `decide` (Allow/Deny) for an approval or permission request;
 * - `answer` (a reply bound to the request) for an input question the
 *   paired Station reported with its event identity, which only a Station
 *   that enforces bound answers reports;
 * - otherwise the note.
 * Either needs this Station's own gates to pass for the reader
 * (`viewerCanRespond`, absent = unknown = no) and the paired Station not to
 * have said it would refuse (`callerCanRespond: false`; absent means it did
 * not say, and its refusal is shown if it comes).
 */
export function peerRequestDecision(
  item: NeedsInputAttentionItem | ReviewPendingAttentionItem,
):
  | { kind: 'decide'; reference: PeerRequestReference }
  | {
      kind: 'answer';
      reference: PeerRequestReference & {
        threadId: string;
        requestEventId: string;
      };
    }
  | { kind: 'note'; reason?: string } {
  const reference = item.peerRequestReference;
  if (!reference) return { kind: 'note' };
  const decidable =
    reference.requestType === 'approval' ||
    reference.requestType === 'permission';
  const answerable =
    reference.requestType === 'input' &&
    reference.threadId !== undefined &&
    reference.requestEventId !== undefined;
  if (!decidable && !answerable) return { kind: 'note' };
  if (item.viewerCanRespond !== true)
    return {
      kind: 'note',
      reason:
        "Your access to this Station doesn't allow answering paired-Station requests from here.",
    };
  if (reference.callerCanRespond === false)
    return {
      kind: 'note',
      reason:
        "The paired Station doesn't allow this Station to answer its requests.",
    };
  if (decidable)
    return reference.allowedDecisions?.some(
      (choice) => choice.decision === 'accept' || choice.decision === 'decline',
    )
      ? { kind: 'decide', reference }
      : { kind: 'note' };
  return {
    kind: 'answer',
    reference: {
      ...reference,
      threadId: reference.threadId as string,
      requestEventId: reference.requestEventId as string,
    },
  };
}
