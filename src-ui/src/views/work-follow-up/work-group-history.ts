import type { WorkGrouping } from '@kontourai/station-contracts/work-follow-up';
import { groupings } from './work-follow-up-model';

const storageKey = 'station.workMap.lastGroupByContext';
const maxContexts = 32;

function readGroups(): Map<string, WorkGrouping> {
  const groups = new Map<string, WorkGrouping>();
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    if (Array.isArray(saved)) {
      for (const entry of saved.slice(-maxContexts)) {
        if (!Array.isArray(entry)) continue;
        const [context, group] = entry;
        if (
          typeof context === 'string' &&
          typeof group === 'string' &&
          Object.hasOwn(groupings, group)
        ) {
          groups.set(context, group as WorkGrouping);
        }
      }
    }
  } catch {
    // Grouping still works for this visit when storage is unavailable.
  }
  return groups;
}

export function lastWorkGroup(namespace: string | null, slug?: string) {
  if (!namespace) return undefined;
  return readGroups().get(JSON.stringify([namespace, slug]));
}

export function rememberWorkGroup(
  namespace: string | null,
  slug: string | undefined,
  group: WorkGrouping,
) {
  if (!namespace) return;
  const groups = readGroups();
  const context = JSON.stringify([namespace, slug]);
  groups.delete(context);
  groups.set(context, group);
  try {
    localStorage.setItem(
      storageKey,
      JSON.stringify([...groups].slice(-maxContexts)),
    );
  } catch {
    // Never block a view change on a storage write.
  }
}
