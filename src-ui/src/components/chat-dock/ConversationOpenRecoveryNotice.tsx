import { ActionRow } from '../ActionRow';
import { Button } from '../Button';

export interface ConversationOpenRecoveryNoticeProps {
  title: string;
  /**
   * A VERDICT only. `resolving` used to be a member, which is how a
   * conversation that was merely still being read got a red "is read-only"
   * alert on every reload; the transitional state now has its own muted line
   * in `ChatDockBody` and never reaches this component (#1582 E3/B6).
   *
   * Only `missing-session` (the Session is gone) and `resolved` (the server
   * resolved it and refused continuation) or `fork-ready` (the saved fork
   * refused first start — a writable resolution never
   * reaches this notice) are verdicts, and only they say "read-only". Every
   * other state is a failed check — the open read failed (`error`), the
   * server could not resolve it (`unavailable`), or the chat's own point-read
   * failed (`unverified`) — and says so instead (#2424). Callers pass their
   * status through unmapped, so this is the one place that decides which is
   * which.
   */
  state?:
    | 'engine-disconnected'
    | 'missing-session'
    | 'resolved'
    | 'fork-ready'
    | 'fresh-context-ready'
    | 'unavailable'
    | 'error'
    | 'unverified';
  onContinue?: () => void;
  onRetry?: () => void;
  onStartNew?: () => void;
}

/**
 * Conversation-only recovery chrome. Keeping it behind the owning chat
 * boundary means ordinary first paint does not pay for an exceptional open.
 */
export function ConversationOpenRecoveryNotice({
  title,
  state,
  onContinue,
  onRetry,
  onStartNew,
}: ConversationOpenRecoveryNoticeProps) {
  const verdict =
    state === 'engine-disconnected' ||
    state === 'missing-session' ||
    state === 'resolved' ||
    state === 'fork-ready' ||
    state === 'fresh-context-ready';
  const detail =
    state === 'engine-disconnected'
      ? 'Its engine is disconnected.'
      : state === 'missing-session'
        ? 'Its execution session is no longer available.'
        : verdict
          ? 'Station could not prove this chat can continue.'
          : // Names Retry only when Retry is on screen: a caller that cannot
            // re-check passes no `onRetry`, and the sentence must not point at it.
            onRetry
            ? 'Sending is paused. Retry to check again.'
            : 'Sending is paused.';

  return (
    <div className="conversation-open-recovery" role="status">
      <span className="conversation-open-recovery__detail">
        <strong title={title}>
          {verdict ? 'This chat is read-only.' : "Couldn't check this chat."}
        </strong>{' '}
        {detail}
      </span>
      <ActionRow
        className="conversation-open-recovery__actions"
        overflowLabel="More recovery actions"
        primaryFirst
        primary={
          onContinue ? (
            <Button variant="primary" onClick={onContinue}>
              Continue with another agent
            </Button>
          ) : onRetry ? (
            <Button variant="primary" onClick={onRetry}>
              Retry
            </Button>
          ) : undefined
        }
        secondary={
          onContinue
            ? onRetry && <Button onClick={onRetry}>Retry</Button>
            : onStartNew && <Button onClick={onStartNew}>Start new chat</Button>
        }
        overflow={
          onContinue && onStartNew
            ? [
                {
                  key: 'start-new',
                  label: 'Start new chat',
                  onSelect: onStartNew,
                },
              ]
            : undefined
        }
      />
    </div>
  );
}

import './ConversationOpenRecoveryNotice.css';
