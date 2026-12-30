import type { InboxUpdate } from '../notifications/inbox-updates';

export type TroubleGroup =
  | { kind: 'one'; key: string; row: InboxUpdate }
  /** Chats one restart cut off: one row, which counts as one thing. */
  | { kind: 'interrupted'; key: string; rows: InboxUpdate[] };

const restartOf = (row: InboxUpdate): string | undefined =>
  row.kind === 'attention' ? row.item.restart : undefined;

/**
 * Chats the Station marked as cut off by the same restart are one row, at the
 * place of the first. Failures stay apart: each has a reason of its own, and
 * one press can't deal with them together.
 */
export function groupTrouble(rows: readonly InboxUpdate[]): TroubleGroup[] {
  const placed = new Set<string>();
  return rows.flatMap((row): TroubleGroup[] => {
    const restart = restartOf(row);
    const together = restart
      ? rows.filter((other) => restartOf(other) === restart)
      : [];
    if (!restart || together.length < 2)
      return [{ kind: 'one', key: `${row.kind}:${row.id}`, row }];
    if (placed.has(restart)) return [];
    placed.add(restart);
    return [
      { kind: 'interrupted', key: `interrupted:${restart}`, rows: together },
    ];
  });
}
