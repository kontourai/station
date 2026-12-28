import type { NeedsYou } from '@kontourai/station-contracts/attention';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import { workRequestIds } from '../../views/home/work-needs-you';
import type { NeedsYouOnThisDevice } from '../notifications/needs-you-here';

/**
 * The facts with each row's open requests in them, so that a row, its section
 * and the heading above it all go by the bell. Until the bell has answered,
 * and for a chat on another Station, the row's own state stands.
 */
export function withOpenRequests(
  items: readonly HomeWorkItem[],
  facts: WorkFactsById,
  needs: NeedsYou & Partial<Pick<NeedsYouOnThisDevice, 'unsentOf'>>,
): WorkFactsById {
  if (!needs.known) return facts;
  // A request from a run is answered in its chat. The Task's row has it only
  // where the chat has no row of its own.
  const chats = new Set(
    items.flatMap((item) =>
      item.kind === 'task' ? [] : workRequestIds(item, facts.get(item.id)),
    ),
  );
  let result: Map<
    string,
    NonNullable<ReturnType<WorkFactsById['get']>>
  > | null = null;
  for (const item of items) {
    if (item.kind === 'remote-session' || item.environmentId) continue;
    const own = facts.get(item.id);
    const ids = workRequestIds(item, own);
    const here =
      item.kind === 'task' ? ids.filter((id) => !chats.has(id)) : ids;
    result ??= new Map(facts);
    result.set(item.id, {
      ...own,
      openRequests: needs.requestsOf(here),
      notSent: needs.unsentOf?.(here) || undefined,
    });
  }
  return result ?? facts;
}
