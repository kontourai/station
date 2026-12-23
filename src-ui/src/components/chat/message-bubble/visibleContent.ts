import { isSupportedTurnProvenanceEnvelope } from '@kontourai/station-contracts/turn-provenance';
import { abortReasonForDisplay } from '@kontourai/station-shared/conversation-message';
import { EXTENSION_TRANSCRIPT_MARKER_PART_TYPE } from '@kontourai/station-shared/extension-transcript-markers';
import {
  FORCED_STOP_REASON,
  STALL_FORCED_STOP_REASON,
  TURN_ENGINE_ENDED_CONTINUE_PROMPT,
  TURN_ENGINE_ENDED_MESSAGE,
  TURN_INTERRUPTED_MESSAGE,
  turnInterruptedContinueBoundaryId,
} from '@kontourai/station-shared/runtime-event-projection';
import type { ChatMessage } from '../../../types';
import { WORK_STATUS_WORDS } from '../../../utils/work-status-words';
import {
  isToolCallPart,
  type RunBlock,
  splitToolCallRuns,
  type ToolCallLike,
} from '../tool-call-runs';
import { useTranscriptChildBlocks } from '../transcript-child-work';

type TranscriptPart = NonNullable<ChatMessage['contentParts']>[number];

export interface VisibleContentOptions {
  /** The reader's reasoning setting: hidden reasoning is not content. */
  showReasoning: boolean;
}

const NO_APP_TOOLS: ReadonlySet<string> = new Set();

/**
 * Whether one transcript part draws anything in an assistant bubble. This is
 * the one rule the settled row (`MessageBubble`/`MessageContent`) and the
 * streaming row (`StreamingMessage`) share, so a bubble never renders as a
 * header with nothing under it in either phase.
 */
function partHasVisibleContent(
  part: TranscriptPart,
  { showReasoning }: VisibleContentOptions,
): boolean {
  if (isToolCallPart(part)) return true;
  switch (part.type) {
    case 'text':
      return Boolean(part.content?.trim());
    case 'reasoning':
      return showReasoning && Boolean(part.content?.trim());
    case 'file':
      return true;
    case 'ui-block':
      return Boolean(part.uiBlock);
    case 'input-request':
      return Boolean(part.inputRequestRecord);
    default:
      return false;
  }
}

/** Block-level form: tool runs, published replies and subagents always draw. */
export function blockHasVisibleContent<P extends ToolCallLike>(
  block: RunBlock<P> | { type: 'subagent' },
  options: VisibleContentOptions,
): boolean {
  if (block.type !== 'content-part') return true;
  return partHasVisibleContent(block.part as TranscriptPart, options);
}

/**
 * The settled row's answer to "is there anything to show?", including the
 * subagent cards the transcript attaches to this row's turn. Reasoning counts
 * when the reader shows it: a settled reasoning-only row keeps a collapsed
 * disclosure rather than an empty bubble.
 */
export function useHasVisibleTranscriptContent(
  contentParts: readonly TranscriptPart[] | undefined,
  textContent: string,
  options: VisibleContentOptions,
): boolean {
  const parts: TranscriptPart[] = contentParts?.length
    ? [...contentParts]
    : textContent
      ? [{ type: 'text', content: textContent }]
      : [];
  // App-tool classification only decides which tool calls become published
  // replies; both draw, so visibility does not depend on it.
  const blocks = useTranscriptChildBlocks(
    splitToolCallRuns(parts, NO_APP_TOOLS),
  );
  return blocks.some((block) => blockHasVisibleContent(block, options));
}

/**
 * The one line an ended assistant row with nothing to draw shows: how its
 * turn ended. `turnEnded` comes from the turn's terminal event; a row from
 * an older path may carry only its provenance envelope. Undefined while the
 * turn is open, so a starting turn never draws an empty card.
 */
export function endedTurnMarker(
  msg: Pick<ChatMessage, 'turnEnded' | 'provenance'>,
): 'No reply' | typeof WORK_STATUS_WORDS.canceled | undefined {
  const outcome =
    msg.turnEnded ??
    (isSupportedTurnProvenanceEnvelope(msg.provenance)
      ? msg.provenance.outcome
      : undefined);
  if (outcome === 'aborted') return WORK_STATUS_WORDS.canceled;
  return outcome === 'completed' ? 'No reply' : undefined;
}

/** A stop with no reason worth showing: the person's own Stop. */
const PLAIN_STOP_REASONS = new Set([
  'interrupted',
  'stopped',
  'cancelled',
  'canceled',
]);

/** Short lines for the stop reasons engines and Station write as tokens. */
const STOP_REASON_LINES: Record<string, string> = {
  'engine-restarted': 'The agent restarted',
  'engine-ended-before-start': 'The agent exited before starting',
  superseded: 'Replaced by a newer message',
  [TURN_INTERRUPTED_MESSAGE]: 'Station restarted mid-turn',
};

