import { useMemo, useSyncExternalStore } from 'react';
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
import { useConversationWorkState } from './useConversationWorkState';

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
  return (item: HomeWorkItem, until: number | null, facts?: WorkFacts) => {
    if (snoozes?.change(item, until, facts)) return;
    const now = Date.now();
    if (until === null) clearSnooze(item.id, now, namespace);
    else writeSnooze(item.id, until, now, namespace);
  };
}
