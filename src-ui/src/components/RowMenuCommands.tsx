import { useId, useLayoutEffect } from 'react';
import type { ContextMenuPoint } from '../hooks/useContextMenuGesture';
import { useRowLinkActions } from '../hooks/useRowLinkActions';
import { rowButtons } from '../lib/row-buttons';
import type { OverflowAction } from './ActionOverflowMenu';
import { ContextMenu, type ContextMenuAction, dangerLast } from './ContextMenu';
import {
  type InboxMenuProps,
  inboxContextActions,
} from './chat-dock/InboxContextMenu';

interface ItemMenuProps {
  at: ContextMenuPoint;
  origin: HTMLElement;
  returnFocus: HTMLElement;
  label: string;
  actions: readonly ContextMenuAction[];
  path?: string | null;
  onClose: () => void;
}

interface OverflowProps {
  at?: ContextMenuPoint;
  origin: HTMLButtonElement;
  source: { buttons: Element } | { path: string };
  onReady: (actions: readonly OverflowAction[]) => void;
  onClose: () => void;
}

// Hand the leading commands back to the existing overflow menu. It still
// owns placement at the trigger, folded groups, shortcuts and confirmations.
function OverflowCommands({ source, onReady }: OverflowProps) {
  const links = useRowLinkActions();
  useLayoutEffect(() => {
    onReady(
      'buttons' in source ? rowButtons(source.buttons) : links(source.path),
    );
  }, [onReady, source, links]);
  return null;
}

function itemActions(
  props: ItemMenuProps,
  links: readonly ContextMenuAction[],
) {
  const actions: ContextMenuAction[] = [
    ...rowButtons(props.origin.querySelector('[data-row-buttons]')),
    ...props.actions,
  ];
  // Keep links below the primary actions and above grouped commands.
  const firstGroup = actions.findIndex((action) => action.group);
  actions.splice(firstGroup < 0 ? actions.length : firstGroup, 0, ...links);
  return actions;
}

function RowActions(props: InboxMenuProps | ItemMenuProps) {
  const linkActions = useRowLinkActions();
  const links = linkActions(props.path ?? null);
  const id = useId();
  const actions = (
    'item' in props
      ? inboxContextActions(props, links)
      : itemActions(props, links)
  ).sort(dangerLast);
  const groupId = (group: string) =>
    id + actions.findIndex((action) => action.group === group);
  const rows = actions.map((action, index) => {
    const group = action.group;
    const changed = group !== actions[index - 1]?.group;
    const reasonId = action.disabledReason && `${id}-reason-${index}`;
    return {
      ...action,
      separatorBefore: action.separatorBefore || changed,
      heading: group && changed && (
        <div
          id={groupId(group)}
          className="action-overflow__heading"
          role="presentation"
        >
          {group}
        </div>
      ),
      description:
        [group && groupId(group), reasonId].filter(Boolean).join(' ') ||
        undefined,
      content: (
        <>
          {action.disabledReason ? (
            <span className="action-overflow__row-text">
              <span>{action.label}</span>
              <span id={reasonId} className="action-overflow__reason">
                {action.disabledReason}
              </span>
            </span>
          ) : (
            action.label
          )}
          {action.hint && (
            <span className="action-overflow__hint">{action.hint}</span>
          )}
        </>
      ),
    };
  });
  return (
    <ContextMenu
      at={props.at}
      origin={props.origin}
      returnFocus={'returnFocus' in props ? props.returnFocus : undefined}
      label={
        'item' in props
          ? `Actions for ${props.item.kind === 'task' ? 'task ' : ''}${props.item.title}`
          : props.label
      }
      actions={rows}
      onClose={props.onClose}
    />
  );
}

export function RowMenuCommands(
  props: InboxMenuProps | ItemMenuProps | OverflowProps,
) {
  return 'source' in props ? (
    <OverflowCommands {...props} />
  ) : (
    <RowActions {...props} />
  );
}
