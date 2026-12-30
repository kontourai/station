import { isStationCheckBackTurn } from '@kontourai/station-contracts/agent-schedule';
import {
  type ChatHostImageMap,
  chatHostImageMapFromEvent,
} from '@kontourai/station-contracts/chat-host-images';
import { claudeArtifactLinkOfEvent } from '@kontourai/station-contracts/claude-artifact';
import type { ClientOriginSender } from '@kontourai/station-contracts/client-origin';
import { appearanceProposalReferenceOfEvent } from '@kontourai/station-contracts/custom-appearance';
import { isStationMemoryContinuationTurn } from '@kontourai/station-contracts/provider';
import {
  hasRuntimeEventContentRefs,
  isRuntimeEventContentRef,
  isRuntimeEventContentUnavailable,
  runtimeEventContentDisplayText,
  runtimeEventContentForDisplay,
} from '@kontourai/station-contracts/runtime-event-content';
import {
  acpCompletionFailureMessage,
  type CanonicalRuntimeEvent,
  canonicalTerminalOutcome,
  isDeferredRetriableTurnError,
  isProviderTriggeredTurn,
  type SessionStateChangedEvent,
} from '@kontourai/station-contracts/runtime-events';
import {
  type InterruptedWork,
  interruptionLine,
} from '@kontourai/station-contracts/session-attention';
import { stationControlRefusalView } from '@kontourai/station-contracts/station-control-refusal';
import type { TurnProvenanceEnvelope } from '@kontourai/station-contracts/turn-provenance';
import { PARALLEL_WRITER_WARNING_CODE } from '@kontourai/station-contracts/workspace-isolation';
import { agentMessageInput, stationTurnOrigin } from './agent-message-frame.js';
import {
  abortReasonForDisplay,
  type ConversationMessage,
  findInterleavedItemPart,
  isStationRestartContinuationTurn,
  isTurnInterruptedContinuationTurn,
  type MessagePart,
  toolResultFileParts,
} from './conversation-message.js';
import {
  CLAUDE_TRANSCRIPT_NAMESPACE,
  EXTENSION_TRANSCRIPT_MARKER_PART_TYPE,
  EXTENSION_TRANSCRIPT_MARKER_TEXT,
  extensionTranscriptMarker,
  modelReroutedMarkerText,
  sessionRewoundLateMarker,
  sessionRewoundMarker,
} from './extension-transcript-markers.js';
import {
  inputRequestFormRecord,
  inputRequestFromRequestEvent,
  inputRequestSettlement,
  inputRequestSummary,
  inputRequestUrlFromRequestEvent,
} from './input-request.js';
import {
  toolRequestDisplayName,
  toolRequestFromPayload,
} from './tool-request-preview.js';

import { assembleTurnProvenanceEnvelopes } from './turn-provenance-fold.js';

/** docs/design/event-content-spill.md: a value, or a marked preview. */
const spillableDisplayText = runtimeEventContentDisplayText;

function repeatedRuntimeErrorText(message: string, count: number) {
  const text = `⚠️ ${message}`;
  return count > 1 ? `${text} (repeated ${count}×)` : text;
}

/**
 * station#3769: every part this function writes carries `runtimeError: true`.
 * The `⚠️` is presentation — a reader's cue, and one a translation or a
 * restyle is free to change. The flag is the machine-readable fact, and it is
 * what the dock's failure-ownership predicate matches on, so "the transcript
 * already shows this failure" stops depending on a glyph.
 */
function runtimeErrorPart(text: string, code?: string): MessagePart {
  return {
    type: 'text',
    text,
    runtimeError: true,
    // #765 A1: keep the structured code beside the prose so a rehydrated
    // failure can be translated exactly like the live one, instead of only
    // ever rendering the engine's raw error text.
    ...(code ? { runtimeErrorCode: code } : {}),
  };
}

function appendRuntimeErrorPart(
  parts: MessagePart[],
  message: string,
  code?: string,
) {
  const previous = parts.at(-1);
  const prefix = `⚠️ ${message}`;
  const previousText = previous?.type === 'text' ? previous.text : undefined;
  if (previousText?.startsWith(prefix)) {
    const suffix = previousText.slice(prefix.length);
    const match = /^ \(repeated (\d+)\u00d7\)$/.exec(suffix);
    if (suffix && !match) return [...parts, runtimeErrorPart(prefix, code)];
    const count = match ? Number(match[1]) + 1 : 2;
    return [
      ...parts.slice(0, -1),
      {
        ...previous,
        ...runtimeErrorPart(repeatedRuntimeErrorText(message, count), code),
      },
    ];
  }
  return [...parts, runtimeErrorPart(prefix, code)];
}

/**
 * Project a durable `CanonicalRuntimeEvent` stream (the orchestration EventStore)
 * into the canonical conversation-message shape every chat surface consumes.
 *
 * This is the single source of truth for "turn events → chat messages". The
 * native-SDK path (Claude/Codex) persists turns as events, so it can refresh by
 * replaying them through this projection — no second copy in the memory store —
 * and the ACP/internal paths can converge on the same projection over time.
 *
 * Lives in station-shared so the server read path and the client replay can use
 * the identical mapping. Pure and deterministic: no I/O, no clock/random, output
 * order follows input. Callers rendering bounded/prepended windows may request
 * ids derived from the authoritative turn-start event; all other callers keep
 * the established deterministic positional ids.
 */

/**
 * station#4080 slice 1: the honest interrupted-turn banner's default text,
 * shared so the two write paths (this projection's `session.state-changed`
 * case, and the FileMemory `[SYSTEM_EVENT]` marker
 * `interrupted-turn-recovery.ts` writes for Station-engine chats) say the
 * exact same thing regardless of which store a given engine's transcript
 * lives in.
 */
export const TURN_INTERRUPTED_MESSAGE =
  'Turn interrupted — the process restarted while this turn was in progress.';

/** The same banner for a turn that stood still until a person answered it. */
export const TURN_INTERRUPTED_WAITING_MESSAGE =
  'Turn interrupted — the process restarted while this turn waited for an answer.';

/**
 * The same banner when Station settles, without a restart, a turn start it
 * could not confirm because the Session's engine process ended around it.
 */
export const TURN_ENGINE_ENDED_MESSAGE =
  'Turn interrupted — the engine process ended before Station could confirm this turn started. Nothing is running now; your next message starts a new turn.';

/** The same banner for a turn that stood still until a person answered it. */
export const TURN_ENGINE_ENDED_WAITING_MESSAGE =
  'Turn interrupted — the engine process ended while this turn waited for an answer. Nothing is running now; your next message starts a new turn.';

/**
 * `runtime.warning.code` Station writes when a turn it already recorded as
 * interrupted reports a successful completion after all: possible only if
 * the engine was wrongly judged gone. The transcript keeps every fact in
 * order (the interruption notice, then the turn's reply) and shows this
 * warning's message after them, so the earlier notice is not left reading
 * as the last word.
 */
export const TURN_COMPLETED_AFTER_INTERRUPTION_CODE =
  'turn-completed-after-interruption';

/**
 * What the chat's Continue sends after a restart interrupted a turn: an
 * ordinary turn in the same conversation. The words are Station's, so the
 * transcript shows the turn as a note (`turnInterruptedContinuation`), not
 * as a message the person typed.
 */
export const TURN_INTERRUPTED_CONTINUE_PROMPT =
  "Station restarted while you were working and your last turn was cut off. Before you continue, check what already happened: run `git status` and `git log` in the working directory, check the state of the Task's pull request and issue if this work has them, and look for background processes you started. Do not repeat a push, a pull request, a comment or any other action outside this working directory until you have confirmed it did not already happen. Then continue from where you stopped.";

/**
 * The Continue prompt after Station settled an interrupted turn without a
 * restart (`TURN_ENGINE_ENDED_MESSAGE`): Station kept running, the engine
 * process ended. The restart prompt above would tell the agent something
 * that did not happen.
 */
export const TURN_ENGINE_ENDED_CONTINUE_PROMPT =
  "Your engine process ended while your last turn was starting, so that turn may not have run, or may have run only in part. Before you continue, check what already happened: run `git status` and `git log` in the working directory, check the state of the Task's pull request and issue if this work has them, and look for background processes you started. Do not repeat a push, a pull request, a comment or any other action outside this working directory until you have confirmed it did not already happen. Then continue from where you stopped.";

/** The Continue prompt after a login that expired in the middle of a turn. */
export const SIGNED_IN_AGAIN_CONTINUE_PROMPT =
  'Your sign-in expired in the middle of your last turn, and it works again now. Before you continue, check what that turn already did: run `git status` and `git log` in the working directory, and look for a push, a pull request, a comment or any other action outside it, so that nothing is done twice. Then continue from where you stopped.';

/**
 * The Continue prompt for an interruption notice, chosen by the notice's
 * reason (the text after `[SYSTEM_EVENT] [TURN_INTERRUPTED]`): an
 * engine-ended reason gets its own prompt, every other one the restart
 * prompt, as before.
 */
export function turnInterruptedContinuePrompt(
  reason: string | undefined,
): string {
  return interruptedWorkOf(reason)?.startsWith('agent')
    ? TURN_ENGINE_ENDED_CONTINUE_PROMPT
    : TURN_INTERRUPTED_CONTINUE_PROMPT;
}

export {
  turnInterruptedContinueBoundaryId,
  turnInterruptedContinueClientTurnId,
} from './conversation-message.js';
export { findInterleavedItemPart, toolResultFileParts };

/**
 * The `turn.aborted` reasons a forced Stop writes (cooperative-stop.ts),
 * shared so a transcript can tell them apart from an engine's own reason
 * when the event predates `initiatedBy`.
 */
export const FORCED_STOP_REASON =
  'Stopped after the cooperative cancel budget expired.';
export const STALL_FORCED_STOP_REASON =
  'Stopped after the turn-stall window elapsed with no observed progress, then the cooperative cancel budget expired.';

/** What a stopped turn says when there is nothing more to tell. */
export const TURN_CANCELED_LABEL = 'Canceled';

/** A stop with no reason worth showing: the person's own Stop. */
const PLAIN_STOP_REASONS = new Set([
  'interrupted',
  'stopped',
  'cancelled',
  'canceled',
]);

const INTERRUPTION_REASONS: ReadonlyMap<string, InterruptedWork> = new Map([
  [TURN_INTERRUPTED_WAITING_MESSAGE, 'waiting'],
  [TURN_INTERRUPTED_MESSAGE, 'working'],
  [TURN_ENGINE_ENDED_WAITING_MESSAGE, 'agentStoppedWaiting'],
  [TURN_ENGINE_ENDED_MESSAGE, 'agentStopped'],
]);

/**
 * What the reason recovery stored says about the cut-off work, or undefined
 * for a reason Station does not write. Whoever tells a person about it reads
 * this, and the words from `INTERRUPTION_SENTENCES`.
 */
export function interruptedWorkOf(
  reason: string | undefined,
): InterruptedWork | undefined {
  return INTERRUPTION_REASONS.get(reason?.trim() ?? '');
}

/** Short lines for the stop reasons engines and Station write as tokens. */
const STOP_REASON_LINES: ReadonlyMap<string, string> = new Map([
  ['engine-restarted', 'The agent restarted'],
  ['engine-ended-before-start', 'The agent stopped before starting'],
  ['superseded', 'Replaced by a newer message'],
]);

/**
 * Why a turn stopped, for a person to read, or undefined for the person's own
 * Stop. Station's record of who stopped it wins (`by`), then, for a forced Stop
 * from before that record existed, the reason it wrote. Otherwise the engine's
 * reason: a known token as a short line, anything else as written.
 */
