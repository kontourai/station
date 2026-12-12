import type { TurnChangedFiles } from '@kontourai/station-contracts/turn-changed-files';
import type { PendingApprovalRequest } from '../../hooks/orchestration/pendingRequestRows';
import type { ChildTranscriptRow } from './transcript-child-work';
import type { TranscriptTurnLandmark } from './transcriptTurnLandmarks';
import { firstNewEvent, type VisitEvents } from './useTurnVisit';

export interface TurnWorkState {
  previousVisit?: Parameters<typeof firstNewEvent>[1];
  rows: readonly ChildTranscriptRow[];
  events: VisitEvents;
  ready: boolean;
  requests: readonly PendingApprovalRequest[];
  partial: boolean;
  loading: boolean;
  loadEarlier?: () => Promise<void>;
  revision: number;
}

export function workTurns(
  landmarks: readonly TranscriptTurnLandmark[],
  rows: TurnWorkState['rows'],
) {
  return landmarks.map((mark, index) => {
    const prompt = rows[mark.rowIndex];
    const sessionId =
      prompt?.kind === 'message:user' ? prompt.message.sessionId : undefined;
    const replies = rows
      .slice(mark.rowIndex + 1, mark.endRowIndex)
      .filter(
        (row) =>
          row.kind === 'message:assistant' &&
          row.message.sessionId === sessionId &&
          row.message.turnId === mark.turnId,
      );
    return { mark, index, sessionId, reply: replies[0]?.id };
  });
}

export function newDestination(
  work: TurnWorkState,
  turns: ReturnType<typeof workTurns>,
) {
  const first = firstNewEvent(work.events, work.previousVisit);
  if (!first || first === 'missing') return first;
  const { event, promptId } = first;
  const candidates = turns.filter(
    (item) =>
      item.sessionId === event.threadId && item.mark.turnId === event.turnId,
  );
  // A call can finish after a steer but update the tool in the earlier reply.
  if (event.method === 'tool.completed') {
    for (const { mark, index } of candidates) {
      for (let i = mark.rowIndex + 1; i < mark.endRowIndex; i++) {
        const row = work.rows[i];
        if (
          row.kind === 'message:assistant' &&
          row.message.sessionId === event.threadId &&
          row.message.contentParts?.some(
            (p) => p.sourceEventId === event.eventId,
          )
        )
          return { index, row: row.id };
      }
    }
  }
  const turn = candidates.find(({ mark }) => {
    const prompt = work.rows[mark.rowIndex];
    if (prompt.kind !== 'message:user') return false;
    const source = prompt.message.sourceEventId;
    return source && promptId ? source === promptId : candidates.length === 1;
  });
  if (!turn) return 'missing';
  const row = event.method === 'turn.started' ? turn.mark.rowId : turn.reply;
  return row ? { index: turn.index, row } : 'missing';
}

export type WorkItem = ReturnType<typeof workTurns>[number] & {
  changes?: TurnChangedFiles;
};

// Prompts added by steering share the original execution's checkpoint.
export function checkpointTurns(turns: readonly WorkItem[]) {
  const seen = new Set<string>();
  return turns.filter(({ sessionId, mark }) => {
    if (!sessionId || !mark.turnId) return true;
    const key = JSON.stringify([sessionId, mark.turnId]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// A rename continues the old file. A delete closes its history so that a
// later creation at the same path starts a separate chain.
export function fileHistories(items: readonly WorkItem[]) {
  type History = {
    id: string;
    path: string;
    names: Set<string>;
    items: Set<WorkItem>;
  };
  const histories: History[] = [];
  const live = new Map<string, History>();
  for (const item of items) {
    if (item.changes?.status !== 'available') continue;
    for (const file of item.changes.files) {
      const old = file.previousPath ?? file.path;
      let history = file.status === 'added' ? undefined : live.get(old);
      if (!history) {
        history = {
          id: JSON.stringify([item.mark.rowId, old, file.path]),
          path: file.path,
          names: new Set(),
          items: new Set(),
        };
        histories.push(history);
      }
      history.items.add(item);
      history.names.add(old);
      history.names.add(file.path);
      history.path = file.path;
      live.delete(old);
      if (file.status !== 'deleted') live.set(file.path, history);
    }
  }
  return histories;
}
