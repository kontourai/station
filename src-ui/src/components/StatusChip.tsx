import { type SemanticTone, toneForValue } from '@kontourai/ui/react';
import type { ReactNode } from 'react';
import './StatusChip.css';

/** The tones are the kit's, which the app's status data already speaks. */
type StatusChipTone = SemanticTone;

/**
 * The one chip for a state a screen says in a sentence-case word or two
 * ("Signed in", "Needs you", "Off", "Running"): a leading dot and a soft fill
 * in the tone, with the text in the tone's readable ink. The kit's `Badge` and
 * `StatusBadge` are uppercase mono tags for a different job, so they are not
 * this (the kit keeps them as they are; Station does not fork their CSS). A
 * kind or scope is a `Tag`, a number is a `Count`.
 *
 * The tone carries meaning only: green is fine (`positive`), amber needs you
 * (`caution`), red has stopped working (`negative`), blue is under way
 * (`active`), grey is neither (`neutral`). `running` swaps the dot for an open
 * ring, for work that is in progress.
 */
export function StatusChip({
  tone,
  running = false,
  role,
  className,
  children,
}: {
  /** Left out, the tone is read from the words, as the kit's `Badge` did. */
  tone?: StatusChipTone;
  running?: boolean;
  /** `status` for a chip that appears after an action, so it is announced. */
  role?: 'status';
  className?: string;
  children: ReactNode;
}) {
  const resolved =
    tone ?? (typeof children === 'string' ? toneForValue(children) : 'neutral');
  return (
    <span
      role={role}
      className={[
        'status-pill',
        `status-pill--${resolved}`,
        running && 'status-pill--running',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <span className="status-pill__dot" aria-hidden="true" />
      {children}
    </span>
  );
}
