import type { MouseEvent, ReactNode } from 'react';
import { useNavigation } from '../contexts/NavigationContext';
import './InlineLink.css';

/**
 * A link to another page in the app: a real anchor that opens in place, and
 * opens in a new tab or window when a modifier asks.
 */
export function InlineLink({
  to,
  className,
  label,
  onNavigate,
  navigateTo,
  external = false,
  itemLink = false,
  children,
}: {
  to: string;
  className?: string;
  /** An accessible name that begins with the visible words. */
  label?: string;
  /** Runs before in-place navigation. Return false when the callback handles navigation. */
  onNavigate?: () => void | false;
  navigateTo?: () => void;
  external?: boolean;
  /** This link opens the row it is in, so a right-click opens the row's menu. */
  itemLink?: boolean;
  children: ReactNode;
}) {
  const { navigate } = useNavigation();
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    if (onNavigate?.() === false) return;
    if (navigateTo) navigateTo();
    else navigate(to);
  };
  return (
    <a
      href={to}
      className={className ? `inline-link ${className}` : 'inline-link'}
      aria-label={label}
      data-item-link={itemLink ? '' : undefined}
      {...(external
        ? { target: '_blank', rel: 'noopener noreferrer' }
        : { onClick })}
    >
      {children}
    </a>
  );
}