export function stoppedTurnReason(
  recorded: string | undefined,
  by: 'person' | 'stall' | 'restart' | undefined,
): string | undefined {
  const reason = abortReasonForDisplay(recorded?.trim());
  if (by === 'person' || (!by && reason === FORCED_STOP_REASON)) return;
  if (by === 'stall' || (!by && reason === STALL_FORCED_STOP_REASON))
    return 'No progress for too long';
  const work =
    interruptedWorkOf(reason) ?? (by === 'restart' ? 'working' : undefined);
  if (work) return interruptionLine(work);
  if (!reason || PLAIN_STOP_REASONS.has(reason)) return;
  return STOP_REASON_LINES.get(reason) ?? reason;
}

/**
 * Canonical observed assistant identity for an event-backed turn. The same
 * factory is consumed by the general conversation projection and Basis; a
 * caller must not recreate this tuple from turn position or text.
 */
export function observedAssistantMessageId(
  turnStartEventId: unknown,
): string | null {
  return typeof turnStartEventId === 'string' && turnStartEventId.length > 0
    ? `${turnStartEventId}:assistant`
    : null;
}

/**
 * #2316: a request raised by a subagent rather than the main thread. Claude
 * stamps the SDK's agent id on it (`claude-adapter.ts` `canUseTool`).
 */
export function isSubagentApprovalRequest(
  payload: Record<string, unknown> | undefined,
): boolean {
  return typeof payload?.agentId === 'string' && payload.agentId.length > 0;
}

/**
 * #2316: whether an event on a request's thread retires that request while it
 * is still open — the call it gated can no longer run, so answering it must
 * not be offered. The projection retires bound cards with this and the UI's
 * pending-approvals strip applies it too, so no consumer disagrees.
 *
 * A session exit or a turn abort retires everything — including a boot
 * recovery's `turn.aborted` (`recoveryTerminal`), after which no process
 * holds the request at all, and an interrupt, on which the Claude adapter
 * settles every open request anyway. Only the MAIN turn's completion spares
 * a subagent's request: Station declares Claude's per-task stop affordance,
 * under which a background subagent outlives the turn, so its approval can
 * still be live; the adapter publishes its `request.resolved` when it
 * settles it (at the latest when no subagent task is live).
 */
export function approvalRetiredBy(
  method: string,
  subagentRequest: boolean,
): boolean {
  if (method === 'session.exited' || method === 'turn.aborted') return true;
  return method === 'turn.completed' && !subagentRequest;
}

/**
 * #2316: a card whose request can no longer be answered, or was settled as
 * cancelled: it never ran, and says so ("Cancelled") rather than reading as a
 * call with "No result recorded".
 *
 * #6170: `settledAt` (the settling event's time) ends the call when nothing
 * else has, so its tool group's duration has an end.
 */
function retireApprovalCard(part: MessagePart, settledAt: string): void {
  // #3390: a request record closed with no decision reads as cancelled,
  // the same outcome `request.resolved` would record for it.
  if (part.inputRequestRecord) {
    part.inputRequestRecord.outcome = 'cancelled';
    return;
  }
  part.needsApproval = false;
  part.cancelled = true;
  part.completedAt ??= settledAt;
  if (part.state === 'awaiting-approval') part.state = 'cancelled';
}

export interface ProjectRuntimeEventsOptions {
  stableIds?: boolean;
  /** An exact open turn and the calls Station reports running in it. */
  liveOpenTurn?: {
    threadId: string;
    turnId: string;
    runningCallIds: ReadonlySet<string>;
  };
  /**
   * Each ended turn's last assistant row carries `turnEnded`, and a turn that
   * ended with nothing to show keeps a row with no parts, so a chat can say
   * how it ended ("No reply", "Stopped"). An aborted turn with no text or
   * tool rows gets no reason text: `turnEnded` says it. Off, a turn with
   * nothing to show has no row. Such an aborted row keeps the reason as
   * `turnEndedReason` instead.
   */
  markEndedTurns?: boolean;
  /**
   * Event ids of `turn.started` events held without the rest of their turn:
   * a `turnStartDetached` window re-added them, and no read has reached them
   * in range yet (`useSessionEventWindow`). Their turn's middle is not in
   * these events. Its terminal `outputText` is then never adopted —
   * the text it would add is in the missing events, and adopting it would
   * repeat the text the window already shows.
   */
  partialTurnStartEventIds?: ReadonlySet<string>;
  /** The caller has reached the oldest turn in a contiguous transcript. */
  includesFirstTurn?: boolean;
}

/**
 * Historical recovery could mistake a retained invocation fence for an open turn.
 * This changes presentation only; it supplies no invocation-settlement proof.
 */
export function withoutCompletedTurnRecovery(
  events: readonly CanonicalRuntimeEvent[],
): CanonicalRuntimeEvent[] {
  return events.filter(completedTurnRecoveryFilter());
}

function completedTurnRecoveryFilter() {
  const starts = new Map<string, string | undefined>();
  const completed = new Map<string, string | undefined>();
  return (event: CanonicalRuntimeEvent) => {
    const turnId =
      event.method === 'session.state-changed'
        ? event.interruptedTurnBoundary?.providerTurnId
        : event.turnId;
    if (!turnId) return true;
    const key = JSON.stringify([event.threadId, turnId]);
    if (event.method === 'turn.started' && event.inputKind !== 'steer') {
      starts.set(key, event.invocationId);
      completed.delete(key);
    }
    if (
      event.method === 'turn.completed' &&
      (!starts.has(key) || event.invocationId === starts.get(key))
    ) {
      if (event.finishReason === 'cancelled') completed.delete(key);
      else completed.set(key, event.invocationId);
    }
    return !(
      completed.has(key) &&
      (event.invocationId === undefined ||
        event.invocationId === completed.get(key)) &&
      ((event.method === 'turn.aborted' && event.recoveryTerminal) ||
        (event.method === 'session.state-changed' &&
          event.interruptedTurnBoundary))
    );
  };
}

export const TURN_OBSERVATION_LOST_MESSAGE =
  'Station could not record how this turn ended. Check the result before sending more work.';

/** Neither a process exit nor a stale completion proves how this invocation ended. */
function nextObservationLoss(
  marker: SessionStateChangedEvent | undefined,
  event: CanonicalRuntimeEvent,
): SessionStateChangedEvent | undefined {
  if (event.method === 'session.state-changed' && event.turnObservationLost)
    return event;
  if (!marker) return;
  if (
    event.method === 'turn.started' &&
    event.inputKind !== 'steer' &&
    (!marker.invocationId ||
      event.invocationId ||
      isProviderTriggeredTurn(event))
  )
    return;
  if (
    event.threadId === marker.threadId &&
    event.provider === marker.provider &&
    event.turnId === marker.turnId &&
    event.invocationId === marker.invocationId &&
    canonicalTerminalOutcome(event) &&
    !(event.method === 'turn.aborted' && event.recoveryTerminal)
  )
    return;
  return marker;
}

export function currentTurnObservationLoss(
  events: readonly CanonicalRuntimeEvent[],
): SessionStateChangedEvent | undefined {
  return events.reduce<SessionStateChangedEvent | undefined>(
    nextObservationLoss,
    undefined,
  );
}

export function projectRuntimeEventsToMessages(
  events: CanonicalRuntimeEvent[],
  options: ProjectRuntimeEventsOptions = {},
): ConversationMessage[] {
  let loss: SessionStateChangedEvent | undefined;
  const keep = completedTurnRecoveryFilter();
  const filtered = events.filter((event) => {
    loss = nextObservationLoss(loss, event);
    // A terminal that failed to settle this receipt must not supply text,
    // provenance or an ending for this turn, even if a real terminal follows.
    if (
      loss &&
      event.threadId === loss.threadId &&
      event.turnId === loss.turnId &&
      canonicalTerminalOutcome(event)
    )
      return false;
    return keep(event);
  });
  const projection = createRuntimeMessageProjection(
    filtered,
    options,
    undefined,
    loss,
  );
  for (const event of filtered) projection.append(event);
  return projection.finish();
}

interface StandingUnresolvedCompletions {
  ids: Set<string>;
  snapshot?: ReadonlySet<string>;
}

/** Track standing completion ids without closing the open turn at a read boundary. */
export function createStandingUnresolvedCompletionProjection() {
  const standing: StandingUnresolvedCompletions = { ids: new Set() };
  const filter = completedTurnRecoveryFilter();
  const projection = createRuntimeMessageProjection([], {}, standing);
  return {
    snapshot() {
      standing.snapshot ??= new Set(standing.ids);
      return standing.snapshot;
    },
    append(event: CanonicalRuntimeEvent) {
      if (!filter(event)) return;
      if (
        event.method === 'tool.started' ||
        event.method === 'tool.completed'
      ) {
        const {
          method,
          eventId,
          threadId,
          turnId,
          createdAt,
          provider,
          toolCallId,
          toolName,
          itemId,
        } = event;
        const identity = {
          eventId,
          threadId,
          turnId,
          createdAt,
          provider,
          toolCallId,
          toolName,
          itemId,
        };
        projection.append(
          method === 'tool.completed'
            ? { ...identity, method, status: event.status }
            : { ...identity, method },
        );
        return;
      }
      projection.append(event);
    },
  };
}

