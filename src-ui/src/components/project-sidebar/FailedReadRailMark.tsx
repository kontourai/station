import { Button } from '../Button';
import { WarningGlyph } from '../icons/Glyph';
import type { RetainedReadFailure } from '../state/useRetainedReadFailure';

/**
 * A failed list read in the icon rail: one warning mark, named for screen
 * readers and on hover. The rail has no room for `ReadFailure`'s words, which
 * wrapped there to one letter a line. A failure Retry cannot fix shows the mark
 * and no button, the same decision the expanded row takes.
 * A pending re-check dims the mark in place: `pending`'s spinner would sit
 * beside it and push it off the rail's centre line.
 */
export function FailedReadRailMark({
  thing,
  failure,
  onRetry,
}: {
  thing: string;
  failure: Pick<RetainedReadFailure, 'retrying' | 'retryable'>;
  onRetry: () => void;
}) {
  const title = `Couldn't load ${thing}`;
  return failure.retryable ? (
    <Button
      variant="ghost"
      size="sm"
      className="sidebar__projects-failed-rail"
      aria-label={`${title}. Retry`}
      title={`${title} · Retry`}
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
}