/**
 * Who stopped the turn: Station's record, or, for a forced Stop from before
 * that record existed, the reason the forced Stop wrote (the plain one is
 * only ever the person's).
 */
function stoppedBy(
  msg: Pick<ChatMessage, 'turnStoppedBy'>,
  reason: string | undefined,
): ChatMessage['turnStoppedBy'] {
  if (msg.turnStoppedBy) return msg.turnStoppedBy;
  if (reason === FORCED_STOP_REASON) return 'person';
  if (reason === STALL_FORCED_STOP_REASON) return 'stall';
  return undefined;
}

/**
 * Why a stopped turn with nothing to show stopped, when it was not the
 * person's own Stop: a second line under "Stopped". Station's own record of
 * who stopped it wins; otherwise the engine's reason, as a known short line
 * or as written, cut to one line (its full text is the tooltip).
 */
export function endedTurnStopDetail(
  msg: Pick<ChatMessage, 'turnEnded' | 'turnEndedReason' | 'turnStoppedBy'>,
): { text: string; title?: string } | undefined {
  if (msg.turnEnded !== 'aborted') return;
  const reason = abortReasonForDisplay(msg.turnEndedReason?.trim());
  const by = stoppedBy(msg, reason);
  if (by === 'person') return;
  const text =
    by === 'stall'
      ? 'No progress for too long'
      : by === 'restart'
        ? 'Station restarted mid-turn'
        : reason && !PLAIN_STOP_REASONS.has(reason)
          ? (STOP_REASON_LINES[reason] ?? reason)
          : undefined;
  if (!text) return;
  // A reason with no short line of its own is the tooltip, in full.
  return reason &&
    reason !== text &&
    !PLAIN_STOP_REASONS.has(reason) &&
    !(reason in STOP_REASON_LINES)
    ? { text, title: reason }
    : { text };
}

/**
 * The reason an interrupted-turn notice (`[SYSTEM_EVENT] [TURN_INTERRUPTED]
 * <reason>`, written by recovery) carries, or undefined for any other text.
 */
export function interruptionNoticeReason(
  content: string | undefined,
): string | undefined {
  return /^\[SYSTEM_EVENT\]\s*\[TURN_INTERRUPTED\]\s*([\s\S]*)$/.exec(
    content ?? '',
  )?.[1];
}

/**
 * What the transcript's marker says for an interruption notice, from the
 * reason recovery stored. The two reasons Station writes each get a short
 * label for what happened: its own restart (boot recovery settles a turn
 * whose Station process ended), or the engine ending under a Station that
 * kept running. Any other stored reason is not restated as either: the
 * marker says only that the work was interrupted and keeps the stored text
 * as its folded detail.
 */
export function interruptionMarker(reason: string | undefined): {
  label: string;
  note?: string;
  detail?: string;
} {
  const stored = reason?.trim();
  if (!stored || stored === TURN_INTERRUPTED_MESSAGE)
    return { label: 'Interrupted when Station restarted' };
  if (stored === TURN_ENGINE_ENDED_MESSAGE)
    return {
      label: 'Interrupted when the agent exited',
      note: 'Nothing is running now.',
    };
  return { label: 'Interrupted', detail: stored };
}

/**
 * What the transcript says in place of the prompt Continue sent after an
 * interruption, or undefined for any other row. The prompt is Station's fixed
 * text whoever pressed Continue, so it is never drawn as a typed message.
 * This device's own send is known by its key before the turn is recorded.
 */
function interruptedContinuationNote(
  msg: Pick<
    ChatMessage,
    | 'role'
    | 'content'
    | 'clientId'
    | 'turnInterruptedContinuation'
    | 'stationRestartContinuation'
  >,
): { label: string; summary: string } | undefined {
  if (msg.role !== 'user') return;
  if (
    !msg.turnInterruptedContinuation &&
    !msg.stationRestartContinuation &&
    turnInterruptedContinueBoundaryId(msg.clientId) === undefined
  )
    return;
  return {
    // The engine-ended prompt is sent when Station kept running.
    label:
      msg.content?.trim() === TURN_ENGINE_ENDED_CONTINUE_PROMPT
        ? 'Continued after the agent exited'
        : 'Continued after restart',
    // Station wrote the prompt either way. It says so, and says when it
    // also pressed Continue itself (#4512).
    summary: msg.stationRestartContinuation
      ? 'Station continued this work and asked the agent to check it first'
      : 'Station asked the agent to check its work first',
  };
}

/**
 * The marker for a message Station sent into the chat itself, or undefined
 * for any other row: the prompt Continue sends, a check-back the agent
 * scheduled, or the continuation after the engine ran out of memory. Each is
 * sent as the person and written by nobody, so none is drawn as a message
 * the person typed: the pill names it and the line under it says what
 * Station sent, with the text itself folded behind that line.
 */
