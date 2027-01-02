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
import type { ChildWorkRowModel } from './childWorkSelectors';

/**
 * The word for what a delegate waits on a person for ("Needs approval"), or
 * undefined when it waits on nobody. The session's own status fold decides.
 *
 * A card settles from the live stream before the session list is read again,
 * so a summary older than the card's end is not a current request.
 */
export function delegateAttention(
  entry: BackgroundTaskEntry | undefined,
  session: OrchestrationSessionSummary | undefined,
): string | undefined {
  if (!session || orchestrationLifecycleLabel(session) !== 'Needs attention')
    return undefined;
  const observedAt = parseEpochMs(session.lastEventAt ?? session.updatedAt);
  if (
    entry?.terminalAt !== undefined &&
    observedAt !== undefined &&
    observedAt < entry.terminalAt
  )
    return undefined;
  return sessionLadderWord(session);
}

interface RollupCount {
  key: 'needs-you' | 'running' | 'failed' | 'finished' | 'other';
  text: string;
}

/**
 * The count line: "1 needs you · 3 running · 2 failed · 12 finished". Tool
 * calls are not counted, and an end that is not a finish (stopped, no result,
 * cut off) is named separately.
 */
export function agentCounts(rows: readonly ChildWorkRowModel[]) {
  let needsYou = 0,
    running = 0,
    failed = 0,
    finished = 0;
  const other = new Map<string, number>();
  for (const { item, attention } of rows) {
    const status = childWorkDisplayStatus(item);
    if (attention) needsYou++;
    else if (status === 'running') running++;
    else if (status === 'failed' || status === 'interrupted') failed++;
    else if (status === 'completed' && !childWorkCutOff(item)) finished++;
    else {
      const label = childWorkCutOff(item)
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
  const parts = [
    ...count('needs-you', needsYou, needsYou === 1 ? 'needs you' : 'need you'),
    ...count('running', running, CHILD_WORK_GROUP_STATUS_LABEL.running),
    ...count('failed', failed, CHILD_WORK_GROUP_STATUS_LABEL.failed),
    ...count('finished', finished, CHILD_WORK_GROUP_STATUS_LABEL.completed),
    ...[...other].flatMap(([label, amount]) => count('other', amount, label)),
  ];
  return {
    running,
    waiting: needsYou,
    finished,
    parts,
    label: parts.map((part) => part.text).join(' · '),
  };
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
