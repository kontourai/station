import type { ReactNode } from 'react';
import { formatNotificationTime } from '../../utils/notifications';
import { CheckGlyph, PauseGlyph, WarningGlyph } from '../icons/Glyph';
import './row-words.css';
import './FinishedLine.css';

const OUTCOMES = {
  done: <CheckGlyph />,
  stopped: <PauseGlyph />,
  failed: <WarningGlyph />,
};

/** The words of a finished row, the same wherever one is listed. */
export function FinishedLine({
  mark,
  title,
  detail,
  at,
  unread,
  outcome,
}: {
  /** In place of the dot, where everything listed is new. */
  mark?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  /** When the work finished. */
  at: string;
  unread: boolean;
  /** Once read, a sign in the dot's place for how it ended. */
  outcome?: keyof typeof OUTCOMES;
}) {
  return (
    <>
      {mark ?? (
        <span
          className="finished-row__mark"
          data-unread={unread || undefined}
          aria-hidden="true"
        >
          {!unread && outcome && OUTCOMES[outcome]}
        </span>
      )}
      <span className="need-row__text">
        <span className="need-row__title">
          {unread && <span className="sr-only">New:</span>} {title}
        </span>
        {detail && <span className="need-row__detail">{detail}</span>}
      </span>
      <time className="need-row__time" dateTime={at}>
        {formatNotificationTime(at)}
      </time>
    </>
  );
}
