import {
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
} from 'react';
import { createPortal } from 'react-dom';
import { triggerHaptic } from '../../platform/native/haptics';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { LazyBoundary } from '../LazyBoundary';
import type { PromptModalProps } from './PromptModal';

export interface ConfirmModalProps {
  isOpen: boolean;
  title: string;
  /** Small line above the title, e.g. who is asking. */
  eyebrow?: ReactNode;
  message: string;
  /** Structured detail under the message, e.g. what a deletion removes. */
  details?: ReactNode;
  confirmLabel?: string;
  /**
   * Refuse the confirm when the action would change nothing. The dialog stays
   * readable — it is what explains why there is nothing to do — instead of
   * offering a button whose request the server would answer with a no-op.
   */
  confirmDisabled?: boolean;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  returnFocusTarget?: HTMLElement | null;
  variant?: 'danger' | 'warning' | 'default';
  /**
   * `alertdialog` when the prompt interrupts to guard something — unsaved
   * work, a destructive action. Assistive tech announces the two roles
   * differently, so this is not cosmetic. A `danger` confirmation is one by
   * definition, so it defaults to `alertdialog`; every other variant
   * defaults to `dialog`.
   */
  role?: 'dialog' | 'alertdialog';
  pending?: boolean;
  /** A failed confirmation stays in context and is announced in the dialog. */
  error?: string | null;
  /**
   * Extra overlay classes. Every dialog is already the shared bottom sheet on
   * a phone (`Dialog`), so this is for a caller's own overlay styling.
   */
  overlayClassName?: string;
}

/**
 * Portal boundary containment. React synthetic events follow the React tree,
 * not the DOM tree, so an event raised inside a portal still bubbles to the
 * component that rendered `<ConfirmModal>` — even though the DOM node lives on
 * `document.body`. archive#1111: `ACPConnectionCard` puts `onClick` on its root
 * `<div>`, so dismissing a "remove this connection" dialog by clicking the
 * scrim also fired the card's select handler.
 *
 * The portal is this component's own implementation detail; none of its 22 call
 * sites can be expected to know they are hosting one. So the leak is stopped
 * here, at the boundary that creates it, rather than by asking every consumer
 * to defend against it.
 *
 * The wrapper that carries these handlers is deliberately unstyled: its only
 * child is the `position: fixed` overlay, so it collapses to a zero-height
 * block at the end of `<body>` and contributes nothing to layout.
 */
function containToPortal(event: MouseEvent | PointerEvent) {
  event.stopPropagation();
}

