import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import {
  ResponsiveDialogCloseButton,
  ResponsiveDialogSurface,
  type ResponsiveDialogSurfaceProps,
  ResponsiveSurfaceActions,
} from './ResponsiveDialogSurface';

/**
 * Whether the element's content overflows it. The dialog body is a keyboard
 * stop only while there is something to scroll: a short confirmation has
 * nothing to scroll, so the Tab order is its own controls.
 */
function useOverflows(ref: RefObject<HTMLElement | null>): boolean {
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () =>
      setOverflows(element.scrollHeight > element.clientHeight + 1);
    measure();
    // A box that is capped (the viewport limit) keeps its size while its
    // content grows, so resizes alone miss that. A child that updates below
    // this component also never re-renders it. The subtree's own changes
    // are the signal for both.
    const mutations =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver(measure);
    mutations?.observe(element, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    const resizes =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    if (resizes) {
      resizes.observe(element);
      for (const child of Array.from(element.children)) resizes.observe(child);
    }
    return () => {
      mutations?.disconnect();
      resizes?.disconnect();
    };
  });
  return overflows;
}

interface DialogProps {
  open?: boolean;
  /** Small uppercase line above the title (New Project's `PROJECT SETUP`). */
  eyebrow?: ReactNode;
  title: ReactNode;
  /** Optional second line under the title, muted. */
  subtitle?: ReactNode;
  /**
   * Accessible name for the close affordance ("Close new project"). Required
   * because "Close" alone is ambiguous once two dialogs can stack.
   */
  closeLabel: string;
  onClose: () => void;
  /**
   * Footer controls, rendered in a `ResponsiveSurfaceActions` row. Omit for a
   * dialog whose body commits (the New Chat picker: clicking a row starts the
   * chat) — but prefer a footer: a dialog with no visible commit was the
   * single most confusing surface in the audit (SHELL-02, and the New Chat
   * row of the view-but-can't-act inventory).
   */
  footer?: ReactNode;
  children: ReactNode;
  /**
   * `alertdialog` for a prompt that interrupts with something the user must
   * act on. Forwarded to `ResponsiveDialogSurface`, which is where the ARIA
   * contract lives.
   */
  role?: ResponsiveDialogSurfaceProps['role'];
  ariaDescribedBy?: string;
  dismissible?: boolean;
  historyMode?: ResponsiveDialogSurfaceProps['historyMode'];
  startFull?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  initialFocusPolicy?: ResponsiveDialogSurfaceProps['initialFocusPolicy'];
  returnFocusTarget?: ResponsiveDialogSurfaceProps['returnFocusTarget'];
  /** Panel width. `md` (560px) is the default; `lg` for form-heavy dialogs. */
  size?: 'sm' | 'md' | 'lg';
  /** Keep the panel centered on phones. Defaults to a bottom sheet. */
  mobilePlacement?: 'sheet' | 'center';
  /** Extra classes on the panel, for a surface that owns unusual geometry. */
  panelClassName?: string;
  overlayClassName?: string;
  /**
   * Hide the header close button. Escape and the backdrop still dismiss (that
   * is `dismissible`), so this is only for a surface whose header has no room
   * — never as a way to make a dialog harder to leave. Delete Job shipped
   * without an X while the Add Job dialog beside it had one; that
   * inconsistency is the reason this defaults to `false`.
   */
  hideClose?: boolean;
}

/**
 * The one Station dialog chrome: eyebrow · title · subtitle · close X, a
 * scroll-safe body, and a footer action row.
 *
 * The audit opened four dialogs in one session and found four different
 * systems (SHELL-02): New Project had an eyebrow, sentence-case labels and a
 * dark-outlined `Create`; Add Job had UPPERCASE labels and a teal-filled
 * primary; Delete Job had a red primary and NO close X — and those last two
 * open from the same table row. Source-side that was 20 distinct `*-modal__*`
 * class families sitting alongside `ResponsiveDialogSurface`.
 *
 * This composes `ResponsiveDialogSurface` rather than replacing it: that
 * component owns the hard parts (focus containment and restoration, Escape,
 * backdrop dismissal, VisualViewport geometry, dialog history) and is the
 * repo's registered responsive-surface owner. What was missing above it was
 * the *visual* contract, which is what lives here.
 *
 * The styles live in `index.css`, deliberately — the eagerly loaded sheet. A
 * dialog chrome defined in a lazily imported stylesheet renders unstyled for
 * whichever consumer opens first, which is exactly the bug
 * `ResponsiveDialogHeader` was created to fix.
 *
 * On a phone dialogs default to the shared bottom sheet (`index.css`).
 * Centered dialogs use the same chrome and visual-viewport containment.
 *
 * The classes are `station-dialog__*`, not `dialog__*`: @kontourai/ui already
 * owns a `.dialog` contract for its own Dialog primitive — one built on the
 * native `<dialog>` element, which is why Station does not consume it (no
 * VisualViewport containment, no mobile sheet geometry, no dialog history, no
 * return-focus). The first draft used the bare names and the kit's rules won
 * on the shared ones, rendering dialog titles in a display serif at uppercase
 * beside DM Sans sentence-case page titles. See the block comment in
 * index.css.
 */
export function Dialog({
  open,
  eyebrow,
  title,
  subtitle,
  closeLabel,
  onClose,
  footer,
  children,
  role,
  ariaDescribedBy,
  dismissible,
  historyMode,
  startFull,
  initialFocusRef,
  initialFocusPolicy,
  returnFocusTarget,
  size = 'md',
  mobilePlacement = 'sheet',
  panelClassName = '',
  overlayClassName = '',
  hideClose = false,
}: DialogProps) {
  const centered = mobilePlacement === 'center';
  const overlay = centered
    ? 'modal-overlay'
    : 'station-dialog__overlay responsive-sheet';
  const titleId = useId();
  const bodyRef = useRef<HTMLElement>(null);
  const bodyScrolls = useOverflows(bodyRef);

  return (
    <ResponsiveDialogSurface
      open={open}
      layer="dialog"
      role={role}
      onClose={onClose}
      ariaLabelledBy={titleId}
      ariaDescribedBy={ariaDescribedBy}
      dismissible={dismissible}
      historyMode={historyMode}
      startFull={startFull}
      initialFocusRef={initialFocusRef}
      initialFocusPolicy={initialFocusPolicy}
      returnFocusTarget={returnFocusTarget}
      overlayClassName={`${overlay} ${overlayClassName}`.trim()}
      panelClassName={`station-dialog station-dialog--${size}${centered ? ' modal-dialog' : ''} ${panelClassName}`.trim()}
    >
      <div className="station-dialog__header">
        <div className="station-dialog__heading">
          {eyebrow && <p className="station-dialog__eyebrow">{eyebrow}</p>}
          <h2 className="station-dialog__title" id={titleId}>
            {title}
          </h2>
          {subtitle && <p className="station-dialog__subtitle">{subtitle}</p>}
        </div>
        {!hideClose && (
          <ResponsiveDialogCloseButton label={closeLabel} onClick={onClose} />
        )}
      </div>
      <section
        ref={bodyRef}
        className="station-dialog__body"
        aria-labelledby={titleId}
        tabIndex={bodyScrolls ? 0 : undefined}
      >
        {children}
      </section>
      {footer && (
        <ResponsiveSurfaceActions className="station-dialog__footer">
          {footer}
        </ResponsiveSurfaceActions>
      )}
    </ResponsiveDialogSurface>
  );
}