function createRuntimeMessageProjection(
  events: readonly CanonicalRuntimeEvent[],
  options: ProjectRuntimeEventsOptions,
  standingUnresolved?: StandingUnresolvedCompletions,
  observationLoss?: SessionStateChangedEvent,
) {
  const messages: ConversationMessage[] = [];
  const turnKey = (
    sessionId: string | undefined,
    turnId: string | undefined,
  ) =>
    sessionId && turnId
      ? `${encodeURIComponent(sessionId)}/${encodeURIComponent(turnId)}`
      : undefined;

  // station#1410: one extra pass over the same durable events assembles a
  // provenance envelope per completed turn, which the assistant message for
  // that turn then carries. Deriving it here (rather than persisting a
  // parallel record) keeps the canonical event stream the only store —
  // the envelope is a projection, exactly like the messages themselves.
  const envelopesByTurn = new Map<string, TurnProvenanceEnvelope>(
    assembleTurnProvenanceEnvelopes(events, {
      includesFirstTurn: options.includesFirstTurn,
    }).map((envelope) => [
      turnKey(envelope.sessionId, envelope.turnId)!,
      envelope,
    ]),
  );
  // chat-host-images: the images a settled turn's reply named, recorded by a
  // `content.host-images` event that arrives AFTER the turn's terminal, so
  // it is gathered up front like the envelope above. A later event for the
  // same turn adds to (and overrides paths in) an earlier one.
  const hostImagesByTurn = new Map<string, ChatHostImageMap>();
  for (const event of events) {
    if (event.method !== 'content.host-images') continue;
    const key = turnKey(event.threadId, event.turnId);
    if (!key) continue;
    const next = chatHostImageMapFromEvent(event);
    const prior = hostImagesByTurn.get(key);
    hostImagesByTurn.set(
      key,
      prior
        ? {
            images: { ...prior.images, ...next.images },
            refused: { ...prior.refused, ...next.refused },
          }
        : next,
    );
  }
  // The turn whose events are currently being folded, read straight off the
  // events' own `turnId` — never inferred from ordering.
  let turnIdentity: string | undefined;
  let turnAnchorEventId: string | undefined;
  /** The agent that sent the user row being emitted, when one did (#3419). */
  let userRowSender: ClientOriginSender | undefined;
  let providerSender: ClientOriginSender | undefined;
  let approvalTargets = new Map<string, MessagePart>();
  // #2316: every card still awaiting its answer, across turns, keyed by the
  // requesting thread AND request id (a lineage window folds several
  // sessions, whose request ids are only unique per session).
  const openApprovalParts = new Map<
    string,
    {
      part: MessagePart;
      subagent: boolean;
      nonblocking?: true;
      /** The turn that asked: the one named, else the one then open. */
      turnKey: string | undefined;
    }
  >();
  // #2316: the session whose `tool.started` created each tool part. Call ids
  // are only unique per session, and a lineage window folds several, so an
  // exact-id approval binds only a part from the request's own session.
  const toolPartThread = new WeakMap<MessagePart, string>();
  // docs/design/event-content-spill.md: the request awaiting each call, so a
  // bound tool.started that arrives later with spilled arguments marks the
  // card as needing a load before Allow (rather than waiting for a 409).
  const approvalRequestByPart = new WeakMap<
    MessagePart,
    Extract<CanonicalRuntimeEvent, { method: 'request.opened' }>
  >();
  const markLateBoundContent = (part: MessagePart) => {
    const request = approvalRequestByPart.get(part);
    if (request && hasRuntimeEventContentRefs(part.args))
      part.approvalContentEvent = request;
  };
  // An approval that opened before its tool's own `tool.started` (the order
  // the Ollama adapter records, and one an adapter may record with the call's
  // id or item id already named) has no row to carry it yet, so it opens a
  // record of its own. When the call's row appears, the request is bound to it
  // and the record is taken back, so the decision is on the call's row, where
  // a reload reads it.
  const unboundApprovals = new Map<
    string,
    {
      ev: Extract<CanonicalRuntimeEvent, { method: 'request.opened' }>;
      part: MessagePart;
      /** The call the request named before that call started, when it did. */
      callId?: string;
    }
  >();
  const bindApproval = (
    target: MessagePart,
    ev: Extract<CanonicalRuntimeEvent, { method: 'request.opened' }>,
  ) => {
    const toolName = ev.payload?.toolName ?? ev.payload?.tool;
    target.needsApproval = true;
    target.approvalId = ev.requestId;
    target.approvalThreadId = ev.threadId;
    target.approvalEventId = ev.eventId;
    if (typeof toolName === 'string' && toolName.trim())
      target.approvalToolName = toolName;
    else delete target.approvalToolName;
    if (ev.allowedDecisions) target.allowedDecisions = ev.allowedDecisions;
    else delete target.allowedDecisions;
    // docs/design/event-content-spill.md: what a surface must load whole
    // before it offers Allow.
    if (!standingUnresolved) {
      approvalRequestByPart.set(target, ev);
      if (ev.spilledContent || hasRuntimeEventContentRefs(target.args))
        target.approvalContentEvent = ev;
      else delete target.approvalContentEvent;
    }
    target.state = 'awaiting-approval';
    approvalTargets.set(ev.requestId, target);
    openApprovalParts.set(approvalKey(ev.threadId, ev.requestId), {
      part: target,
      subagent: isSubagentApprovalRequest(ev.payload),
      turnKey: turnKey(ev.threadId, ev.turnId ?? turnIdentity),
    });
  };
  const approvalKey = (threadId: string, requestId: string) =>
    `${threadId}\u0000${requestId}`;
  /**
   * station#1410: adopt a terminal event's turn id ONLY when it is plausibly
   * about the content we have buffered.
   *
   * A terminal event usually closes the turn we are mid-way through, and it
   * is also the authoritative identity when that turn's `turn.started` fell
   * outside this replay window. But adapters do emit a terminal for an
   * EARLIER turn after the next one has already begun streaming (see
   * `finalizeAssistantTurn`'s note about a `turn.completed` arriving after
   * an error). Taking that foreign id would stamp the earlier turn's
   * provenance envelope onto THIS turn's text — an exact, confident, wrong
   * attribution, which is worse than no card at all.
   *
   * So an open turn keeps its own identity, and the buffered content still
   * resolves to the right envelope (the envelope map is built from the whole
   * stream, so a later terminal for this turn is already accounted for).
   */
  const adoptTerminalIdentity = (terminalTurnId: string | undefined) => {
    if (!turnIdentity) turnIdentity = terminalTurnId;
  };

  let parts: MessagePart[] = [];
  let textBuf = '';
  let reasoningBuf = '';
  // The item that wrote each open buffer / flushed part, so a delta of an item
  // streaming beside another can rejoin its own part.
  let textBufItemId: string | undefined;
  let reasoningBufItemId: string | undefined;
  const partItemIds = new WeakMap<object, string>();
  let toolsByCallId = new Map<string, MessagePart>();
  // A result id is globally owner-issued. It distinguishes two terminal
  // results which legitimately reuse a provider's toolCallId.
  let terminalToolsByEventId = new Map<string, MessagePart>();
  /**
   * station#1558: tool calls whose `tool.started` was folded into a turn this
   * projection has ALREADY emitted, and whose `tool.completed` has not
   * arrived yet.
   *
   * `toolsByCallId` is per-turn and reset by `emitAssistantTurn`, so before
   * this map a completion that arrived after the next turn opened could not
   * find its own call. It landed in whatever turn happened to be open — as a
   * settled row on the wrong turn, or (with no start there either) as a
   * standalone result-only part on it. The event names its turn
   * (`turnId`, PR #1560); reading the stream position instead is exactly the
   * confident wrong attribution the provenance fold
   * (`turn-provenance-fold.ts`, which groups by `turnId` and was already
   * right) avoids.
   *
   * The parts held here are the SAME objects already inside an emitted
   * message's `parts` array, so mutating one settles the row in place on its
   * own turn. `turnKey` is the turn that row sits on, so a completion naming
   * a DIFFERENT turn is never settled onto it (fix round, M2).
   */
  const carriedToolsByCallId = new Map<
    string,
    { part: MessagePart; turnKey: string | undefined }
  >();
  /**
   * station#1569 (H1): rows settled `unresolved`, kept settleable.
   *
   * `unresolved` is the one terminal that says NO OUTCOME WILL ARRIVE while
   * an outcome still can: the adapter publishes it when a session ends with
   * the call open, and `claude-adapter.ts`'s stop grace can elapse while the
   * SDK is still holding the real `tool_result`, which then drains and is
   * published for the same call id (`claude-adapter-events.ts`'s
   * `settledToolCalls`). Retiring the slot the way a `success`/`error`/
   * `cancelled` terminal does left the reader with TWO rows for one call —
   * the standing `unresolved` and the real result — and the batch header
   * then counted the stale one as "with no result" for a call that
   * succeeded.
   *
   * Same `{ part, turnKey }` shape and same turn rule as the carried map
   * above: the part is the SAME object already inside an emitted message, so
   * superseding mutates the row in place, and a completion naming a
   * DIFFERENT turn never lands on it.
   */
  const unresolvedToolsByCallId = new Map<
    string,
    { part: MessagePart; turnKey: string | undefined }
  >();
  /**
   * station#1558: `turnKey` → index in `messages` of the assistant message
   * emitted for that turn, so a late completion with no matching start can
   * still be appended to the turn its own `turnId` names rather than to the
   * open one.
   */
  const assistantMessageIndexByTurn = new Map<string, number>();
  let turnOpen = false;
  let turnTimestamp: number | undefined;
  let turnModel: string | undefined;
  let turnModelOptions: Record<string, string | number | boolean> | undefined;
  // A visible conversation can outlive one execution Session. Keep the
  // origin on each projected row so later affordances never substitute the
  // currently active Session for historical turn identity.
  let turnSessionId: string | undefined;
  let turnAnswerEligible = false;
  /** Whether the open turn's middle is missing from these events. */
  let turnSeenInPart = false;
  /** The open turn's last pre-steer row, owner of last resort. */
  let preSteerRowIndex: number | undefined;
  const revokedAnswerTurns = new Set<string>();
  // Turns an in-place engine rewind hid from the engine. The transcript is
  // append-only: their rows stay, marked `rewound`.
  const rewoundTurns = new Set<string>();
  for (const ev of events) {
    if (ev.method !== 'runtime.warning') continue;
    for (const turnId of sessionRewoundMarker(ev)?.hiddenTurnIds ?? []) {
      const key = turnKey(ev.threadId, turnId);
      if (key) rewoundTurns.add(key);
    }
  }
  // station#1182: `turnReportedModel` is per-turn (set from turn.started/
  // turn.completed metadata); `sessionReportedModel` is the last value seen
  // on a session.configured event, carried forward as a fallback across
  // turns that don't themselves carry one (mirrors how `model` persists via
  // session.configured today). Never derived from `turnModel`/
  // `sessionModel` — an absent runtime report stays absent.
  let turnReportedModel: string | undefined;
  let sessionReportedModel: string | undefined;
  // station#1182 fix round (review-found HIGH): `sessionReportedModel` was
  // carried forward across a model switch with no correlation to which
  // model generation it belonged to — e.g. Codex's #903 restatement
  // republishes `session.configured` with a new `model` but no `metadata`
  // at all, and Claude's mid-session switch never republishes
  // `session.configured` at all, only the next `turn.started`'s
  // `effectiveModel` moves. `currentGenerationModel` tracks the last model
  // identity established by either `session.configured` or `turn.started`;
  // `noteModelGeneration` invalidates `sessionReportedModel` whenever that
  // identity changes without a fresh `reportedModel` arriving alongside it,
  // so a stale value from a superseded model is never surfaced as current.
  let currentGenerationModel: string | undefined;
  const noteModelGeneration = (
    model: string | undefined,
    reportedModel: string | undefined,
  ) => {
    if (model && model !== currentGenerationModel) {
      currentGenerationModel = model;
      sessionReportedModel = reportedModel;
    } else if (reportedModel) {
      sessionReportedModel = reportedModel;
    }
  };

  const indexAssistantRow = (
    role: ConversationMessage['role'],
    beforeSteer: boolean,
    rowIndex: number,
  ) => {
    // station#1558: only an assistant row carries a turn's activity, and only
    // the FIRST row emitted for a turn identity owns it — a re-emission would
    // otherwise redirect a late result away from the row that shows the call.
    const emittedKey =
      role === 'assistant' ? turnKey(turnSessionId, turnIdentity) : undefined;
    // A pre-steer segment never owns the turn: the turn is still open, so
    // its later start-less completions belong to the live buffer, and after
    // the terminal the row that owns the turn is the one emitted last.
    if (emittedKey && beforeSteer) preSteerRowIndex = rowIndex;
    if (
      emittedKey &&
      !beforeSteer &&
      !assistantMessageIndexByTurn.has(emittedKey)
    ) {
      assistantMessageIndexByTurn.set(emittedKey, rowIndex);
    }
  };

  const pushMessage = (
    role: ConversationMessage['role'],
    p: MessagePart[],
    inputKind?: 'steer',
    /**
     * The part of a turn produced before a steer. The turn's provenance and
     * answer eligibility describe the whole turn and stay on its final row.
     */
    beforeSteer = false,
  ) => {
    if (standingUnresolved) {
      // The inventory checks whether an assistant row owns the turn.
      // Its stored index is never used to look up message content.
      indexAssistantRow(role, beforeSteer, 0);
      return;
    }
    const reportedModel = turnReportedModel ?? sessionReportedModel;
    // station#1410: only an assistant turn that both has an observed turn
    // identity AND reached a terminal event has an envelope. An open or
    // untagged turn carries none rather than a partially-folded one.
    const provenance =
      role === 'assistant' && !beforeSteer && turnIdentity
        ? envelopesByTurn.get(turnKey(turnSessionId, turnIdentity) ?? '')
        : undefined;
    // Every assistant row of the turn, pre-steer segments included: an image
    // can be named in any of them.
    const hostImages =
      role === 'assistant' && turnIdentity
        ? hostImagesByTurn.get(turnKey(turnSessionId, turnIdentity) ?? '')
        : undefined;
    const metadata = {
      ...(turnTimestamp !== undefined ? { timestamp: turnTimestamp } : {}),
      ...(role === 'user' && inputKind ? { inputKind } : {}),
      ...(role === 'user' && userRowSender ? { sender: userRowSender } : {}),
      ...(role === 'assistant' && providerSender
        ? { sender: providerSender }
        : {}),
      ...(role === 'user' && turnAnchorEventId
        ? { sourceEventId: turnAnchorEventId }
        : {}),
      ...(role === 'user' && turnIdentity ? { turnId: turnIdentity } : {}),
      ...(role === 'user' && turnSessionId ? { sessionId: turnSessionId } : {}),
      ...(role === 'assistant' && turnModel ? { model: turnModel } : {}),
      ...(role === 'assistant' && turnModelOptions
        ? { modelOptions: turnModelOptions }
        : {}),
      ...(role === 'assistant' && reportedModel ? { reportedModel } : {}),
      ...(role === 'assistant' && turnIdentity ? { turnId: turnIdentity } : {}),
      ...(role === 'assistant' && turnSessionId
        ? { sessionId: turnSessionId }
        : {}),
      ...(role === 'assistant' && turnAnswerEligible && !beforeSteer
        ? { answerEligible: true }
        : {}),
      ...(provenance ? { provenance } : {}),
      ...(hostImages ? { hostImages } : {}),
    };
    messages.push({
      id:
        role === 'assistant'
          ? (observedAssistantMessageId(turnAnchorEventId) ??
            `proj-${messages.length}`)
          : options.stableIds && turnAnchorEventId
            ? `${turnAnchorEventId}:${role}`
            : `proj-${messages.length}`,
      role,
      parts: p,
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    });
    indexAssistantRow(role, beforeSteer, messages.length - 1);
  };

  // A reply shown as a spilled outputText's preview names its reference on
  // the text part it lands in.
  let pendingSpilledText: MessagePart['spilledText'];
  const flushText = () => {
    if (textBuf) {
      if (!standingUnresolved || parts.length === 0) {
        const part: MessagePart = {
          type: 'text',
          text: textBuf,
          ...(pendingSpilledText ? { spilledText: pendingSpilledText } : {}),
        };
        if (textBufItemId) partItemIds.set(part, textBufItemId);
        parts.push(part);
      }
      textBuf = '';
      textBufItemId = undefined;
    }
    pendingSpilledText = undefined;
  };
  const interleavedPartIndex = (
    type: 'text' | 'reasoning',
    itemId: string | undefined,
    otherBuf: string,
    otherBufItemId: string | undefined,
  ): number => {
    // The other kind's open buffer sits after every flushed part: it must be
    // another item's too, or the delta follows it in reading order.
    if (!itemId || (otherBuf && (!otherBufItemId || otherBufItemId === itemId)))
      return -1;
    return findInterleavedItemPart(parts, type, itemId, (part) =>
      partItemIds.get(part),
    );
  };
  const flushReasoning = () => {
    if (reasoningBuf) {
      if (!standingUnresolved || parts.length === 0) {
        const part: MessagePart = { type: 'reasoning', text: reasoningBuf };
        if (reasoningBufItemId) partItemIds.set(part, reasoningBufItemId);
        parts.push(part);
      }
      reasoningBuf = '';
      reasoningBufItemId = undefined;
    }
  };

  /** station#3415: markers that arrived during the open turn. */
  let heldMarkers: Array<{
    ev: { eventId?: string; createdAt?: string; method?: string };
    text: { betweenTurns: string; duringTurn: string };
    extra?: Pick<MessagePart, 'modelReroute'>;
  }> = [];

  /**
   * True once the open turn's Session exited: no terminal will ever close
   * that turn, so its held markers are shown after it even though the window
   * ends with the turn still open (someone quit the engine mid-turn).
   */
  let openTurnSessionExited = false;

  /**
   * `releaseMarkers` is false only for the open turn the window ends on: that
   * turn has not closed, so its held markers are not shown yet — unless its
   * Session already exited (`openTurnSessionExited`).
   */
  const emitAssistantTurn = (
    releaseMarkers = true,
    ended?: 'completed' | 'aborted',
    endedStop?: {
      reason?: string;
      by?: NonNullable<
        NonNullable<ConversationMessage['metadata']>['turnStoppedBy']
      >;
    },
    cutOff?: NonNullable<ConversationMessage['metadata']>['turnCutOff'],
  ) => {
    flushReasoning();
    flushText();
    const rowsBefore = messages.length;
    if (parts.length > 0) pushMessage('assistant', parts);
    else if (ended && options.markEndedTurns) {
      const key = turnKey(turnSessionId, turnIdentity);
      // Only a turn with an identity and no row of its own yet (a steer may
      // already have emitted its first part).
      if (
        key &&
        preSteerRowIndex === undefined &&
        !assistantMessageIndexByTurn.has(key)
      )
        pushMessage('assistant', []);
    }
    if (ended && options.markEndedTurns && messages.length > rowsBefore) {
      const row = messages[messages.length - 1]!;
      row.metadata = {
        ...row.metadata,
        turnEnded: ended,
        ...(cutOff ? { turnCutOff: cutOff } : {}),
        ...(endedStop && row.parts.length === 0
          ? {
              ...(endedStop.reason
                ? { turnEndedReason: endedStop.reason }
                : {}),
              ...(endedStop.by ? { turnStoppedBy: endedStop.by } : {}),
            }
          : {}),
      };
    }
    const closedTurnTimestamp = turnTimestamp;
    // A turn that produced nothing after its steer still needs an owner row,
    // or a late event for it would land on whatever turn is open next.
    const endedKey = turnKey(turnSessionId, turnIdentity);
    if (
      endedKey &&
      preSteerRowIndex !== undefined &&
      !assistantMessageIndexByTurn.has(endedKey)
    ) {
      assistantMessageIndexByTurn.set(endedKey, preSteerRowIndex);
    }
    preSteerRowIndex = undefined;
    // station#1558: an unsettled call outlives its turn (a stopped turn's
    // in-flight tool, a backgrounded Task). `toolsByCallId` only ever holds
    // calls with no terminal yet — the terminal branch deletes the slot — so
    // everything left here is still owed a result on THIS turn's row.
    const carriedTurnKey = turnKey(turnSessionId, turnIdentity);
    for (const [callId, part] of toolsByCallId) {
      carriedToolsByCallId.set(callId, { part, turnKey: carriedTurnKey });
    }
    parts = [];
    textBuf = '';
    reasoningBuf = '';
    textBufItemId = undefined;
    reasoningBufItemId = undefined;
    toolsByCallId = new Map();
    terminalToolsByEventId = new Map();
    approvalTargets = new Map();
    turnOpen = false;
    turnTimestamp = undefined;
    turnModel = undefined;
    turnModelOptions = undefined;
    turnReportedModel = undefined;
    turnIdentity = undefined;
    providerSender = undefined;
    turnSessionId = undefined;
    turnAnswerEligible = false;
    turnAnchorEventId = undefined;
    const held = heldMarkers;
    heldMarkers = [];
    openTurnSessionExited = false;
    if (releaseMarkers)
      for (const { ev, text, extra } of held)
        pushTranscriptMarker(ev, text, true, closedTurnTimestamp, extra);
  };

  const stamp = (createdAt?: string) => {
    if (!createdAt) return;
    const ms = Date.parse(createdAt);
    if (!Number.isNaN(ms)) turnTimestamp = ms;
  };

  // The OUTPUT's text only. The error is its own field (`part.error`), and a
  // fallback to it here rendered every output-less failure twice — once as
  // "Response", once as "Error" — where the live path (`streamHandlers.ts`'s
  // `handleToolCompletedEvent`, `result: event.output`) shows it once.
  const resultText = (output: unknown): string | undefined => {
    if (typeof output === 'string') return output;
    if (
      isRuntimeEventContentRef(output) ||
      isRuntimeEventContentUnavailable(output)
    )
      return spillableDisplayText(output);
    if (output != null) {
      try {
        // A reference at any depth shows as its marked preview.
        const shown = runtimeEventContentForDisplay(output);
        return typeof shown === 'string' ? shown : JSON.stringify(shown);
      } catch {
        return String(output);
      }
    }
    return undefined;
  };

  /**
   * The images a tool returned, placed directly after the row that shows the
   * call — the same place the live renderer puts them (`messageParts.ts`'s
   * `upsertToolResultFiles`, built by the same {@link toolResultFileParts}). A
   * screenshot the agent took belongs beside the call that took it, in the
   * transcript rather than inside a collapsible tool row, and a `file` part
   * breaks a tool-call run so it is never folded into a batch summary. The
   * caller places them once per terminal event, so a repeat of the same
   * terminal never doubles them.
   */
  const placeToolImages = (
    toolPart: MessagePart,
    ev: Extract<CanonicalRuntimeEvent, { method: 'tool.completed' }>,
  ) => {
    if (standingUnresolved) return;
    const files = toolResultFileParts(ev);
    if (files.length === 0) return;
    for (const list of [parts, ...messages.map((message) => message.parts)]) {
      const index = list.indexOf(toolPart);
      if (index >= 0) return void list.splice(index + 1, 0, ...files);
    }
  };

  /**
   * station#3415: an extension notification the transcript shows as a marker
   * line (`extension-transcript-markers.ts`). A marker never splits a turn:
   * the turn stays one assistant row with its canonical id and its answer
   * eligibility, exactly as without markers. One that arrives between turns
   * is a row in place; one that arrives during a turn is held and emitted
   * right after that turn's rows when the turn closes (`emitAssistantTurn`),
   * labelled as having happened during it. While the turn is open it shows
   * nothing, so a live marker never moves or remounts the open turn's row.
   */
  const pushTranscriptMarker = (
    ev: { eventId?: string; createdAt?: string },
    text: { betweenTurns: string; duringTurn: string },
    duringTurn: boolean,
    /**
     * For a held marker, the closed turn's row timestamp: readers that merge
     * rows by timestamp (the chat dock) then keep the marker after its turn
     * rather than inside it.
     */
    turnRowTimestamp?: number,
    extra?: Pick<MessagePart, 'modelReroute'>,
  ) => {
    const timestamp =
      turnRowTimestamp ??
      (ev.createdAt ? Date.parse(ev.createdAt) : Number.NaN);
    messages.push({
      id:
        options.stableIds && ev.eventId
          ? `${ev.eventId}:transcript-marker`
          : `proj-${messages.length}`,
      role: 'system',
      parts: [
        {
          type: EXTENSION_TRANSCRIPT_MARKER_PART_TYPE,
          text: duringTurn ? text.duringTurn : text.betweenTurns,
          ...extra,
        },
      ],
      ...(Number.isNaN(timestamp) ? {} : { metadata: { timestamp } }),
    });
  };
  const emitTranscriptMarker = (
    ev: Extract<CanonicalRuntimeEvent, { method: 'extension.notification' }>,
  ) => {
    const marker = extensionTranscriptMarker(ev.namespace, ev.type);
    if (!marker) return;
    const label = EXTENSION_TRANSCRIPT_MARKER_TEXT[marker];
    if (
      ev.namespace === CLAUDE_TRANSCRIPT_NAMESPACE &&
      ev.payload !== null &&
      typeof ev.payload === 'object' &&
      'beforeProviderContent' in ev.payload &&
      ev.payload.beforeProviderContent === true
    ) {
      if (!standingUnresolved) pushTranscriptMarker(ev, label, false);
    } else {
      holdOrPushMarker(ev, label);
    }
  };
  const holdOrPushMarker = (
    ev: { eventId?: string; createdAt?: string; method?: string },
    text: { betweenTurns: string; duringTurn: string },
    extra?: Pick<MessagePart, 'modelReroute'>,
  ) => {
    if (standingUnresolved) return;
    if (turnOpen) heldMarkers.push({ ev, text, extra });
    else pushTranscriptMarker(ev, text, false, undefined, extra);
  };

  /**
   * Who stopped each turn, from Station's own `session.stop-settled` record
   * (which can land before or after the turn's `turn.aborted`), keyed by
   * session and turn.
   */
  const stopInitiators = new Map<string, 'user' | 'stall'>();
  for (const ev of events) {
    if (ev.method !== 'session.stop-settled' || !ev.initiatedBy) continue;
    const key = turnKey(ev.threadId, ev.turnId);
    if (key) stopInitiators.set(key, ev.initiatedBy);
  }

  const recordStandingCompletion = (
    eventId: string,
    isUnresolved: boolean,
    previous?: MessagePart,
  ) => {
    if (!standingUnresolved) return;
    const priorId = previous?.sourceEventId;
    if (
      previous?.state === 'unresolved' &&
      priorId !== undefined &&
      (!isUnresolved || priorId !== eventId) &&
      standingUnresolved.ids.delete(priorId)
    ) {
      standingUnresolved.snapshot = undefined;
    }
    if (isUnresolved && !standingUnresolved.ids.has(eventId)) {
      standingUnresolved.ids.add(eventId);
      standingUnresolved.snapshot = undefined;
    }
  };

  let waitingClaudeTurn: string | undefined;
  const displacedClaudeTurns = new Set<string>();
  const append = (ev: CanonicalRuntimeEvent) => {
    if (ev.provider === 'claude') {
      const key = turnKey(ev.threadId, ev.turnId);
      if (
        ev.method === 'turn.started' &&
        ev.inputKind !== 'steer' &&
        key !== turnKey(turnSessionId, turnIdentity)
      ) {
        // #6120 could start another turn while the previous notice's turn
        // was still empty. Only infer displacement within this replay range.
        if (waitingClaudeTurn && turnSessionId === ev.threadId)
          displacedClaudeTurns.add(waitingClaudeTurn);
        waitingClaudeTurn =
          ev.eventId?.startsWith('attached:claude:') &&
          isProviderTriggeredTurn(ev) &&
          ev.prompt === undefined &&
          !options.partialTurnStartEventIds?.has(ev.eventId)
            ? key
            : undefined;
      } else if (ev.method === 'turn.completed' && key) {
        if (
          displacedClaudeTurns.has(key) ||
          (ev.eventId?.startsWith('attached:claude:') &&
            ev.metadata?.claudeProviderDisplaced === true)
        ) {
          displacedClaudeTurns.add(key);
          if (key === turnKey(turnSessionId, turnIdentity)) {
            waitingClaudeTurn = undefined;
            emitAssistantTurn();
          }
          return;
        }
        if (key === waitingClaudeTurn) waitingClaudeTurn = undefined;
        if (ev.eventId?.startsWith('attached:claude:')) {
          const currentKey = turnKey(turnSessionId, turnIdentity);
          const rowIndex = assistantMessageIndexByTurn.get(key);
          if (
            !turnOpen ||
            (currentKey ? currentKey !== key : rowIndex !== undefined)
          ) {
            // A duration can follow the next prompt. Settle its emitted reply
            // in place, or omit it if the reply is outside this window.
            const row =
              !standingUnresolved && rowIndex !== undefined
                ? messages[rowIndex]
                : undefined;
            if (row?.parts.length) {
              row.metadata = {
                ...row.metadata,
                answerEligible: true,
                ...(options.markEndedTurns ? { turnEnded: 'completed' } : {}),
              };
            }
            return;
          }
        }
      } else if (
        key === waitingClaudeTurn &&
        ev.method !== 'extension.notification'
      ) {
        waitingClaudeTurn = undefined;
      }
    }
    // Adapters can report the end of an EARLIER turn, or of a send that never
    // started, while the next turn streams. The open turn keeps its buffers,
    // identity and requests. A terminal that names no turn still ends it.
    const endedKey =
      ev.method === 'turn.completed' ||
      ev.method === 'turn.aborted' ||
      (ev.method === 'runtime.error' && !isDeferredRetriableTurnError(ev))
        ? turnKey(ev.threadId, ev.turnId)
        : undefined;
    const endsAnotherTurn =
      endedKey !== undefined &&
      turnIdentity !== undefined &&
      endedKey !== turnKey(turnSessionId, turnIdentity);
    if (
      ev.method === 'turn.completed' ||
      ev.method === 'turn.aborted' ||
      ev.method === 'session.exited'
    ) {
      for (const [key, open] of openApprovalParts) {
        const owner =
          open.part.approvalThreadId ?? open.part.inputRequestRecord?.threadId;
        if (owner !== ev.threadId) continue;
        if (endsAnotherTurn && open.turnKey !== endedKey) continue;
        if (!approvalRetiredBy(ev.method, open.subagent)) continue;
        // The pending-requests strip's rule (`pendingRequestRows.ts`): an
        // asynchronous question outlives the end of its turn.
        if (open.nonblocking && ev.method === 'turn.completed') continue;
        retireApprovalCard(open.part, ev.createdAt);
        openApprovalParts.delete(key);
      }
    }
    if (endsAnotherTurn) {
      if (ev.method === 'turn.aborted' && !standingUnresolved)
        revokedAnswerTurns.add(endedKey);
      if (ev.method === 'runtime.error') {
        // After the open turn, never inside either answer, and said once.
        const text = `Another turn failed: ${ev.message}`;
        const ownRow =
          messages[assistantMessageIndexByTurn.get(endedKey) ?? -1];
        if (
          !ownRow?.parts.some(
            (part) => part.runtimeError && part.text?.includes(ev.message),
          ) &&
          !heldMarkers.some((held) => held.text.duringTurn === text)
        )
          holdOrPushMarker(ev, { betweenTurns: text, duringTurn: text });
      }
      return;
    }
    switch (ev.method) {
      case 'turn.started': {
        if (ev.inputKind === 'steer') {
          // Same open turn, so the turn stays open (no terminal is implied).
          // What the engine produced BEFORE the steer is emitted as its own
          // row first: buffering the whole turn put the steer above every
          // part of it — above the very command it interrupted — so on a long
          // turn the steer looked like it had never been sent. Tool parts
          // are shared by reference, so a call settled after the steer still
          // updates its row here.
          flushReasoning();
          flushText();
          if (parts.length > 0) {
            pushMessage('assistant', parts, undefined, true);
            parts = [];
          }
          turnAnchorEventId = ev.eventId;
          stamp(ev.createdAt);
          if (standingUnresolved) break;
          const steerParts: MessagePart[] = [];
          const steerInput = agentMessageInput({
            ...ev,
            prompt: spillableDisplayText(ev.prompt),
          });
          userRowSender = steerInput.sender;
          if (steerInput.prompt)
            steerParts.push({
              type: 'text',
              text: steerInput.prompt,
              ...(isRuntimeEventContentRef(ev.prompt)
                ? { spilledText: { threadId: ev.threadId, ref: ev.prompt } }
                : {}),
            });
          for (const attachment of ev.attachments ?? []) {
            steerParts.push({
              type: 'file',
              ...(attachment.dataUrl === undefined
                ? {}
                : { url: attachment.dataUrl }),
              ...(attachment.blobRef === undefined
                ? {}
                : { blobRef: attachment.blobRef }),
              mediaType: attachment.mimeType,
              name: attachment.name,
            });
          }
          if (steerParts.length > 0) {
            pushMessage('user', steerParts, 'steer');
            userRowSender = undefined;
            const steerRow = messages[messages.length - 1]!;
            steerRow.metadata = {
              ...steerRow.metadata,
              steer: true,
              ...(ev.steerInterruptedRun ? { steerInterruptedRun: true } : {}),
            };
          }
          break;
        }
        if (turnOpen) emitAssistantTurn();
        const noticeType = ev.metadata?.claudeTaskNotice;
        const notice =
          typeof noticeType === 'string' &&
          ev.eventId?.startsWith('attached:claude:')
            ? extensionTranscriptMarker(CLAUDE_TRANSCRIPT_NAMESPACE, noticeType)
            : undefined;
        if (notice && !standingUnresolved)
          pushTranscriptMarker(
            ev,
            EXTENSION_TRANSCRIPT_MARKER_TEXT[notice],
            false,
          );
        turnOpen = true;
        turnIdentity = ev.turnId;
        turnSessionId = ev.threadId;
        providerSender =
          notice || isProviderTriggeredTurn(ev)
            ? { kind: 'provider', sessionId: ev.threadId, engine: ev.provider }
            : undefined;
        turnAnchorEventId = ev.eventId;
        turnSeenInPart =
          options.partialTurnStartEventIds?.has(ev.eventId) ?? false;
        stamp(ev.createdAt);
        turnModel =
          typeof ev.metadata?.effectiveModel === 'string'
            ? ev.metadata.effectiveModel
            : undefined;
        const rawModelOptions = ev.metadata?.effectiveModelOptions;
        turnModelOptions =
          rawModelOptions &&
          typeof rawModelOptions === 'object' &&
          !Array.isArray(rawModelOptions)
            ? (rawModelOptions as Record<string, string | number | boolean>)
            : undefined;
        turnReportedModel =
          typeof ev.metadata?.reportedModel === 'string'
            ? ev.metadata.reportedModel
            : undefined;
        // station#1182 fix round: a turn.started that moves the effective
        // model without its own reportedModel invalidates any carried-over
        // sessionReportedModel — it belongs to the prior model generation.
        noteModelGeneration(turnModel, turnReportedModel);
        if (standingUnresolved || notice) break;
        const userParts: MessagePart[] = [];
        const turnInput = agentMessageInput({
          ...ev,
          prompt: spillableDisplayText(ev.prompt),
        });
        userRowSender = turnInput.sender;
        if (turnInput.prompt)
          userParts.push({
            type: 'text',
            text: turnInput.prompt,
            ...(isRuntimeEventContentRef(ev.prompt)
              ? { spilledText: { threadId: ev.threadId, ref: ev.prompt } }
              : {}),
          });
        for (const attachment of ev.attachments ?? []) {
          // `url` is omitted, not empty, when the bytes are not in this read:
          // retention reclaimed the blob, or the caller asked for a bounded
          // window that hands on the reference instead (station#3374). The
          // part still carries what the turn provably contained — this file,
          // by this name, of this type — so the transcript shows a chip
          // rather than losing the attachment entirely.
          userParts.push({
            type: 'file',
            ...(attachment.dataUrl === undefined
              ? {}
              : { url: attachment.dataUrl }),
            ...(attachment.blobRef === undefined
              ? {}
              : { blobRef: attachment.blobRef }),
            mediaType: attachment.mimeType,
            name: attachment.name,
          });
        }
        if (userParts.length > 0) {
          pushMessage('user', userParts, ev.inputKind);
          if (ev.fullAccessRefused) {
            const row = messages[messages.length - 1]!;
            row.metadata = {
              ...row.metadata,
              fullAccessRefused: ev.fullAccessRefused,
            };
          }
          if (isStationCheckBackTurn(ev)) {
            const row = messages[messages.length - 1]!;
            row.metadata = { ...row.metadata, stationCheckBack: true };
          }
          if (isStationMemoryContinuationTurn(ev)) {
            const row = messages[messages.length - 1]!;
            row.metadata = { ...row.metadata, stationMemoryContinuation: true };
          }
          const origin = stationTurnOrigin(ev);
          if (origin) {
            const row = messages[messages.length - 1]!;
            row.metadata = { ...row.metadata, stationOrigin: origin };
          }
          if (isStationRestartContinuationTurn(ev)) {
            const row = messages[messages.length - 1]!;
            row.metadata = {
              ...row.metadata,
              stationRestartContinuation: true,
            };
          }
          if (isTurnInterruptedContinuationTurn(ev)) {
            const row = messages[messages.length - 1]!;
            row.metadata = {
              ...row.metadata,
              turnInterruptedContinuation: true,
            };
          }
          userRowSender = undefined;
        }
        break;
      }
      case 'content.text-delta': {
        turnSessionId ??= ev.threadId;
        turnOpen = true;
        if (!standingUnresolved && !textBuf && ev.delta) {
          // An item streaming beside another (not after it) rejoins its part.
          const at = interleavedPartIndex(
            'text',
            ev.itemId,
            reasoningBuf,
            reasoningBufItemId,
          );
          if (at >= 0) {
            const joined = parts[at]!;
            joined.text = (joined.text ?? '') + ev.delta;
            break;
          }
        }
        flushReasoning();
        if (!textBuf) textBufItemId = ev.itemId;
        textBuf = standingUnresolved
          ? textBuf || (ev.delta ? 'x' : '')
          : textBuf + (ev.delta ?? '');
        break;
      }
      case 'content.reasoning-delta': {
        turnSessionId ??= ev.threadId;
        turnOpen = true;
        if (!standingUnresolved && !reasoningBuf && ev.delta) {
          const at = interleavedPartIndex(
            'reasoning',
            ev.itemId,
            textBuf,
            textBufItemId,
          );
          if (at >= 0) {
            const joined = parts[at]!;
            joined.text = (joined.text ?? '') + ev.delta;
            break;
          }
        }
        flushText();
        if (!reasoningBuf) reasoningBufItemId = ev.itemId;
        reasoningBuf = standingUnresolved
          ? reasoningBuf || (ev.delta ? 'x' : '')
          : reasoningBuf + (ev.delta ?? '');
        break;
      }
      case 'tool.started': {
        // station#1586 (fix round, A): a start belongs to the turn it NAMES,
        // the same rule `tool.completed` already applies. Position-folding it
        // put a late start — one for a turn whose message was already emitted
        // — into whichever turn happens to be open, so a reload disagreed
        // with the live view (`streamHandlers.ts`'s `handleToolStartedEvent`,
        // fix round M1) about which turn ran the tool.
        //
        // Deliberately BEFORE `turnOpen`/`turnSessionId`/the flushes: a late
        // start is not activity on the open turn, and marking that turn open
        // (or flushing its buffers around a row it does not own) is the same
        // misattribution by another route.
        const startNamedTurnKey =
          ev.turnId === undefined ? undefined : turnKey(ev.threadId, ev.turnId);
        const startCurrentTurnKey = turnKey(
          turnSessionId ?? ev.threadId,
          turnIdentity,
        );
        const startNamedTurnIndex =
          startNamedTurnKey === undefined ||
          startNamedTurnKey === startCurrentTurnKey
            ? undefined
            : assistantMessageIndexByTurn.get(startNamedTurnKey);
        if (startNamedTurnIndex !== undefined) {
          // The named turn's row is already emitted, so the part goes onto it
          // and is registered as CARRIED — the same slot an open call gets
          // when its turn ends. That is what makes the completion resolve
          // there: `tool.completed` consults `toolsByCallId` (this turn)
          // first, so registering it there would let the OPEN turn claim a
          // row that belongs to an earlier one.
          const lateEntry = carriedToolsByCallId.get(ev.toolCallId);
          const lateExisting =
            lateEntry && lateEntry.turnKey === startNamedTurnKey
              ? lateEntry.part
              : undefined;
          if (lateExisting) {
            // Same upsert-by-call-id rule as the ordinary path below.
            if (ev.toolName !== undefined) lateExisting.toolName = ev.toolName;
            if (ev.toolKind !== undefined) lateExisting.toolKind = ev.toolKind;
            if (ev.toolTitle !== undefined)
              lateExisting.toolTitle = ev.toolTitle;
            if (ev.toolServerTitle !== undefined)
              lateExisting.toolServerTitle = ev.toolServerTitle;
            if (ev.arguments !== undefined) lateExisting.args = ev.arguments;
            if (ev.spilledContent) lateExisting.contentThreadId = ev.threadId;
            markLateBoundContent(lateExisting);
            lateExisting.state = 'call';
            break;
          }
          const latePart: MessagePart = {
            type: 'tool-invocation',
            toolCallId: ev.toolCallId,
            toolName: ev.toolName,
            ...(ev.toolKind !== undefined ? { toolKind: ev.toolKind } : {}),
            ...(ev.toolTitle !== undefined ? { toolTitle: ev.toolTitle } : {}),
            ...(ev.toolServerTitle !== undefined
              ? { toolServerTitle: ev.toolServerTitle }
              : {}),
            args: ev.arguments,
            state: 'call',
            ...(ev.spilledContent ? { contentThreadId: ev.threadId } : {}),
          };
          if (!standingUnresolved)
            messages[startNamedTurnIndex]!.parts.push(latePart);
          carriedToolsByCallId.set(ev.toolCallId, {
            part: latePart,
            turnKey: startNamedTurnKey,
          });
          break;
        }
        turnSessionId ??= ev.threadId;
        turnOpen = true;
        flushText();
        flushReasoning();
        // Upsert by call id: a repeated tool.started (e.g. a corrected
        // re-emission carrying the real programmatic name/args that arrived
        // late) must update the existing part, not append a duplicate row.
        const existing = toolsByCallId.get(ev.toolCallId);
        if (existing) {
          if (ev.toolName !== undefined) existing.toolName = ev.toolName;
          if (ev.toolKind !== undefined) existing.toolKind = ev.toolKind;
          if (ev.toolTitle !== undefined) existing.toolTitle = ev.toolTitle;
          if (ev.toolServerTitle !== undefined)
            existing.toolServerTitle = ev.toolServerTitle;
          if (ev.arguments !== undefined) existing.args = ev.arguments;
          if (ev.spilledContent) existing.contentThreadId = ev.threadId;
          markLateBoundContent(existing);
          if (ev.purpose !== undefined) existing.purpose = ev.purpose;
          existing.state = 'call';
          break;
        }
        const part: MessagePart = {
          type: 'tool-invocation',
          toolCallId: ev.toolCallId,
          toolName: ev.toolName,
          ...(ev.toolKind !== undefined ? { toolKind: ev.toolKind } : {}),
          ...(ev.toolTitle !== undefined ? { toolTitle: ev.toolTitle } : {}),
          ...(ev.toolServerTitle !== undefined
            ? { toolServerTitle: ev.toolServerTitle }
            : {}),
          args: ev.arguments,
          purpose: ev.purpose,
          state: 'call',
          ...(ev.spilledContent ? { contentThreadId: ev.threadId } : {}),
          startedAt: ev.createdAt,
        };
        toolsByCallId.set(ev.toolCallId, part);
        toolPartThread.set(part, ev.threadId);
        parts.push(part);
        for (const [key, unbound] of unboundApprovals) {
          const record = unbound.part.inputRequestRecord;
          const asked =
            unbound.ev.payload?.toolName ?? unbound.ev.payload?.tool;
          // By the call id (a Codex request's item id is its call id) the
          // request named, when it named one; otherwise by the tool's name.
          const sameCall =
            unbound.callId !== undefined
              ? unbound.callId === ev.toolCallId
              : asked !== undefined && asked === ev.toolName;
          if (
            record?.outcome !== 'pending' ||
            !openApprovalParts.has(key) ||
            unbound.ev.threadId !== ev.threadId ||
            !sameCall
          )
            continue;
          const at = parts.indexOf(unbound.part);
          if (at === -1) continue;
          parts.splice(at, 1);
          openApprovalParts.delete(key);
          unboundApprovals.delete(key);
          bindApproval(part, unbound.ev);
          break;
        }
        break;
      }
      case 'tool.completed': {
        turnSessionId ??= ev.threadId;
        const text = resultText(ev.output);
        // station#3167: `cancelled` gets its own branch instead of folding
        // into `isError` — a rehydrated cancellation used to render as
        // "error", contradicting the live path's own `state: 'cancelled'`
        // (`streamHandlers.ts`'s `handleToolCompletedEvent`). `isError`
        // keeps meaning "failed" specifically, so anything downstream that
        // counts failures from it (e.g. `thread-projection.ts`'s export
        // fold, which reads `isError`/`state === 'error'` to mark an
        // exported tool result as failed) does not start counting
        // cancellations.
        const isError = ev.status === 'error';
        const isCancelled = ev.status === 'cancelled';
        // station#1558: `unresolved` is its own part state for the same
        // reason `cancelled` is one — it is neither a failure (nothing
        // observed the tool fail) nor a stop anyone asked for. The session
        // ended with the call open, so no result can ever arrive. Folding it
        // into `result` would render the "no result" sentence as the tool's
        // output; folding it into `error` would blame the tool.
        const isUnresolved = ev.status === 'unresolved';
        const derivedState = isError
          ? 'error'
          : isCancelled
            ? 'cancelled'
            : isUnresolved
              ? 'unresolved'
              : 'result';
        // station#3117: derived ONLY from the event's own marker — never
        // inferred from `isError` alone, so a rehydrated transcript shows
        // the same distinct state a live one does (`streamHandlers.ts`'s
        // `handleToolCompletedEvent` applies the identical rule).
        const policyDenied = ev.policyDenied === true;
        const completed = terminalToolsByEventId.get(ev.eventId);
        const mcpAppPreview = ev.mcpAppResourceUri
          ? { version: 1 as const, sessionId: ev.threadId, eventId: ev.eventId }
          : undefined;
        const namedTurnKey =
          ev.turnId === undefined ? undefined : turnKey(ev.threadId, ev.turnId);
        // station#1558: the carried map is consulted last, so a call still
        // open in the CURRENT turn always wins over a same-id call carried
        // from an earlier one.
        const carriedEntry = toolsByCallId.has(ev.toolCallId)
          ? undefined
          : carriedToolsByCallId.get(ev.toolCallId);
        // Fix round (M2): matching a call id is not enough. When the event
        // names a turn and the carried row sits on a DIFFERENT one, settling
        // it there would be the same confident misattribution this change
        // exists to remove — a provider that reuses a call id across turns
        // would settle the older row with the newer turn's result. Falling
        // through leaves `existing` undefined, and the named-turn route below
        // puts the row where the event says it belongs.
        //
        // A carried row whose own turn had no identity is NOT treated as a
        // mismatch: there is no competing claim to honour, and rejecting it
        // would strand every row projected from events that carry no turn id
        // at all.
        const settleableTurn = (rowTurnKey: string | undefined) =>
          namedTurnKey === undefined ||
          rowTurnKey === undefined ||
          rowTurnKey === namedTurnKey;
        const carried =
          carriedEntry && settleableTurn(carriedEntry.turnKey)
            ? carriedEntry.part
            : undefined;
        // station#1569 (H1): consulted after both live maps — a call still
        // open anywhere outranks one already settled `unresolved`, which is
        // only reachable at all because that terminal is explicitly not
        // final (see `unresolvedToolsByCallId`).
        const supersededEntry =
          toolsByCallId.has(ev.toolCallId) || carried
            ? undefined
            : unresolvedToolsByCallId.get(ev.toolCallId);
        const superseded =
          supersededEntry && settleableTurn(supersededEntry.turnKey)
            ? supersededEntry.part
            : undefined;
        const existing =
          completed ??
          toolsByCallId.get(ev.toolCallId) ??
          carried ??
          superseded;
        if (existing) {
          // Imported result records may omit the name and normalize to "tool".
          // Keep the actual invocation name instead of erasing its identity.
          if (
            ev.toolName !== undefined &&
            (ev.toolName !== 'tool' || !existing.toolName)
          ) {
            existing.toolName = ev.toolName;
          }
          if (ev.toolKind !== undefined) existing.toolKind = ev.toolKind;
          recordStandingCompletion(ev.eventId, isUnresolved, existing);
          existing.state = derivedState;
          existing.output = ev.output;
          if (ev.spilledContent) existing.contentThreadId = ev.threadId;
          if (ev.htmlReply) existing.htmlReply = ev.htmlReply;
          if (mcpAppPreview) existing.mcpAppPreview = mcpAppPreview;
          else delete existing.mcpAppPreview;
          const refusal = stationControlRefusalView(ev.stationControlRefusal);
          if (refusal) existing.stationControlRefusal = refusal;
          const artifact = claudeArtifactLinkOfEvent(ev);
          if (artifact) existing.claudeArtifact = artifact;
          const appearance = appearanceProposalReferenceOfEvent(ev);
          if (appearance) existing.appearanceProposal = appearance;
          else delete existing.appearanceProposal;
          if (ev.outputReceipt?.truncated) existing.outputTruncated = true;
          existing.error = spillableDisplayText(ev.error);
          existing.sourceEventId = ev.eventId;
          existing.completedAt = ev.createdAt;
          existing.cancelled = isCancelled;
          // A superseded `unresolved` row must not keep Station's own "no
          // result was reported" sentence as the body of a call that now
          // has a real outcome — a terminal with no text (empty or
          // image-only content) still replaces it (station#1569 review D1).
          if (text !== undefined) existing.result = text;
          else if (existing === superseded) delete existing.result;
          existing.isError = isError;
          if (ev.purpose !== undefined) {
            existing.purpose = ev.purpose;
            if (existing.args && typeof existing.args === 'object') {
              const { __station_tool_purpose: _purpose, ...clean } =
                existing.args;
              existing.args = clean;
            }
          }
          // Overrides any earlier call-time approvalStatus (e.g. an
          // optimistic 'auto-approved') — Station's own policy can deny a
          // call the client believed pre-approved, and this is the
          // authoritative, later verdict.
          if (policyDenied) existing.approvalStatus = 'policy-denied';
          terminalToolsByEventId.set(ev.eventId, existing);
          if (!completed) placeToolImages(existing, ev);
          // A terminal settles this call slot. A later terminal reusing the
          // same call id must become a distinct durable result, not overwrite
          // this sourceEventId.
          //
          // station#1569 (H1): with ONE exception, recorded below.
          // `unresolved` is not a result — it is the admission that no result
          // arrived — so the real one, when it turns up for the same call, is
          // that row's outcome rather than a second durable result. The rule
          // above keeps holding for `success`/`error`/`cancelled`, which are
          // outcomes and which a later terminal must never overwrite.
          const rowTurnKey =
            existing === carried
              ? carriedEntry?.turnKey
              : existing === superseded
                ? supersededEntry?.turnKey
                : turnKey(turnSessionId, turnIdentity);
          if (!completed) {
            // Fix round (M3/L12): retire only the slot this terminal actually
            // settled. Clearing both used to evict an earlier turn's carried
            // row whenever a LATER turn reused the same call id — that turn's
            // own late completion then found nothing, appended a duplicate,
            // and left the first row reading "running" forever.
            if (existing === carried) {
              carriedToolsByCallId.delete(ev.toolCallId);
            } else if (existing === superseded) {
              unresolvedToolsByCallId.delete(ev.toolCallId);
            } else {
              toolsByCallId.delete(ev.toolCallId);
            }
          }
          if (isUnresolved) {
            unresolvedToolsByCallId.set(ev.toolCallId, {
              part: existing,
              turnKey: rowTurnKey,
            });
          }
        } else {
          // Completion without a captured start (replay gap) — still surface it.
          // station#1558: on the turn the event NAMES. An already-emitted turn
          // takes the row; only a completion for the open turn (or one whose
          // turn this window never saw at all) reaches the live buffer, and
          // the fallback is documented at the push below.
          const namedTurnIndex =
            namedTurnKey === undefined
              ? undefined
              : assistantMessageIndexByTurn.get(namedTurnKey);
          const part: MessagePart = {
            type: 'tool-invocation',
            toolCallId: ev.toolCallId,
            sourceEventId: ev.eventId,
            completedAt: ev.createdAt,
            toolName: ev.toolName,
            ...(ev.toolKind !== undefined ? { toolKind: ev.toolKind } : {}),
            purpose: ev.purpose,
            ...(ev.stationDelivery ? { args: ev.stationDelivery } : {}),
            state: derivedState,
            output: ev.output,
            ...(ev.spilledContent ? { contentThreadId: ev.threadId } : {}),
            ...(ev.htmlReply ? { htmlReply: ev.htmlReply } : {}),
            ...(mcpAppPreview ? { mcpAppPreview } : {}),
            ...(claudeArtifactLinkOfEvent(ev)
              ? { claudeArtifact: claudeArtifactLinkOfEvent(ev) }
              : {}),
            ...(stationControlRefusalView(ev.stationControlRefusal)
              ? {
                  stationControlRefusal: stationControlRefusalView(
                    ev.stationControlRefusal,
                  ),
                }
              : {}),
            ...(appearanceProposalReferenceOfEvent(ev)
              ? { appearanceProposal: appearanceProposalReferenceOfEvent(ev) }
              : {}),
            ...(ev.outputReceipt?.truncated
              ? { outputTruncated: true as const }
              : {}),
            error: spillableDisplayText(ev.error),
            cancelled: isCancelled,
            isError,
            ...(policyDenied ? { approvalStatus: 'policy-denied' } : {}),
            ...(text !== undefined ? { result: text } : {}),
          };
          terminalToolsByEventId.set(ev.eventId, part);
          recordStandingCompletion(ev.eventId, isUnresolved);
          if (namedTurnIndex !== undefined) {
            if (!standingUnresolved) messages[namedTurnIndex]!.parts.push(part);
          } else {
            // Either the event names the turn currently being folded, or it
            // names one whose `turn.started` fell outside this bounded window
            // and which therefore has no row to attach to. The open turn is
            // the only surface left; the part carries its own identity.
            turnOpen = true;
            flushText();
            flushReasoning();
            parts.push(part);
          }
          placeToolImages(part, ev);
          // station#1569 (H1): a start-less `unresolved` row is settleable
          // too. The row is on the turn the event named when there was one,
          // otherwise on the open turn this fold just pushed it into.
          if (isUnresolved) {
            unresolvedToolsByCallId.set(ev.toolCallId, {
              part,
              turnKey:
                namedTurnIndex !== undefined
                  ? namedTurnKey
                  : turnKey(turnSessionId, turnIdentity),
            });
          }
        }
        break;
      }
      case 'tool.progress': {
        const existing = toolsByCallId.get(ev.toolCallId);
        if (existing && !standingUnresolved) {
          existing.progressMessage = ev.message;
          if (ev.outputReceipt?.truncated) existing.outputTruncated = true;
        }
        break;
      }
      case 'request.opened': {
        // #3390: one transcript record per request with no tool row to carry
        // it. It sits where the request opened and takes its outcome from
        // `request.resolved`, so an answer given anywhere — this device,
        // another one, a timeout — leaves a trace.
        const openRecord = (
          kind: 'form' | 'decision' | 'url',
          requester: string,
          message: string,
          questions?: string[],
        ) => {
          turnSessionId ??= ev.threadId;
          turnOpen = true;
          flushText();
          flushReasoning();
          const part: MessagePart = {
            type: 'input-request',
            inputRequestRecord: {
              requestId: ev.requestId,
              threadId: ev.threadId,
              eventId: ev.eventId,
              kind,
              requester,
              message: standingUnresolved ? '' : message,
              ...(!standingUnresolved && questions ? { questions } : {}),
              outcome: 'pending',
            },
          };
          parts.push(part);
          openApprovalParts.set(approvalKey(ev.threadId, ev.requestId), {
            part,
            subagent: isSubagentApprovalRequest(ev.payload),
            ...(ev.blocking === false ? { nonblocking: true as const } : {}),
            turnKey: turnKey(ev.threadId, ev.turnId ?? turnIdentity),
          });
          return part;
        };
        // A form is answered with content on its own card, never as a
        // tool's Allow/Deny.
        const form = inputRequestFromRequestEvent(ev);
        if (form) {
          const summary = inputRequestFormRecord(form, ev.payload);
          openRecord(
            'form',
            summary.requester,
            summary.message,
            summary.questions,
          );
          break;
        }
        // A link is opened from its own card too, never allowed in a click.
        const link = inputRequestUrlFromRequestEvent(ev);
        if (link) {
          openRecord('url', link.requester, inputRequestSummary(link.message));
          break;
        }
        const toolName = ev.payload?.toolName ?? ev.payload?.tool;
        // The call an approval is for: the id the adapter reports, or (Codex)
        // the item id its request names. An item id counts only when a call
        // with that id has already started, so it never overrides the name
        // fallback for an adapter whose item ids are not call ids.
        const itemId = ev.payload?.itemId;
        const reportedCallId = ev.payload?.toolCallId;
        const toolCallId =
          typeof reportedCallId === 'string'
            ? reportedCallId
            : typeof itemId === 'string' && toolsByCallId.has(itemId)
              ? itemId
              : reportedCallId;
        // #2316: a request id is answerable only by the session that minted
        // it. A conversation window folds every session in its lineage, and a
        // name-only match could bind one session's open request onto another
        // session's same-named call (or onto the wrong one of two parallel
        // same-named calls) — a card whose buttons answered a request other
        // than the one it sat beside. Bind by the exact call id when the
        // adapter reports one. The name fallback, for adapters that report no
        // id, is confined to the thread whose turn is being folded and never
        // takes a call already awaiting a different request.
        const exact =
          typeof toolCallId === 'string'
            ? toolsByCallId.get(toolCallId)
            : undefined;
        const target =
          typeof toolCallId === 'string'
            ? exact &&
              (toolPartThread.get(exact) ?? ev.threadId) === ev.threadId
              ? exact
              : undefined
            : typeof toolName === 'string' &&
                (turnSessionId === undefined || turnSessionId === ev.threadId)
              ? [...toolsByCallId.values()]
                  .reverse()
                  .find(
                    (part) =>
                      part.toolName === toolName &&
                      !(
                        part.needsApproval === true &&
                        part.approvalId !== undefined &&
                        part.approvalId !== ev.requestId
                      ),
                  )
              : undefined;
        if (target) {
          bindApproval(target, ev);
        } else if (
          ev.requestType === 'approval' ||
          ev.requestType === 'permission'
        ) {
          // An approval bound to no call (Codex reports no call identity; a
          // subagent's call has no row here) records on its own part.
          const named = toolRequestDisplayName(
            toolRequestFromPayload(ev.payload).toolName,
          );
          const record = openRecord(
            'decision',
            named || 'A tool call',
            ev.title,
          );
          // Remembered for the call that has not started yet: by the id the
          // request names when it names one, else by the tool's name.
          const early =
            typeof reportedCallId === 'string'
              ? reportedCallId
              : typeof itemId === 'string'
                ? itemId
                : undefined;
          if (early !== undefined || typeof toolName === 'string')
            unboundApprovals.set(approvalKey(ev.threadId, ev.requestId), {
              ev,
              part: record,
              callId: early,
            });
        }
        break;
      }
      case 'request.resolved': {
        const key = approvalKey(ev.threadId, ev.requestId);
        // The request's own card first — its turn may already be emitted.
        const target =
          openApprovalParts.get(key)?.part ?? approvalTargets.get(ev.requestId);
        openApprovalParts.delete(key);
        if (target?.inputRequestRecord) {
          Object.assign(
            target.inputRequestRecord,
            inputRequestSettlement(target.inputRequestRecord.kind, ev),
          );
        } else if (target) {
          target.needsApproval = false;
          if (ev.status === 'approved') target.approvalStatus = 'user-approved';
          else if (ev.status === 'denied') {
            target.approvalStatus = 'user-denied';
            // #6170: a denied call never runs; the denial ends it.
            target.completedAt ??= ev.createdAt;
          } else {
            retireApprovalCard(target, ev.createdAt);
            if (ev.status === 'expired') target.approvalStatus = 'expired';
          }
        }
        break;
      }
      case 'runtime.error': {
        if (isDeferredRetriableTurnError(ev)) break;
        turnSessionId ??= ev.threadId;
        // Surface errors inline rather than letting a failed turn render blank.
        turnOpen = true;
        flushText();
        flushReasoning();
        parts = appendRuntimeErrorPart(parts, ev.message, ev.code);
        break;
      }
      case 'turn.aborted': {
        const revoked = turnKey(ev.threadId, ev.turnId);
        if (revoked && !standingUnresolved) revokedAnswerTurns.add(revoked);
        turnSessionId ??= ev.threadId;
        adoptTerminalIdentity(ev.turnId);
        turnSeenInPart = false;
        turnAnswerEligible = false;
        stamp(ev.createdAt);
        flushText();
        const initiator = stopInitiators.get(
          turnKey(ev.threadId, ev.turnId) ?? '',
        );
        const by = ev.recoveryTerminal
          ? 'restart'
          : initiator === 'user'
            ? 'person'
            : initiator;
        if (
          ev.reason &&
          !ev.recoveryTerminal &&
          !(options.markEndedTurns && parts.length === 0)
        )
          parts.push({
            type: 'text',
            text: `_${stoppedTurnReason(ev.reason, by) ?? TURN_CANCELED_LABEL}_`,
          });
        emitAssistantTurn(true, 'aborted', { reason: ev.reason, by });
        break;
      }
      case 'turn.completed': {
        turnSessionId ??= ev.threadId;
        adoptTerminalIdentity(ev.turnId);
        const failure = acpCompletionFailureMessage(ev);
        turnAnswerEligible = !failure && ev.finishReason !== 'cancelled';
        stamp(ev.createdAt);
        // station#1182: some adapters (e.g. Claude — see
        // claude-adapter-events.ts) only learn the runtime-reported model
        // once the turn's API response has arrived, so turn.completed can
        // carry a value turn.started did not have yet.
        if (typeof ev.metadata?.reportedModel === 'string') {
          turnReportedModel = ev.metadata.reportedModel;
        }
        // #2300: reconcile the authoritative `outputText` against ALL text
        // this turn already emitted — the text parts flushed around its tool
        // rows plus the open buffer — the rule the live path applies
        // (`src-ui/src/hooks/orchestration/assistantTurn.ts`'s
        // `finalizeAssistantTurn`, whose `receivedText` is every text part
        // joined):
        // - equal: everything is already rendered; adopt nothing;
        // - a strict extension (including "nothing streamed at all"): only
        //   the missing suffix is new — a reconnect gap, or text an engine
        //   reported only in its terminal — and it is appended where the
        //   live path's `upsertTextPart` puts it.
        // Comparing against `textBuf` alone (the text after the LAST tool
        // row) duplicated every turn whose `outputText` is its whole text
        // (Muse) that wrote text before a tool: `outputText` ends with that
        // tail, so the tail was replaced with the whole turn.
        const emittedText =
          parts
            .filter((p) => p.type === 'text')
            .map((p) => p.text ?? '')
            .join('') + textBuf;
        // An `outputText` stored out of line is not known here: reconciling
        // against its preview would cut a streamed reply to the preview. The
        // streamed text stands; only a turn that streamed nothing shows the
        // preview, marked as partial.
        // #4266: a window that holds only this turn's tail (its prompt was
        // added out of range) has seen a suffix of the text; the rest is in
        // the events still to load. Adopting `outputText` here repeated
        // the text the window shows and pulled the missing middle to the
        // bottom of the turn.
        const seenInPart = turnSeenInPart;
        turnSeenInPart = false;
        const outputText =
          seenInPart || typeof ev.outputText !== 'string'
            ? undefined
            : ev.outputText;
        if (
          !seenInPart &&
          outputText === undefined &&
          ev.outputText &&
          !emittedText
        ) {
          textBuf = spillableDisplayText(ev.outputText) ?? '';
          if (isRuntimeEventContentRef(ev.outputText))
            pendingSpilledText = { threadId: ev.threadId, ref: ev.outputText };
        }
        if (outputText && outputText !== emittedText) {
          if (
            // A window whose text is all a suffix of `outputText`, with text
            // before the last tool row, has missed the turn's start (an older
            // server marks no gap). Replacing the tail would repeat the text
            // before the tool row; adopt nothing.
            emittedText.length > textBuf.length &&
            outputText.endsWith(emittedText)
          ) {
            // Nothing to adopt.
          } else if (outputText.startsWith(emittedText)) {
            textBuf += outputText.slice(emittedText.length);
          } else if (
            // Otherwise the pre-#2300 fallback, unchanged: an engine whose
            // `outputText` is only its FINAL answer (Claude) replaces a
            // streamed tail it starts or ends with. The live path keeps what
            // it streamed in this case; that divergence predates #2300.
            textBuf &&
            (outputText.startsWith(textBuf) || outputText.endsWith(textBuf))
          ) {
            textBuf = outputText;
          }
        }
        if (failure) {
          flushText();
          parts.push(runtimeErrorPart(failure));
        }
        emitAssistantTurn(
          true,
          failure ? undefined : 'completed',
          undefined,
          // The engine stopped at its output limit: the reply is incomplete.
          !failure && ev.finishReason === 'max-tokens'
            ? 'max-tokens'
            : undefined,
        );
        break;
      }
      case 'session.configured': {
        // station#1182: no chat content, but persist a session-level
        // reported-model fallback (e.g. Codex/ACP report it here, not
        // per-turn) so a turn.started that carries none still has one.
        //
        // station#1182 fix round: a model switch can arrive here as either
        // the top-level `model` field (Codex's #903 restatement republishes
        // session.configured with `model` but no `metadata` at all) or
        // `metadata.effectiveModel`. Either signal moving without a fresh
        // `reportedModel` alongside it must invalidate the carried-forward
        // fallback rather than let a prior generation's value survive.
        const sessionModel =
          typeof ev.metadata?.effectiveModel === 'string'
            ? ev.metadata.effectiveModel
            : typeof ev.model === 'string'
              ? ev.model
              : undefined;
        const sessionReportedModelFromEvent =
          typeof ev.metadata?.reportedModel === 'string'
            ? ev.metadata.reportedModel
            : undefined;
        noteModelGeneration(sessionModel, sessionReportedModelFromEvent);
        break;
      }
      case 'extension.notification':
        emitTranscriptMarker(ev);
        break;
      case 'model.rerouted':
        // A quiet marker line, placed like an extension marker: after the
        // turn it happened in.
        holdOrPushMarker(
          ev,
          modelReroutedMarkerText(ev),
          ev.childWorkId
            ? undefined
            : {
                modelReroute: {
                  sessionId: ev.threadId,
                  ...(ev.turnId ? { turnId: ev.turnId } : {}),
                  scope: ev.scope,
                },
              },
        );
        break;
      case 'runtime.warning': {
        // An in-place engine rewind: a marker where it happened. The turns it
        // hid stay in the transcript, marked `rewound` below.
        const rewound = sessionRewoundMarker(ev);
        if (rewound) holdOrPushMarker(ev, rewound.text);
        // A late one names no turns it hid; its marker is all there is.
        const late = sessionRewoundLateMarker(ev);
        if (late) holdOrPushMarker(ev, late);
        if (
          ev.code === TURN_COMPLETED_AFTER_INTERRUPTION_CODE ||
          ev.code === PARALLEL_WRITER_WARNING_CODE
        )
          holdOrPushMarker(ev, {
            betweenTurns: ev.message,
            duringTurn: ev.message,
          });
        break;
      }
      case 'session.exited':
        // The turn row itself is unchanged (it is still emitted as it
        // stands at the end); only its held markers are now owed a place.
        if (turnOpen && (!turnSessionId || turnSessionId === ev.threadId))
          openTurnSessionExited = true;
        break;
      case 'session.state-changed': {
        // Closing the stream does not supply an outcome or a Continue action.
        // If a real terminal arrived later, let it finish the original row.
        if (ev === observationLoss && ev.turnObservationLost) {
          if (
            turnOpen &&
            turnSessionId === ev.threadId &&
            (!turnIdentity ||
              turnIdentity === ev.turnObservationLost.providerTurnId)
          )
            emitAssistantTurn();
          const label = TURN_OBSERVATION_LOST_MESSAGE;
          pushTranscriptMarker(
            ev,
            { betweenTurns: label, duringTurn: label },
            false,
          );
          const row = messages[messages.length - 1]!;
          row.metadata = {
            ...row.metadata,
            sessionId: ev.threadId,
            turnId: ev.turnObservationLost.providerTurnId,
            turnObservationLost: true,
          };
          break;
        }
        // station#4080 slice 1 (review round 1, M3): gate on
        // `interruptedTurnBoundary` — a field documented as written ONLY by
        // the boot-time interrupted-turn consumer — rather than on the
        // (sessionState, transitionReason, transitionSource) vocabulary
        // triple those fields also carry. That triple is ordinary enum
        // vocabulary a future generic transition could legitimately
        // reproduce for an unrelated reason; this field cannot be minted by
        // anything else, so a fabricated triple with no field renders no
        // banner. Other state transitions carry no chat content.
        if (!ev.interruptedTurnBoundary?.boundaryId) {
          break;
        }
        turnSessionId ??= ev.threadId;
        stamp(ev.createdAt);
        // Close out any partial assistant output the crash left open BEFORE
        // the banner, so the banner reads after what the user actually saw
        // — not before it.
        if (turnOpen) emitAssistantTurn();
        if (standingUnresolved) break;
        // Closing the turn cleared its time; the notice keeps its own. Readers
        // that merge rows by time place a row without one after all others.
        stamp(ev.createdAt);
        pushMessage('user', [
          {
            type: 'text',
            text: `[SYSTEM_EVENT] [TURN_INTERRUPTED] ${ev.reason ?? TURN_INTERRUPTED_MESSAGE}`,
          },
        ]);
        const bannerRow = messages[messages.length - 1]!;
        bannerRow.metadata = {
          ...bannerRow.metadata,
          interruptedTurnBoundaryId: ev.interruptedTurnBoundary.boundaryId,
        };
        break;
      }
      default:
        // session.started/exited, token-usage.*, tool.progress, request.*,
        // flow.*, policy.* carry no chat content — ignored. (State-change receipts are handled above.)
        break;
    }
    // A run of content no `turn.started` opened (an engine's history replay
    // persisted turn-less, or a window that begins mid-turn) would otherwise
    // be emitted with no timestamp, and readers that merge rows by timestamp
    // then cannot place it. It takes the time of the event that opened it;
    // a turn that did start keeps that start (or its terminal) time.
    if (turnOpen && turnTimestamp === undefined) stamp(ev.createdAt);
  };

  const finish = () => {
    if (turnOpen) {
      const live = options.liveOpenTurn;
      if (
        live &&
        !openTurnSessionExited &&
        turnSessionId === live.threadId &&
        turnIdentity === live.turnId
      ) {
        for (const part of toolsByCallId.values()) {
          if (
            part.state === 'call' &&
            part.toolCallId &&
            !part.cancelled &&
            part.approvalStatus !== 'user-denied' &&
            part.approvalStatus !== 'policy-denied'
          ) {
            part.state = live.runningCallIds.has(part.toolCallId)
              ? 'running'
              : 'outcome-unknown';
          }
        }
      }
      // Another turn's failure is news now, not when the open one ends.
      emitAssistantTurn(
        openTurnSessionExited ||
          heldMarkers.some((held) => held.ev.method === 'runtime.error'),
      );
    }
    return messages.map((projected) => {
      const message =
        projected.metadata?.turnId &&
        rewoundTurns.has(
          turnKey(projected.metadata.sessionId, projected.metadata.turnId) ??
            '',
        )
          ? {
              ...projected,
              metadata: { ...projected.metadata, rewound: true as const },
            }
          : projected;
      if (
        message.role !== 'assistant' ||
        !message.metadata?.turnId ||
        !revokedAnswerTurns.has(
          turnKey(message.metadata.sessionId, message.metadata.turnId) ?? '',
        )
      ) {
        return message;
      }
      const {
        answerEligible: _eligible,
        provenance: _provenance,
        ...metadata
      } = message.metadata;
      return { ...message, metadata };
    });
  };
  return { append, finish };
}
