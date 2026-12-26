import type { NeedsYou } from '@kontourai/station-contracts/attention';
import type { HomeWorkItem } from './home-view-model';
import type { WorkFacts } from './work-facts';

/**
 * How many open requests one row's chat or Task has, from the bell's own read
 * (`needsYou`). 0 means the row doesn't need the reader.
 *
 * A chat on another Station is never matched: its requests are in that
 * Station's bell, and its Session ids mean nothing here.
 */
export function workRequests(
  needs: Pick<NeedsYou, 'requestsOf'>,
  item: HomeWorkItem,
  facts?: Pick<WorkFacts, 'taskRunSessionId'>,
): number {
  if (item.kind === 'remote-session') return 0;
  return needs.requestsOf([
    item.conversationId,
    item.chatSessionId,
    item.orchestrationThreadId,
    ...(item.orchestrationThreadIds ?? []),
    item.taskSessionId,
    ...(item.kind === 'task' ? [item.id] : []),
    facts?.taskRunSessionId,
  ]);
}
