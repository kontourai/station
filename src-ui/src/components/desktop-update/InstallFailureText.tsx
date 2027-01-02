import type { DesktopUpdateError } from '@kontourai/station-contracts/desktop-update';
import './DesktopUpdate.css';
import { desktopInstallFailureMessage } from './desktopUpdatePresentation';

/** Why the app's update could not install; steps to take stand under each other. */
export function InstallFailureText({
  error,
}: {
  error: Pick<DesktopUpdateError, 'message' | 'reason'>;
}) {
  return (
    <span className="desktop-update-failure">
      {desktopInstallFailureMessage(error)}
    </span>
  );
}
