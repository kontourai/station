import { conversationStateKey } from '../connections/station-state';
import type { HomeWorkItem } from '../views/home/home-view-model';
import type { WorkFactsById } from '../views/home/work-facts';

export type WorkItemPromotions = readonly (readonly [string, string])[];

export function workItemPromotions(
  items: readonly HomeWorkItem[],
  workFacts?: WorkFactsById,
): WorkItemPromotions {
  const pairs: [string, string][] = [];
  for (const item of items) {
    if (!item.chatSessionId || !item.conversationId) continue;
    const oldId = conversationStateKey(
      workFacts?.get(item.id)?.chatBinding,
      item.chatSessionId,
    );
    if (oldId !== item.id) pairs.push([oldId, item.id]);
  }
  return pairs;
}

/** Move entries in a private snapshot and let the owner persist it once. */
export function moveWorkItemEntries<T>(
  entries: Record<string, T>,
  pairs: WorkItemPromotions,
  prefer: 'existing' | 'draft',
) {
  let changed = false;
  for (const [oldId, newId] of pairs) {
    if (oldId === newId || !Object.hasOwn(entries, oldId)) continue;
    if (prefer === 'draft' || !Object.hasOwn(entries, newId)) {
      // IDs are data, including keys such as __proto__.
      Object.defineProperty(entries, newId, {
        value: entries[oldId],
        writable: true,
        configurable: true,
        enumerable: true,
      });
    }
    delete entries[oldId];
    changed = true;
  }
  return changed;
}
