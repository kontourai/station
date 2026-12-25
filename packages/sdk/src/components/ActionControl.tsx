import {
  type ButtonHTMLAttributes,
  forwardRef,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import './ActionControl.css';

/**
 * Four variants: `primary` is the one filled action in a view, `secondary` is
 * the default, `ghost` is bare (with `tone="link"`, accent text for a link-like
 * action) and `danger` is a secondary button in the danger ink. A confirmation
 * dialog fills its confirming `danger` button; no other surface does.
 *
 * `success`, `danger-outline`, `link` and the `lg` size are retired. They
 * still render, as `secondary`, `danger`, `ghost` with `tone="link"` and `md`,
 * so a caller that has not moved yet keeps working; new code never uses them.
 */
export type ActionControlVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'danger'
  /** @deprecated Use `danger`. */
  | 'danger-outline'
  /** @deprecated Use `secondary`: a green button said nothing a chip does not. */
  | 'success'
  /** @deprecated Use `ghost` with `tone="link"`. */
  | 'link';
export interface ActionControlProps
  extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ActionControlVariant;
  /** `link` gives a `ghost` button the accent as its text colour. */
  tone?: 'link';
  /** `lg` is retired and renders as `md`. */
  size?: 'sm' | 'md' | 'lg';
  active?: boolean;
  pending?: boolean;
  pendingLabel?: ReactNode;
  /**
   * How the last pending action ended, set in the same update that clears
   * `pending`. A screen reader then hears "Save, done" or "Save, failed"
   * instead of only that the button is no longer busy.
   */
  outcome?: 'done' | 'failed';
  children?: ReactNode;
}

/** What a retired variant renders as. */
function currentLook(
  variant: ActionControlVariant,
  tone: ActionControlProps['tone'],
): { variant: 'primary' | 'secondary' | 'ghost' | 'danger'; link: boolean } {
  if (variant === 'link') return { variant: 'ghost', link: true };
  if (variant === 'danger-outline') return { variant: 'danger', link: false };
  if (variant === 'success') return { variant: 'secondary', link: false };
  return { variant, link: variant === 'ghost' && tone === 'link' };
}

const ANNOUNCER = 'data-action-announcer';
/** Long enough to be spoken, short enough not to be found later. */
const ENDED_MESSAGE_MS = 5_000;

/**
 * The hidden live region that speaks for the control. It sits in the control's
 * own modal when there is one, because a modal hides everything outside it.
 */
function announcer(control: HTMLElement): HTMLElement {
  const host =
    control.closest('dialog, [aria-modal="true"]') ??
    control.ownerDocument.body;
  const present = host.querySelector<HTMLElement>(`:scope > [${ANNOUNCER}]`);
  if (present) return present;
  const region = control.ownerDocument.createElement('div');
  region.setAttribute(ANNOUNCER, '');
  region.setAttribute('aria-live', 'polite');
  region.className = 'button__announcer';
  host.append(region);
  return region;
}

/** Takes an empty region out of the page, unless a person is on a control. */
function release(region: HTMLElement | null) {
  if (
    region &&
    !region.textContent &&
    !region.ownerDocument.activeElement?.matches('[data-slot="button"]')
  )
    region.remove();
}

/**
 * Tells the person who pressed a control that it is busy, then how it ended.
 * A control nobody pressed stays quiet.
 */
function usePressAnnouncements(
  pending: boolean,
  outcome: ActionControlProps['outcome'],
) {
  const press = useRef<{
    region: HTMLElement;
    name: string;
    busy: boolean;
  } | null>(null);
  // Present from focus on: a screen reader misses text in a region that
  // arrives together with it.
  const ready = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const last = press.current;
    if (!last || last.busy === pending) return;
    last.busy = pending;
    if (pending) {
      last.region.textContent = `${last.name}, busy`;
      return;
    }
    const ended = `${last.name}, ${outcome ?? 'no longer busy'}`;
    last.region.textContent = ended;
    press.current = null;
    setTimeout(() => {
      if (last.region.textContent !== ended) return;
      last.region.textContent = '';
      release(last.region);
    }, ENDED_MESSAGE_MS);
  }, [pending, outcome]);
  // A control that goes away while busy takes its message with it.
  useEffect(
    () => () => {
      if (press.current?.busy) press.current.region.textContent = '';
      release(press.current?.region ?? null);
      release(ready.current);
      ready.current = null;
    },
    [],
  );
  return {
    focused(control: HTMLElement) {
      ready.current = announcer(control);
    },
    pressed(control: HTMLElement) {
      // Named now: the label may change once the action is pending.
      const name =
        control.getAttribute('aria-label') ?? control.textContent?.trim();
      press.current = name
        ? { region: announcer(control), name, busy: false }
        : null;
    },
    /** A press that started nothing is not the cause of later work. */
    left() {
      if (!press.current?.busy) press.current = null;
      release(ready.current);
      ready.current = null;
    },
  };
}

