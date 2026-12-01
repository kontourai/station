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
  children,
}: {
  to: string;
  className?: string;
  /** An accessible name that begins with the visible words. */
  label?: string;
  children: ReactNode;
}) {
  const { navigate } = useNavigation();
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    navigate(to);
  };
  return (
    <a
      href={to}
      className={className ? `inline-link ${className}` : 'inline-link'}
      aria-label={label}
      onClick={onClick}
    >
      {children}
    </a>
  );
}
