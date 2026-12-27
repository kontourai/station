import type { NeedsYou } from '@kontourai/station-contracts/attention';
import type { HomeWorkItem } from './home-view-model';
import type { WorkFacts } from './work-facts';

type TaskRun = Pick<WorkFacts, 'taskRunSessionId'>;

/**
 * The ids an open request can name one row's chat or Task by, for
 * `isRequestOf`: the one match between the bell's requests and the rows.
 *
 * A chat on another Station has none. Its requests are in that Station's bell,
 * and its Session ids mean nothing here.
 */
export function workRequestIds(item: HomeWorkItem, facts?: TaskRun): string[] {
  if (item.kind === 'remote-session') return [];
  return [
    item.conversationId,
    item.chatSessionId,
    item.orchestrationThreadId,
    ...(item.orchestrationThreadIds ?? []),
    item.taskSessionId,
    facts?.taskRunSessionId,
    item.kind === 'task' ? item.id : undefined,
  ].filter((id): id is string => Boolean(id));
}

/**
 * How many open requests one row has. 0 means it doesn't need the reader.
 *
 * Where a Task and its chat both have a row, one request can match both. Every
 * page then puts it in the same place: a request from a run stands at the
 * chat, because it is answered there, and a question left on a Task
 * (`task-question`) stands at the Task. The Task's row shows its run's request
 * only where the chat has no row of its own.
 */
export function workRequests(
  needs: Pick<NeedsYou, 'requestsOf'>,
  item: HomeWorkItem,
  facts?: TaskRun,
): number {
  return needs.requestsOf(workRequestIds(item, facts));
}
