/** Public outcome only. The shell retains the exchange proof and any credential. */
export type DeviceRequestOutcome = {
  endpoint: string;
  requestId: string;
} & ({ status: 'saved' } | { status: 'failed'; message: string });

export const CONNECTION_SETUP_RETURN_EVENT = 'station:connection-setup-return';

export const OPEN_CONNECTIONS_MODAL_EVENT = 'station:open-connections-modal';

/**
 * The dialog closed. It reads through its own client, so a page that lists
 * what may have changed in it reads again now instead of at its next interval.
 */
export const CONNECTIONS_MODAL_CLOSED_EVENT =
  'station:connections-modal-closed';

export type OpenConnectionsModalDetail = {
  /**
   * - `list` — the connection list (the default).
   * - `pair-device` — scan an invitation on the joining device.
   * - `pair-host` — invite another device to the selected Station server.
   * - `request-access` — re-pairing for the ACTIVE connection, archive#3297.
   *   The connection indicator uses this: a device whose credential has gone
   *   stale needs the one exchange that replaces it, not a list to navigate.
   */
  /** Correlation for a mounted Project caller; carries no draft or authority. */
  setupRequestId?: string;
  projectName?: string;
  /** Pair-host review for one pending request. */
  focusRequestId?: string;
  peerOnly?: boolean;
  /** Recheck this saved destination and the original sending sign-in before offering task access. */
  savedTaskRoute?: { environmentId: string; senderAuthorityKey: string };
  /**
   * `connect-station` only: a Station address already typed (the Station page's
   * form). The dialog identifies it and opens at its consent step, with the
   * two choices as they were ticked; every gate stays in the dialog.
   */
  address?: string;
  /** `connect-station` only: the name typed with that address; it labels the Station in the dialog and is the name it is saved under. */
  name?: string;
  deviceSelected?: boolean;
  peerSelected?: boolean;
  mode?:
    | 'desktop-setup'
    | 'connect-station'
    | 'list'
    | 'pair-device'
    | 'pair-code'
    | 'discover'
    | 'request-access'
    | 'devices'
    | 'pair-host';
};

let pendingOpen: OpenConnectionsModalDetail | null = null;

/** Consume an open request that arrived before the deferred modal owner mounted. */
export function consumePendingConnectionsModal(): OpenConnectionsModalDetail | null {
  const pending = pendingOpen;
  pendingOpen = null;
  return pending;
}

export function openConnectionsModal(
  detail: OpenConnectionsModalDetail = {},
): void {
  pendingOpen = detail;
  window.dispatchEvent(
    new CustomEvent(OPEN_CONNECTIONS_MODAL_EVENT, { detail }),
  );
}