/**
 * One key press is one activation. A control that keeps its focus while busy
 * would otherwise be pressed again, by the same held key, the moment it ends.
 */
function useHeldKey(unavailable: boolean) {
  const key = useRef<'up' | 'down' | 'spent'>('up');
  useEffect(() => {
    if (unavailable && key.current === 'down') key.current = 'spent';
  }, [unavailable]);
  return key;
}

export const ActionControl = forwardRef<HTMLButtonElement, ActionControlProps>(
  function ActionControl(
    {
      variant = 'secondary',
      tone,
      size = 'md',
      active = false,
      pending = false,
      pendingLabel,
      outcome,
      className = '',
      disabled,
      children,
      onFocus,
      onBlur,
      onKeyDown,
      onKeyUp,
      onClick,
      ...props
    }: ActionControlProps,
    ref,
  ) {
    // A browser takes focus off a disabled button and gives it to the page. So
    // while a person is on this control it is unavailable by `aria-disabled`
    // and by refusing the press; once they leave it is disabled natively.
    const [hasFocus, setHasFocus] = useState(false);
    const unavailable = Boolean(disabled) || pending;
    const held = unavailable && hasFocus;
    const announce = usePressAnnouncements(pending, outcome);
    const key = useHeldKey(unavailable);

    const look = currentLook(variant, tone);
    const classes = [
      'button',
      `button--${look.variant}`,
      look.link && 'button--link',
      size === 'sm' && 'button--small',
      active && 'is-active',
      pending && 'is-pending',
      held && 'is-unavailable',
      className,
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <button
        ref={ref}
        type="button"
        // A stable hook custom appearance CSS may select
        // (APPEARANCE_HOOKS in @kontourai/station-contracts/custom-appearance).
        data-slot="button"
        className={classes}
        {...props}
        disabled={unavailable && !held}
        aria-disabled={props['aria-disabled'] ?? (held || undefined)}
        aria-busy={props['aria-busy'] ?? (pending || undefined)}
        onFocus={(event) => {
          setHasFocus(true);
          announce.focused(event.currentTarget);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          // During a blur nothing has focus yet. A dialog that sees its content
          // change right then takes the focus as lost and pulls it to itself,
          // so wait until it has arrived somewhere, or nowhere. Switching
          // windows also blurs, but leaves this the active element.
          const control = event.currentTarget;
          const root = control.getRootNode() as Document;
          const arrived = () => {
            root.removeEventListener('focusin', arrived);
            clearTimeout(nowhere);
            if (root.activeElement === control) return;
            setHasFocus(false);
            announce.left();
          };
          const nowhere = setTimeout(arrived);
          root.addEventListener('focusin', arrived);
          key.current = 'up';
          onBlur?.(event);
        }}
        onKeyDown={(event) => {
          if (!event.repeat) key.current = unavailable ? 'spent' : 'down';
          onKeyDown?.(event);
        }}
        onKeyUp={(event) => {
          // Space presses on release.
          if (event.key === ' ' && key.current === 'spent')
            event.preventDefault();
          key.current = 'up';
          onKeyUp?.(event);
        }}
        onClick={(event) => {
          if (held || key.current === 'spent') {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          announce.pressed(event.currentTarget);
          onClick?.(event);
        }}
      >
        {pending && <span className="button__spinner" aria-hidden="true" />}
        {pending && pendingLabel !== undefined ? pendingLabel : children}
      </button>
    );
  },
);
