import { useId, useRef, useState } from 'react';
import { AnchoredMenu } from '../AnchoredMenu';
import '../header/HeaderMenu.css';
import '../ActionOverflowMenu.css';

export interface SessionDetailMenuAction {
  key: string;
  label: string;
  onSelect: () => void;
  /**
   * Listed but unavailable, with the reason under the label, as the dock's
   * overflow menu shows an unavailable action.
   */
  disabled?: boolean;
  disabledReason?: string;
}

const MENU_GAP_PX = 6;

export function SessionDetailMoreMenu({
  actions,
  label = 'More session actions',
}: {
  actions: readonly SessionDetailMenuAction[];
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const reasonIdPrefix = useId();

  if (actions.length === 0) return null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="button button--secondary session-detail-more__trigger"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((wasOpen) => !wasOpen)}
      >
        <span aria-hidden="true">⋯</span>
      </button>
      <AnchoredMenu
        open={open}
        anchorRef={triggerRef}
        placement="end"
        gap={MENU_GAP_PX}
        layer="--layer-surface-popover"
        className="menu-surface session-detail-more__menu"
        label={label}
        backdropLabel={`Close ${label.toLowerCase()}`}
        backdropClassName="session-detail-more__backdrop"
        onClose={() => setOpen(false)}
      >
        {actions.map((action) => {
          const explained = Boolean(action.disabled && action.disabledReason);
          const reasonId = `${reasonIdPrefix}${action.key}-reason`;
          return (
            <button
              key={action.key}
              type="button"
              role="menuitem"
              className={`menu-row${explained ? ' action-overflow__row--explained' : ''}`}
              disabled={action.disabled && !explained}
              aria-disabled={explained || undefined}
              aria-describedby={explained ? reasonId : undefined}
              onClick={() => {
                if (explained) return;
                setOpen(false);
                action.onSelect();
              }}
            >
              <span className="menu-row__glyph" aria-hidden="true" />
              {explained ? (
                <span className="action-overflow__row-text">
                  <span>{action.label}</span>
                  <span id={reasonId} className="action-overflow__reason">
                    {action.disabledReason}
                  </span>
                </span>
              ) : (
                action.label
              )}
            </button>
          );
        })}
      </AnchoredMenu>
    </>
  );
}
