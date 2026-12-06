import { type ButtonHTMLAttributes, forwardRef, type ReactNode } from 'react';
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

export const ActionControl = forwardRef<HTMLButtonElement, ActionControlProps>(
  function ActionControl(
    {
      variant = 'secondary',
      tone,
      size = 'md',
      active = false,
      pending = false,
      pendingLabel,
      className = '',
      disabled,
      children,
      ...props
    }: ActionControlProps,
    ref,
  ) {
    const look = currentLook(variant, tone);
    const classes = [
      'button',
      `button--${look.variant}`,
      look.link && 'button--link',
      size === 'sm' && 'button--small',
      active && 'is-active',
      pending && 'is-pending',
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
        disabled={disabled || pending}
        aria-busy={pending || undefined}
        {...props}
      >
        {pending && <span className="button__spinner" aria-hidden="true" />}
        {pending && pendingLabel !== undefined ? pendingLabel : children}
      </button>
    );
  },
);
