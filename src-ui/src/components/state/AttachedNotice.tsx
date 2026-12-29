// The two one-line notices about something that stays on screen. They share a
// file so that both are in the shell's first download: the bundler places whole
// files, and the shell draws `HeldReadNote`.
import { type ReactNode, useEffect, useRef } from 'react';
import { useStationAnswers } from '../../hooks/useOnline';
import { messageTime } from '../../utils/relativeTime';
import { Button } from '../Button';
import {
  CheckGlyph,
  CloseGlyph,
  InfoGlyph,
  WarningGlyph,
} from '../icons/Glyph';
import { type UpdatingSource, useUpdating } from '../refresh/updatingSource';
import './AttachedNotice.css';

export interface AttachedNoticeMessage {
  /**
   * One meaning each. `warning`: it didn't happen, and trying again or the
   * action beside it can still make it happen. `danger`: something is lost or
   * can't be done, and trying again won't change that. `success`: it happened.
   * `info`: news, nothing to do.
   */
  tone: 'warning' | 'danger' | 'success' | 'info';
  /** What happened, in a few words. Lists of names belong behind the action. */
  text: string;
  detail?: ReactNode;
  /** The next step. */
  action?: {
    label: string;
    onClick: () => void;
    pending?: boolean;
    variant?: 'primary' | 'link';
  };
  onDismiss?: () => void;
  /**
   * How often the person has tried. It marks the notice as an answer to them:
   * it is brought into view, and a second failure is seen and heard.
   */
  attempt?: number;
  /** Seen again, but read out before: it is not announced a second time. */
  silent?: boolean;
}

/**
 * The person's tries at a read, for `attempt`. Its automatic tries do not
 * count: `pressedAt` is the read's failure count when Retry was first pressed.
 */
export function triesFrom(
  pressedAt: number | undefined,
  failures: number,
): number | undefined {
  return pressedAt === undefined ? undefined : failures - pressedAt + 1;
}

const TONE_GLYPH = {
  warning: WarningGlyph,
  danger: WarningGlyph,
  success: CheckGlyph,
  info: InfoGlyph,
};

/**
 * What happened to one field, row or box, shown on it. Nothing else moves when
 * it comes, changes or goes.
 *
 * `place="line"` takes over a line that is always there; `children` is what
 * that line says otherwise. `place="over"` is for a control without such a
 * line: it lies over what follows (`side="bottom"`) or precedes it, and its
 * parent must be `position: relative`. A text that needs more room grows over
 * its neighbours; it is never cut off.
 *
 * Keep it mounted and pass `notice={null}`: a status region that is inserted
 * already filled is not reliably announced. The result of a write beside its
 * button is `WriteOutcome`; a failed read is `ReadFailure`.
 */
export function AttachedNotice({
  notice,
  place = 'line',
  side = 'bottom',
  id,
  className,
  children,
}: {
  notice: AttachedNoticeMessage | null;
  place?: 'line' | 'over';
  /** For `over`: the edge of the parent it hangs from. */
  side?: 'top' | 'bottom';
  /** Of the text, for the control it is about to be described by. */
  id?: string;
  className?: string;
  children?: ReactNode;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const attempt = notice?.attempt;
  const shown = notice !== null;
  useEffect(() => {
    if (shown && attempt !== undefined)
      strip.current?.scrollIntoView?.({ block: 'nearest' });
  }, [shown, attempt]);
  const Glyph = notice && TONE_GLYPH[notice.tone];
  const primary = notice?.action?.variant === 'primary';
  const failed = notice?.tone === 'warning' || notice?.tone === 'danger';
  return (
    <div
      className={[
        'attached-notice',
        `attached-notice--${place}`,
        place === 'over' && `attached-notice--${side}`,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {place === 'line' && (
        <div className="attached-notice__rest" inert={shown}>
          {children}
        </div>
      )}
      <div
        ref={strip}
        className="attached-notice__strip"
        data-tone={notice?.tone}
        data-action={notice?.action?.variant}
      >
        {/* Replays with each attempt, apart from the region that is read out. */}
        {shown && (
          <span
            key={attempt}
            className="attached-notice__flash"
            aria-hidden="true"
          />
        )}
        {Glyph && (
          <span className="attached-notice__icon" aria-hidden="true">
            <Glyph />
          </span>
        )}
        <div
          className="attached-notice__text"
          role="status"
          id={id}
          aria-live={notice?.silent ? 'off' : undefined}
        >
          {notice && (
            <>
              <span
                className={notice.detail ? 'attached-notice__title' : undefined}
              >
                {notice.text}
              </span>
              {failed && attempt !== undefined && attempt > 1 && (
                <span className="attached-notice__attempts">
                  {` Tried ${attempt} times.`}
                </span>
              )}
              {notice.detail && (
                <div className="attached-notice__detail">{notice.detail}</div>
              )}
            </>
          )}
        </div>
        {notice?.action && (
          <Button
            variant={primary ? 'primary' : 'ghost'}
            tone={primary ? undefined : 'link'}
            size={primary ? undefined : 'sm'}
            pending={notice.action.pending}
            onClick={notice.action.onClick}
          >
            {notice.action.label}
          </Button>
        )}
        {notice?.onDismiss && (
          <Button
            variant="ghost"
            size="sm"
            className="attached-notice__dismiss"
            aria-label="Dismiss"
            onClick={notice.onDismiss}
          >
            <CloseGlyph />
          </Button>
        )}
      </div>
    </div>
  );
}

interface HeldAge {
  /** When the rows on screen arrived (`dataUpdatedAt`); 0 without rows. */
  since: number;
  /** A refresh that was refused or errored, not one that is merely pending. */
  failed?: boolean;
}

/**
 * How old rows from an earlier answer are, in the line of their heading:
 * "As of 4:52 PM". It shows while the Station button says "Offline", and after
 * a failed refresh, then with "Refresh". Fresh rows say nothing, and neither
 * does a list that never loaded: "Offline" is the Station button's word alone.
 *
 * Where the line is too short the time goes first, whole; a screen reader still
 * reads it. It takes no height, so the rows never move.
 */
export function HeldReadNote({
  since,
  failed = false,
  retrying,
  onRefresh,
  above,
  alone = false,
}: HeldAge & {
  /** A source keeps background-read churn inside this note. */
  retrying?: boolean | UpdatingSource;
  onRefresh?: () => void;
  /** The note over this one in the same column: the same time is said once. */
  above?: HeldAge;
  /** A line of its own, for rows without a heading. */
  alone?: boolean;
}) {
  const answers = useStationAnswers();
  const pending = useUpdating(retrying);
  if (answers && !failed) return null;
  const now = Date.now();
  const time = messageTime(since, now);
  const refresh = answers ? onRefresh : undefined;
  if (!time && !refresh) return null;
  if (
    above &&
    (!answers || above.failed) &&
    time &&
    messageTime(above.since, now) === time
  )
    return null;
  return (
    <div
      className={`held-read-note${alone ? ' held-read-note--alone' : ''}`}
      role="status"
    >
      {time && (
        <span className="held-read-note__time">
          {`As of ${time}`}
          {refresh && <span aria-hidden="true">{' ·'}</span>}
        </span>
      )}
      {refresh && (
        <Button
          variant="ghost"
          tone="link"
          size="sm"
          pending={pending}
          onClick={refresh}
        >
          Refresh
        </Button>
      )}
    </div>
  );
}
