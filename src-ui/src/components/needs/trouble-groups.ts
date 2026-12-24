import type { InboxUpdate } from '../notifications/inbox-updates';

export type TroubleGroup =
  | { kind: 'one'; key: string; row: InboxUpdate }
  /** Chats one restart interrupted: one row, which still counts each of them. */
  | { kind: 'interrupted'; key: string; rows: InboxUpdate[] };

/**
 * How far apart entries of one restart can lie: Station settles the chats it
 * interrupted one after another as it starts.
 */
const ONE_EVENT_MS = 2 * 60_000;
/** Up to this many stand for themselves; more would bury everything else. */
const SINGLE_ROWS = 3;

const interruptedAt = (row: InboxUpdate): number | undefined =>
  row.kind === 'attention' &&
  row.item.kind === 'needs_input' &&
  row.item.interrupted
    ? Date.parse(row.item.updatedAt)
    : undefined;

/**
 * Several chats stopped by one restart are one row. Failures stay apart: each
 * has a reason of its own, and one press can't deal with them together.
 */
export function groupTrouble(rows: readonly InboxUpdate[]): TroubleGroup[] {
  const groups: TroubleGroup[] = [];
  const events: { last: number; rows: InboxUpdate[]; at: number }[] = [];
  const byTime = rows
    .flatMap((row) => {
      const at = interruptedAt(row);
      return at === undefined ? [] : [{ row, at }];
    })
    .sort((a, b) => a.at - b.at);
  for (const { row, at } of byTime) {
    const event = events.at(-1);
    if (event && at - event.last <= ONE_EVENT_MS) {
      event.rows.push(row);
      event.last = at;
    } else events.push({ last: at, rows: [row], at });
  }
  const grouped = new Map<InboxUpdate, InboxUpdate[]>();
  for (const event of events)
    if (event.rows.length > SINGLE_ROWS)
      for (const row of event.rows) grouped.set(row, event.rows);
  const placed = new Set<InboxUpdate[]>();
  for (const row of rows) {
    const together = grouped.get(row);
    if (!together) {
      groups.push({ kind: 'one', key: `${row.kind}:${row.id}`, row });
      continue;
    }
    // The group stands where its first entry stood.
    if (placed.has(together)) continue;
    placed.add(together);
    groups.push({
      kind: 'interrupted',
      key: `interrupted:${together.map(({ id }) => id).sort()[0]}`,
      rows: rows.filter((candidate) => together.includes(candidate)),
    });
  }
  return groups;
}
