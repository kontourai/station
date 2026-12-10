import type { StationCompatibilityResult } from '@kontourai/station-contracts';
import { lazy, type ReactNode, Suspense } from 'react';
import type { ConnectionHealthCheckResult } from '../core/ConnectionHealthCoordinator';
import type { PendingPairingExchange } from '../core/devicePairing';
import type { SavedConnection } from '../core/types';
import type { OpenStationChoices } from './connection-manager-modal/OpenStationForm';
import type {
  ConnectionManagerActiveHealth,
  ConnectionManagerPanel,
} from './connection-manager-modal-utils';
import type { PairedDeviceSummary } from './pairingCompletion';

// The modal body (discovery, pairing, QR, the connection list) is the largest
// surface this package contributes, and it is only ever mounted behind a user
// gesture — `isOpen` starts false on every host and flips on a click. Splitting
// it keeps that whole subtree out of the first-paint bundle, matching the
// in-package precedent set by `CompatibilityNotice`.
const ConnectionManagerModalContent = lazy(() =>
  import('./ConnectionManagerModalContent').then((m) => ({
    default: m.ConnectionManagerModalContent,
  })),
);

export interface ConnectionManagerModalProps {
  isOpen: boolean;
  /**
   * The name a saved Station is listed by, when the host knows one better than
   * the stored label (the Station's own name for the seeded "Default" entry).
   */
  connectionLabel?: (connection: SavedConnection) => string | undefined;
  onClose: () => void;
  /**
   * Injected health-checker so the library stays server-agnostic.
   *
   * Return `true` when the server is healthy. A bare `false` cannot say why a
   * check failed, so returning `{ ok: false, reason }` is preferred — a
   * reachable Station that rejects the credential answers 401, and reporting
   * that as 'unreachable' sends the user to check an address that is fine.
   * `ConnectionHealthCheckResult` includes `boolean`, so existing boolean
   * implementations still satisfy this.
   */
  /** Host's live status, bound to its currently selected connection. */
  activeHealth?: ConnectionManagerActiveHealth;
  /** Host-owned unsaved-work decision before changing the selected Station. */
  guardConnectionChange?: (proceed: () => void) => void;
  checkHealth: (
    url: string,
    credential?: string,
  ) => Promise<ConnectionHealthCheckResult>;
  /**
   * Verify compatibility before adding or completing pairing with a host.
   * An omitted checker blocks those flows with an integration error.
   */
  checkCompatibility?: (
    url: string,
    signal?: AbortSignal,
    /** The device's own bearer for this Station, once it holds one. */
    credential?: string,
  ) => Promise<StationCompatibilityResult>;
  initialPanel?: ConnectionManagerPanel;
  focusRequestId?: string;
  /** Optional host-owned connection route content in the Stations list footer. */
  listFooterContent?: ReactNode;
  /** Host-owned controls for the expanded saved Station row. */
  renderConnectionDetails?: (connection: SavedConnection) => ReactNode;
  /** Host-owned destination and grant setup, mounted in its stable shell. */
  onConnectStation?: () => void;
  /** A decoded, one-time pairing payload awaiting the user's confirmation. */
  initialPairingPayload?: string;
  /** A rejected native link's safe, parser-authored remedy for the active review. */
  pairingLinkError?: string;
  onPairingReviewDismissed?: () => void;
  /**
   * True when the page was served by a Station host (the web case), so the
   * direct "Request access" flow can target `window.location.origin`. The app
   * layer passes false in a native shell, where the origin is not a Station
   * host and the flow must collect a host address first. Defaults to true to
   * preserve the current served-from-Station behavior when unset.
   */
  originIsStation?: boolean;
  /**
   * True when this device has a Station of its own (served by one, or a
   * native desktop supervising its local server). False on client-only
   * devices such as the phone, where the host-access section has no local
   * Station to act on (station#2205). Defaults to true when unset.
   */
  hasLocalStation?: boolean;
  /** Native shell name, when this UI is not running in a browser. */
  hostAppName?: string;
  pairingClientChannel?: 'stable' | 'nightly';
  /** Native desktop keeps bearer values host-side and disables manual entry. */
  allowManualCredentials?: boolean;
  /** Host-owned request transport for native management routes. */
  authenticatedRequest?: typeof fetch;
  renderPairingEndpointSuggestions?: (input: {
    apiBase: string;
    request: typeof fetch;
    onSuggest: (endpoint: string) => void;
  }) => ReactNode;
  /**
   * Restart the supervising desktop's bundled server. Passed only by a
   * supervising desktop host; when omitted the not-running local-server row
   * shows its state without a Restart control.
   */
  onRestartInjectedConnection?: (connection: SavedConnection) => void;
  /** Host-owned id of the managed local Station when it stops with the app. */
  localStationOwnerId?: string;
  /**
   * Re-authorize this app's own access to the active Station (#2228). Passed
   * only by a host whose local service can self-provision (native desktop);
   * when omitted the host pairing panel's auth-rejected state renders its
   * copy without a Reconnect control.
   */
  onReconnectLocalService?: () => Promise<boolean>;
  /** Persistent trigger to restore after a parent chooser is replaced. */
  returnFocusTarget?: HTMLElement | null;
  /**
   * Optional success side-effect after a pairing exchange commits (station#1954
   * mobile haptics), told the device's name, the access it was granted and the
   * address it reaches the Station at. Code, scanned link and approved access
   * request all end here. Connect stays free of platform imports.
   */
  onPairingSucceeded?: (paired: PairedDeviceSummary) => void;
  /** Move a submitted approval request into persistent application chrome. */
  onApprovalPending?: (pending: PendingPairingExchange) => void;
  /** The person stopped waiting on a request handed to `onApprovalPending`. */
  onApprovalCancelled?: (pending: PendingPairingExchange) => void;
  mismatchedRequestId?: string;
  /**
   * #4519: set when this Station cannot pair other devices (its managed
   * policy allows no remote clients): the explanation to show, rendered by
   * the host. The pairing panel is replaced by it and "Approve another
   * device" is disabled; the server refuses pairing either way.
   */
  pairingRefusal?: ReactNode;
}

