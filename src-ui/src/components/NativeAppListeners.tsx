import { useEffect } from 'react';
import { useNavigationActions } from '../contexts/NavigationContext';
import { OPEN_CONNECTIONS_MODAL_EVENT } from '../lib/connectionModalEvents';
import { subscribeToNotificationOpen } from '../lib/notificationOpen';
import { requestNotificationOpen } from '../lib/notificationStationOpen';
import { subscribeToTrayNavigation } from '../lib/trayNavigation';
import { isMainDesktopWindow } from '../platform/native/mainWindow';
import { NativeShellPreviews } from '../platform/native/NativeShellPreviews';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import {
  AgentActivityLaunchRoutes,
  AgentActivityRefresher,
} from './AgentActivityRefresher';

function TrayNavigationListener() {
  const { navigate } = useNavigationActions();
  useEffect(
    () =>
      subscribeToTrayNavigation(navigate, () =>
        window.dispatchEvent(
          new CustomEvent(OPEN_CONNECTIONS_MODAL_EVENT, {
            detail: { mode: 'devices' },
          }),
        ),
      ),
    [navigate],
  );
  return null;
}

/**
 * A click on a native notification alert opens its in-app link (#2608) on
 * the Station the alert came from.
 */
function NotificationOpenListener() {
  const profile = usePlatformProfile();
  const enabled =
    profile.isTauri &&
    profile.isDesktop &&
    !profile.isMobile &&
    isMainDesktopWindow();
  useEffect(
    () =>
      enabled
        ? subscribeToNotificationOpen(requestNotificationOpen)
        : undefined,
    [enabled],
  );
  return null;
}

export default function NativeAppListeners() {
  return (
    <>
      <TrayNavigationListener />
      <NotificationOpenListener />
      <AgentActivityRefresher />
      <NativeShellPreviews />
      <AgentActivityLaunchRoutes />
    </>
  );
}