export function ConfirmModal({
  isOpen,
  title,
  message,
  details,
  confirmLabel = 'Confirm',
  confirmDisabled = false,
  cancelLabel = 'Cancel',
  onConfirm,
  onCancel,
  variant = 'default',
  role = variant === 'danger' ? 'alertdialog' : 'dialog',
  pending = false,
  error = null,
  eyebrow,
  overlayClassName,
  returnFocusTarget,
}: ConfirmModalProps) {
  const messageId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const confirmHeldFocus = useRef(false);

  // A focused button that becomes disabled gives its focus to the page, and
  // says so with no blur event. Escape and Tab then no longer reach the
  // dialog, and Tab walks the page behind it. Cancel is always there: it
  // takes the focus the confirm button can no longer hold.
  useLayoutEffect(() => {
    if (!isOpen || !confirmDisabled) return;
    if (
      !confirmHeldFocus.current &&
      document.activeElement !== confirmRef.current
    )
      return;
    confirmHeldFocus.current = false;
    cancelRef.current?.focus();
  }, [isOpen, confirmDisabled]);

  if (!isOpen) return null;

  // Portalled to the document body rather than rendered where it is used. The
  // overlay is `position: fixed`, which is only relative to the viewport while
  // no ancestor establishes a containing block — and a `transform` does, even
  // an identity one mid-transition. archive#1069: the profile page's stat cards
  // lift on hover (`.profile-stats-grid > .profile-card:hover { transform }`),
  // and because this modal rendered inside one of those cards the two states
  // fed each other every frame — full-viewport overlay covers the cursor, so
  // the card is `:hover`, so the card takes a transform, so the overlay
  // collapses to the card's box, so the cursor is outside it, so `:hover`
  // drops. The dialog oscillated at 60Hz and was never clickable. Ancestors
  // also commonly clip (`.profile-card` sets `overflow: hidden`) or trap the
  // stacking order, which is the same reason the header menus portal.
  //
  // `Dialog` (over `ResponsiveDialogSurface`) owns the chrome AND the modal
  // lifecycle this component used to half-implement. The per-instance
  // `aria-labelledby` id moved with it: two open dialogs used to emit the same
  // `id="confirm-modal-title"` and the label resolved to whichever the
  // document held first (archive#1111) — `Dialog`'s own `useId` keeps that
  // fix, for every dialog rather than this one.
  // focus containment, focus restoration, Escape, backdrop
  // dismissal, and VisualViewport geometry. Before archive#1110 the whole of
  // the focus handling here was `firstBtn?.focus`, so `aria-modal="true"` was
  // a claim the DOM did not back — the second Tab walked out of the dialog into
  // the app behind it, and closing stranded focus on `<body>`.
  return createPortal(
    <div className="confirm-modal-portal" onPointerDown={containToPortal}>
      <Dialog
        title={title}
        ariaDescribedBy={message ? messageId : undefined}
        {...(eyebrow ? { eyebrow } : {})}
        closeLabel={`Close ${title}`}
        onClose={onCancel}
        role={role}
        size="sm"
        {...(overlayClassName ? { overlayClassName } : {})}
        panelClassName={`station-dialog--${variant}`}
        initialFocusRef={cancelRef}
        initialFocusPolicy="always"
        // These dialogs answer a question the user just asked; they are not a
        // navigable destination. Keeping them out of history preserves the
        // behaviour every call site has today, and keeps the unsaved-changes
        // guard — which is itself intercepting a navigation — from pushing a
        // history entry while it decides whether that navigation may proceed.
        historyMode="none"
        returnFocusTarget={returnFocusTarget}
        footer={
          <>
            <Button
              ref={cancelRef}
              variant="secondary"
              onClick={(event) => {
                event.stopPropagation();
                onCancel();
              }}
            >
              {cancelLabel}
            </Button>
            <Button
              ref={confirmRef}
              variant={variant === 'danger' ? 'danger' : 'primary'}
              disabled={confirmDisabled}
              onFocus={() => {
                confirmHeldFocus.current = true;
              }}
              onBlur={() => {
                confirmHeldFocus.current = false;
              }}
              className={pending ? 'is-pending' : undefined}
              aria-busy={pending || undefined}
              aria-disabled={pending || undefined}
              onClick={(event) => {
                event.stopPropagation();
                if (pending) return;
                triggerHaptic(variant === 'danger' ? 'error' : 'medium');
                onConfirm();
              }}
            >
              {pending && (
                <span className="button__spinner" aria-hidden="true" />
              )}
              {pending ? `${confirmLabel}…` : confirmLabel}
            </Button>
          </>
        }
      >
        <p id={messageId} className="station-dialog__message">
          {message}
        </p>
        {details}
        {error && (
          <p className="editor-error" role="alert">
            {error}
          </p>
        )}
      </Dialog>
    </div>,
    document.body,
  );
}

// Both prompt callers already load this module for confirmations.
const loadPrompt = () => import('./PromptModal');

export function LazyPromptModal(props: PromptModalProps) {
  return (
    <LazyBoundary
      load={loadPrompt}
      pending={null}
      shareAcrossMounts
      componentProps={props}
      unavailable={(retry) => (
        <ConfirmModal
          isOpen
          title={props.title}
          message="Couldn't load the prompt."
          eyebrow={
            props.paneHost?.requester && `From ${props.paneHost.requester}`
          }
          overlayClassName={props.paneHost ? undefined : 'modal-overlay'}
          returnFocusTarget={props.returnFocusTarget}
          confirmLabel="Retry"
          onConfirm={retry}
          onCancel={props.onCancel}
        />
      )}
    />
  );
}
