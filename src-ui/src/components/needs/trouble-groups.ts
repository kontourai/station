import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { InboxUpdate } from '../notifications/inbox-updates';

export type TroubleGroup =
  | { kind: 'one'; key: string; row: InboxUpdate }
  /** Chats one event cut off: one row, which still counts each of them. */
  | { kind: 'cut-off'; key: string; rows: InboxUpdate[] };

/**
 * How far apart entries of one restart can lie: Station settles the chats it
 * cut off one after another as it starts.
 */
const ONE_EVENT_MS = 2 * 60_000;

const cutOffAt = (row: InboxUpdate): number | undefined =>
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
      const at = cutOffAt(row);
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
    if (event.rows.length > 1)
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
      kind: 'cut-off',
      key: `cut-off:${together.map(({ id }) => id).sort()[0]}`,
      rows: rows.filter((candidate) => together.includes(candidate)),
    });
  }
  return groups;
}

/** Where a failed or stopped entry leads and what its one button says. */
export function troubleStep(item: AttentionItem): {
  label: string;
  href?: string;
} {
  const href = 'openHref' in item ? item.openHref : undefined;
  switch (item.kind) {
    case 'needs_input':
      return { label: 'Continue', href };
    case 'session-failed':
      return { label: 'See why', href };
    default:
      return { label: 'Open', href };
  }
}
