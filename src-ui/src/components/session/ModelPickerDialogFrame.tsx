import {
  captureReturnFocus,
  restoreReturnFocus,
} from '@kontourai/station-shared/return-focus';
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
} from 'react';
import { AGENT_MODEL_LABEL } from '../../hooks/useAgentModelLabel';
import { MOBILE_MEDIA_QUERY } from '../../hooks/useIsMobile';
import { FOCUSABLE_SELECTOR, wrapTabFocus } from '../../utils/focusable';
import { ResponsiveDialogHeader } from '../ResponsiveDialogSurface';

/**
 * Eager shell for both the rich model-picker chunk and its loading states.
 * Keeping this boundary outside React.lazy means opening the control always
 * creates a nested dialog that owns focus, Escape, dismissal, and return
 * focus; only the catalog body is allowed to arrive later.
 */
export function ModelPickerDialogFrame({
  children,
  title = AGENT_MODEL_LABEL,
  onClose,
  returnFocusTarget,
  hostTitleId,
}: {
  children: ReactNode;
  title?: string;
  onClose: () => void;
  /**
   * The control that opened the picker. Without it the frame returns focus to
   * whatever was focused when it mounted, which is wrong for a frame that
   * replaces a loading frame: focus then sits inside the frame being removed.
   */
  returnFocusTarget?: HTMLElement | null;
  /**
   * Set when the picker sits inside a dialog surface that already is the
   * dialog (the composer's model popover): the frame is then not a second
   * `role="dialog"` (#4403), and its title takes this id so the host is
   * named by the visible title. Unset, the frame is the dialog itself.
   */
  hostTitleId?: string;
}) {
  const ownTitleId = useId();
  const titleId = hostTitleId ?? ownTitleId;
  const panelRef = useRef<HTMLDivElement>(null);
  // Read once, at mount, like the focus it stands in for.
  const returnFocusTargetRef = useRef(returnFocusTarget);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const containFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const controls = Array.from(
      panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? [],
    );
    if (controls.length === 0) {
      event.preventDefault();
      panelRef.current?.focus();
      return;
    }
    wrapTabFocus(event, controls);
  };

  useEffect(() => {
    const previouslyFocused = captureReturnFocus(returnFocusTargetRef.current);
    const panel = panelRef.current;
    const handlePointerDown = (event: PointerEvent) => {
      if (!panelRef.current?.contains(event.target as Node)) {
        onCloseRef.current();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    const preferSearch = !window.matchMedia(MOBILE_MEDIA_QUERY).matches;
    const focusable =
      (preferSearch
        ? panel?.querySelector<HTMLElement>('input[type="search"]')
        : null) ??
      panel?.querySelector<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled)',
      );
    focusable?.focus();
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      restoreReturnFocus(previouslyFocused, panel);
    };
  }, []);

  return (
    <div
      ref={panelRef}
      className="session-model-picker"
      // Inside a host dialog the host owns the dialog role and its name.
      {...(hostTitleId
        ? {}
        : { role: 'dialog' as const, 'aria-labelledby': titleId })}
      tabIndex={-1}
      onKeyDownCapture={containFocus}
    >
      <ResponsiveDialogHeader
        titleId={titleId}
        title={title}
        subtitle="For this conversation"
        closeLabel="Close model picker"
        onClose={onClose}
      />
      {children}
    </div>
  );
}
