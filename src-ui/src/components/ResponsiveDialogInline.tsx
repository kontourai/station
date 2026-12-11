import {
  captureReturnFocus,
  restoreReturnFocus,
} from '@kontourai/station-shared/return-focus';
import { type ReactNode, useEffect, useRef } from 'react';
import { FOCUSABLE_SELECTOR, wrapTabFocus } from '../utils/focusable';
import { consumeEscape } from './ResponsiveDialogSurface';

/** A nested picker whose existing parent supplies its layout and backdrop. */
export function ResponsiveDialogInline({
  children,
  className,
  titleId,
  onClose,
  returnFocusTarget,
  getInitialFocus,
}: {
  children: ReactNode;
  className: string;
  titleId?: string;
  onClose: () => void;
  returnFocusTarget?: HTMLElement | null;
  getInitialFocus: (panel: HTMLDivElement) => HTMLElement | null;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const opener = useRef(returnFocusTarget);
  const initialFocus = useRef(getInitialFocus);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const returnTo = captureReturnFocus(opener.current);
    const onOutsidePress = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.contains(event.target)) {
        close.current();
      }
    };
    document.addEventListener('pointerdown', onOutsidePress);
    initialFocus.current(panel)?.focus();
    return () => {
      document.removeEventListener('pointerdown', onOutsidePress);
      restoreReturnFocus(returnTo, panel);
    };
  }, []);

  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: The title and dialog role are set together for a standalone picker.
    <div
      ref={panelRef}
      className={className}
      role={titleId ? 'dialog' : undefined}
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDownCapture={(event) => {
        if (consumeEscape(event)) {
          onClose();
        } else if (event.key === 'Tab') {
          const panel = event.currentTarget;
          const controls = [
            ...panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
          ];
          if (controls.length) {
            wrapTabFocus(event, controls);
          } else {
            event.preventDefault();
            panel.focus();
          }
        }
      }}
    >
      {children}
    </div>
  );
}
