import { Button } from '../Button';
import { WarningGlyph } from '../icons/Glyph';
import { ErrorState } from './ErrorState';
import type { RetainedReadFailure } from './useRetainedReadFailure';

/**
 * A failed read, in the one voice: a danger badge, "Couldn't load {thing}"
 * and a ghost Retry (visual system section 3). Retry appears only when
 * `describeStationFailure` says retrying can help, and it is disabled while a
 * re-check is pending.
 *
 * Pair it with `useRetainedReadFailure`. `variant="prominent"` is for a pane
 * that has nothing else to show; lists and sidebars use the default row.
 *
 * It is only for a read with nothing held. Rows held from an earlier answer
 * keep their place and say so with `HeldReadNote` ("As of 4:52 PM · Refresh"),
 * never with this row.
 */
export function ReadFailure({
  failure,
  thing,
  onRetry,
  variant = 'compact',
  mark,
  className,
}: {
  failure: Pick<RetainedReadFailure, 'retrying' | 'retryable' | 'detail'>;
  /** What failed to load, as the reader names it: "projects", "run history". */
  thing: string;
  onRetry: () => void;
  variant?: 'compact' | 'prominent';
  /**
   * `"glyph"` for a narrow list (the sidebar): a bare mark, no badge box.
   * `"rail"` for the icon rail, which has no room for words (they wrapped to
   * one letter a line): the mark alone, named for screen readers and on hover.
   */
  mark?: 'badge' | 'glyph' | 'rail';
  className?: string;
}) {
  const title = `Couldn't load ${thing}`;
  if (mark === 'rail')
    return failure.retryable ? (
      <Button
        variant="ghost"
        size="sm"
        className="sidebar__projects-failed-rail"
        aria-label={`${title}. Retry`}
        title={`${title} · Retry`}
        // Dimmed in place: `pending`'s spinner would sit beside the mark and
        // push it off the rail's centre line.
        disabled={failure.retrying}
        aria-busy={failure.retrying || undefined}
        onClick={onRetry}
      >
        <WarningGlyph />
      </Button>
    ) : (
      <span
        role="img"
        className="sidebar__projects-failed-rail"
        aria-label={title}
        title={title}
      >
        <WarningGlyph />
      </span>
    );
  return (
    <ErrorState
      variant={variant}
      mark={mark}
      className={className}
      title={title}
      description={failure.detail}
      onRetry={failure.retryable ? onRetry : undefined}
      retrying={failure.retrying}
    />
  );
}
