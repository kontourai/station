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
  const turn = turns.find(
    (item) =>
      item.sessionId === first.threadId && item.mark.turnId === first.turnId,
  );
  if (!turn) return 'missing';
  const row = first.method === 'turn.started' ? turn.mark.rowId : turn.reply;
  return row ? { index: turn.index, row } : 'missing';
}

export type WorkItem = ReturnType<typeof workTurns>[number] & {
  changes?: TurnChangedFiles;
};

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
