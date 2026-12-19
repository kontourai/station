import { type SemanticTone, Spinner, toneForValue } from '@kontourai/ui/react';
import type { ReactNode } from 'react';
import { StatusChipFrame } from './StatusChipFrame';
import { LiveStatusGlyph, workStatusGlyph } from './status/LiveStatusGlyph';

/** The tones are the kit's, which the app's status data already speaks. */
type StatusChipTone = SemanticTone;

// Keep the setup and connection spinner in the same chunk as the status chip.
export function StatusSpinner({ label }: { label: string }) {
  return <Spinner size={16} label={label} />;
}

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
 *
 * Drawn by `StatusChipFrame`; an eager-entry surface that names its tone
 * imports that instead, to keep the tone table out of the entry bundle.
 */
export function StatusChip({
  tone,
  running = false,
  workStatus,
  role,
  className,
  children,
}: {
  /** Left out, the tone is read from the words, as the kit's `Badge` did. */
  tone?: StatusChipTone;
  running?: boolean;
  /** The lifecycle word for a chat, run, or Task. */
  workStatus?: string;
  /** `status` for a chip that appears after an action, so it is announced. */
  role?: 'status';
  className?: string;
  children: ReactNode;
}) {
  const resolved =
    tone ?? (typeof children === 'string' ? toneForValue(children) : 'neutral');
  const kind =
    workStatus === undefined ? undefined : workStatusGlyph(workStatus);
  return (
    <StatusChipFrame
      tone={resolved}
      running={running}
      glyph={
        kind && <LiveStatusGlyph kind={kind} animate={kind === 'working'} />
      }
      role={role}
      className={className}
    >
      {children}
    </StatusChipFrame>
  );
}
