import type { ContextMenuPoint } from '../../hooks/useContextMenuGesture';
import { useRowLinkActions } from '../../hooks/useRowLinkActions';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { AnchoredMenuAction } from '../AnchoredMenuActions';
import { ContextMenu, type ContextMenuAction } from '../ContextMenu';
import { contextMenuActions } from '../ItemContextMenu';

// The draft button owns the wait and Undo. Never let a menu opened
// during that wait turn an expired Undo into a new discard.
function draftContextAction(button: HTMLButtonElement): ContextMenuAction {
  const action = button.dataset.draftAction;
  const undo = action === 'undo';
  const disabled = button.matches(':disabled, [aria-disabled="true"]');
  return {
    key: 'discard-draft',
    label: undo ? 'Undo draft discard' : 'Discard draft',
    disabled,
    disabledReason: disabled ? button.dataset.disabledReason : undefined,
    tone: undo ? undefined : 'danger',
    onSelect: () => {
      if (
        button.isConnected &&
        button.dataset.draftAction === action &&
        !button.matches(':disabled, [aria-disabled="true"]')
      )
        button.click();
    },
  };
}

export function InboxContextMenu({
  at,
  origin,
  item,
  path,
  items,
  identity,
  openDetails,
  closeChat,
  discard,
  onClose,
}: {
  at: ContextMenuPoint;
  origin: HTMLButtonElement;
  item: HomeWorkItem;
  path: string | null;
  items: readonly AnchoredMenuAction[];
  identity: readonly ContextMenuAction[];
  openDetails?: () => void;
  closeChat?: (item: HomeWorkItem, trigger: HTMLButtonElement) => void;
  discard?: HTMLButtonElement | null;
  onClose: () => void;
}) {
  const links = useRowLinkActions();
  const actions = contextMenuActions(items, () => origin);
  const extra: ContextMenuAction[] = [...links(path), ...identity];
  if (openDetails)
    extra.push({
      key: 'details',
      label: 'View details',
      onSelect: openDetails,
    });
  if (closeChat)
    extra.push({
      key: 'close-chat',
      label: 'Close chat',
      onSelect: () => closeChat(item, origin),
    });
  if (discard) extra.push(draftContextAction(discard));
  actions.splice(actions[0]?.key === 'open' ? 1 : 0, 0, ...extra);
  return (
    <ContextMenu
      at={at}
      origin={origin}
      label={`Actions for ${item.kind === 'task' ? 'task ' : ''}${item.title}`}
      actions={actions}
      onClose={onClose}
    />
  );
}
