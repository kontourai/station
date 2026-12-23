import { type ReactNode, useEffect, useRef } from 'react';
import { Button } from '../Button';
import {
  CheckGlyph,
  CloseGlyph,
  InfoGlyph,
  WarningGlyph,
} from '../icons/Glyph';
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
  action?: { label: string; onClick: () => void; pending?: boolean };
  onDismiss?: () => void;
  /**
   * How often the person has tried. It marks the notice as an answer to them:
   * it is brought into view, and a second failure is seen and heard.
   */
  attempt?: number;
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
  className,
  children,
}: {
  notice: AttachedNoticeMessage | null;
  place?: 'line' | 'over';
  /** For `over`: the edge of the parent it hangs from. */
  side?: 'top' | 'bottom';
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
        <div className="attached-notice__text" role="status">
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
            variant="ghost"
            tone="link"
            size="sm"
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
