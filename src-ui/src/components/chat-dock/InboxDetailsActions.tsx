import type { ReactNode } from 'react';
import { Button } from '../Button';
import type { ContextMenuAction } from '../ContextMenu';
import {
  CheckGlyph,
  CopyGlyph,
  DiscardGlyph,
  EditGlyph,
  MessageGlyph,
  PinGlyph,
  RefreshGlyph,
  ReturnGlyph,
  TimeGlyph,
} from '../icons/Glyph';
import type {
  InboxRowAction,
  InboxRowCommand,
} from '../inbox-row/inbox-row-actions';

// Only the open Details sheet needs the menu. The row retains its trigger,
// focus restoration and in-flight discard state when the sheet closes.
export interface InboxDetailsMenu {
  identity: readonly ContextMenuAction[];
  chat?: {
    actions: readonly InboxRowAction[];
    fromSheet: (select: InboxRowCommand['select']) => void;
    renderDiscard: (
      action: Extract<InboxRowAction, { kind: 'discard' }>,
      inSheet: boolean,
    ) => ReactNode;
  };
}

export function InboxDetailsActions({ identity, chat }: InboxDetailsMenu) {
  if (!identity.length && !chat?.actions.some((action) => action.id !== 'open'))
    return null;
  return (
    <div
      className="menu-surface chat-dock-inbox-details__menu"
      data-testid={chat ? 'inbox-row-details-actions' : undefined}
    >
      {identity.length > 0 && <InboxIdentityCommands actions={identity} />}
      {chat?.actions.map((action) =>
        action.kind === 'snooze' && !action.isSnoozed ? (
          <fieldset key={action.id} className="menu-group">
            <legend className="menu-group__label">{action.heading}</legend>
            {action.choices().map((choice) => (
              <Button
                key={choice.label}
                variant="ghost"
                className="menu-row"
                onClick={() =>
                  chat.fromSheet((trigger) =>
                    action.choose(choice.wakeAt, trigger),
                  )
                }
              >
                <span className="menu-row__glyph" aria-hidden="true">
                  <TimeGlyph />
                </span>
                <span>{choice.label}</span>
                <span className="row-menu__hint">
                  <span className="sr-only">, </span>
                  {choice.hint}
                </span>
              </Button>
            ))}
          </fieldset>
        ) : (
          <div key={action.id} className="menu-group">
            {action.kind === 'snooze' ? (
              <Button
                variant="ghost"
                className="menu-row"
                onClick={() =>
                  chat.fromSheet((trigger) => action.choose(null, trigger))
                }
              >
                <span className="menu-row__glyph" aria-hidden="true">
                  <ReturnGlyph />
                </span>
                {action.label}
              </Button>
            ) : action.kind === 'discard' ? (
              chat.renderDiscard(action, true)
            ) : (
              <InboxCommandButton
                action={action}
                onSelect={() => chat.fromSheet(action.select)}
              />
            )}
          </div>
        ),
      )}
    </div>
  );
}

function InboxIdentityCommands({
  actions,
}: {
  actions: readonly ContextMenuAction[];
}) {
  return (
    <div className="menu-group">
      {actions.map((action) => (
        <Button
          key={action.key}
          variant="ghost"
          className="menu-row"
          onClick={action.onSelect}
        >
          <span className="menu-row__glyph" aria-hidden="true">
            {action.key === 'pin' ? <PinGlyph /> : <CopyGlyph />}
          </span>
          {action.label}
        </Button>
      ))}
    </div>
  );
}

function InboxCommandButton({
  action,
  onSelect,
}: {
  action: InboxRowCommand;
  onSelect: () => void;
}) {
  const icons = {
    open: MessageGlyph,
    done: CheckGlyph,
    reopen: RefreshGlyph,
    discard: DiscardGlyph,
    rename: EditGlyph,
  };
  const Glyph = icons[action.icon];
  return (
    <Button
      variant="ghost"
      className={
        action.danger ? 'menu-row action-overflow__row--danger' : 'menu-row'
      }
      disabled={action.pending}
      title={action.label}
      aria-label={
        action.id === 'discard-unsent' ? action.accessibleLabel : undefined
      }
      onClick={onSelect}
    >
      <span className="menu-row__glyph" aria-hidden="true">
        <Glyph />
      </span>
      <span>{action.label}</span>
    </Button>
  );
}
