import type {
  DesktopUpdateError,
  DesktopUpdateState,
} from '@kontourai/station-contracts/desktop-update';
import { formatBytes } from '../../utils/formatBytes';
import type { UpdateNotice } from '../updates/updatesEvents';

/**
 * The desktop summary on the shared Updates control. Check failures stay
 * inside the panel: an offline laptop's hourly check must not raise chrome.
 */
export interface DesktopUpdateControlView {
  status: string | null;
  offerOnly?: boolean;
  progress?: UpdateNotice['progress'];
}

export function downloadPercent(
  downloadedBytes: number,
  totalBytes: number | null,
): number | null {
  if (totalBytes === null || totalBytes <= 0) return null;
  return Math.floor((Math.min(downloadedBytes, totalBytes) * 100) / totalBytes);
}

export function desktopUpdateControlView(
  state: DesktopUpdateState,
): DesktopUpdateControlView {
  const { phase, error } = state;
  switch (phase.status) {
    case 'available':
      return error?.context === 'download'
        ? { status: 'App download failed' }
        : { status: 'App update available', offerOnly: true };
    case 'downloading': {
      const percent = downloadPercent(phase.downloadedBytes, phase.totalBytes);
      const text =
        percent === null ? formatBytes(phase.downloadedBytes) : `${percent}%`;
      return {
        status: `App downloading ${text}`,
        progress: { percent, text, label: 'Downloading app update' },
      };
    }
    case 'ready':
      return { status: 'App ready to restart' };
    case 'installing':
      return { status: 'Installing app update…' };
    default:
      return { status: null };
  }
}

export function desktopInstallFailureMessage({
  message,
  reason,
}: Pick<DesktopUpdateError, 'message' | 'reason'>): string {
  if (reason === 'folder-not-private') return message;
  return reason === 'disk-full'
    ? 'Free up disk space, then retry the update.'
    : 'The update could not install. Station is still running.';
}
