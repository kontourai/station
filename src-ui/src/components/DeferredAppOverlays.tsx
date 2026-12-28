/**
 * Keep one overlay boundary in the app entry. Home loads these overlays
 * before it paints, so load the host listeners only inside Tauri. The
 * native host retains pending tray, notification and activity clicks
 * until their listeners subscribe.
 */
import { AfterFirstView } from '../app-shell/AfterFirstView';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import { LazyBoundary, noCard } from './LazyBoundary';
import { NotificationStationOpener } from './notifications/NotificationStationOpener';
import { RemoteSessionReaderHost } from './remote-session/RemoteSessionReaderHost';
import { ReportProblemHost } from './report-problem/ReportProblemHost';
import { SchedulerJobDialogHost } from './scheduler/SchedulerJobDialogHost';
import { TroubleshootHost } from './troubleshoot/TroubleshootHost';

const loadWaitingStarts = () => import('./home/WaitingStarts');
const loadNativeAppListeners = () => import('./NativeAppListeners');

export default function DeferredAppOverlays() {
  const { isTauri } = usePlatformProfile();
  return (
    <>
      <ReportProblemHost />
      <TroubleshootHost />
      <SchedulerJobDialogHost />
      <RemoteSessionReaderHost />
      <NotificationStationOpener />
      <AfterFirstView>
        <LazyBoundary
          load={loadWaitingStarts}
          unavailable={noCard}
          componentProps={{}}
          pending={null}
        />
      </AfterFirstView>
      {isTauri && (
        <LazyBoundary
          load={loadNativeAppListeners}
          componentProps={{}}
          pending={null}
        />
      )}
    </>
  );
}