export function stationSentNote(
  msg: Pick<
    ChatMessage,
    | 'role'
    | 'content'
    | 'clientId'
    | 'turnInterruptedContinuation'
    | 'stationRestartContinuation'
    | 'stationCheckBack'
    | 'stationMemoryContinuation'
  >,
): { kind: 'continued' | 'note'; label: string; summary: string } | undefined {
  const continued = interruptedContinuationNote(msg);
  if (continued) return { kind: 'continued', ...continued };
  if (msg.role !== 'user') return;
  if (msg.stationMemoryContinuation)
    return {
      kind: 'continued',
      label: 'Continued after running out of memory',
      summary: 'Station asked the agent to pick up where it stopped',
    };
  if (msg.stationCheckBack)
    return {
      kind: 'note',
      label: 'Scheduled check-back',
      summary: 'Station sent the agent the note it scheduled',
    };
  return;
}

/**
 * Whether the transcript draws this row as one of Station's own marker lines
 * rather than a message: an engine fact (compacted, rewound), an
 * interruption notice, or a message Station sent itself. The row after one
 * does not open with a rule of its own (`transcriptChangeFacts`).
 */
export function isStationMarkerRow(
  msg: Pick<
    ChatMessage,
    | 'role'
    | 'content'
    | 'contentParts'
    | 'clientId'
    | 'turnId'
    | 'interruptedTurnBoundaryId'
    | 'turnInterruptedContinuation'
    | 'stationRestartContinuation'
    | 'stationCheckBack'
    | 'stationMemoryContinuation'
  >,
): boolean {
  if (
    msg.contentParts?.some(
      (part) => part.type === EXTENSION_TRANSCRIPT_MARKER_PART_TYPE,
    )
  )
    return true;
  if (msg.role !== 'user') return false;
  if (stationSentNote(msg) !== undefined) return true;
  // An interruption notice, decided from what the row records before its
  // text is read: this runs over every row whenever the list changes, and a
  // long prompt's text must not be read to learn it is a prompt. A notice
  // names its interruption; a row that belongs to a turn is that turn's
  // prompt, never a notice. Only a row with neither is read.
  if (msg.interruptedTurnBoundaryId !== undefined) return true;
  if (msg.turnId !== undefined) return false;
  return interruptionNoticeReason(msg.content) !== undefined;
}

/**
 * Drops the restart notice recovery writes after a turn Station's restart
 * cut off (`[SYSTEM_EVENT] [TURN_INTERRUPTED] …`) when the row just above it
 * already says so: an empty row reads "Stopped / Station restarted mid-turn",
 * or a legacy row contains the notice text. Partial answers retain their
 * separate notice without appending recovery text to the answer. A dropped
 * notice's interrupted-turn boundary moves to the row that now says it, so
 * that row can offer Continue.
 *
 * The notice is also dropped when the recorded turn right after it is its
 * own continuation: that row's marker ("Continued after restart") states
 * both facts, so the transcript shows one marker, not two. Only a notice
 * with one of Station's two known reasons folds this way; any other stored
 * reason keeps its own row.
 */
export function withoutRepeatedRestartNotice<
  M extends Pick<
    ChatMessage,
    | 'role'
    | 'content'
    | 'contentParts'
    | 'turnEnded'
    | 'turnEndedReason'
    | 'turnStoppedBy'
    | 'interruptedTurnBoundaryId'
    | 'turnInterruptedContinuation'
    | 'stationRestartContinuation'
  >,
>(messages: readonly M[]): M[] {
  const kept: M[] = [];
  messages.forEach((message, index) => {
    const notice =
      message.role === 'user'
        ? interruptionNoticeReason(message.content)
        : undefined;
    const next = messages[index + 1];
    if (
      notice !== undefined &&
      interruptionMarker(notice).detail === undefined &&
      next?.role === 'user' &&
      (next.turnInterruptedContinuation || next.stationRestartContinuation)
    )
      return;
    const previous = messages[index - 1];
    const repeated =
      notice !== undefined &&
      previous?.role === 'assistant' &&
      (endedTurnStopDetail(previous)?.text === 'Station restarted mid-turn' ||
        Boolean(notice.trim() && previous.content?.includes(notice.trim())));
    if (!repeated) {
      kept.push(message);
      return;
    }
    // An assistant row is never dropped, so it is the last one kept.
    if (message.interruptedTurnBoundaryId)
      kept[kept.length - 1] = {
        ...previous,
        interruptedTurnBoundaryId: message.interruptedTurnBoundaryId,
      };
  });
  return kept;
}

/**
 * Whether the row has answer text: the server's Basis read answers only a
 * turn whose row has non-empty text other than a runtime error
 * (`answerOnly` in session-query-module.ts), so a row without any gets no
 * Basis chip rather than one that can only read 404.
 */
export function hasAnswerText(
  msg: Pick<ChatMessage, 'content' | 'contentParts'>,
): boolean {
  if (!msg.contentParts?.length) return Boolean(msg.content?.trim());
  return msg.contentParts.some(
    (part) =>
      part.type === 'text' &&
      part.runtimeError !== true &&
      Boolean(part.content?.trim()),
  );
}
