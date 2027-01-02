import type { HomeWorkItem } from './home-view-model';
import type { WorkFactsById } from './work-facts';

/**
 * Whether the person has had a chat: not a Task, nor an automation's own. An
 * older one is only in the inventory.
 */
export const hasOwnChat = (
  items: readonly HomeWorkItem[],
  inventory: readonly { id: string }[] | undefined,
  facts: WorkFactsById | undefined,
) =>
  [...items, ...(inventory ?? [])].some(
    (item) =>
      !('kind' in item && item.kind === 'task') &&
      !facts?.get(item.id)?.startedByAutomation,
  );
