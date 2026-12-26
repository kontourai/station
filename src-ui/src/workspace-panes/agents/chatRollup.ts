import {
  childWorkCutOff,
  childWorkDisplayStatus,
} from '@kontourai/station-contracts/child-work';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { runtimeEventContentText } from '@kontourai/station-contracts/runtime-event-content';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import {
  orchestrationLifecycleLabel,
  sessionLadderWord,
} from '@kontourai/station-contracts/session-attention';
import type { BackgroundTaskEntry } from '../../contexts/background-tasks-store';
import {
  CHILD_WORK_GROUP_CUT_OFF_LABEL,
  CHILD_WORK_GROUP_STATUS_LABEL,
} from '../../utils/child-work-display';
import { parseEpochMs } from '../../utils/parseEpochMs';
import type { AllChatsRow } from './childWorkSelectors';

/**
 * "This chat" as an answer to "what came back, and what needs me": the
 * chat's rows split by what they ask of the reader, and one count line over
 * them. Pure, over rows the pane already selected.
 */
export interface ChatRollup {
  needsYou: AllChatsRow[];
  running: AllChatsRow[];
  /** Failed, or cut short when its engine process ended. */
  failed: AllChatsRow[];
  finished: AllChatsRow[];
}

/**
 * The word for what a delegate waits on a person for ("Needs approval"), or
 * undefined when it waits on nobody. The session's own status fold decides.
 *
 * A card settles from the live stream before the session list is read again,
 * so a summary older than the card's end is not a current request.
 */
export function delegateAttention(
  entry: BackgroundTaskEntry,
  session: OrchestrationSessionSummary | undefined,
): string | undefined {
  if (!session || orchestrationLifecycleLabel(session) !== 'Needs attention')
    return undefined;
  const observedAt = parseEpochMs(session.lastEventAt ?? session.updatedAt);
  if (
    entry.terminalAt !== undefined &&
    observedAt !== undefined &&
    observedAt < entry.terminalAt
  )
    return undefined;
  return sessionLadderWord(session);
}

type RowStatus = keyof typeof CHILD_WORK_GROUP_STATUS_LABEL;

function rowStatus(row: AllChatsRow): RowStatus {
  if (row.kind === 'child') return childWorkDisplayStatus(row.row.item);
  return row.entry.state === 'stopped' ? 'cancelled' : row.entry.state;
}

const isFailed = (row: AllChatsRow) =>
  rowStatus(row) === 'failed' || rowStatus(row) === 'interrupted';

const isTool = (row: AllChatsRow) =>
  row.kind === 'task' && row.entry.kind === 'tool';

export function rollUpChat(
  running: readonly AllChatsRow[],
  finished: readonly AllChatsRow[],
  needsYou: (row: AllChatsRow) => boolean,
): ChatRollup {
  const settled = finished.filter((row) => !needsYou(row));
  // A failed tool call is part of a turn's work, not a child that came back.
  const failed = settled.filter((row) => isFailed(row) && !isTool(row));
  return {
    needsYou: [...running, ...finished].filter(needsYou),
    running: running.filter((row) => !needsYou(row)),
    failed,
    finished: settled.filter((row) => !failed.includes(row)),
  };
}

export interface RollupCount {
  key: 'needs-you' | 'running' | 'failed' | 'finished' | 'other';
  text: string;
}

/**
 * The count line: "1 needs you · 3 running · 2 failed · 12 finished". Tool
 * calls are not counted, and an end that is not a finish (stopped, no result,
 * cut off) is named rather than passed off as one. Empty for a single child:
 * its own row already says everything the line would.
 */
export function rollupCounts(rollup: ChatRollup): RollupCount[] {
  const children = (rows: readonly AllChatsRow[]) =>
    rows.filter((row) => !isTool(row));
  const needsYou = children(rollup.needsYou).length;
  const running = children(rollup.running).length;
  const failed = rollup.failed.length;
  const ended = children(rollup.finished);
  if (needsYou + running + failed + ended.length < 2) return [];

  let finished = 0;
  const other = new Map<string, number>();
  for (const row of ended) {
    const cutOff =
      row.kind === 'child'
        ? childWorkCutOff(row.row.item)
        : row.entry.cutOff === true;
    const status = rowStatus(row);
    if (status === 'completed' && !cutOff) finished += 1;
    else {
      const label = cutOff
        ? CHILD_WORK_GROUP_CUT_OFF_LABEL
        : CHILD_WORK_GROUP_STATUS_LABEL[status];
      other.set(label, (other.get(label) ?? 0) + 1);
    }
  }
  const count = (
    key: RollupCount['key'],
    amount: number,
    label: string,
  ): RollupCount[] => (amount > 0 ? [{ key, text: `${amount} ${label}` }] : []);
  return [
    ...count('needs-you', needsYou, needsYou === 1 ? 'needs you' : 'need you'),
    ...count('running', running, CHILD_WORK_GROUP_STATUS_LABEL.running),
    ...count('failed', failed, CHILD_WORK_GROUP_STATUS_LABEL.failed),
    ...count('finished', finished, CHILD_WORK_GROUP_STATUS_LABEL.completed),
    ...[...other].flatMap(([label, amount]) => count('other', amount, label)),
  ];
}

/**
 * What a delegate's latest turn said last: its final text item, else the
 * output its engine reported with the turn's end. Undefined when the events
 * at hand hold neither.
 */
export function latestReplyText(
  events: readonly CanonicalRuntimeEvent[],
  threadId: string,
): string | undefined {
  const own = events.filter((event) => event.threadId === threadId);
  const newest = [...own]
    .reverse()
    .find(
      (event) =>
        event.method === 'content.text-delta' ||
        event.method === 'turn.completed',
    );
  if (!newest) return undefined;
  const turn = own.filter((event) => event.turnId === newest.turnId);
  const completed = turn.find((event) => event.method === 'turn.completed');
  const output =
    completed?.method === 'turn.completed'
      ? runtimeEventContentText(completed.outputText)?.text.trim() || undefined
      : undefined;
  let end = turn.length - 1;
  while (end >= 0 && turn[end].method !== 'content.text-delta') end -= 1;
  const last = turn[end];
  if (last?.method !== 'content.text-delta') return output;
  let text = '';
  let start = end;
  for (let index = end; index >= 0; index -= 1) {
    const event = turn[index];
    if (event.method === 'content.text-delta' && event.itemId === last.itemId) {
      text = event.delta + text;
      start = index;
    }
    // Without an item id, only an unbroken run is known to be one message.
    else if (last.itemId === undefined) break;
  }
  // The read is a bounded tail of the turn. With no text before this message,
  // its opening may have been cut off; the reported output still holds it.
  const opensTheRead = !turn
    .slice(0, start)
    .some((event) => event.method === 'content.text-delta');
  const reply = text.trim();
  return opensTheRead && output?.endsWith(reply) ? output : reply || output;
}
