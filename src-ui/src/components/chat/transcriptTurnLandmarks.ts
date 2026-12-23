import { compactTurnText } from '../../hooks/orchestration/replay/timeline';
import type { ChatMessage } from '../../types';
import { stationSentNote } from './message-bubble/visibleContent';
import type { ChildTranscriptRow } from './transcript-child-work';

/**
 * At most one per turn, and only a state the row model already carries:
 * `failed` is the durable projection's own `runtimeError` part marker on a
 * reply row; `subagent` is a standalone sub-agent row the transcript renders
 * inside the turn. A recorded unknown outcome takes precedence over both.
 */
export type TranscriptTurnMarker = 'unknown' | 'failed' | 'subagent';

/** One user turn of the live transcript, located in the full row model. */
export interface TranscriptTurnLandmark {
  /** The user row's transcript key, which the virtualizer can reveal. */
  readonly rowId: string;
  readonly turnId?: string;
  /** The user row's position among all transcript rows, mounted or not. */
  readonly rowIndex: number;
  /** One past the last row this turn owns. */
  readonly endRowIndex: number;
  readonly prompt: string;
  /** The opening of the turn's first reply, when it has one yet. */
  readonly reply?: string;
  readonly marker?: TranscriptTurnMarker;
}

const PROMPT_EXCERPT = 140;
const REPLY_EXCERPT = 160;

function textOf(message: ChatMessage): string | undefined {
  if (message.content.trim()) return message.content;
  return message.contentParts?.find(
    (part) => part.type === 'text' && part.content?.trim(),
  )?.content;
}

function rowFailed(row: ChildTranscriptRow): boolean {
  return (
    row.kind === 'message:assistant' &&
    (row.message.contentParts ?? []).some((part) => part.runtimeError === true)
  );
}

/**
 * The transcript's user turns, derived from the whole row model rather than
 * from mounted rows: a virtualized transcript mounts only the rows near the
 * reader, and every turn still needs its place on the rail.
 */
export function transcriptTurnLandmarks(
  rows: readonly ChildTranscriptRow[],
  previous?: {
    rows: readonly ChildTranscriptRow[];
    landmarks: readonly TranscriptTurnLandmark[];
  },
): readonly TranscriptTurnLandmark[] {
  // Reuse only turns whose following prompt also survived. Removing that
  // prompt could merge its replies into the preceding turn.
  let start = 0;
  const landmarks: TranscriptTurnLandmark[] = [];
  if (previous) {
    let prefix = 0;
    while (prefix < rows.length && rows[prefix] === previous.rows[prefix])
      prefix++;
    for (const landmark of previous.landmarks) {
      if (landmark.endRowIndex >= prefix) break;
      landmarks.push(landmark);
      start = landmark.endRowIndex;
    }
  }
  let open:
    | {
        rowId: string;
        turnId?: string;
        rowIndex: number;
        prompt: string;
        reply?: string;
        marker?: TranscriptTurnMarker;
        sessionId?: string;
      }
    | undefined;
  const close = (endRowIndex: number) => {
    if (!open) return;
    landmarks.push({
      rowId: open.rowId,
      ...(open.turnId ? { turnId: open.turnId } : {}),
      rowIndex: open.rowIndex,
      endRowIndex,
      prompt: open.prompt,
      ...(open.reply ? { reply: open.reply } : {}),
      ...(open.marker ? { marker: open.marker } : {}),
    });
  };
  for (let index = start; index < rows.length; index++) {
    const row = rows[index]!;
    if (row.kind === 'message:user') {
      // A `[SYSTEM_EVENT]` row is Station's notice about the turn before it
      // (an interruption, a failed turn), stored with a user role. It is not
      // a turn, so it opens none and stays with the turn it reports on.
      if (row.message.content.startsWith('[SYSTEM_EVENT]')) continue;
      close(index);
      open = {
        rowId: row.id,
        turnId: row.message.turnId,
        rowIndex: index,
        // A turn Station started itself (a check-back, a continuation) is
        // named as its marker names it, not by the prompt Station sent.
        prompt:
          stationSentNote(row.message)?.label ??
          compactTurnText(textOf(row.message), PROMPT_EXCERPT) ??
          (row.message.attachments?.length ? 'Attachment' : 'Empty message'),
        sessionId: row.message.sessionId,
      };
      continue;
    }
    if (!open) continue;
    if (row.kind === 'subagent') {
      open.marker ??= 'subagent';
      continue;
    }
    if (
      row.kind === 'message:system' &&
      row.message.turnObservationLost &&
      row.message.turnId === open.turnId &&
      (!open.sessionId || open.sessionId === row.message.sessionId)
    )
      open.marker = 'unknown';
    if (rowFailed(row) && open.marker !== 'unknown') open.marker = 'failed';
    if (!open.reply && row.kind === 'message:assistant')
      open.reply = compactTurnText(textOf(row.message), REPLY_EXCERPT);
  }
  close(rows.length);
  return landmarks;
}

/**
 * The turn that owns row `rowIndex`: the last landmark starting at or before
 * it. Rows before the first user turn belong to the first turn.
 */
export function turnIndexForRow(
  landmarks: readonly TranscriptTurnLandmark[],
  rowIndex: number,
): number {
  let low = 0;
  let high = landmarks.length - 1;
  let found = 0;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (landmarks[middle]!.rowIndex <= rowIndex) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found;
}
