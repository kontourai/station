import type { ReactNode } from 'react';
import './AwaitedText.css';

/**
 * Words that are on their way, in the place they will take: the likely text
 * itself, drawn as bars and read by nobody. So it wraps as the text will, and
 * nothing below it moves when the answer comes.
 */
export function AwaitedText({
  label,
  children,
}: {
  /** What a screen reader hears while it waits. */
  label: string;
  children: ReactNode;
}) {
  return (
    <span role="status" aria-busy="true" aria-label={label}>
      <span className="awaited-text" aria-hidden="true">
        {children}
      </span>
    </span>
  );
}
