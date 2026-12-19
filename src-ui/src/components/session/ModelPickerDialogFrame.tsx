import { type ReactNode, useId } from 'react';
import { AGENT_MODEL_LABEL } from '../../hooks/useAgentModelLabel';
import { MOBILE_MEDIA_QUERY, useIsMobile } from '../../hooks/useIsMobile';
import { Button } from '../Button';
import { ResponsiveDialogInline } from '../ResponsiveDialogInline';
import { ResponsiveDialogHeader } from '../ResponsiveDialogSurface';

function getInitialFocus(panel: HTMLDivElement) {
  const preferSearch = !window.matchMedia(MOBILE_MEDIA_QUERY).matches;
  return (
    (preferSearch
      ? panel.querySelector<HTMLElement>('input[type="search"]')
      : null) ??
    panel.querySelector<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled)',
    )
  );
}

/**
 * Eager shell for both the rich model-picker chunk and its loading states.
 * Keeping this boundary outside React.lazy means opening the control always
 * creates a nested dialog that owns focus, Escape, dismissal, and return
 * focus; only the catalog body is allowed to arrive later.
 */
export function ModelPickerDialogFrame({
  children,
  onClose,
  returnFocusTarget,
  hostTitleId,
}: {
  children: ReactNode;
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
  const mobile = useIsMobile();
  const titleId = hostTitleId ?? ownTitleId;
  return (
    <ResponsiveDialogInline
      className="session-model-picker"
      titleId={hostTitleId ? undefined : ownTitleId}
      onClose={onClose}
      returnFocusTarget={returnFocusTarget}
      getInitialFocus={getInitialFocus}
    >
      {mobile ? (
        <div className="responsive-dialog-header">
          <div>
            <strong id={titleId}>{AGENT_MODEL_LABEL}</strong>
            <span>For this conversation</span>
          </div>
          <Button variant="ghost" className="tap-target" onClick={onClose}>
            Done
          </Button>
        </div>
      ) : (
        <ResponsiveDialogHeader
          titleId={titleId}
          title={AGENT_MODEL_LABEL}
          subtitle="For this conversation"
          closeLabel="Close model picker"
          onClose={onClose}
        />
      )}
      {children}
    </ResponsiveDialogInline>
  );
}
