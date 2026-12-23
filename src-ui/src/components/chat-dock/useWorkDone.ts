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
import {
  isHostHidden,
  useConversationWorkState,
} from './useConversationWorkState';

/**
 * Whether the person marked a chat done, by any of the records Mark done
 * writes: their settlement, this device's dismissal, or a Session hidden on
 * the host. A Task is done by its own status, never by these, and another
 * Station's chat is not this host's to settle. The caller leaves out work that
 * is running or waiting, which no record puts away.
 */
export function useWorkDone(
  facts?: WorkFactsById,
): (item: HomeWorkItem) => boolean {
  const { namespace } = useAuthorityPersistence();
  const { hidden, settled } = useConversationWorkState();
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
      return (
        (!item.environmentId &&
          item.kind !== 'remote-session' &&
          itemFacts?.hostDetails !== false &&
          Object.hasOwn(settled, item.conversationId ?? '')) ||
        isHostHidden(item, hidden, itemFacts) ||
        isInboxDismissed(item, entries, itemFacts)
      );
    };
  }, [facts, hidden, namespace, settled, version]);
}
