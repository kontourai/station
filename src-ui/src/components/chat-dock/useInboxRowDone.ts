import type { ComponentProps } from 'react';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFacts } from '../../views/home/work-facts';
import type { InboxRow } from './ChatDockInboxRows';
import type { MobileActivityGroup } from './mobile-activity-groups';
import { inboxResolutionId } from './mobile-inbox-selection';
import { useConversationWorkState } from './useConversationWorkState';

type InboxRowProps = ComponentProps<typeof InboxRow>;
type OnSettle = (
  conversationId: string,
  settled: boolean,
  action: HTMLButtonElement,
) => void;
type OnRow = (item: HomeWorkItem, action: HTMLButtonElement) => void;

/**
 * What a row's Mark done does, decided once: the person's settlement where
 * it reaches the row (synced across their devices), otherwise this device's
 * dismissal (or, for a third-party Session, hiding it on the host). A row
 * already done offers Reopen, which undoes whichever it was.
 */
function inboxRowDone(
  groupId: MobileActivityGroup['id'],
  item: HomeWorkItem,
  conversationId: string | undefined,
  {
    settled,
    pending,
    onSettle,
    onDismiss,
    onRestore,
  }: {
    settled: Readonly<Record<string, string>>;
    pending: boolean;
    onSettle: OnSettle;
    onDismiss?: OnRow;
    onRestore?: OnRow;
  },
): InboxRowProps['done'] {
  if (groupId === 'dismissed')
    return onRestore
      ? {
          done: true,
          onSelect: (action) => onRestore(item, action),
        }
      : undefined;
  if (conversationId) {
    const isSettled = Object.hasOwn(settled, conversationId);
    return {
      done: isSettled,
      pending,
      onSelect: (action) => onSettle(conversationId, !isSettled, action),
    };
  }
  return onDismiss
    ? {
        done: false,
        onSelect: (action) => onDismiss(item, action),
      }
    : undefined;
}

/** What Mark done does for a row, in every list that offers it. */
export function useInboxRowDone({
  onSettle,
  onDismiss,
  onRestore,
}: {
  onSettle?: OnSettle;
  onDismiss?: OnRow;
  onRestore?: OnRow;
}) {
  const work = useConversationWorkState();
  return (
    groupId: MobileActivityGroup['id'],
    item: HomeWorkItem,
    facts: WorkFacts | undefined,
  ) =>
    inboxRowDone(
      groupId,
      item,
      inboxResolutionId(item, facts, work.supported),
      {
        settled: work.settled,
        pending: work.change.isPending,
        // A host without its own (and its Undo) settles directly.
        onSettle:
          onSettle ??
          ((conversationId, settled) =>
            work.change.mutate({ conversationId, settled })),
        onDismiss,
        onRestore,
      },
    );
}
