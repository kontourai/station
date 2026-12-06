import {
  type ChildWorkRegistryState,
  childWorkKey,
} from '@kontourai/station-contracts/child-work';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';

/**
 * The window's live subagent registry, completed by what each session's own
 * record reports (`childWork.children`).
 *
 * The registry holds only what this window saw on the stream, so a chat
 * opened after its subagents started (a reload, a phone joining late) would
 * show none. Every surface that lists a chat's subagents reads through this
 * one merge, so the status pill and the Agents list cannot disagree.
 *
 * Observed wins, except that a settle beats a running entry from either
 * side: a child never reads as running after either source saw it end.
 */
export function withReportedChildWork(
  registry: ChildWorkRegistryState,
  sessions: readonly Pick<OrchestrationSessionSummary, 'childWork'>[],
): ChildWorkRegistryState {
  let items: ChildWorkRegistryState['items'] | undefined;
  for (const session of sessions) {
    const report = session.childWork?.children;
    if (report?.observability !== 'reported') continue;
    for (const item of [...report.running, ...(report.settled ?? [])]) {
      const key = childWorkKey(item);
      const observed = (items ?? registry.items)[key];
      if (
        observed &&
        (observed.status !== 'running' || item.status === 'running')
      )
        continue;
      items ??= { ...registry.items };
      items[key] = item;
    }
  }
  return items ? { ...registry, items } : registry;
}
