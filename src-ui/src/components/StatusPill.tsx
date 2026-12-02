import type { ReactNode } from 'react';
import './StatusPill.css';

type StatusPillTone = 'positive' | 'caution' | 'negative' | 'neutral';

/**
 * The one status pill for a screen that says a state in a sentence-case word
 * or two ("Signed in", "1 needs you", "Off"): a leading dot and a soft fill in
 * the tone, with the text in the tone's readable ink. The kit's `Badge` and
 * `StatusBadge` are uppercase mono tags for a different job, so they are not
 * this. The tone carries meaning only: green is fine, amber needs you, red has
 * stopped working, grey is neither.
 */
export function StatusPill({
  tone,
  children,
}: {
  tone: StatusPillTone;
  children: ReactNode;
}) {
  return (
    <span className={`status-pill status-pill--${tone}`}>
      <span className="status-pill__dot" aria-hidden="true" />
      {children}
    </span>
  );
}
