import { useMemo, useSyncExternalStore } from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import {
  inboxDismissalsVersion,
  isInboxDismissed,
  readInboxDismissals,
  subscribeInboxDismissals,
} from '../../utils/inbox-dismissal-store';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import { inboxResolutionId } from './mobile-inbox-selection';
import {
  isHostHidden,
  useConversationWorkState,
} from './useConversationWorkState';

/**
 * Whether the person marked a chat done, by any of the records Mark done
 * writes: their settlement, this device's dismissal, or a Session hidden on
 * the host. A Task is done by its own status, never by these.
 */
export function useWorkDone(
  facts?: WorkFactsById,
): (item: HomeWorkItem) => boolean {
  const { namespace } = useAuthorityPersistence();
  const { hidden, settled, supported } = useConversationWorkState();
  const version = useSyncExternalStore(
    subscribeInboxDismissals,
    inboxDismissalsVersion,
    inboxDismissalsVersion,
  );
  return useMemo(() => {
    void version;
    const entries = readInboxDismissals(namespace);
    return (item) => {
      if (item.kind === 'task') return false;
      const itemFacts = facts?.get(item.id);
      const id = inboxResolutionId(item, itemFacts, supported);
      return (
        (id !== undefined && Object.hasOwn(settled, id)) ||
        isHostHidden(item, hidden, itemFacts) ||
        isInboxDismissed(item, entries, itemFacts)
      );
    };
  }, [facts, hidden, namespace, settled, supported, version]);
}
