import { type ReactNode, type RefObject, useRef } from 'react';
import { useMenuArrowKeys } from '../hooks/useMenuFocus';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from './ResponsiveDialogSurface';

export type AttachAction = {
  disabled?: boolean;
  unavailableReason?: string;
  count?: number;
  onSelect: () => void;
};

export type RunComposerAction = (action: () => void) => () => void;

export function ComposerActionsPopover({
  triggerRef,
  close,
  attachAction,
  children,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  close: () => void;
  attachAction?: AttachAction;
  children: (
    run: RunComposerAction,
    attachRow: ReactNode,
  ) => { key: string; label: string; rows: ReactNode[] }[];
}) {
  const list = useRef<HTMLDivElement>(null);
  const attach = useRef<HTMLButtonElement>(null);
  useMenuArrowKeys(true, list);
  const run: RunComposerAction = (action) => () => {
    close();
    action();
  };
  const groups = children(
    run,
    attachAction && (
      <button
        key="attach"
        ref={attach}
        type="button"
        role="menuitem"
        className="composer-actions-menu__item"
        disabled={
          Boolean(attachAction.disabled) && !attachAction.unavailableReason
        }
        aria-disabled={attachAction.unavailableReason ? true : undefined}
        onClick={run(attachAction.onSelect)}
      >
        Attach files
        {(attachAction.unavailableReason ||
          (attachAction.count !== undefined && attachAction.count > 0)) && (
          <span className="composer-actions-menu__item-hint">
            {attachAction.unavailableReason ?? `${attachAction.count} attached`}
          </span>
        )}
      </button>
    ),
  );
  return (
    <ResponsiveDialogSurface
      layer="popover"
      ariaLabel="Composer actions"
      onClose={close}
      historyMode="entry"
      initialFocusPolicy="always"
      initialFocusRef={
        attachAction &&
        (!attachAction.disabled || attachAction.unavailableReason)
          ? attach
          : list
      }
      returnFocusTarget={triggerRef.current}
      anchorRef={triggerRef}
      overlayClassName="composer-popover-overlay composer-popover-overlay--start"
      panelClassName="composer-popover-panel composer-actions-menu__panel"
    >
      <ResponsiveDialogHeader
        title="Actions"
        closeLabel="Close actions menu"
        onClose={close}
      />
      <div
        ref={list}
        tabIndex={-1}
        className="composer-actions-menu__list"
        role="menu"
        aria-label="Composer actions"
      >
        {groups.map((group, index) => (
          <fieldset
            key={group.key}
            aria-label={group.label}
            className="composer-actions-menu__group"
          >
            {index > 0 && <hr className="composer-actions-menu__separator" />}
            {group.rows}
          </fieldset>
        ))}
      </div>
    </ResponsiveDialogSurface>
  );
}
