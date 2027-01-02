import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import {
  clearSnooze,
  readSnoozes,
  snoozesVersion,
  subscribeSnoozes,
  writeSnooze,
} from '../../utils/activity-snooze-store';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFacts, WorkFactsById } from '../../views/home/work-facts';
import {
  type PersonalWork,
  useConversationWorkState,
} from './useConversationWorkState';

export function useWorkSnoozes(
  items: HomeWorkItem[],
  now: number,
  facts?: WorkFactsById,
) {
  const { namespace } = useAuthorityPersistence();
  const { snoozes } = useConversationWorkState();
  const version = useSyncExternalStore(
    subscribeSnoozes,
    snoozesVersion,
    snoozesVersion,
  );
  useEffect(() => {
    void version;
    snoozes?.takeOver(items, facts);
  }, [items, facts, snoozes, version]);
  return useMemo(() => {
    void version;
    const local = readSnoozes(now, namespace);
    if (!snoozes) return local;
    const merged = { ...local };
    snoozes.apply(merged, items, now, facts);
    return merged;
  }, [items, facts, now, namespace, snoozes, version]);
}

export function useChangeWorkSnooze() {
  const { namespace } = useAuthorityPersistence();
  const { snoozes } = useConversationWorkState();
  return (item: PersonalWork, until: number | null, facts?: WorkFacts) => {
    if (snoozes?.change(item, until, facts)) return;
    const now = Date.now();
    if (until === null) clearSnooze(item.id, now, namespace);
    else writeSnooze(item.id, until, now, namespace);
  };
}

/**
 * Whether a snooze of this row stays on this device although the Station keeps
 * the others: the row belongs to another Station or app.
 */
export function useSnoozeOnlyHere(item: PersonalWork, facts?: WorkFacts) {
  const { snoozes } = useConversationWorkState();
  return snoozes ? !snoozes.keeps(item, facts) : false;
}
