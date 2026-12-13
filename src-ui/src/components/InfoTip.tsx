import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AnchoredMenu } from './AnchoredMenu';
import './InfoTip.css';

export function InfoTip({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const dismissTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  const cancelDismiss = () => clearTimeout(dismissTimer.current);
  const dismiss = useCallback(() => {
    clearTimeout(dismissTimer.current);
    pinned.current = false;
    setOpen(false);
  }, []);
  const leave = () => {
    cancelDismiss();
    dismissTimer.current = setTimeout(() => {
      if (!pinned.current) setOpen(false);
    }, 200);
  };
  useEffect(() => () => clearTimeout(dismissTimer.current), []);

  return (
    <span className="info-tip">
      <button
        ref={triggerRef}
        type="button"
        className="info-tip__trigger"
        aria-label={`More about ${label}`}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onMouseEnter={() => {
          cancelDismiss();
          setOpen(true);
        }}
        onMouseLeave={leave}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          cancelDismiss();
          pinned.current = !pinned.current;
          setOpen(pinned.current);
        }}
        onKeyDown={(event) => {
          const tooltip = tooltipRef.current;
          if (!tooltip) return;
          const direction =
            event.key === 'ArrowDown' || event.key === 'PageDown'
              ? 1
              : event.key === 'ArrowUp' || event.key === 'PageUp'
                ? -1
                : 0;
          if (!direction) return;
          event.preventDefault();
          tooltip.scrollTop +=
            direction *
            (event.key.startsWith('Page') ? tooltip.clientHeight : 40);
        }}
      >
        <span aria-hidden="true">i</span>
      </button>
      <AnchoredMenu
        open={open}
        anchorRef={triggerRef}
        panelRef={tooltipRef}
        placement="center"
        layer="--layer-popover"
        role="tooltip"
        id={id}
        className="info-tip__content"
        onClose={dismiss}
        onMouseEnter={cancelDismiss}
        onMouseLeave={leave}
      >
        {children}
      </AnchoredMenu>
    </span>
  );
}
