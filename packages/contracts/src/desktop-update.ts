import type { UpdateDownloadPolicy } from './system-status.js';

/**
 * Desktop app self-update state (#3851).
 *
 * The native desktop shell owns this state (`src-desktop/src/desktop_update.rs`)
 * and emits it on {@link DESKTOP_UPDATE_STATE_EVENT}; the window and the tray
 * read the same value. Every phase is one a native transition produces. A
 * failure is not a phase: it returns to the most useful prior phase and is
 * reported beside it in `error` (a failed download is still `available`, a
 * failed install is still `ready`).
 *
 * Timestamps are Unix epoch milliseconds.
 */

/** The native event every state change is emitted on. */
export const DESKTOP_UPDATE_STATE_EVENT = 'station://desktop-update-state';

/**
 * When an available update downloads without a click. A manual download
 * always works; restart is never automatic under any policy.
 */
export {
  DEFAULT_UPDATE_DOWNLOAD_POLICY as DEFAULT_DESKTOP_UPDATE_DOWNLOAD_POLICY,
  UPDATE_DOWNLOAD_POLICIES as DESKTOP_UPDATE_DOWNLOAD_POLICIES,
} from './system-status.js';
export type DesktopUpdateDownloadPolicy = UpdateDownloadPolicy;

export type DesktopUpdatePhase =
  /** This build has no usable update channel; nothing is checked. */
  | { status: 'disabled' }
  /** Configured; no check has finished yet in this run. */
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'up-to-date'; checkedAt: number }
  | {
      status: 'available';
      version: string;
      notes: string | null;
      /** First seen available on this machine; survives restarts. */
      availableSince: number;
    }
  | {
      status: 'downloading';
      version: string;
      downloadedBytes: number;
      /** Null when the server did not report a length. */
      totalBytes: number | null;
    }
  /** Downloaded and signature-verified; waits for a confirmed restart. */
  | { status: 'ready'; version: string }
  | { status: 'installing'; version: string };

export type DesktopUpdateStatus = DesktopUpdatePhase['status'];

export type DesktopUpdateErrorContext = 'check' | 'download' | 'install';

export interface DesktopUpdateError {
  context: DesktopUpdateErrorContext;
  /**
   * `disk-full`: the native installer observed that the volume is full.
   * `folder-not-private`: others can change the folder that the update would
   * start from; `message` is then written for the person and says what to do.
   */
  reason?: 'disk-full' | 'folder-not-private';
  /** Diagnostic text from the updater. */
  message: string;
  version: string | null;
}

export interface DesktopUpdateState {
  phase: DesktopUpdatePhase;
  error: DesktopUpdateError | null;
  policy: DesktopUpdateDownloadPolicy;
  /** The running desktop app's version. */
  currentVersion: string;
  /**
   * When the policy downloads the available update by itself; null when it
   * never will (policy `never`, or nothing is available).
   */
  autoDownloadAt: number | null;
  /**
   * Increases with every emitted change while the app runs. A reader keeps
   * the highest it has seen and drops older events and snapshots.
   */
  sequence: number;
}
