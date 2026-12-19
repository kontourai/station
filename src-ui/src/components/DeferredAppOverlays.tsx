/**
 * Keep one overlay boundary in the app entry. Home loads these overlays
 * before it paints, so load the host listeners only inside Tauri. The
 * native host retains pending tray, notification and activity clicks
 * until their listeners subscribe.
 */
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import { CommandPaletteHost } from './CommandPaletteHost';
import { LazyBoundary } from './LazyBoundary';
import { NotificationStationOpener } from './notifications/NotificationStationOpener';
import { RemoteSessionReaderHost } from './remote-session/RemoteSessionReaderHost';
import { ReportProblemHost } from './report-problem/ReportProblemHost';
import { SchedulerJobDialogHost } from './scheduler/SchedulerJobDialogHost';
import { TroubleshootHost } from './troubleshoot/TroubleshootHost';

const loadNativeAppListeners = () => import('./NativeAppListeners');

export default function DeferredAppOverlays() {
  const { isTauri } = usePlatformProfile();
  return (
    <>
      <CommandPaletteHost />
      <ReportProblemHost />
      <TroubleshootHost />
      <SchedulerJobDialogHost />
      <RemoteSessionReaderHost />
      <NotificationStationOpener />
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
