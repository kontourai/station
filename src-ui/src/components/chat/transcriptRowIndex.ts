import type { ChildTranscriptRow } from './transcript-child-work';

export interface TranscriptRowIndex {
  readonly keys: readonly string[];
  readonly indexOf: (key: string) => number;
  readonly byId: ReadonlyMap<string, number>;
  readonly firstAssistantRows: ReadonlySet<number>;
}

// A text or tool update can change a row without moving it. Keep the
// virtualizer's key sequence and the reader's lookups together. Never keep
// an old message payload alive through the key accessor.
export function indexTranscriptRows(
  rows: readonly ChildTranscriptRow[],
  previous?: { rows: readonly ChildTranscriptRow[]; index: TranscriptRowIndex },
): TranscriptRowIndex {
  if (
    previous &&
    previous.rows.length === rows.length &&
    rows.every((row, index) => {
      const prior = previous.rows[index]!;
      if (row === prior) return true;
      if (row.id !== prior.id || row.kind !== prior.kind) return false;
      return (
        row.kind !== 'message:assistant' ||
        (prior.kind === 'message:assistant' &&
          row.index === prior.index &&
          row.message.sessionId === prior.message.sessionId &&
          row.message.turnId === prior.message.turnId)
      );
    })
  )
    return previous.index;

  return buildIndex(rows);
}

function buildIndex(rows: readonly ChildTranscriptRow[]): TranscriptRowIndex {
  const keys: string[] = [];
  const byId = new Map<string, number>();
  const firstAssistantRows = new Set<number>();
  // A turn can span rows, including rows outside the mounted range.
  const turns = new Map<string | undefined, Set<string | undefined>>();
  for (const row of rows) {
    byId.set(row.id, keys.length);
    keys.push(row.id);
    if (row.kind !== 'message:assistant') continue;
    const { sessionId, turnId } = row.message;
    let seen = turns.get(sessionId);
    if (!seen) {
      seen = new Set();
      turns.set(sessionId, seen);
    }
    if (!seen.has(turnId)) firstAssistantRows.add(row.index);
    seen.add(turnId);
  }
  // The reader and virtualizer historically reveal the first matching row.
  const indexOf = (key: string) =>
    byId.size === keys.length ? (byId.get(key) ?? -1) : keys.indexOf(key);
  return { keys, byId, indexOf, firstAssistantRows };
}