export function ConnectionManagerModal({
  isOpen,
  onClose,
  checkHealth,
  activeHealth,
  guardConnectionChange,
  checkCompatibility,
  initialPanel,
  focusRequestId,
  listFooterContent,
  renderConnectionDetails,
  onConnectStation,
  initialPairingPayload,
  pairingLinkError,
  onPairingReviewDismissed,
  originIsStation,
  hasLocalStation,
  hostAppName,
  pairingClientChannel,
  allowManualCredentials,
  authenticatedRequest,
  renderPairingEndpointSuggestions,
  onRestartInjectedConnection,
  localStationOwnerId,
  onReconnectLocalService,
  returnFocusTarget,
  onPairingSucceeded,
  onApprovalPending,
  onApprovalCancelled,
  mismatchedRequestId,
  pairingRefusal,
  connectionLabel,
}: ConnectionManagerModalProps) {
  if (!isOpen) return null;
  return (
    <Suspense fallback={null}>
      <ConnectionManagerModalContent
        onClose={onClose}
        checkHealth={checkHealth}
        activeHealth={activeHealth}
        guardConnectionChange={guardConnectionChange}
        checkCompatibility={checkCompatibility}
        initialPanel={initialPanel}
        focusRequestId={focusRequestId}
        listFooterContent={listFooterContent}
        renderConnectionDetails={renderConnectionDetails}
        onConnectStation={onConnectStation}
        initialPairingPayload={initialPairingPayload}
        pairingLinkError={pairingLinkError}
        onPairingReviewDismissed={onPairingReviewDismissed}
        originIsStation={originIsStation}
        hasLocalStation={hasLocalStation}
        hostAppName={hostAppName}
        pairingClientChannel={pairingClientChannel}
        allowManualCredentials={allowManualCredentials}
        authenticatedRequest={authenticatedRequest}
        renderPairingEndpointSuggestions={renderPairingEndpointSuggestions}
        onRestartInjectedConnection={onRestartInjectedConnection}
        localStationOwnerId={localStationOwnerId}
        onReconnectLocalService={onReconnectLocalService}
        returnFocusTarget={returnFocusTarget}
        onPairingSucceeded={onPairingSucceeded}
        onApprovalPending={onApprovalPending}
        onApprovalCancelled={onApprovalCancelled}
        mismatchedRequestId={mismatchedRequestId}
        pairingRefusal={pairingRefusal}
        connectionLabel={connectionLabel}
      />
    </Suspense>
  );
}

export type ConnectionManagerPageProps = Omit<
  ConnectionManagerModalProps,
  'isOpen' | 'onClose' | 'initialPanel'
> & {
  /**
   * Offer the form's second choice (let the Station this page belongs to send
   * work to the new one). The host owns the steps that follow: it receives the
   * address and both choices.
   */
  peerSetup?: {
    controllerName: string;
    onSetUp: (choices: OpenStationChoices) => void;
  };
  /**
   * The focused steps that need the dialog's approval hand-off (a code, a QR
   * scan, an access request, nearby discovery, pairing a device) open there.
   */
  onOpenStep: (panel: ConnectionManagerPanel) => void;
};

/**
 * The same manager panels as the dialog, in a page's own column: Stations you
 * can open and the inline form to open another. First run and the unpaired
 * screen keep the dialog.
 */
export function ConnectionManagerPage(props: ConnectionManagerPageProps) {
  return (
    <Suspense fallback={null}>
      <ConnectionManagerModalContent
        {...props}
        onClose={() => {}}
        presentation="page"
      />
    </Suspense>
  );
}
