import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFacts } from '../../views/home/work-facts';
import type { InboxRowProps } from './ChatDockInboxRows';
import type { InboxGroupListProps } from './InboxGroupList';

export function inboxResolutionId(
  item: HomeWorkItem,
  facts: WorkFacts | undefined,
  supported: boolean,
) {
  return supported &&
    facts?.hostDetails !== false &&
    !item.environmentId &&
    item.kind !== 'remote-session' &&
    item.controlMode !== 'read-only-attached' &&
    !['Running', 'Needs attention', 'Draft'].includes(item.lifecycleLabel)
    ? item.conversationId
    : undefined;
}

/**
 * What a row's Mark done does, decided once: the person's settlement where
 * it reaches the row (synced across their devices), otherwise this device's
 * dismissal (or, for a third-party Session, hiding it on the host). A row
 * already done offers Reopen, which undoes whichever it was.
 */
export function inboxRowDone(
  dismissed: boolean,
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
    onSettle: NonNullable<InboxGroupListProps['onSettle']>;
    onDismiss?: InboxGroupListProps['onDismiss'];
    onRestore?: InboxGroupListProps['onRestore'];
  },
): InboxRowProps['done'] {
  if (dismissed)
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
