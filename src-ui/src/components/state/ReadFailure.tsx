import { useOnline } from '../../hooks/useOnline';
import { messageTime } from '../../utils/relativeTime';
import { Button } from '../Button';
import { OfflineGlyph, TimeGlyph } from '../icons/Glyph';
import { useWarningVisibility } from '../notifications/hidden-warnings';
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
 * keep their place and say so with `HeldReadNote` ("From 4:52 PM · Refresh"),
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
  /** `"glyph"` for a narrow list (the sidebar): a bare mark, no badge box. */
  mark?: 'badge' | 'glyph';
  className?: string;
}) {
  return (
    <ErrorState
      variant={variant}
      mark={mark}
      className={className}
      title={`Couldn't load ${thing}`}
      description={failure.detail}
      onRetry={failure.retryable ? onRetry : undefined}
      retrying={failure.retrying}
    />
  );
}

/**
 * Rows that are held from an earlier answer, one line under their list:
 * "From 4:52 PM · Refresh", or "Offline · from 4:52 PM" while the connection
 * is down ("Offline" alone when nothing was ever held, with no action: it asks
 * again by itself when the connection returns). The rows stay; this says how old they are and is the one place to
 * ask again. `failed` is a refresh that was refused or errored, not one that is
 * merely pending. A 14px mark leads the line (a clock, or a broken signal while
 * offline), so the state reads by shape as well as by ink.
 */
interface HeldReadNoteProps {
  /** When the held answer arrived (`dataUpdatedAt`). */
  since: number;
  failed?: boolean;
  retrying?: boolean;
  onRefresh?: () => void;
  className?: string;
}

interface HeldWarning {
  id: string;
  label: string;
  facts: readonly unknown[];
}

export function HeldReadNote({
  warning,
  ...props
}: HeldReadNoteProps & { warning?: HeldWarning }) {
  return warning ? (
    <HideableHeldReadNote {...props} warning={warning} />
  ) : (
    <HeldReadStatus {...props} />
  );
}

function HideableHeldReadNote({
  warning,
  ...props
}: HeldReadNoteProps & { warning: HeldWarning }) {
  const online = useOnline();
  const { hidden, onHide } = useWarningVisibility(
    warning.id,
    !online
      ? undefined
      : props.failed
        ? {
            label: warning.label,
            fingerprint: JSON.stringify([props.since, ...warning.facts]),
          }
        : null,
  );
  return online && hidden ? null : (
    <HeldReadStatus {...props} onHide={onHide} />
  );
}

function HeldReadStatus({
  since,
  failed = false,
  retrying = false,
  onRefresh,
  className,
  onHide,
}: HeldReadNoteProps & { onHide?: () => void }) {
  const online = useOnline();
  const time = since > 0 ? messageTime(since, Date.now()) : '';
  if (online && !failed) return null;
  const text = !online
    ? time
      ? `Offline · from ${time}`
      : 'Offline'
    : time
      ? `From ${time}`
      : "Couldn't refresh";
  return (
    <div
      className={`held-read-note${className ? ` ${className}` : ''}`}
      data-offline={online ? undefined : 'true'}
      role="status"
    >
      {/* Shape as well as colour: a clock for rows held from an earlier answer,
          a broken signal while the connection is down. */}
      <span className="held-read-note__glyph" aria-hidden="true">
        {online ? <TimeGlyph /> : <OfflineGlyph />}
      </span>
      <span className="held-read-note__time">{text}</span>
      {online && onRefresh && <span aria-hidden="true">·</span>}
      {online && onRefresh && (
        <Button
          variant="ghost"
          tone="link"
          size="sm"
          pending={retrying}
          onClick={onRefresh}
        >
          Refresh
        </Button>
      )}
      {onHide && (
        <Button variant="ghost" size="sm" onClick={onHide}>
          Hide until it changes
        </Button>
      )}
    </div>
  );
}
