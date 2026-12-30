import { type RefObject, useId } from 'react';
import type { OverflowAction } from '../ActionOverflowMenu';
import {
  type AttachAction,
  ComposerActionsPopover,
} from '../ComposerActionsPopover';
import { CheckGlyph } from '../icons/Glyph';

export default function StartActions({
  triggerRef,
  close,
  attachAction,
  actions,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  close: () => void;
  attachAction?: AttachAction;
  actions: readonly OverflowAction[];
}) {
  const reasonPrefix = useId();
  return (
    <ComposerActionsPopover
      triggerRef={triggerRef}
      close={close}
      attachAction={attachAction}
    >
      {(run, attachRow) => [
        {
          key: 'message',
          label: 'Add to message',
          rows: [
            attachRow,
            ...actions.map((action) => {
              const reason = action.disabled && action.disabledReason;
              const description = reason
                ? reasonPrefix + action.key
                : undefined;
              return (
                <button
                  type="button"
                  key={action.key}
                  className="composer-actions-menu__item"
                  {...(action.checked === undefined
                    ? { role: 'menuitem' }
                    : {
                        role: 'menuitemcheckbox',
                        'aria-checked': action.checked,
                      })}
                  aria-label={reason ? action.label : undefined}
                  aria-describedby={description}
                  aria-haspopup={action.haspopup}
                  aria-expanded={
                    action.expanded ?? (action.haspopup ? false : undefined)
                  }
                  aria-keyshortcuts={action.ariaKeyShortcuts}
                  disabled={action.disabled && !reason}
                  aria-disabled={reason ? true : undefined}
                  onClick={
                    action.disabled
                      ? undefined
                      : run(() => {
                          if (triggerRef.current)
                            action.onSelect(triggerRef.current);
                        })
                  }
                >
                  {action.label}
                  {action.checked && <CheckGlyph />}
                  {reason && (
                    <span
                      id={description}
                      className="composer-actions-menu__item-hint"
                    >
                      {reason}
                    </span>
                  )}
                </button>
              );
            }),
          ],
        },
      ]}
    </ComposerActionsPopover>
  );
}
