import {
  applyChildWorkDelta,
  type ChildWorkDelta,
  childWorkDeltaFromLegacyClaudeTaskNotification,
  childWorkForReporter,
  childWorkSettleFromItem,
  clearChildWorkNotReported,
  createEmptyChildWorkRegistry,
  forgetChildWorkReporter,
} from '@kontourai/station-contracts/child-work';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';

/** Replay durable facts into terminal outcomes without resurrecting old work. */
export function settledChildWorkFromHistory(
  threadId: string,
  events: readonly CanonicalRuntimeEvent[],
): {
  settlements: Array<Extract<ChildWorkDelta, { kind: 'settle' }>>;
  lastReportAt?: string;
  /** The session's own statement that it reports no child work, if it made one. */
  notReported?: string;
} {
  const { historical, lastReportAt } = replayChildWork(threadId, events);
  const settlements: Array<Extract<ChildWorkDelta, { kind: 'settle' }>> = [];
  for (const item of childWorkForReporter(historical, threadId)) {
    const settle = childWorkSettleFromItem(item);
    if (settle) settlements.push(settle);
  }
  const notReported = historical.notReported[threadId];
  return {
    settlements,
    ...(lastReportAt ? { lastReportAt } : {}),
    ...(notReported !== undefined ? { notReported } : {}),
  };
}

export function hasRunningChildWorkFromHistory(
  threadId: string,
  events: readonly CanonicalRuntimeEvent[],
): boolean {
  const { historical } = replayChildWork(threadId, events);
  return childWorkForReporter(historical, threadId).some(
    (item) => item.status === 'running',
  );
}

function replayChildWork(
  threadId: string,
  events: readonly CanonicalRuntimeEvent[],
) {
  let historical = createEmptyChildWorkRegistry();
  let lastReportAt: string | undefined;
  let exited = false;
  for (const event of events) {
    if (event.method === 'session.exited') {
      historical = forgetChildWorkReporter(historical, threadId);
      lastReportAt = undefined;
      exited = true;
      continue;
    }
    if (event.method === 'session.started') {
      exited = false;
      historical = clearChildWorkNotReported(historical, threadId);
      continue;
    }
    if (exited) continue;
    const delta =
      event.method === 'child-work.updated'
        ? event.delta
        : event.method === 'extension.notification'
          ? childWorkDeltaFromLegacyClaudeTaskNotification(event, threadId)
          : undefined;
    if (!delta) continue;
    const reporter =
      delta.kind === 'upsert'
        ? delta.item.reporterThreadId
        : delta.reporterThreadId;
    if (reporter !== threadId) continue;
    historical = applyChildWorkDelta(historical, delta);
    lastReportAt = event.createdAt;
  }
  return { historical, lastReportAt };
}
