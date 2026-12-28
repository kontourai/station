import { describeStationFailure } from '../../utils/stationFailure';
import { ACKNOWLEDGE_ATTENTION_ACTION } from '../attention/notificationRowActions';
import { Button } from '../Button';
import { SessionFailureAlert } from '../session-failure/SessionFailureAlert';
import { ErrorState } from '../state';

/** Recorded failure and its attention acknowledgement; mutation feedback is shared. */
export function SessionDetailErrors({
  failureText,
  failureCode,
  failureNote,
  onDismissFailure,
  dismissFailurePending = false,
  dismissFailureError,
}: {
  failureText: string | null;
  failureCode?: string;
  failureNote?: string | null;
  /** Acknowledge the session-failed attention item; absent when none is live. */
  onDismissFailure?: () => void;
  dismissFailurePending?: boolean;
  dismissFailureError?: unknown;
}) {
  return (
    <div className="sessions-detail__errors">
      {failureText || failureCode ? (
        <div className="sessions-detail__failure-card">
          <SessionFailureAlert
            target="active-station"
            failureText={failureText}
            failureCode={failureCode}
            note={failureNote ?? undefined}
          />
          {onDismissFailure && (
            <div className="sessions-detail__failure-actions">
              <Button
                variant="secondary"
                disabled={dismissFailurePending}
                onClick={onDismissFailure}
              >
                {ACKNOWLEDGE_ATTENTION_ACTION.label}
              </Button>
            </div>
          )}
          {dismissFailureError ? (
            <ErrorState
              variant="compact"
              title={describeStationFailure(dismissFailureError).body}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
