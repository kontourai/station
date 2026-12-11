/**
 * DeferredAppOverlays — the app-level overlays that are always mounted but
 * never needed for first paint, behind ONE lazy boundary.
 *
 * Members are unconditionally mounted global chrome that installs a window
 * listener/query at startup and renders nothing until asked: the command
 * palette (`open-command-palette` + ⌘K), native tray navigation, and the
 * Android agent-activity registration refresh.
 *
 * Nothing here follows a person between pages on its own: the guided first run
 * and its coachmark tour are gone, and a first-run Home is a plain page.
 *
 * WHY ONE BOUNDARY AND NOT MORE (archive#2652). Each `lazy( =>
 * import(...))` in the entry graph costs the entry chunk a chunk-registration
 * record — filename plus preload metadata — whether or not the chunk is ever
 * fetched. Folding a member into this existing boundary keeps the entry flat
 * and keeps it out of the first-paint graph, which is what the split was for.
 * Do not re-split these without re-measuring `npm run build:ui`.
 */

import { useEffect } from 'react';
import { useNavigationActions } from '../contexts/NavigationContext';
import { OPEN_CONNECTIONS_MODAL_EVENT } from '../lib/connectionModalEvents';
import { requestNotificationOpen } from '../lib/notificationStationOpen';
import { subscribeToTrayNavigation } from '../lib/trayNavigation';
import { isMainDesktopWindow } from '../platform/native/mainWindow';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import {
  AgentActivityLaunchRoutes,
  AgentActivityRefresher,
} from './AgentActivityRefresher';
import { CommandPalette } from './CommandPalette';
import { NotificationStationOpener } from './notifications/NotificationStationOpener';
import { RemoteSessionReaderHost } from './remote-session/RemoteSessionReaderHost';
import { ReportProblemHost } from './report-problem/ReportProblemHost';
import { SchedulerJobDialogHost } from './scheduler/SchedulerJobDialogHost';
import { TroubleshootHost } from './troubleshoot/TroubleshootHost';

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
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let stopListening: (() => void) | undefined;
    void import('../lib/notificationOpen')
      .then(({ subscribeToNotificationOpen }) => {
        if (active) {
          stopListening = subscribeToNotificationOpen(requestNotificationOpen);
        }
      })
      .catch(() => {
        // The desktop event bridge is optional in a browser renderer.
      });
    return () => {
      active = false;
      stopListening?.();
    };
  }, [enabled]);
  return null;
}

export default function DeferredAppOverlays() {
  return (
    <>
      <CommandPalette />
      <ReportProblemHost />
      <TroubleshootHost />
      <SchedulerJobDialogHost />
      <RemoteSessionReaderHost />
      <TrayNavigationListener />
      <NotificationStationOpener />
      <NotificationOpenListener />
      <AgentActivityRefresher />
      <AgentActivityLaunchRoutes />
    </>
  );
}
