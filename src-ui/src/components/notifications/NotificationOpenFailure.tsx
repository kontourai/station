import { openConnectionsModal } from '../../lib/connectionModalEvents';
import {
  type NotificationOpenNotice,
  setNotificationOpenNotice,
} from '../../lib/notificationStationOpen';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { ErrorState } from '../state';

type FailureNotice = Exclude<
  NotificationOpenNotice,
  { kind: 'switching' | 'not-found' }
>;

export default function NotificationOpenFailure({
  notice,
}: {
  notice: FailureNotice;
}) {
  const dismiss = () => setNotificationOpenNotice(null);
  const manage = () => {
    dismiss();
    openConnectionsModal({ mode: 'list' });
  };
  const copy = noticeCopy(notice);
  const retry =
    notice.kind === 'switch-failed' ||
    notice.kind === 'unreachable' ||
    notice.kind === 'unconfirmed'
      ? () => {
          dismiss();
          notice.retry();
        }
      : undefined;
  return (
    <div className="notification-station-notice">
      <ErrorState
        variant="default"
        title={copy.title}
        description={copy.description}
        action={
          <ActionRow
            label="Notification actions"
            overflowLabel="More notification actions"
            primary={
              retry ? (
                <Button variant="primary" size="sm" onClick={retry}>
                  Retry
                </Button>
              ) : (
                <Button variant="primary" size="sm" onClick={manage}>
                  Manage Stations
                </Button>
              )
            }
            secondary={
              <Button size="sm" onClick={retry ? manage : dismiss}>
                {retry ? 'Manage Stations' : 'Dismiss'}
              </Button>
            }
          />
        }
      />
    </div>
  );
}

function noticeCopy(notice: FailureNotice): {
  title: string;
  description: string;
} {
  switch (notice.kind) {
    case 'not-saved':
      return {
        title: 'Station not on this device',
        description:
          "The notification came from a Station that isn't saved here.",
      };
    case 'unconfirmed':
      return {
        title: "Couldn't confirm the Station",
        description:
          "This Station's identity isn't known yet, so the conversation was not opened.",
      };
    case 'switch-failed':
      return {
        title: `Couldn't switch to ${notice.stationName}`,
        description: 'The conversation was not opened.',
      };
    case 'forbidden':
      return {
        title: 'No access to this conversation',
        description: 'This device is not allowed to read it.',
      };
    case 'unreachable':
      return {
        title: "Couldn't open the conversation",
        description: 'The Station did not answer.',
      };
  }
}
