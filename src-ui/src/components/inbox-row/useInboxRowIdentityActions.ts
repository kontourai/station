import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useCopyToClipboardToast } from '../../hooks/useCopyToClipboardToast';
import { useInboxRowActionsPreview } from '../../hooks/useInboxRowActionsPreview';
import { triggerHaptic } from '../../platform/native/haptics';
import {
  inboxPinsVersion,
  isInboxPinned,
  pinInboxItem,
  readInboxPins,
  subscribeInboxPins,
  unpinInboxItem,
} from '../../utils/inbox-pin-store';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFacts, WorkFactsById } from '../../views/home/work-facts';
import { useConversationWorkState } from '../chat-dock/useConversationWorkState';
import { useChangeWorkSnooze } from '../chat-dock/useWorkSnoozes';
import { inboxRowCopyTargets } from './inbox-row-actions';

const subscribeDisabled = () => () => {};

/** The pins of `items`: the Station's for its own work, else this device's. */
export function useInboxPins(
  items: readonly HomeWorkItem[],
  facts?: WorkFactsById,
) {
  const enabled = useInboxRowActionsPreview();
  const { namespace } = useAuthorityPersistence();
  const version = useSyncExternalStore(
    enabled ? subscribeInboxPins : subscribeDisabled,
    inboxPinsVersion,
    inboxPinsVersion,
  );
  const kept = useConversationWorkState().pins;
  useEffect(() => {
    void version;
    if (enabled) kept?.takeOver(items, facts);
  }, [enabled, kept, items, facts, version]);
  const pins = useMemo(() => {
    void version;
    if (!enabled) return {};
    const merged = { ...readInboxPins(namespace) };
    kept?.apply(merged, items, facts);
    return merged;
  }, [enabled, facts, items, kept, namespace, version]);
  return { enabled, pins };
}

/** Pins or unpins a row. A pinned row is wanted now, so it is also woken. */
export function useChangeInboxPin() {
  const { namespace } = useAuthorityPersistence();
  const kept = useConversationWorkState().pins;
  const changeSnooze = useChangeWorkSnooze();
  return (item: HomeWorkItem, pinned: boolean, facts?: WorkFacts) => {
    if (pinned) changeSnooze(item, null, facts);
    if (kept?.change(item, pinned, facts)) return;
    if (pinned) pinInboxItem(item, namespace);
    else unpinInboxItem(item, namespace);
  };
}

export function useInboxRowIdentityActions(
  item: HomeWorkItem,
  facts?: WorkFacts,
) {
  const changePin = useChangeInboxPin();
  const items = useMemo(() => [item], [item]);
  const factsById = useMemo(
    () => (facts ? new Map([[item.id, facts]]) : undefined),
    [facts, item.id],
  );
  const { enabled, pins } = useInboxPins(items, factsById);
  const pinned = isInboxPinned(item, pins);
  const copy = useInboxRowCopy();
  return {
    enabled,
    pinned,
    pinAction: {
      key: 'pin',
      label: pinned ? 'Unpin' : 'Pin to top',
      onSelect: () => {
        if (enabled) changePin(item, !pinned, facts);
      },
    },
    copyActions: enabled ? copy(item) : [],
  };
}

export function useInboxRowCopy() {
  const copyWithToast = useCopyToClipboardToast(true);
  return (item: HomeWorkItem) =>
    inboxRowCopyTargets(item).map(({ key, label, value }) => ({
      key,
      label:
        label === 'Chat ID'
          ? 'Copy chat ID'
          : label === 'Task ID'
            ? 'Copy task ID'
            : 'Copy session ID',
      onSelect: async () => {
        if (await copyWithToast(value)) triggerHaptic('light');
      },
    }));
}
