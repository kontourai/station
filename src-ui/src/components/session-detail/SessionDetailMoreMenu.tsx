import { useRef, useState } from 'react';
import { AnchoredMenu } from '../AnchoredMenu';
import '../header/HeaderMenu.css';

export interface SessionDetailMenuAction {
  key: string;
  label: string;
  onSelect: () => void;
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
        {actions.map((action) => (
          <button
            key={action.key}
            type="button"
            role="menuitem"
            className="menu-row"
            onClick={() => {
              setOpen(false);
              action.onSelect();
            }}
          >
            <span className="menu-row__glyph" aria-hidden="true" />
            {action.label}
          </button>
        ))}
      </AnchoredMenu>
    </>
  );
}
