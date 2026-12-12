import type { SemanticTone } from '@kontourai/ui/react';
import type { ReactNode } from 'react';
import './StatusChip.css';

/**
 * The chip itself, for a caller that names its tone. `StatusChip` adds the one
 * thing this leaves out: reading a tone from the words when none is given,
 * which pulls the kit's word-to-tone table with it. A surface on the eager
 * entry path that always names its tone (the access wait) draws this directly,
 * so that table stays out of the first-paint bundle.
 */
export function StatusChipFrame({
  tone,
  running = false,
  role,
  className,
  children,
  glyph,
}: {
  tone: SemanticTone;
  running?: boolean;
  role?: 'status';
  className?: string;
  children: ReactNode;
  glyph?: ReactNode;
}) {
  return (
    <span
      role={role}
      className={[
        'status-pill',
        `status-pill--${tone}`,
        running && 'status-pill--running',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {glyph ?? <span className="status-pill__dot" aria-hidden="true" />}
      {children}
    </span>
  );
}
