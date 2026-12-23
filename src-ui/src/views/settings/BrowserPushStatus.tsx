import { Button } from '../../components/Button';
import { CheckGlyph } from '../../components/icons/Glyph';
import { usePushNotificationsState } from '../../contexts/PushNotificationsContext';

export function BrowserPushStatus() {
  const notifications = usePushNotificationsState();

  if (!notifications.supported) {
    return notifications.error ? (
      <div className="settings__notif-error" role="alert">
        {notifications.error}
      </div>
    ) : null;
  }

  if (notifications.permission === 'denied') {
    return (
      <div className="settings__notif-subscribe" role="status">
        <strong>Notifications blocked.</strong> Allow notifications in your
        browser’s site settings, then return here.
      </div>
    );
  }

  return (
    <div className="settings__notif-subscribe">
      {notifications.subscribed ? (
        <div className="settings__notif-subscribed">
          <span className="settings__notif-status">
            <CheckGlyph /> Subscribed to push notifications
          </span>
          <Button type="button" size="sm" onClick={notifications.unsubscribe}>
            Unsubscribe
          </Button>
        </div>
      ) : (
        <Button type="button" size="sm" onClick={notifications.subscribe}>
          Enable push notifications
        </Button>
      )}
      {notifications.error && (
        <div className="settings__notif-error">{notifications.error}</div>
      )}
    </div>
  );
}
