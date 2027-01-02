import { currentDeviceNoun } from '../core/currentDevice';
import { restoreHeldPairingExchanges } from '../core/pendingPairingExchangeJournal';
import {
  publishOnTailnet,
  StationReachabilityFix,
  type StrandedAddress,
  unpublishFromTailnet,
  useStationReachability,
} from './StationReachabilityFix';
import './DevicePairingPanel.css';
import '@kontourai/station-sdk/choice-tile.css';
import {
  DEFAULT_PAIRING_SCOPE_PRESET,
  type DevicePairingExchangeAccess,
  type DevicePairingOffer,
  type DevicePairingRequest,
  type PairedDevice,
  type PairingScope,
  type PairingScopePreset,
  pairingScopePresetString,
  type StationProfileCredentialRef,
} from '@kontourai/station-contracts';
import {
  DEVICE_PAIRING_OFFER_TTL_MS,
  type LoginOwnerAnswer,
  MATCH_NUMBER_PATTERN,
} from '@kontourai/station-contracts/environment-security';
import {
  PAIRING_LABELS,
  pairingApprovalCopy,
  pairingStateCopy,
  pairingUpgradeCopy,
} from '@kontourai/station-contracts/pairing-copy';
import {
  pairingLoginCopy,
  pairingLoginRefusal,
} from '@kontourai/station-contracts/pairing-login-copy';
import {
  isLoopbackOrUnspecifiedUrl,
  parseStationRoutesResponse,
  STATION_ROUTES_PATH,
  type StationRoute,
} from '@kontourai/station-contracts/station-routes';
import {
  type InputHTMLAttributes,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  cameraApiBlockedByInsecureContext,
  hasCameraApi,
} from '../core/cameraSupport';
import { DEVICE_ACCESS_LEVELS } from '../core/deviceAccessLevels';
import { describeDeviceScope, deviceRevokeError } from '../core/deviceActivity';
import {
  deriveDefaultDeviceName,
  type NavigatorUAData,
} from '../core/deviceLabel';
import { deleteDeviceRecord } from '../core/deviceOwnerRequests';
import {
  accessRequestNeedsOwnAddress,
  clearPendingExchange,
  decodeDevicePairingPayload,
  encodeDevicePairingPayload,
  forgetExpiredRequest,
  hasExpiredRequest,
  knownOperatorCli,
  loadPendingExchange,
  noteExpiredRequest,
  type PendingPairingExchange,
  requestCurrentStationAccess,
  requestDevicePairing,
  retirePendingExchangeAfterReview,
  type ScannedPairingOffer,
  savePendingExchange,
  stopWaitingForPendingExchange,
} from '../core/devicePairing';
import { normalizeHostInput } from '../core/hostInput';
import { MOBILE_APP_DOWNLOADS } from '../core/mobileAppDownloads';
import {
  checkPairingAddress,
  type PairingAddressCheck,
} from '../core/pairingAddressCheck';
import {
  encodeBrowserPairingLink,
  encodePairingDeepLink,
  type PairingDeepLinkChannel,
  readPairingCode,
} from '../core/pairingDeepLink';
import {
  checkPairingEndpoint,
  PAIRING_ENDPOINT_CHECK_COPY,
} from '../core/pairingEndpointCheck';
import {
  rememberPairingEndpoint,
  suggestPairingEndpoint,
} from '../core/pairingEndpointSuggestion';
import {
  describeAccessRequestFailure,
  describePairingRequestFailure,
  stationAddressForDisplay,
} from '../core/pairingFailureCopy';
import {
  isPairableEndpoint,
  type PairingRoute,
  pairingRoutesFrom,
  preferredPairingRoute,
} from '../core/pairingRoutes';
import { completePendingPairing } from '../core/pendingPairingCompletionLoader';
import { PairedDeviceList } from './connection-manager-modal/PairedDeviceList';
import {
  inputStyle,
  primaryBtnStyle,
  secondaryBtnStyle,
} from './connection-manager-modal/styles';
import { confirmDeviceLogin, ownLoginWarning } from './DeviceOwnerCard';
import {
  FullAccessRevocationNotice,
  type FullAccessRevocationOutcome,
  readFullAccessRevocation,
} from './FullAccessRevocationNotice';
import {
  HttpConnectionConsent,
  useHttpConnectionConsent,
} from './HttpConnectionConsent';
import { QRDisplay } from './QRDisplay';
import { QRScanner } from './QRScanner';
import {
  awaitsAccessChoice,
  defaultKeptScope,
  elevatedLabels,
  FULL_DEVICE_ACCESS_SCOPE,
  keptScopeForApproval,
  MatchNumber,
  MatchNumberApprovalLocations,
  MatchNumberField,
  RequestedScopeChecklist,
  requestedScopeTokens,
  ShareMachineLoadChoice,
} from './RequestedAccess';
import { SegmentedCodeField } from './SegmentedCodeField';

export interface PairingResult {
  endpoint: string;
  environmentId: string;
  /** Exact UUID sent in the pairing exchange and recorded by the host grant. */
  clientInstanceId: string;
  device: PairedDevice;
  credential?: string;
  /** Native-only opaque handle; never a bearer value. */
  credentialHandle?: string;
  /** Native host-allocated target keyring reference. */
  credentialRef?: StationProfileCredentialRef;
  browserSession: boolean;
  /** What the Station resolved for the issued credential, when it said. */
  access?: DevicePairingExchangeAccess;
  /** Expected account receipt for immutable guest onboarding intent. */
  requiredAccountBinding?: DevicePairingRequest['accountCandidate'];
}

function canUseBrowserSession(endpoint: string): boolean {
  return (
    typeof window !== 'undefined' &&
    new URL(endpoint).origin === window.location.origin
  );
}

/**
 * station#1711 — the approve command used to be selectable-monospace-text
 * only, which is not a real affordance on a phone. `command` is always the
 * full, untruncated string; any visual elision (the sibling `<code>`'s CSS
 * ellipsis) is display-only and never affects what gets copied.
 */
function CopyCommandButton({
  command,
  label = 'Copy',
  fieldLabel = 'Command to copy',
}: {
  command: string;
  label?: string;
  fieldLabel?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [showFallback, setShowFallback] = useState(false);
  const fallbackRef = useRef<HTMLTextAreaElement | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!showFallback) return;
    fallbackRef.current?.focus();
    fallbackRef.current?.select();
  }, [showFallback]);

  const handleCopy = () => {
    const clipboard =
      typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    if (!clipboard?.writeText) {
      // No Clipboard API — most commonly a non-secure context. Select the
      // full command in a visible field so the platform's own copy
      // affordance (long-press on mobile, Ctrl/Cmd+C on desktop) can take it
      // from here. Deliberately never falls back to the deprecated,
      // unreliable `document.execCommand('copy')`.
      setShowFallback(true);
      return;
    }
    clipboard
      .writeText(command)
      .then(() => {
        setShowFallback(false);
        setCopied(true);
        if (copiedTimer.current) clearTimeout(copiedTimer.current);
        copiedTimer.current = setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => setShowFallback(true));
  };

  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <button
        type="button"
        onClick={handleCopy}
        style={{ ...secondaryBtnStyle, whiteSpace: 'nowrap' }}
      >
        {copied ? 'Copied' : label}
      </button>
      {showFallback && (
        <textarea
          ref={fallbackRef}
          readOnly
          value={command}
          aria-label={fieldLabel}
          rows={2}
          onFocus={(event) => event.currentTarget.select()}
          style={{
            width: '100%',
            fontFamily: 'monospace',
            fontSize: 12,
            resize: 'none',
          }}
        />
      )}
    </div>
  );
}

const TYPED_CODE_LENGTH = 10;

/** What a person typed or pasted, as a code: upper case, no dash or spaces. */
function normalizeTypedCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^A-Z0-9]/gu, '')
    .slice(0, TYPED_CODE_LENGTH);
}

/** A code as it is drawn: two groups of five, as the Station shows it. */
function formatTypedCode(code: string): string {
  return code.length > 5 ? `${code.slice(0, 5)}-${code.slice(5)}` : code;
}

/** A Station address is a URL: URL keyboard, no autocapitalize or autocorrect. */
/** The inline button styles carry no disabled look; a disabled action must read as one. */
const DISABLED_BTN_STYLE = { opacity: 0.45, cursor: 'not-allowed' } as const;

// `inputMode`, not `type="url"`: a bare host such as `station.local` is a
// valid entry that URL constraint validation would refuse.
const STATION_ADDRESS_INPUT_PROPS = {
  inputMode: 'url',
  autoCapitalize: 'none',
  autoCorrect: 'off',
  autoComplete: 'url',
  spellCheck: false,
} as const;

/**
 * What asking the Station about this page's address came back with, under the
 * address field. A refused or unanswered address says what is wrong, that the
 * code is unused, and what to do, in one block with one way forward: Check
 * again. It is never a bare refusal after the code was spent.
 *
 * On the connect screen the copyable address is a row in that page's own list
 * (see `onAddressRefused`); in the dialog it follows this block.
 */
function AddressCheckNote({
  check,
  pageAddress,
  onCheckAgain,
  copyBelow,
}: {
  check: PairingAddressCheck | 'checking' | null;
  pageAddress: string;
  onCheckAgain: () => void;
  /** Offer copying the page's address under the block (the dialog has no row list). */
  copyBelow: boolean;
}) {
  if (check === null || (check !== 'checking' && check.state === 'unchecked'))
    return null;
  if (check === 'checking')
    return (
      <p role="status" className="pairing-address-check">
        Checking this address…
      </p>
    );
  if (check.state === 'accepted')
    return (
      <p role="status" className="pairing-address-check">
        <svg
          viewBox="0 0 16 16"
          width="14"
          height="14"
          aria-hidden="true"
          focusable="false"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M3 8.5l3.2 3L13 4.5" />
        </svg>{' '}
        Found a Station at this address, and it accepts this page’s address.
      </p>
    );
  const checkAgain = (
    <button
      type="button"
      onClick={onCheckAgain}
      className="pairing-address-state__action"
      style={primaryBtnStyle}
    >
      Check again
    </button>
  );
  if (check.state === 'unreachable')
    return (
      <div className="pairing-address-state" role="alert">
        <p className="pairing-address-state__title">
          No answer from a Station at this address
        </p>
        <p>
          Your code hasn’t been used. Check the address, that the Station is
          running, and that it allows this page’s address.
        </p>
        {checkAgain}
      </div>
    );
  return (
    <div className="pairing-address-state" role="alert">
      <p className="pairing-address-state__title">
        This Station can’t accept this page yet
      </p>
      <p>Your code hasn’t been used.</p>
      <div className="pairing-warning">
        <p>
          <strong>This page’s address isn’t on the Station’s list</strong>
        </p>
        {pageAddress ? <code>{pageAddress}</code> : null}
        <p>
          <strong>Or use the Station app.</strong> Scan the QR code on the
          computer with your phone’s Camera app. It opens the Station app, which
          doesn’t need this page’s address on the list.
        </p>
        <p>
          <strong>Or allow this address</strong> in Manage Station › Devices
          with access › Allowed addresses.
        </p>
      </div>
      {checkAgain}
      {copyBelow && pageAddress ? (
        <div style={{ display: 'grid', gap: 4 }}>
          <CopyCommandButton
            command={pageAddress}
            label="Copy this address"
            fieldLabel="This page’s address"
          />
          <small style={{ color: 'var(--text-secondary, #999)' }}>
            To paste into the Station’s allowed addresses
          </small>
        </div>
      ) : null}
    </div>
  );
}

/** An arrow leaving a box, 16px, in the text colour: the link opens elsewhere. */
function ExternalMark() {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" />
    </svg>
  );
}

export function JoinDevicePairingPanel({
  onPaired,
  onCancel,
  onApprovalPending,
  onApprovalCancelled,
  mismatchedRequestId,
  initialMode = 'scan',
  initialManualEndpoint = '',
  initialManualCode = '',
  originIsStation = true,
  hostAppName,
  directEndpoint,
  directConnectionId,
  directLabel,
  initialPairingPayload,
  onReviewDismissed,
  accountBoundDeviceRequest,
  openOwnAddressInSameTab = false,
  ownAddressNotSavedHere = false,
  onCameraUnavailable,
  layout = 'dialog',
  onAddressChange,
  onAddressRefused,
  focusOnOpen = true,
}: {
  onPaired: (result: PairingResult) => void | Promise<void>;
  onCancel: () => void;
  /**
   * Hand a persisted approval request to persistent connection chrome. The
   * caller can close its fixed-geometry chooser without abandoning the
   * bounded exchange.
   *
   * Returning the persisted record keeps this panel open on its waiting view
   * while the caller's owner completes the exchange: the panel adopts that
   * record (so both name the same request) and does not start a competing
   * completion of its own. Returning nothing keeps the panel-owned completion.
   */
  onApprovalPending?: (
    pending: PendingPairingExchange,
  ) => PendingPairingExchange | undefined;
  /** The person stopped waiting; the caller's owner must stop its exchange. */
  onApprovalCancelled?: (pending: PendingPairingExchange) => void;
  mismatchedRequestId?: string;
  initialMode?: 'direct' | 'scan' | 'manual';
  /** Destination and short code already collected by the host setup journey. */
  initialManualEndpoint?: string;
  initialManualCode?: string;
  /**
   * True when the page was served by a Station host, so `window.location.origin`
   * is a usable direct-request target (the web case). Defaults to true to keep
   * the served-from-Station behavior back-compatible. In a native shell (or any
   * context where the origin is not a Station host — e.g. `tauri://localhost`),
   * the app layer passes false so the direct "Request access" flow collects a
   * host address first instead of failing against a non-Station origin.
   * Ignored when `directEndpoint` is set.
   */
  originIsStation?: boolean;
  /**
   * Name of the native shell hosting this UI, when it is not a browser. Inside
   * the desktop/mobile shells the WebView's brand is an implementation detail
   * the user should never see in their own device name.
   */
  hostAppName?: string;
  /**
   * Send the direct access request straight to this host instead of the page
   * origin or a manually entered address. Set when the caller already knows
   * the target — continuing straight from "Add a Station" into pairing, or
   * re-authorising one existing connection from its row — so the panel never
   * asks the user to re-enter (or disambiguate) a host it already has.
   * Takes precedence over `originIsStation`.
   */
  directEndpoint?: string;
  /** Saved connection identity for a direct request-access target. */
  directConnectionId?: string;
  /**
   * Host name shown in place of "this Station" when `directEndpoint` is set,
   * so the request names what it targets even outside a browser (where no
   * page origin exists to imply it).
   */
  directLabel?: string;
  /** A protocol-validated QR/CLI payload that still requires confirmation. */
  initialPairingPayload?: string;
  /** Safe parser-authored rejection copy displayed beside an accepted review. */
  onReviewDismissed?: () => void;
  /** Guest onboarding: require an account-bound grant under this fresh correlation. */
  accountBoundDeviceRequest?: { clientInstanceId: string; accountId?: string };
  /**
   * Where the Station's own address opens when this page may not ask for
   * access itself. A new tab by default; the unpaired screen has nowhere else
   * to go, so it opens in place.
   */
  openOwnAddressInSameTab?: boolean;
  /** Say the Station opened in a new tab is saved there, not in this page's list. */
  ownAddressNotSavedHere?: boolean;
  /** A scan attempt found no camera: the dialog around this panel retitles itself. */
  onCameraUnavailable?: () => void;
  /**
   * `card`: the code form as the connect screen draws it inline in a page: the
   * code first in cells, the address after it, one full-width Connect, and no
   * back or paste controls. Only the typed-code form changes.
   */
  layout?: 'dialog' | 'card';
  /**
   * The Station address as typed, whenever it changes, so the page around a
   * card can offer what depends on it (asking for access at that address).
   */
  onAddressChange?: (typed: string) => void;
  /**
   * Told this page's own address while the Station refuses it, and null again
   * once it does not. On a card the page lists "Copy this address" as one of
   * its own rows, so the panel leaves that button out of its block.
   */
  onAddressRefused?: (pageAddress: string | null) => void;
  /**
   * Put the cursor in the first empty field when code entry opens. A screen
   * that leads with something else above the card (the phone welcome's Camera
   * app steps, #6048) turns it off, so opening it neither scrolls past those
   * steps nor raises the keyboard.
   */
  focusOnOpen?: boolean;
}) {
  const currentRequestScope = useRef('');
  currentRequestScope.current = JSON.stringify([
    directEndpoint,
    directConnectionId,
    accountBoundDeviceRequest?.clientInstanceId,
  ]);
  // The scanner is offered only where this browser can have a camera. With no
  // camera API there is nothing to attempt, so open straight on code entry
  // without mounting the scanner. Otherwise only a capture attempt that finds
  // no camera drops it; the device list is not trusted before a grant.
  // Fixed for the page's life: the API exists only in a secure context.
  const [cameraUnavailable, setCameraUnavailable] = useState(
    () => !hasCameraApi(),
  );
  // Fixed for the page's life: name the cause only when it is the insecure
  // page; a secure page without the API gets no reason it could not back.
  const [insecureContextBlocksCamera] = useState(
    cameraApiBlockedByInsecureContext,
  );
  const [mode, setMode] = useState<'direct' | 'scan' | 'manual'>(() =>
    initialMode === 'scan' && cameraUnavailable ? 'manual' : initialMode,
  );
  // Set when a scan attempt fell back to typing, so the code field takes
  // focus and a polite status says why the camera is gone.
  const [fellBackToTyping, setFellBackToTyping] = useState(false);
  const markCameraUnavailable = useCallback(() => {
    setCameraUnavailable(true);
    setFellBackToTyping(true);
    setMode((current) => (current === 'scan' ? 'manual' : current));
    onCameraUnavailable?.();
  }, [onCameraUnavailable]);
  // Until detection names this device, the neutral "This device".
  const [deviceName, setDeviceName] = useState('This device');
  // Device detection is only allowed to own this value until the user begins
  // interacting with the field. Claim ownership on focus, before a browser's
  // multi-step fill/edit sequence starts: the async Client Hints promise can
  // otherwise resolve between focus/selection and the input event, replacing
  // the selected value so the user's text is appended to the detected label.
  const deviceNameOwnedByUserRef = useRef(false);
  const [manualEndpoint, setManualEndpoint] = useState(initialManualEndpoint);
  const [manualCode, setManualCode] = useState(initialManualCode);
  const [addressChecks, setAddressChecks] = useState<{
    endpoint: string;
    result: PairingAddressCheck | 'checking';
  } | null>(null);
  const [recheck, setRecheck] = useState(0);
  const [reviewOffer, setReviewOffer] = useState<ScannedPairingOffer | null>(
    () =>
      initialPairingPayload
        ? decodeDevicePairingPayload(initialPairingPayload)
        : null,
  );
  // A prefilled web card can recover a held code for its own origin.
  // Only direct requests may resume an ordinary wait on mount.
  const reviewCode =
    layout === 'card' &&
    initialMode === 'manual' &&
    originIsStation &&
    typeof window !== 'undefined' &&
    initialManualEndpoint === window.location.origin;
  const restorableEndpoint =
    initialMode === 'direct'
      ? directEndpoint
        ? directEndpoint
        : originIsStation && typeof window !== 'undefined'
          ? window.location.origin
          : undefined
      : reviewCode
        ? initialManualEndpoint
        : undefined;
  const [recoveryWarning, setRecoveryWarning] = useState(false);
  const [pending, setPending] = useState<PendingPairingExchange | null>(() => {
    if (!restorableEndpoint || reviewCode) return null;
    const kept = loadPendingExchange(restorableEndpoint, 'direct');
    // Somebody else's request in the same browser is not this person's wait.
    if (kept?.accountId !== accountBoundDeviceRequest?.accountId) return null;
    // A guest's question that was cut off is asked again, not reviewed.
    return kept?.accountId ? { ...kept, exchangeAttempt: undefined } : kept;
  });
  // After `pending`: reading that is what notices a request that ran out.
  const [expired, setExpired] = useState(
    () =>
      !pending &&
      initialMode === 'direct' &&
      restorableEndpoint !== undefined &&
      hasExpiredRequest(
        restorableEndpoint,
        accountBoundDeviceRequest?.accountId,
      ),
  );
  const requestLabel = directLabel || pending?.targetConnectionLabel;
  const pendingLabel =
    requestLabel === 'Default' || requestLabel === pending?.endpoint
      ? undefined
      : requestLabel;
  useEffect(() => {
    if (!restorableEndpoint) return;
    let disposed = false;
    void restoreHeldPairingExchanges().then(({ status, held }) => {
      if (!disposed) setRecoveryWarning(status !== 'available');
      const current = held.find(
        (entry) =>
          entry.requestKind === (reviewCode ? 'code' : 'direct') &&
          new URL(entry.endpoint).origin === new URL(restorableEndpoint).origin,
      );
      if (!disposed && current && !current.accountId) setPending(current);
    });
    return () => {
      disposed = true;
    };
  }, [restorableEndpoint, reviewCode]);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!pending) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pending]);
  const [error, setError] = useState<string | null>(null);
  // Guidance after a recovery step; not a failure, so not the error box.
  const [notice, setNotice] = useState<string | null>(null);
  const [numberMismatch, setNumberMismatch] = useState<Pick<
    PendingPairingExchange,
    'endpoint' | 'requestKind' | 'targetConnectionLabel'
  > | null>(null);
  // An address the panel itself refused, shown on that field.
  const [addressError, setAddressError] = useState<string | null>(null);
  const addressErrorId = useId();
  const codeHintId = useId();
  const deviceNameHintId = useId();
  const manualEndpointRef = useRef<HTMLInputElement>(null);
  const manualCodeRef = useRef<HTMLInputElement>(null);
  // Code entry is the whole point of the manual form, so put the cursor in the
  // first field still to fill: the address, or the code when the address is
  // already known. Nothing moves when both are prefilled.
  useEffect(() => {
    if (mode !== 'manual') return;
    // Only the mode it opened in stays unfocused; switching to typing later,
    // or a scan falling back to it, is the person's own act.
    if (!focusOnOpen && mode === initialMode && !fellBackToTyping) return;
    // After a scan fell back to typing the person came for the code: go to it.
    const field = fellBackToTyping
      ? manualCodeRef.current
      : !manualEndpointRef.current?.value
        ? manualEndpointRef.current
        : !manualCodeRef.current?.value
          ? manualCodeRef.current
          : null;
    field?.focus();
  }, [mode, fellBackToTyping, focusOnOpen, initialMode]);
  // The address typed, as the origin a request would go to; null until it is
  // one. Wherever a code is typed the Station is asked first: a Station too
  // old to answer reads as unchecked, so nothing is lost by always asking.
  const checkedOrigin = useMemo(() => {
    if (mode !== 'manual') return null;
    try {
      return new URL(normalizeHostInput(manualEndpoint)).origin;
    } catch {
      return null;
    }
  }, [mode, manualEndpoint]);
  // Ask once the person stops typing, and again when they ask to check again.
  // `recheck` is in the dependencies only to re-run the same address.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above.
  useEffect(() => {
    if (!checkedOrigin) {
      setAddressChecks(null);
      return;
    }
    const abort = new AbortController();
    setAddressChecks({ endpoint: checkedOrigin, result: 'checking' });
    const timer = setTimeout(() => {
      void checkPairingAddress(checkedOrigin, abort.signal).then((result) => {
        if (!abort.signal.aborted)
          setAddressChecks({ endpoint: checkedOrigin, result });
      });
    }, 500);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [checkedOrigin, recheck]);
  // What the last check said about the address typed now, never about an earlier one.
  const addressCheck =
    checkedOrigin && addressChecks?.endpoint === checkedOrigin
      ? addressChecks.result
      : checkedOrigin
        ? 'checking'
        : null;
  const [requestingAccess, setRequestingAccess] = useState(false);
  const requestInFlight = useRef(false);
  // Set while the exchange is retrying something worth waiting out, so the
  // panel says why nothing is happening instead of sitting mute.
  const [waitingOnConnection, setWaitingOnConnection] = useState(false);
  const cancelled = useRef(false);
  // The request whose completion the caller's owner took over, if any.
  const [hostOwnedRequestId, setHostOwnedRequestId] = useState<string | null>(
    null,
  );
  const hostOwnsPending =
    pending !== null && pending.requestId === hostOwnedRequestId;
  const handOffPending = (nextPending: PendingPairingExchange) => {
    const persisted = onApprovalPending?.(nextPending);
    setHostOwnedRequestId(persisted ? persisted.requestId : null);
    setPending(persisted || nextPending);
  };

  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
    };
  }, []);

  // Default the device-name field from the browser's own identity so the
  // approver can recognize the request at a glance; the field stays
  // user-editable and this never overwrites a name the user already typed.
  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    let cancelledEffect = false;
    void deriveDefaultDeviceName({
      userAgentData: (
        navigator as Navigator & { userAgentData?: NavigatorUAData }
      ).userAgentData,
      userAgent: navigator.userAgent,
      ...(hostAppName ? { hostAppName } : {}),
    }).then((label) => {
      if (!cancelledEffect && !deviceNameOwnedByUserRef.current) {
        setDeviceName(label);
      }
    });
    return () => {
      cancelledEffect = true;
    };
  }, [hostAppName]);

  useEffect(() => {
    if (!initialPairingPayload) return;
    const offer = decodeDevicePairingPayload(initialPairingPayload);
    if (offer) setReviewOffer(offer);
    else setError('This Station pairing offer is invalid or expired.');
  }, [initialPairingPayload]);

  useEffect(() => {
    // A caller-owned request has exactly one completion owner. The record's
    // flight key includes the caller's target, so a second subscription here
    // would race the owner's claim on the same single-use proof.
    if (!pending || hostOwnsPending) return;
    let disposed = false;
    let resumedAfterSharedAbort = false;
    const abort = new AbortController();
    const requestScope = currentRequestScope.current;
    const runCompletion = () => {
      void completePendingPairing(pending, {
        signal: abort.signal,
        isCurrent: () =>
          !disposed &&
          !cancelled.current &&
          currentRequestScope.current === requestScope,
        onProgress: ({ status }) => {
          if (disposed) return;
          setWaitingOnConnection(status === 'waiting-for-connection');
        },
        completePaired: async (result) => {
          try {
            await onPaired({
              ...result,
              endpoint: pending.endpoint,
              ...(pending.requiredAccountBinding
                ? { requiredAccountBinding: pending.requiredAccountBinding }
                : {}),
            });
            return { status: 'completed' } as const;
          } catch {
            return { status: 'failed', failure: null } as const;
          }
        },
      }).then((completion) => {
        if (disposed || cancelled.current || completion.status === 'aborted') {
          // A different subscriber can have cancelled an unspent shared flight
          // between this panel mounting and its subscription. Its settlement
          // removes that flight; retry once through the normal Interface so this
          // still-live panel resumes its persisted request rather than stranding
          // it behind somebody else's lifecycle.
          if (
            !disposed &&
            !cancelled.current &&
            completion.status === 'aborted' &&
            !abort.signal.aborted &&
            !resumedAfterSharedAbort
          ) {
            resumedAfterSharedAbort = true;
            runCompletion();
          }
          return;
        }
        if (completion.status === 'indeterminate') {
          setWaitingOnConnection(false);
          setPending((current) =>
            current?.exchangeAttempt ? current : completion.pending,
          );
          return;
        }
        if (completion.status === 'not-started') {
          setPending(null);
          setError(
            'Couldn’t start connecting because local recovery storage is unavailable. Nothing was exchanged. Enable browser storage or use the Station app.',
          );
          return;
        }
        if (completion.status === 'paired') {
          setWaitingOnConnection(false);
          setPending(null);
          return;
        }
        if (completion.status === 'post-exchange-failed') {
          setError(
            'This device was paired, but the Station could not be saved here.',
          );
          setPending(null);
          return;
        }

        if (
          completion.status === 'declined' &&
          completion.reason === 'match_mismatch'
        ) {
          setNumberMismatch({
            endpoint: pending.endpoint,
            requestKind: pending.requestKind,
            targetConnectionLabel: pendingLabel,
          });
          setPending(null);
          return;
        }
        if (completion.status === 'expired') {
          if (pending.requestKind === 'direct') {
            noteExpiredRequest(pending);
            setExpired(true);
            setPending(null);
            return;
          }
          setManualCode('');
        }
        const message =
          completion.status === 'declined'
            ? pairingStateCopy('declined-access-request', pendingLabel).message
            : completion.status === 'expired'
              ? pairingStateCopy('expired-pairing-code', pendingLabel).message
              : completion.status === 'unavailable'
                ? pairingStateCopy(
                    pending.requestKind === 'direct'
                      ? 'unavailable-access-request'
                      : 'unavailable-pairing-code',
                    pendingLabel,
                  ).message
                : completion.status === 'identity-changed'
                  ? 'The Station identity changed during pairing.'
                  : 'Couldn’t connect. Check the code and try again.';
        setError(message);
        setPending(null);
      });
    };
    runCompletion();

    return () => {
      disposed = true;
      abort.abort();
    };
  }, [pendingLabel, hostOwnsPending, onPaired, pending]);

  const begin = async (offer: ScannedPairingOffer) => {
    if (!httpConsent.allowed) return;
    if (offer.kind === 'delegation') {
      setError(
        'This invitation is for a peer Station. Use Connect a Station to request peer access; it cannot connect this device.',
      );
      return;
    }
    setError(null);
    setNotice(null);
    setWaitingOnConnection(false);
    try {
      const request = await requestDevicePairing({
        endpoint: offer.endpoint,
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName,
      });
      if (request.kind === 'delegation')
        throw new Error(
          'This code grants peer Station access and cannot connect this device.',
        );
      const nextPending: PendingPairingExchange = {
        // station#1876: stamped so the app-level gate can show a real
        // progress bar during the approval wait instead of a spinner.
        requestedAt: Date.now(),
        endpoint: offer.endpoint,
        offerId: request.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
        deviceName: request.deviceName,
        matchNumber: request.matchNumber,
        expiresAt: Math.min(request.expiresAt, offer.expiresAt),
        expectedEnvironmentId: offer.environmentId,
        browserSession: canUseBrowserSession(offer.endpoint),
        requestKind: 'code',
      };
      // station#1711 — persisted before the poll starts, so the exchange
      // survives an unmount from this point on.
      savePendingExchange(nextPending);
      handOffPending(nextPending);
    } catch (requestError) {
      setError(describePairingRequestFailure(requestError));
    }
  };

  const beginManual = async () => {
    if (!httpConsent.allowed) return;
    setError(null);
    setNotice(null);
    setAddressError(null);
    setWaitingOnConnection(false);
    let endpoint: string;
    try {
      endpoint = new URL(normalizeHostInput(manualEndpoint)).origin;
    } catch {
      // Parsed before the request so this message covers only the one thing
      // it can honestly claim. Everything the host itself refuses is named by
      // `describePairingRequestFailure` below, instead of being blamed on an
      // address that was fine.
      setAddressError(
        'Enter a Station address, like https://station.example.ts.net.',
      );
      return;
    }
    // The code is single-use, so it is spent only on an address that has just
    // said it accepts this page (or on a Station too old to be asked). Asked
    // again here rather than trusting a result typed seconds ago.
    const verdict = await checkPairingAddress(endpoint);
    setAddressChecks({ endpoint, result: verdict });
    if (verdict.state === 'blocked' || verdict.state === 'unreachable') return;
    try {
      const request = await requestDevicePairing({
        endpoint,
        offerId: '',
        proof: manualCode.trim().toUpperCase(),
        deviceName,
      });
      if (request.kind === 'delegation')
        throw new Error(
          'This code grants peer Station access and cannot connect this device.',
        );
      const nextPending: PendingPairingExchange = {
        // station#1876: stamped so the app-level gate can show a real
        // progress bar during the approval wait instead of a spinner.
        requestedAt: Date.now(),
        endpoint,
        offerId: request.offerId,
        proof: manualCode.trim().toUpperCase(),
        requestId: request.requestId,
        deviceName: request.deviceName,
        matchNumber: request.matchNumber,
        expiresAt: request.expiresAt,
        browserSession: canUseBrowserSession(endpoint),
        requestKind: 'code',
      };
      savePendingExchange(nextPending);
      handOffPending(nextPending);
    } catch (requestError) {
      if (
        requestError instanceof Error &&
        'code' in requestError &&
        requestError.code === 'offer_expired'
      )
        setManualCode('');
      setError(describePairingRequestFailure(requestError));
    }
  };

  // A scan or a paste: the raw payload, the host's app link or its browser
  // link. A Station code that cannot be used says why (expired, newer app).
  const reviewPayload = (payload: string) => {
    const reading = readPairingCode(payload);
    const offer =
      reading.status === 'ok'
        ? decodeDevicePairingPayload(reading.payload)
        : null;
    if (!offer) {
      setError(
        reading.status === 'unusable'
          ? reading.message
          : 'This is not a valid Station pairing code.',
      );
      return;
    }
    setError(null);
    setReviewOffer(offer);
  };

  const pastePairingPayload = () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
      setError(
        'Clipboard paste is unavailable. Enter the Station address and code manually.',
      );
      return;
    }
    void navigator.clipboard
      .readText()
      .then(reviewPayload)
      .catch(() =>
        setError(
          'Clipboard paste is unavailable. Enter the Station address and code manually.',
        ),
      );
  };

  // A caller-supplied target wins outright: it already names the exact host
  // to request access from, so neither the page origin nor a typed address
  // applies. Otherwise fall back to the existing origin/manual-entry split.
  const knowsEndpoint = Boolean(directEndpoint) || originIsStation;
  // Where an access request from this page would go, when this page may not
  // send it: the target's address is not this page's and the page is not the
  // packaged app. Null while there is nothing to send, or nothing in the way.
  const ownAddressTarget = (() => {
    if (mode !== 'direct' || accountBoundDeviceRequest) return null;
    try {
      const target = directEndpoint
        ? new URL(directEndpoint).origin
        : originIsStation
          ? null
          : new URL(normalizeHostInput(manualEndpoint)).origin;
      return target &&
        accessRequestNeedsOwnAddress(target, Boolean(hostAppName))
        ? target
        : null;
    } catch {
      return null;
    }
  })();
  const httpConsent = useHttpConnectionConsent(
    reviewOffer?.endpoint ??
      (mode === 'direct'
        ? (directEndpoint ??
          (originIsStation ? window.location.origin : manualEndpoint))
        : manualEndpoint),
  );

  // Blocked or unanswered: one way forward (Check again), and no Connect.
  const addressRefused =
    addressCheck !== null &&
    addressCheck !== 'checking' &&
    (addressCheck.state === 'blocked' || addressCheck.state === 'unreachable');
  const addressBlocked =
    addressCheck !== null &&
    addressCheck !== 'checking' &&
    addressCheck.state === 'blocked';
  const pageAddress =
    typeof window === 'undefined' ? '' : window.location.origin;
  useEffect(() => {
    onAddressChange?.(manualEndpoint);
  }, [manualEndpoint, onAddressChange]);
  useEffect(() => {
    onAddressRefused?.(addressBlocked && pageAddress ? pageAddress : null);
  }, [addressBlocked, pageAddress, onAddressRefused]);
  // On the card the code is held normalized, so a complete one is exactly ten
  // characters; a shorter one would only spend a failed attempt.
  const codeComplete =
    layout === 'card'
      ? manualCode.length === TYPED_CODE_LENGTH
      : manualCode.trim().length > 0;
  const manualReady =
    httpConsent.allowed &&
    manualEndpoint.trim().length > 0 &&
    codeComplete &&
    // With the check on, an address it has not cleared is not ready: still
    // being asked, refused, or out of reach. A Station too old to answer is.
    (addressCheck === null ||
      (addressCheck !== 'checking' &&
        addressCheck.state !== 'blocked' &&
        addressCheck.state !== 'unreachable'));

  const beginDirect = async () => {
    if (requestInFlight.current || !httpConsent.allowed) return;
    requestInFlight.current = true;
    setRequestingAccess(true);
    setError(null);
    setNotice(null);
    setWaitingOnConnection(false);
    let endpoint: string | undefined;
    try {
      // When the page was served by a Station, the origin is the host itself
      // (web case). Otherwise (native shell), target the host the user entered
      // in the address field this panel now presents up front.
      endpoint = directEndpoint
        ? directEndpoint
        : originIsStation
          ? window.location.origin
          : new URL(normalizeHostInput(manualEndpoint)).origin;
      const request = await requestCurrentStationAccess({
        endpoint,
        deviceName,
        // A device asks for everything a device can have, never the default
        // grant's `access:manage`; the operator limits it when approving. An
        // account-bound guest request starts read-only; wider access needs
        // an explicit operator promotion after pairing.
        scope: accountBoundDeviceRequest
          ? 'orchestration:read'
          : FULL_DEVICE_ACCESS_SCOPE,
        ...(accountBoundDeviceRequest
          ? {
              clientInstanceId: accountBoundDeviceRequest.clientInstanceId,
              requireAccountBinding: true as const,
            }
          : {}),
      });
      if (
        !request.offerId ||
        !request.proof ||
        !request.requestId ||
        request.expiresAt === undefined
      ) {
        setError(
          'This Station returned an unexpected access-request response.',
        );
        return;
      }
      const accountCandidate = accountBoundDeviceRequest
        ? request.accountCandidate
        : undefined;
      if (
        accountBoundDeviceRequest &&
        (!accountCandidate || request.requireAccountBinding !== true)
      ) {
        setError(
          'This Station did not confirm the signed-in account for Device approval.',
        );
        return;
      }
      const nextPending: PendingPairingExchange = {
        // station#1876: stamped so the app-level gate can show a real
        // progress bar during the approval wait instead of a spinner.
        requestedAt: Date.now(),
        endpoint,
        offerId: request.offerId,
        proof: request.proof,
        requestId: request.requestId,
        // A Station that predates the field omits it; the form value stands.
        ...(request.deviceName ? { deviceName: request.deviceName } : {}),
        expiresAt: request.expiresAt,
        matchNumber: request.matchNumber,
        expectedEnvironmentId: request.environmentId,
        // A served-from-Station request keeps its same-origin browser session;
        // a request to an entered or caller-supplied host uses the same origin
        // check the coded flows use (cross-origin → the host issues a bearer
        // credential). `originIsStation` only applies to the page-origin case,
        // so a direct target decides this for itself instead of inheriting
        // that flag's `true` default.
        browserSession: directEndpoint
          ? canUseBrowserSession(endpoint)
          : originIsStation || canUseBrowserSession(endpoint),
        requestKind: 'direct',
        ...(knownOperatorCli(request.operatorCli)
          ? { operatorCli: knownOperatorCli(request.operatorCli) }
          : {}),
        ...(accountBoundDeviceRequest
          ? {
              clientInstanceId: accountBoundDeviceRequest.clientInstanceId,
              accountId: accountBoundDeviceRequest.accountId,
              requiredAccountBinding: accountCandidate!,
              requireAccountBinding: true as const,
            }
          : {}),
        ...(directConnectionId
          ? {
              targetConnectionId: directConnectionId,
              targetConnectionLabel: directLabel || endpoint,
            }
          : {}),
      };
      savePendingExchange(nextPending);
      handOffPending(nextPending);
    } catch (requestError) {
      setError(describeAccessRequestFailure(requestError, endpoint));
    } finally {
      requestInFlight.current = false;
      setRequestingAccess(false);
    }
  };

  if (pending?.exchangeAttempt) {
    const needsCode = pending.requestKind === 'code';
    return (
      <div className="pairing-wait pairing-review">
        <div className="pairing-warning" role="alert">
          <h3>
            <svg
              aria-hidden="true"
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3zM12 9v5m0 3v.1" />
            </svg>
            Pairing interrupted
          </h3>
          <p>
            This device couldn’t confirm access to{' '}
            {pendingLabel || 'your Station'}.
          </p>
          <p>
            {needsCode
              ? 'Create a fresh code on your computer, then enter it here.'
              : 'Approve a new request on your computer. You can leave existing devices in place.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            // The held request keeps a spent proof from being replayed; only
            // this explicit action retires it. The new request carries this
            // origin's stable client instance id, so the Station supersedes
            // any grant the unsaved attempt left behind when it approves.
            void retirePendingExchangeAfterReview(pending).then((retired) => {
              if (!retired) {
                setError(
                  'Could not save the reviewed request. The pairing hold remains.',
                );
                return;
              }
              setPending(null);
              setError(null);
              if (pending.requestKind === 'direct' && mode === 'direct') {
                void beginDirect();
                return;
              }
              setManualCode('');
              setMode('manual');
              setNotice('Enter a fresh code from your computer.');
            });
          }}
          style={primaryBtnStyle}
        >
          {needsCode ? 'Use a new code' : 'Connect again'}
        </button>
        {layout === 'dialog' && (
          <button type="button" onClick={onCancel} style={secondaryBtnStyle}>
            Close
          </button>
        )}
        {error && <p className="pairing-error">{error}</p>}
      </div>
    );
  }

  const mismatch =
    pending && pending.requestId === mismatchedRequestId
      ? {
          endpoint: pending.endpoint,
          requestKind: pending.requestKind,
          targetConnectionLabel: pendingLabel,
        }
      : numberMismatch;
  if (mismatch) {
    const needsCode = mismatch.requestKind === 'code';
    const copy = pairingStateCopy(
      needsCode ? 'mismatch-pairing-code' : 'mismatch-access-request',
      mismatch.targetConnectionLabel,
    );
    return (
      <div className="pairing-wait" role="alert">
        <strong>{copy.title}</strong>
        <p>{copy.message}</p>
        <button
          type="button"
          style={primaryBtnStyle}
          onClick={() => {
            setNumberMismatch(null);
            setPending(null);
            setError(null);
            if (needsCode) {
              setReviewOffer(null);
              setMode('manual');
              setManualEndpoint(mismatch.endpoint);
              setManualCode('');
            } else {
              void beginDirect();
            }
          }}
        >
          {needsCode ? 'Enter a new code' : 'Ask again'}
        </button>
      </div>
    );
  }

  if (expired && !pending && mode === 'direct') {
    const copy = pairingStateCopy('expired-access-request', pendingLabel);
    const leave = () => {
      if (restorableEndpoint) forgetExpiredRequest(restorableEndpoint);
      setExpired(false);
    };
    return (
      <div className="pairing-wait">
        <strong className="pairing-wait__status" role="status">
          {copy.title}
        </strong>
        <p>{copy.message}</p>
        <HttpConnectionConsent consent={httpConsent} />
        <button
          type="button"
          style={primaryBtnStyle}
          disabled={!httpConsent.allowed}
          onClick={() => {
            leave();
            void beginDirect();
          }}
        >
          Ask again
        </button>
        <button
          type="button"
          style={secondaryBtnStyle}
          onClick={() => {
            leave();
            onCancel();
          }}
        >
          Back
        </button>
      </div>
    );
  }

  if (pending?.requestKind === 'direct' && !pending.matchNumber) {
    const legacy = pairingStateCopy('legacy-pending');
    return (
      <div className="pairing-wait">
        <strong role="status">{legacy.title}</strong>
        <p>{legacy.message}</p>
        <button
          type="button"
          style={primaryBtnStyle}
          onClick={() => {
            clearPendingExchange(
              pending.endpoint,
              pending.requestKind,
              undefined,
              pending.requestId,
            );
            onApprovalCancelled?.(pending);
            setPending(null);
            void beginDirect();
          }}
        >
          Ask again
        </button>
      </div>
    );
  }

  if (pending) {
    const target = pendingLabel || 'the Station';
    const matchNumber =
      pending.expiresAt > now && !waitingOnConnection
        ? pending.matchNumber
        : undefined;
    const approveCommand = `${pending.operatorCli ?? 'station'} environment access approve ${pending.requestId}`;
    // The name the approver sees: the Station's accepted one, which differs
    // from the form value when that name was taken.
    const approvalName = pending.deviceName || deviceName;
    return (
      <div className="pairing-wait">
        <strong className="pairing-wait__status" role="status">
          {waitingOnConnection
            ? `Waiting to reach ${target}…`
            : pairingStateCopy(
                pending.requestKind === 'direct'
                  ? 'waiting-for-approval'
                  : 'waiting-for-code-approval',
                pendingLabel,
              ).message}
        </strong>
        {waitingOnConnection && (
          <span style={{ color: 'var(--text-secondary, #999)', fontSize: 13 }}>
            The request is still open and will continue as soon as this device
            can reach {target} again.
          </span>
        )}
        {/*
         * station#1776/#1711 — one actionable sentence naming the device and
         * the host. The prior second sentence ("This request cannot approve
         * itself or reveal a reusable credential") described our own
         * security design, not something the person reading it could act
         * on — deleted from this screen.
         */}
        <p className="pairing-wait__instruction">
          {accountBoundDeviceRequest ? (
            <>
              The Station owner can approve <strong>“{approvalName}”</strong> in
              Notifications. Your shared work opens after approval.
            </>
          ) : (
            <>
              On <strong>{target}</strong>, approve{' '}
              <strong>“{approvalName}”</strong> to connect{' '}
              {currentDeviceNoun().noun}.
            </>
          )}
        </p>
        <div
          className="pairing-wait__deadline"
          data-urgent={pending.expiresAt - now <= 60_000}
        >
          <span className="pairing-wait__timer" aria-live="off">
            {requestExpiryLabel(pending.expiresAt, now)}
          </span>
          {pending.browserSession && !accountBoundDeviceRequest && (
            <span>Keep this page open until you’re connected.</span>
          )}
        </div>
        {matchNumber ? (
          <>
            <MatchNumber
              value={matchNumber}
              note={
                accountBoundDeviceRequest
                  ? 'Share this number only with the Station owner.'
                  : pairingApprovalCopy.numberNote
              }
            />
            {!accountBoundDeviceRequest && (
              <MatchNumberApprovalLocations stationName={target} />
            )}
          </>
        ) : null}
        {matchNumber && !accountBoundDeviceRequest && (
          // Closed by default: this is available when no other
          // trusted session is available, not the instruction. The command
          // itself gets a Copy button — the wrapped monospace text beneath
          // it used to be the only way to grab it, which is unselectable on
          // a phone (station#1711).
          <details className="pairing-wait__terminal">
            <summary
              style={{
                color: 'var(--text-secondary, #999)',
                fontSize: 13,
                cursor: 'pointer',
                minHeight: 44,
                display: 'flex',
                alignItems: 'center',
              }}
            >
              <span className="pairing-wait__chevron" aria-hidden="true">
                ›
              </span>
              Approve using a terminal
            </summary>
            <div style={{ display: 'grid', gap: 6, marginTop: 6 }}>
              <div
                style={{
                  display: 'flex',
                  gap: 8,
                  alignItems: 'stretch',
                }}
              >
                <code
                  style={{
                    flex: '1 1 auto',
                    minWidth: 0,
                    display: 'block',
                    padding: '6px 8px',
                    overflowWrap: 'anywhere',
                    whiteSpace: 'pre-wrap',
                    border: '1px solid var(--border-primary, #333)',
                    borderRadius: 4,
                  }}
                  title={approveCommand}
                >
                  {approveCommand}
                </code>
                <CopyCommandButton command={approveCommand} />
              </div>
              <small style={{ color: 'var(--text-secondary, #999)' }}>
                It asks for the number.
              </small>
            </div>
          </details>
        )}
        {pending.browserSession && !accountBoundDeviceRequest && (
          <span className="pairing-wait__help">
            If you close this tab, you may need to pair again.
          </span>
        )}
        <button
          type="button"
          onClick={() => {
            // station#1711 — a deliberate "stop waiting" is a genuine
            // terminal outcome, distinct from the unmounts (closing the
            // whole dialog, navigating away, the app being backgrounded or
            // killed) this persistence exists to survive: only THIS action
            // is the user explicitly abandoning the request, so only this
            // action clears the stored record.
            onApprovalCancelled?.(pending);
            stopWaitingForPendingExchange(pending);
            onCancel();
          }}
          style={secondaryBtnStyle}
        >
          Stop waiting
        </button>
      </div>
    );
  }

  if (reviewOffer) {
    return (
      <div style={{ display: 'grid', gap: 12 }}>
        <strong>Review pairing offer</strong>
        <HttpConnectionConsent consent={httpConsent} />
        {reviewOffer.kind === 'delegation' ? (
          <p role="alert">
            This invitation is for a peer Station. Use Connect a Station; it
            cannot connect this device.
          </p>
        ) : null}
        <span style={{ color: 'var(--text-secondary, #999)', fontSize: 13 }}>
          Backend ID: {reviewOffer.environmentId}. Endpoint:{' '}
          {reviewOffer.endpoint}. Expires:{' '}
          {new Date(reviewOffer.expiresAt).toLocaleTimeString()}.
        </span>
        <button
          type="button"
          disabled={!httpConsent.allowed || reviewOffer.kind === 'delegation'}
          onClick={() => void begin(reviewOffer)}
          style={primaryBtnStyle}
        >
          {/* A pairing code is the invitation itself; only an address-only
              request (the direct mode) asks for access. */}
          Connect
        </button>
        <button
          type="button"
          onClick={() => {
            setReviewOffer(null);
            onReviewDismissed?.();
          }}
          style={secondaryBtnStyle}
        >
          Choose method
        </button>
        {error && <div role="alert">{error}</div>}
      </div>
    );
  }

  const deviceNameField = (
    <div className="pairing-field-group">
      <label className="pairing-field-label">
        <span className={layout === 'card' ? 'pairing-card-label' : undefined}>
          {accountBoundDeviceRequest ? 'Browser name' : 'Name this device'}
        </span>
        <input
          value={deviceName}
          maxLength={64}
          aria-describedby={deviceNameHintId}
          className="pairing-field"
          onFocus={() => {
            deviceNameOwnedByUserRef.current = true;
          }}
          onChange={(event) => {
            deviceNameOwnedByUserRef.current = true;
            setDeviceName(event.target.value);
          }}
        />
      </label>
      <small id={deviceNameHintId} className="pairing-field-hint">
        {accountBoundDeviceRequest
          ? 'Choose a name the Station owner will recognize.'
          : 'Shown on the Station so you can tell your devices apart.'}
      </small>
    </div>
  );
  // The code the Station shows under its QR code. On the card it leads, as
  // the thing most people came to type, drawn in cells; in the dialog it
  // follows the address as it always has.
  const codeInputProps: InputHTMLAttributes<HTMLInputElement> = {
    'aria-label': 'Pairing code',
    'aria-describedby': codeHintId,
    autoCapitalize: 'characters',
    autoCorrect: 'off',
    spellCheck: false,
    autoComplete: 'one-time-code',
    enterKeyHint: 'go',
    value: layout === 'card' ? formatTypedCode(manualCode) : manualCode,
    onChange: (event) => {
      setError(null);
      setNotice(null);
      setManualCode(
        layout === 'card'
          ? normalizeTypedCode(event.target.value)
          : event.target.value,
      );
    },
  };
  const codeBlock = (
    <div className="pairing-field-group">
      {layout === 'card' && (
        <span className="pairing-card-label" aria-hidden="true">
          Pairing code
        </span>
      )}
      {layout === 'card' ? (
        <SegmentedCodeField
          length={10}
          groupAt={5}
          separator="dash"
          value={manualCode}
          inputProps={codeInputProps}
          inputRef={manualCodeRef}
        />
      ) : (
        <input
          ref={manualCodeRef}
          {...codeInputProps}
          placeholder="10-character code"
          className="pairing-field"
        />
      )}
      <small id={codeHintId} className="pairing-field-hint">
        Shown under the QR code on your computer. It works for{' '}
        {Math.round(DEVICE_PAIRING_OFFER_TTL_MS / 60_000)} minutes.
      </small>
    </div>
  );
  // The name is asked once the Station has said it takes this page (or is too
  // old to be asked): not before an address is typed, while it is still being
  // asked, or when it is refused or out of reach.
  const showDeviceName =
    addressCheck !== null &&
    addressCheck !== 'checking' &&
    (addressCheck.state === 'accepted' || addressCheck.state === 'unchecked');

  const requestButton = !ownAddressTarget && (
    <button
      type="button"
      onClick={beginDirect}
      disabled={requestingAccess || !httpConsent.allowed}
      style={
        requestingAccess || !httpConsent.allowed
          ? { ...primaryBtnStyle, ...DISABLED_BTN_STYLE }
          : primaryBtnStyle
      }
    >
      {requestingAccess
        ? 'Sending request…'
        : error
          ? 'Retry'
          : 'Request access'}
    </button>
  );
  const backButton = (
    <button type="button" onClick={onCancel} style={secondaryBtnStyle}>
      Back
    </button>
  );

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {notice && (
        <p role="status" style={{ margin: 0, fontSize: 13, lineHeight: 1.45 }}>
          {notice}
        </p>
      )}
      {/* Typing a code puts the name after the address check, in the form.
          Asking across addresses sends nothing, so it needs no name. */}
      {mode !== 'manual' && !ownAddressTarget && deviceNameField}
      {mode !== 'direct' && !cameraUnavailable && layout !== 'card' && (
        <fieldset
          style={{ border: 0, display: 'grid', gap: 6, margin: 0, padding: 0 }}
        >
          <legend
            style={{ color: 'var(--text-secondary, #999)', fontSize: 12 }}
          >
            Pairing method
          </legend>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              onClick={() => setMode('scan')}
              aria-pressed={mode === 'scan'}
              style={mode === 'scan' ? primaryBtnStyle : secondaryBtnStyle}
            >
              {PAIRING_LABELS.scanQrCode}
            </button>
            <button
              type="button"
              onClick={() => setMode('manual')}
              aria-pressed={mode === 'manual'}
              style={mode === 'manual' ? primaryBtnStyle : secondaryBtnStyle}
            >
              {PAIRING_LABELS.enterPairingCode}
            </button>
          </div>
        </fieldset>
      )}
      {mode === 'direct' ? (
        <div style={{ display: 'grid', gap: 10 }}>
          {restorableEndpoint && recoveryWarning && (
            <div className="pairing-error" role="alert">
              Previous pairing attempts could not be fully recovered. Check
              Manage Station › Devices with access on the computer before
              creating another invitation.
            </div>
          )}
          {!ownAddressTarget && (
            <p
              style={{
                margin: 0,
                color: 'var(--text-secondary, #999)',
                fontSize: 13,
                lineHeight: 1.45,
              }}
            >
              {accountBoundDeviceRequest ? (
                `The Station owner must approve ${currentDeviceNoun().noun} before it can open shared Projects.`
              ) : (
                <>
                  {directLabel
                    ? `Ask to connect to ${directLabel}. Approve this device on that computer.`
                    : originIsStation
                      ? 'Ask to connect. Approve this device on the computer running Station.'
                      : 'Enter the address of the computer running Station, then request access.'}{' '}
                  It asks for full device access; whoever approves it can limit
                  that.
                </>
              )}
            </p>
          )}
          {!knowsEndpoint && (
            <input
              aria-label="Station server address"
              {...STATION_ADDRESS_INPUT_PROPS}
              placeholder="https://station.example.ts.net"
              value={manualEndpoint}
              onChange={(event) => setManualEndpoint(event.target.value)}
              className="pairing-field"
            />
          )}
          <HttpConnectionConsent consent={httpConsent} />
          {directEndpoint && !ownAddressTarget && (
            <details className="pairing-target">
              <summary className="pairing-disclosure">
                Connection details
              </summary>
              <span className="pairing-target__address">{directEndpoint}</span>
            </details>
          )}
          {ownAddressTarget ? (
            // The device knows before it sends: a Station takes an access
            // request only from its own address, so it offers the way there.
            <div className="pairing-own-address">
              <p>
                <strong>No code? Ask from the Station’s own address</strong>
              </p>
              <p>
                The Station takes access requests only from its own address.
                Open {stationAddressForDisplay(ownAddressTarget)} and ask there,
                or use a code.
              </p>
              <a
                href={ownAddressTarget}
                {...(openOwnAddressInSameTab
                  ? {}
                  : { target: '_blank', rel: 'noopener noreferrer' })}
                className="pairing-own-address__open"
                style={secondaryBtnStyle}
              >
                Open {stationAddressForDisplay(ownAddressTarget)}
                <ExternalMark />
              </a>
              {ownAddressNotSavedHere && (
                <p>
                  It opens in a new tab and is saved there, not in Stations you
                  can open here. Use a code to add it here.
                </p>
              )}
            </div>
          ) : (
            error && (
              <div className="pairing-error" role="alert">
                <strong>Connection request failed</strong>
                <p>{error}</p>
              </div>
            )
          )}
          {accountBoundDeviceRequest ? (
            <div className="pairing-account__actions">
              {backButton}
              {requestButton}
            </div>
          ) : (
            <>
              {requestButton}
              {backButton}
            </>
          )}
        </div>
      ) : mode === 'scan' ? (
        <div style={{ display: 'grid', gap: 8 }}>
          {insecureContextBlocksCamera && (
            // Only where the page is what blocks the camera: on a secure page
            // the hint named a cause that was not there.
            <p
              style={{
                margin: 0,
                color: 'var(--text-secondary, #999)',
                fontSize: 12,
              }}
            >
              Camera scanning requires HTTPS or localhost. Enter the Station
              address and code manually if camera access is unavailable.
            </p>
          )}
          <button
            type="button"
            onClick={pastePairingPayload}
            style={secondaryBtnStyle}
          >
            Paste pairing code
          </button>
          <QRScanner
            onScan={(payload) => {
              reviewPayload(payload);
            }}
            onCancel={onCancel}
            onManualEntry={() => {
              setError(null);
              setMode('manual');
            }}
            onUnavailable={markCameraUnavailable}
          />
        </div>
      ) : (
        <form
          noValidate
          className={layout === 'card' ? 'pairing-card-form' : undefined}
          style={layout === 'card' ? undefined : { display: 'grid', gap: 8 }}
          onSubmit={(event) => {
            // Return in either field submits, like Connect.
            event.preventDefault();
            if (manualReady) void beginManual();
          }}
        >
          {insecureContextBlocksCamera && (
            // A missing camera at capture time has its own status below.
            <p
              style={{
                margin: 0,
                color: 'var(--text-secondary, #999)',
                fontSize: 12,
              }}
            >
              Camera scanning requires HTTPS or localhost.
            </p>
          )}
          {fellBackToTyping && (
            <p
              role="status"
              aria-live="polite"
              style={{
                margin: 0,
                color: 'var(--text-secondary, #999)',
                fontSize: 12,
              }}
            >
              No camera here. Type the code instead.
            </p>
          )}
          {layout === 'dialog' && (
            <button
              type="button"
              onClick={pastePairingPayload}
              style={secondaryBtnStyle}
            >
              Paste pairing code
            </button>
          )}
          {error && (
            <div className="pairing-error" role="alert">
              {error}
            </div>
          )}
          {layout === 'card' && codeBlock}
          <div className="pairing-field-group">
            {layout === 'card' && (
              <span className="pairing-card-label" aria-hidden="true">
                Station address
              </span>
            )}
            <input
              ref={manualEndpointRef}
              aria-label={
                layout === 'card' ? 'Station address' : 'Station server address'
              }
              {...STATION_ADDRESS_INPUT_PROPS}
              enterKeyHint="next"
              placeholder={
                layout === 'card'
                  ? 'Also shown under the QR code'
                  : 'https://station.example.ts.net'
              }
              value={manualEndpoint}
              aria-invalid={addressError ? true : undefined}
              aria-describedby={addressError ? addressErrorId : undefined}
              onChange={(event) => {
                setManualEndpoint(event.target.value);
                setAddressError(null);
              }}
              className="pairing-field"
            />
            {addressError && (
              <p
                id={addressErrorId}
                className="pairing-error"
                role="alert"
                style={{ margin: 0 }}
              >
                {addressError}
              </p>
            )}
            <HttpConnectionConsent consent={httpConsent} />
            <AddressCheckNote
              check={addressCheck}
              pageAddress={pageAddress}
              onCheckAgain={() => setRecheck((count) => count + 1)}
              copyBelow={layout === 'dialog'}
            />
          </div>
          {layout === 'dialog' && codeBlock}
          {showDeviceName && deviceNameField}
          {/* While the address is refused or unanswered, Check again is the one
              way forward and Connect is not offered. */}
          {!addressRefused && (
            <button
              type="submit"
              disabled={!manualReady}
              className={layout === 'card' ? 'pairing-card-connect' : undefined}
              style={
                manualReady
                  ? primaryBtnStyle
                  : { ...primaryBtnStyle, ...DISABLED_BTN_STYLE }
              }
            >
              Connect
            </button>
          )}
          {layout === 'dialog' && (
            <button type="button" onClick={onCancel} style={secondaryBtnStyle}>
              Back
            </button>
          )}
        </form>
      )}
      {error && mode === 'scan' && (
        <div className="pairing-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

/**
 * What to do when this session may not approve: keep the elevated grants out
 * (when it tried to keep one), or run the exact approval on the host, with
 * the same kept scope, so the command never grants more than was chosen.
 */
export function approvalRefusalRemedy(input: {
  deviceName: string;
  requestId: string;
  operatorCli: string;
  /** The kept scope sent with the approval, when the approver trimmed it. */
  keptScope?: string;
  /** The elevated permissions the refused approval kept, by label. */
  keptElevated: readonly string[];
  extraFlag?: string;
}): string {
  const scopeFlag = input.keptScope
    ? ` --scope=${input.keptScope.split(' ').join(',')}`
    : '';
  const command = `${input.operatorCli} environment access approve ${input.requestId}${scopeFlag}${input.extraFlag ?? ''}`;
  return input.keptElevated.length > 0
    ? `Only this Station's operator can grant ${input.keptElevated.join(' or ')}. Untick ${input.keptElevated.length > 1 ? 'them' : 'it'} under Change, or run this on the Station: ${command}. It asks for the number the device shows.`
    : `Approving “${input.deviceName}” needs a trusted Station session. Run this on the Station: ${command}. It asks for the number the device shows.`;
}

function authHeaders(credential: string | undefined): HeadersInit {
  return credential ? { Authorization: `Bearer ${credential}` } : {};
}

async function pairingOfferError(response: Response): Promise<{
  message: string;
  operatorHandoff?: boolean;
  /** The rejection answers for THIS device's own access (the 401 class). */
  auth: boolean;
}> {
  const body = (await response.json().catch(() => undefined)) as
    | { error?: string | { code?: string } }
    | undefined;
  const code = typeof body?.error === 'string' ? body.error : body?.error?.code;

  if (response.status === 401 || code === 'authentication_required') {
    return {
      auth: true,
      message:
        "This device's access to this Station needs review. Reconnect it, then try again.",
    };
  }
  const refusal = pairingLoginRefusal(code);
  if (refusal) return { auth: false, message: refusal };
  if (code === 'insufficient_scope') {
    return {
      auth: false,
      operatorHandoff: true,
      message: 'This device cannot create pairing codes.',
    };
  }
  if (code === 'origin_forbidden') {
    return {
      auth: false,
      message:
        'This page’s address isn’t on this Station’s allowed addresses. Add it in Manage Station › Devices with access › Allowed addresses, then try again.',
    };
  }
  if (code === 'managed-policy-remote-clients') {
    // #4519: no retry or operator review can change this.
    return {
      auth: false,
      message: `Your organization’s policy allows only ${currentDeviceNoun().stationComputer} to connect to Station, so it cannot connect other devices. Contact your administrator for help.`,
    };
  }
  if (response.status === 403) {
    return {
      auth: false,
      message:
        'This Station refused to create a pairing code. Ask its operator to review this device’s access.',
    };
  }
  if (response.status === 429 || code === 'rate_limited') {
    const retryAfter = response.headers.get('Retry-After');
    const retryAfterSeconds =
      retryAfter && /^\d{1,5}$/.test(retryAfter) ? Number(retryAfter) : 0;
    return {
      auth: false,
      message:
        retryAfterSeconds > 0 && retryAfterSeconds <= 86_400
          ? `Too many pairing attempts. Try again in ${retryAfterSeconds} seconds.`
          : 'Too many pairing attempts. Wait a moment, then try again.',
    };
  }
  if (
    response.status === 400 ||
    response.status === 422 ||
    code === 'invalid_request'
  ) {
    return {
      auth: false,
      message: 'Use a valid HTTPS address that the other device can reach.',
    };
  }
  return {
    auth: false,
    message: `This Station could not create a pairing code (HTTP ${response.status}).`,
  };
}

function isDevicePairingOffer(value: unknown): value is DevicePairingOffer {
  if (!value || typeof value !== 'object') return false;
  const offer = value as Partial<DevicePairingOffer>;
  return (
    typeof offer.protocolVersion === 'number' &&
    typeof offer.environmentId === 'string' &&
    typeof offer.offerId === 'string' &&
    typeof offer.challenge === 'string' &&
    typeof offer.manualCode === 'string' &&
    typeof offer.endpoint === 'string' &&
    typeof offer.scope === 'string' &&
    typeof offer.expiresAt === 'number'
  );
}

/** Device invitations offer use permissions; administration stays with the host. */
const OFFERED_SCOPE_PRESETS = ['full-device', 'standard', 'read-only'] as const;

const SCOPE_PRESET_COPY: Record<
  (typeof OFFERED_SCOPE_PRESETS)[number],
  { label: string; description: string }
> = {
  'full-device': {
    label: DEVICE_ACCESS_LEVELS['full-device'].label,
    description: DEVICE_ACCESS_LEVELS['full-device'].detail,
  },
  standard: {
    label: DEVICE_ACCESS_LEVELS.standard.label,
    description: DEVICE_ACCESS_LEVELS.standard.detail,
  },
  'read-only': {
    label: DEVICE_ACCESS_LEVELS['read-only'].label,
    description: DEVICE_ACCESS_LEVELS['read-only'].detail,
  },
};

export function requestExpiryLabel(expiresAt: number, now: number): string {
  if (!Number.isFinite(expiresAt)) return 'Short-lived request';
  const remainingSeconds = Math.max(0, Math.ceil((expiresAt - now) / 1_000));
  if (remainingSeconds === 0) return 'Expiring now';
  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds % 60;
  return minutes > 0
    ? `Expires in ${minutes}m ${seconds.toString().padStart(2, '0')}s`
    : `Expires in ${seconds}s`;
}

/** "Pair phone": the ways a phone can reach this Station, one tap each. */
function PairingRouteChooser({
  routes,
  selected,
  disabled,
  onSelect,
}: {
  routes: readonly PairingRoute[];
  selected: string | undefined;
  disabled: boolean;
  onSelect: (route: PairingRoute) => void;
}) {
  return (
    <fieldset className="pairing-routes">
      <legend>Reach this Station through</legend>
      {routes.map((route, index) => (
        <label
          key={route.url}
          className="pairing-route"
          data-selected={selected === route.url ? 'true' : undefined}
        >
          <input
            type="radio"
            name="pairing-route"
            value={route.url}
            checked={selected === route.url}
            disabled={disabled}
            onChange={() => onSelect(route)}
          />
          <span className="pairing-route__text">
            <span className="pairing-route__label">{route.label}</span>
            {routes.findIndex((other) => other.kind === route.kind) ===
              index && (
              <span className="pairing-route__hint">{route.hint}</span>
            )}
            <code className="pairing-route__url" title={route.url}>
              {route.url}
            </code>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export function HostDevicePairingPanel({
  apiBase,
  publicEndpoint,
  getCredential,
  request = fetch,
  onCancel,
  initialClientChannel = 'stable',
  onReconnect,
  quickPair = false,
  focusRequestId,
  developerTools = false,
}: {
  focusRequestId?: string;
  /**
   * Developer tools is on in this app. Connect a device then offers Make
   * reachable on my tailnet. Stop sharing never needs it.
   */
  developerTools?: boolean;
  /**
   * "Pair phone": open straight to a pairing code on the best route this
   * Station reports, with every other reachable route one tap away. The
   * access and address form stays available under "Other options".
   */
  quickPair?: boolean;
  apiBase: string;
  publicEndpoint: string;
  getCredential: () => string | undefined;
  request?: typeof fetch;
  onCancel: () => void;
  /** Host-facing route selector; it never constrains the paired backend. */
  initialClientChannel?: Exclude<PairingDeepLinkChannel, 'dev'>;
  /**
   * Re-authorize THIS app's own access to the Station (#2228). Supplied by a
   * desktop host whose local service can self-provision; when omitted the
   * auth-rejected state renders its copy without a Reconnect control. The
   * panel shows the control when an offer creation was refused with an
   * authentication rejection — the one failure the host can usually fix
   * itself — and re-enables offer creation once it resolves.
   */
  onReconnect?: () => Promise<boolean>;
}) {
  const [offer, setOffer] = useState<DevicePairingOffer | null>(null);
  const [qrTarget, setQrTarget] = useState<'app' | 'scanner'>('app');
  const [requests, setRequests] = useState<DevicePairingRequest[]>([]);
  const [requestsLoaded, setRequestsLoaded] = useState(false);
  // Only the offer on this screen can advance the code step. A different
  // phone asking at the same time still has its own review.
  const phoneRequest =
    quickPair && !focusRequestId && offer
      ? requests.find(
          (item) =>
            item.offerId === offer.offerId &&
            item.source === 'pairing-code' &&
            item.kind !== 'delegation' &&
            (item.status === 'pending' || item.status === 'confirmed'),
        )
      : undefined;
  const [reviewedOffer, setReviewedOffer] = useState<string>();
  useEffect(() => {
    if (phoneRequest) setReviewedOffer(phoneRequest.offerId);
  }, [phoneRequest]);
  const reviewEnded =
    !!offer &&
    quickPair &&
    !focusRequestId &&
    !phoneRequest &&
    reviewedOffer === offer.offerId;
  const otherRequests =
    quickPair && !!offer && !focusRequestId && !phoneRequest && !reviewEnded;
  const RequestList = otherRequests ? 'details' : 'section';
  const visibleRequests = focusRequestId
    ? requests.filter((request) => request.requestId === focusRequestId)
    : phoneRequest
      ? [
          phoneRequest,
          ...requests.filter((request) => request !== phoneRequest),
        ]
      : requests;
  const [personBindingSelection, setPersonBindingSelection] = useState<{
    apiBase: string;
    requests: ReadonlySet<string>;
  }>(() => ({ apiBase, requests: new Set() }));
  const personBindingRequests =
    personBindingSelection.apiBase === apiBase
      ? personBindingSelection.requests
      : new Set<string>();
  // "Whose device is this?": nothing is answered until the owner picks.
  const [ownDeviceSelection, setOwnDeviceSelection] = useState<{
    apiBase: string;
    requests: ReadonlySet<string>;
  }>(() => ({ apiBase, requests: new Set() }));
  const ownDeviceRequests =
    ownDeviceSelection.apiBase === apiBase
      ? ownDeviceSelection.requests
      : new Set<string>();
  const answerWhoseDevice = (requestId: string, whose: 'mine' | 'theirs') => {
    const pick =
      (chosen: boolean) =>
      (current: { apiBase: string; requests: ReadonlySet<string> }) => {
        const next = new Set(
          current.apiBase === apiBase ? current.requests : [],
        );
        if (chosen) next.add(requestId);
        else next.delete(requestId);
        return { apiBase, requests: next };
      };
    setOwnDeviceSelection(pick(whose === 'mine'));
    setPersonBindingSelection(pick(whose === 'theirs'));
  };
  const ownerUnanswered = (request: DevicePairingRequest) =>
    request.deviceOwner === 'ask' &&
    request.accountCandidate === undefined &&
    !ownDeviceRequests.has(request.requestId) &&
    !personBindingRequests.has(request.requestId);
  const [accountBindingSelection, setAccountBindingSelection] = useState<{
    apiBase: string;
    requests: ReadonlySet<string>;
  }>(() => ({ apiBase, requests: new Set() }));
  const accountBindingRequests =
    accountBindingSelection.apiBase === apiBase
      ? accountBindingSelection.requests
      : new Set<string>();
  const [personalApprovalSelection, setPersonalApprovalSelection] = useState<{
    apiBase: string;
    requests: ReadonlySet<string>;
  }>(() => ({ apiBase, requests: new Set() }));
  const personalApprovalRequests =
    personalApprovalSelection.apiBase === apiBase
      ? personalApprovalSelection.requests
      : new Set<string>();
  const [devices, setDevices] = useState<PairedDevice[]>([]);
  const [loginAnswers, setLoginAnswers] = useState<LoginOwnerAnswer[]>([]);
  // A Tailscale login the owner already said is theirs.
  const loginRecordedAsOwners = (login: string | undefined) =>
    login !== undefined &&
    loginAnswers.some(
      (answer) =>
        answer.decision === 'mine' && answer.login === login.toLowerCase(),
    );
  const [error, setErrorState] = useState<
    string | { title?: string; message: string } | null
  >(null);
  const decisionMessage = error && typeof error !== 'string' ? error : null;
  const decisionMessageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (decisionMessage)
      decisionMessageRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [decisionMessage]);
  const errorOwner = useRef<'poll' | 'action' | null>(null);
  const setError = useCallback(
    (message: typeof error, owner: 'poll' | 'action' = 'action') => {
      errorOwner.current = message ? owner : null;
      setErrorState(message);
    },
    [],
  );
  // #1796 (G3): what the last access change or revoke did to full access.
  const [revocation, setRevocation] =
    useState<FullAccessRevocationOutcome | null>(null);
  // True only when `error` came from an authentication rejection of THIS
  // device's own access (401 class) — the state `onReconnect` addresses.
  const [authBlocked, setAuthBlocked] = useState(false);
  const [operatorHandoff, setOperatorHandoff] = useState(false);
  const [accountReview, setAccountReview] = useState<{
    requestId: string;
    url: string;
  } | null>(null);
  const [accountSignInUrl, setAccountSignInUrl] = useState<string | null>(null);
  const [accountPasskeyRequired, setAccountPasskeyRequired] = useState<
    string | null
  >(null);
  const [operatorLink, setOperatorLink] = useState<{
    url: string;
    review: boolean;
    requestId?: string;
    poll?: boolean;
  } | null>(null);
  const consentLink = useCallback(
    (value: unknown) => {
      try {
        if (typeof value !== 'string') return null;
        const url = new URL(value);
        const app = new URL(apiBase);
        return url.protocol === 'https:' &&
          url.hostname === app.hostname &&
          url.origin !== app.origin
          ? url.href
          : null;
      } catch {
        return null;
      }
    },
    [apiBase],
  );
  const [reconnecting, setReconnecting] = useState(false);
  const [creating, setCreating] = useState(false);
  // #2228 slice 3: a remembered reachable address (the tailnet or LAN URL the
  // operator last created an offer with for this Station) outranks the active
  // connection's own URL, which is loopback on a desktop host and points the
  // phone at itself. Seeded at mount; the field stays fully editable.
  const [endpoint, setEndpoint] = useState(
    () => suggestPairingEndpoint(apiBase) ?? publicEndpoint,
  );
  const [scopePreset, setScopePreset] = useState<
    PairingScopePreset | 'full-device'
  >(DEFAULT_PAIRING_SCOPE_PRESET);
  const [clientChannel, setClientChannel] =
    useState<Exclude<PairingDeepLinkChannel, 'dev'>>(initialClientChannel);
  // Per pending device request: what the approver keeps of what it asked
  // for. Absent means what an approval grants when nothing is chosen.
  const [keptScopes, setKeptScopes] = useState<
    ReadonlyMap<string, ReadonlySet<PairingScope>>
  >(new Map());
  /** Connecting Stations the approver chose not to share this machine's load with. */
  const [keepsLoadPrivate, setKeepsLoadPrivate] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const keptScopeOf = (request: DevicePairingRequest) =>
    keptScopes.get(request.requestId) ??
    defaultKeptScope(request.scope, request.source);
  const [requestActionIds, setRequestActionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [deviceActionIds, setDeviceActionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [now, setNow] = useState(Date.now());
  const refreshGeneration = useRef(0);
  // A parent render can replace getCredential without changing the Station.
  // Keep a refusal paused across those renders until an explicit recovery.
  const pausedApiBase = useRef<string | null>(null);
  const requestActionIdsRef = useRef(new Set<string>());
  const deviceActionIdsRef = useRef(new Set<string>());
  const payload = useMemo(
    () => (offer ? encodeDevicePairingPayload(offer) : ''),
    [offer],
  );
  const [browserUrl, setBrowserUrl] = useState(() =>
    /^https?:$/.test(window.location.protocol) ? window.location.origin : '',
  );
  const browserPairingLink = useMemo(() => {
    if (!payload || !browserUrl) return undefined;
    try {
      return encodeBrowserPairingLink({ payload, browserUrl });
    } catch {
      return undefined;
    }
  }, [payload, browserUrl]);
  const pairingLink = useMemo(
    () =>
      payload ? encodePairingDeepLink({ payload, clientChannel }) : undefined,
    [clientChannel, payload],
  );
  // #2228 slice 3: the QR embeds this address, so a loopback value is the one
  // input mistake this surface makes silently fatal — the code scans fine and
  // then opens the phone against itself. Name it at the field, in the same
  // vocabulary the field's hint uses, instead of after the scan fails.
  const endpointIsLoopback = useMemo(
    () => isLoopbackOrUnspecifiedUrl(endpoint),
    [endpoint],
  );

  const downloads = MOBILE_APP_DOWNLOADS[clientChannel];
  // The app the QR code opens, said under it (#6048): a phone with only the
  // other channel installed opens nothing, so which one is never hidden.
  const phoneAppName =
    clientChannel === 'nightly' ? 'Station Nightly' : 'Station';
  const moreOptionsRef = useRef<HTMLDetailsElement>(null);
  const channelSelectRef = useRef<HTMLSelectElement>(null);
  const changePhoneApp = () => {
    if (moreOptionsRef.current) moreOptionsRef.current.open = true;
    channelSelectRef.current?.focus();
  };

  const authenticatedFetch = useCallback(
    async (path: string, init: RequestInit = {}) =>
      request(new URL(path, apiBase), {
        ...init,
        credentials: 'include',
        headers: { ...authHeaders(getCredential()), ...init.headers },
      }),
    [apiBase, getCredential, request],
  );

  // #2898: "Stop now" on a session the revocation left running unconfined.
  const stopSession = useCallback(
    async (sessionId: string) => {
      try {
        const response = await authenticatedFetch(
          '/api/orchestration/commands',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'stopSession', threadId: sessionId }),
          },
        );
        return response.ok;
      } catch {
        return false;
      }
    },
    [authenticatedFetch],
  );

  const refresh = useCallback(
    async (background = false) => {
      if (pausedApiBase.current === apiBase) return;
      const generation = ++refreshGeneration.current;
      try {
        const [requestResponse, deviceResponse] = await Promise.all([
          authenticatedFetch('/api/pairing/requests', {
            headers: background ? { 'X-Station-Background-Refresh': '1' } : {},
          }),
          authenticatedFetch('/api/pairing/devices', {
            headers: background ? { 'X-Station-Background-Refresh': '1' } : {},
          }),
        ]);
        const [requestBody, deviceBody] = await Promise.all([
          requestResponse.json().catch(() => undefined),
          deviceResponse.json().catch(() => undefined),
        ]);
        if (generation !== refreshGeneration.current) return;
        if (
          [requestResponse.status, deviceResponse.status].some(
            (status) => status === 401 || status === 403,
          )
        ) {
          pausedApiBase.current = apiBase;
          setRequestsLoaded(false);
          setRequests([]);
          setDevices([]);
          if (errorOwner.current !== 'action') {
            const authenticationFailed =
              requestResponse.status === 401 || deviceResponse.status === 401;
            const signInUrl = consentLink(
              requestBody?.signInUrl ?? deviceBody?.signInUrl,
            );
            if (signInUrl)
              setOperatorLink({ url: signInUrl, review: false, poll: true });
            setAuthBlocked(authenticationFailed);
            setOperatorHandoff(!authenticationFailed);
            setError(
              authenticationFailed
                ? "This device's access to this Station needs review. Reconnect it, then try again."
                : 'This device cannot manage pairing requests. Continue on the computer running Station.',
              'poll',
            );
          }
          return;
        }
        if (
          requestResponse.ok &&
          deviceResponse.ok &&
          errorOwner.current === 'poll'
        ) {
          setError(null);
          setAuthBlocked(false);
          setOperatorHandoff(false);
        }
        if (requestResponse.ok && Array.isArray(requestBody?.requests)) {
          setRequests(requestBody.requests);
          setLoginAnswers(
            deviceResponse.ok && Array.isArray(deviceBody?.loginAnswers)
              ? deviceBody.loginAnswers
              : [],
          );
          setRequestsLoaded(true);
          setAccountReview((review) =>
            review &&
            requestBody.requests.some(
              (item: DevicePairingRequest) =>
                item.requestId === review.requestId &&
                item.status === 'pending',
            )
              ? review
              : null,
          );
        }
        if (deviceResponse.ok && deviceBody)
          setDevices(deviceBody.devices ?? []);
      } catch {
        // Polling is best-effort. A later generation retries without allowing a
        // slow or failed response to overwrite newer inbox state.
      }
    },
    [apiBase, authenticatedFetch, consentLink, setError],
  );

  useEffect(() => {
    return () => {
      if (pausedApiBase.current === apiBase) pausedApiBase.current = null;
    };
  }, [apiBase]);

  useEffect(() => {
    // Resume from the committed render after reconnect. The callback that
    // started it can still hold the previous credential reader and transport.
    if (!reconnecting) void refresh();
    const timer = setInterval(() => {
      setNow(Date.now());
      if (!reconnecting) void refresh(true);
    }, 1_000);
    return () => {
      clearInterval(timer);
      refreshGeneration.current += 1;
    };
  }, [refresh, reconnecting]);

  useEffect(() => {
    if (!operatorLink?.review || !operatorLink.requestId) return;
    if (
      requests.some(
        (request) =>
          request.requestId === operatorLink.requestId &&
          request.status === 'confirmed',
      )
    ) {
      setOperatorLink(null);
      setError(null);
    }
  }, [operatorLink, requests, setError]);

  const [matchEntries, setMatchEntries] = useState(
    new Map<string, { value: string; error: string | null }>(),
  );
  const matchInputs = useRef(new Map<string, HTMLInputElement>());
  const matchEntryKey = (request: DevicePairingRequest) =>
    apiBase + ':' + request.requestId + ':' + request.expiresAt;
  const entryFor = (request: DevicePairingRequest) =>
    matchEntries.get(matchEntryKey(request)) ?? { value: '', error: null };
  const setEntry = (
    request: DevicePairingRequest,
    edit: { value?: string; error?: string | null },
  ) => {
    const key = matchEntryKey(request);
    setMatchEntries((current) =>
      new Map(current).set(key, {
        ...(current.get(key) ?? { value: '', error: null }),
        ...edit,
      }),
    );
  };
  const answerElsewhere = (request: DevicePairingRequest) =>
    request.deviceOwner === 'operator-required' ||
    (request.numberEntry === 'passkey-page' &&
      (request.deviceOwner === 'ask' || request.deviceOwner === 'person'));
  const choseVerifiedLogin = (request: DevicePairingRequest) =>
    request.numberEntry !== 'passkey-page' &&
    personBindingRequests.has(request.requestId);
  const needsPasskeyPage = (request: DevicePairingRequest) =>
    request.numberEntry === 'passkey-page' ||
    accountBindingRequests.has(request.requestId);

  const numberRequest =
    phoneRequest?.status === 'pending' &&
    !answerElsewhere(phoneRequest) &&
    !needsPasskeyPage(phoneRequest)
      ? phoneRequest
      : undefined;

  useEffect(() => {
    setMatchEntries((current) => {
      const next = new Map<string, { value: string; error: string | null }>();
      for (const request of requests) {
        if (
          request.status !== 'pending' ||
          request.numberEntry === 'passkey-page' ||
          accountBindingRequests.has(request.requestId)
        )
          continue;
        const key = apiBase + ':' + request.requestId + ':' + request.expiresAt;
        const entry = current.get(key);
        if (entry) next.set(key, entry);
      }
      return current.size === next.size ? current : next;
    });
  }, [apiBase, requests, accountBindingRequests]);

  const actOnRequest = async (
    request: DevicePairingRequest,
    action: 'approve' | 'deny',
  ) => {
    if (requestActionIdsRef.current.has(request.requestId)) return;
    if (
      action === 'approve' &&
      (answerElsewhere(request) || ownerUnanswered(request))
    )
      return;
    const typed =
      action === 'approve' && !needsPasskeyPage(request)
        ? entryFor(request).value
        : undefined;
    if (typed !== undefined && !MATCH_NUMBER_PATTERN.test(typed)) {
      setEntry(request, {
        error: entryFor(request).error ?? pairingApprovalCopy.incomplete,
      });
      matchInputs.current.get(matchEntryKey(request))?.focus();
      return;
    }
    setError(null);
    setOperatorLink(null);
    refreshGeneration.current += 1;
    requestActionIdsRef.current.add(request.requestId);
    setRequestActionIds(new Set(requestActionIdsRef.current));
    let reviewWindow: Window | null = null;
    try {
      // RD-2: a viewer who is not the operator binds the device to the
      // requester's verified identity; only the operator may keep it.
      const bindPerson =
        request.deviceOwner === 'person' ||
        (request.deviceOwner !== 'operator' && choseVerifiedLogin(request));
      const bindAccount = accountBindingRequests.has(request.requestId);
      reviewWindow =
        action === 'approve' && bindAccount
          ? window.open('about:blank', '_blank')
          : null;
      // An account binding confirms the request as asked; trimming is for an
      // ordinary device approval.
      const scope =
        request.kind !== 'delegation' && !bindAccount
          ? keptScopeForApproval(request.scope, keptScopeOf(request))
          : undefined;
      const body = {
        ...(bindAccount
          ? { bindAccountIdentity: true }
          : bindPerson
            ? { bindVerifiedIdentity: true }
            : // "Whose device is this?" answered with "mine".
              request.deviceOwner === 'ask' &&
                ownDeviceRequests.has(request.requestId) &&
                !needsPasskeyPage(request)
              ? { bindVerifiedIdentity: false }
              : {}),
        ...(scope !== undefined ? { scope } : {}),
        ...(typed !== undefined ? { matchNumber: typed } : {}),
        ...(typed !== undefined &&
        request.offersLoadSharing &&
        !keepsLoadPrivate.has(request.requestId)
          ? { shareMachineLoad: true }
          : {}),
      };
      const response = await authenticatedFetch(
        `/api/pairing/requests/${request.requestId}${
          action === 'approve'
            ? bindAccount
              ? '/account-consent'
              : '/confirm'
            : ''
        }`,
        {
          method: action === 'approve' ? 'POST' : 'DELETE',
          ...(action === 'approve' &&
          (bindAccount || Object.keys(body).length > 0)
            ? {
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(bindAccount ? {} : body),
              }
            : {}),
        },
      );
      if (action === 'approve' && bindAccount) {
        if (response.status === 202) {
          const result = await response.json();
          const url = new URL(result.transaction?.reviewUrl);
          const base = new URL(apiBase);
          if (
            result.status !== 'step_up_required' ||
            typeof result.transaction?.id !== 'string' ||
            !Number.isFinite(result.transaction?.expiresAt) ||
            url.protocol !== 'https:' ||
            url.hostname !== base.hostname ||
            url.origin === base.origin
          ) {
            reviewWindow?.close();
            throw new Error('Invalid consent review');
          }
          setAccountPasskeyRequired(null);
          setAccountReview({ requestId: request.requestId, url: url.href });
          if (reviewWindow) {
            reviewWindow.opener = null;
            reviewWindow.location.replace(url.href);
          }
          return;
        }
        reviewWindow?.close();
        if (response.status === 401) {
          setAuthBlocked(true);
          setError(
            "This device's access to this Station needs review. Reconnect it, then try again.",
          );
          return;
        }
        if (response.status === 403) {
          const result = await response.json().catch(() => null);
          const code =
            typeof result?.error === 'string'
              ? result.error
              : result?.error?.code;
          if (
            code !== 'operator_session_required' &&
            code !== 'insufficient_scope'
          ) {
            setError(
              'This Station refused the account access review. Check the connection and try again.',
            );
            return;
          }
          try {
            const url = new URL(result?.signInUrl);
            setAccountSignInUrl(
              url.protocol === 'https:' &&
                url.hostname === new URL(apiBase).hostname
                ? url.href
                : null,
            );
          } catch {
            setAccountSignInUrl(null);
          }
          setAccountPasskeyRequired(request.requestId);
          return;
        }
        setError(
          response.status === 404
            ? 'Update this Station to approve account-bound access in the browser.'
            : response.status === 409
              ? 'Identity binding is no longer available for this request. Refresh the account, then connect again.'
              : 'This account access review is unavailable. Try again.',
        );
        return;
      }
      if (response.status === 202 && action === 'approve') {
        const result = await response.json();
        const url =
          result?.status === 'step_up_required'
            ? consentLink(result.transaction?.reviewUrl)
            : null;
        if (!url) throw new Error('Invalid operator review');
        setOperatorLink({ url, review: true, requestId: request.requestId });
        return;
      }
      if (!response.ok) {
        if (action === 'approve' && [400, 409].includes(response.status)) {
          const decision = await response
            .clone()
            .json()
            .catch(() => null);
          if (decision?.error === 'match_number_required') {
            setError({ message: pairingUpgradeCopy.match_number_required });
            return;
          }
          if (decision?.error === 'match_number_mismatch') {
            setEntry(request, { value: '', error: null });
            setError({
              title: pairingApprovalCopy.mismatchTitle,
              message: pairingApprovalCopy.mismatchMessage(request.deviceName),
            });
            await refresh();
            return;
          }
          if (decision?.error === 'request_decided') {
            setEntry(request, { value: '', error: null });
            setError({ message: pairingApprovalCopy.decided });
            await refresh();
            return;
          }
        }
        if (
          action === 'approve' &&
          (bindPerson || bindAccount) &&
          response.status === 409
        ) {
          setError(
            'Identity binding is no longer available for this request. Refresh the account or verified identity, then connect again. Ordinary device approval does not link an identity.',
          );
          return;
        }
        // A refused approval names this host's own CLI (a Station that
        // predates it, or any other answer, falls back to `station`).
        const refusal =
          (response.status === 403 || response.status === 503) &&
          action === 'approve'
            ? await response.json().catch(() => null)
            : null;
        const reason = pairingLoginRefusal(refusal?.error);
        if (reason) {
          setError(reason);
          return;
        }
        const signInUrl = consentLink(refusal?.signInUrl);
        if (signInUrl)
          setOperatorLink({
            url: signInUrl,
            review: false,
            requestId: request.requestId,
          });
        const operatorCli =
          response.status === 403 && action === 'approve'
            ? knownOperatorCli(refusal?.operatorCli)
            : undefined;
        setError(
          response.status === 401
            ? {
                message:
                  "This device's access to this Station needs review. Reconnect it, then try again.",
              }
            : // station#1490: this Station refuses to approve THIS request from
              // a session that presented no credential — the "a request cannot
              // approve itself" line this panel already prints to the joiner,
              // now enforced by the pairing service rather than implied. The
              // remedy is a different, credentialed session, so name the one
              // that always exists on the host.
              response.status === 403 && action === 'approve'
              ? approvalRefusalRemedy({
                  deviceName: request.deviceName,
                  requestId: request.requestId,
                  operatorCli: operatorCli ?? 'station',
                  keptScope:
                    request.kind !== 'delegation' && !bindAccount
                      ? keptScopeForApproval(
                          request.scope,
                          keptScopeOf(request),
                        )
                      : undefined,
                  // Unticking helps only an ordinary approval; a person or
                  // account binding is refused for its own reason.
                  keptElevated:
                    request.kind !== 'delegation' && !bindAccount && !bindPerson
                      ? elevatedLabels(keptScopeOf(request))
                      : [],
                  extraFlag: bindPerson
                    ? ' --bind-person'
                    : bindAccount
                      ? ' --bind-account'
                      : '',
                })
              : response.status === 404 || response.status === 410
                ? 'That access request has already expired or been removed.'
                : `This Station could not ${action} that access request. Try again.`,
        );
        return;
      }
      if (action === 'approve' && (bindPerson || bindAccount)) {
        const confirmation = (await response.json()) as {
          personBindingApproved?: boolean;
          principalBinding?: {
            kind?: string;
            issuer?: string;
            subject?: string;
            displayName?: string;
            approvalId?: string;
          };
        };
        const account = request.accountCandidate;
        const accountConfirmed =
          bindAccount &&
          account !== undefined &&
          confirmation.principalBinding?.kind === 'account' &&
          confirmation.principalBinding.issuer === account.issuer &&
          confirmation.principalBinding.subject === account.subject &&
          confirmation.principalBinding.displayName === account.displayName &&
          typeof confirmation.principalBinding.approvalId === 'string' &&
          confirmation.principalBinding.approvalId.length > 0;
        if (
          (bindPerson && confirmation.personBindingApproved !== true) ||
          (bindAccount && !accountConfirmed)
        ) {
          setError(
            bindAccount
              ? 'Device access was approved, but this Station did not confirm account binding. Update this Station and connect the device again to link its identity.'
              : 'Device access was approved, but Station did not confirm person binding. Check who owns this device in Devices with access on Station’s computer.',
          );
        }
      }
      await refresh();
    } catch {
      reviewWindow?.close();
      setError(
        `This Station could not ${action} that access request. Try again.`,
      );
    } finally {
      requestActionIdsRef.current.delete(request.requestId);
      setRequestActionIds(new Set(requestActionIdsRef.current));
    }
  };

  /**
   * Revocation used to ignore the response entirely, so a rejected revoke —
   * an expired credential, a device already gone — refreshed the list and left
   * the user believing access had been cut. It reports failure now.
   */
  /** station#3816: same authority and error shape as revoking. */
  const changeDeviceScope = async (
    device: PairedDevice,
    scope: PairingScope[],
    expectedScope: string,
  ) => {
    if (deviceActionIdsRef.current.has(device.id)) return;
    setError(null);
    deviceActionIdsRef.current.add(device.id);
    setDeviceActionIds(new Set(deviceActionIdsRef.current));
    try {
      const response = await authenticatedFetch(
        `/api/pairing/devices/${device.id}/scope`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scope, expectedScope }),
        },
      );
      if (!response.ok) {
        setError(
          `This Station refused the access change (HTTP ${response.status}). The device keeps its current access.`,
        );
        return;
      }
      setRevocation(
        readFullAccessRevocation(
          await response.json().catch(() => null),
          device.name,
        ),
      );
      await refresh();
    } catch {
      setError(
        `This Station could not change access for “${device.name}”. Check the connection — its current access is unchanged.`,
      );
    } finally {
      deviceActionIdsRef.current.delete(device.id);
      setDeviceActionIds(new Set(deviceActionIdsRef.current));
    }
  };

  const revokeDevice = async (device: PairedDevice) => {
    if (deviceActionIdsRef.current.has(device.id)) return;
    setError(null);
    deviceActionIdsRef.current.add(device.id);
    setDeviceActionIds(new Set(deviceActionIdsRef.current));
    try {
      const response = await authenticatedFetch(
        `/api/pairing/devices/${device.id}`,
        { method: 'DELETE' },
      );
      if (!response.ok) {
        setError(deviceRevokeError(response.status));
        return;
      }
      setRevocation(
        readFullAccessRevocation(
          await response.json().catch(() => null),
          device.name,
        ),
      );
      await refresh();
    } catch {
      setError(
        `This Station could not remove “${device.name}”. Check the connection, then try again.`,
      );
    } finally {
      deviceActionIdsRef.current.delete(device.id);
      setDeviceActionIds(new Set(deviceActionIdsRef.current));
    }
  };

  const removeRevokedDevice = async (
    device: PairedDevice,
    wasMine?: boolean,
  ) => {
    if (deviceActionIdsRef.current.has(device.id)) return;
    setError(null);
    deviceActionIdsRef.current.add(device.id);
    setDeviceActionIds(new Set(deviceActionIdsRef.current));
    try {
      const response = await deleteDeviceRecord(
        authenticatedFetch,
        device.id,
        wasMine,
      );
      if (!response.ok) {
        // The answer may be saved already; then it isn't asked again.
        if (wasMine) await refresh();
        setError(
          `This Station could not remove the revoked record for “${device.name}” (HTTP ${response.status}).`,
        );
        return;
      }
      await refresh();
    } catch {
      setError(
        `This Station could not remove the revoked record for “${device.name}”. Check the connection, then try again.`,
      );
    } finally {
      deviceActionIdsRef.current.delete(device.id);
      setDeviceActionIds(new Set(deviceActionIdsRef.current));
    }
  };

  const creatingOffer = useRef(false);
  // #6048: a typed address that did not answer as this Station, kept until
  // the address changes or the code is made anyway.
  const [endpointCheck, setEndpointCheck] = useState<{
    endpoint: string;
    result: 'different-station' | 'unreachable';
  } | null>(null);
  const [checkingEndpoint, setCheckingEndpoint] = useState(false);
  // What the address field holds now. The check takes seconds and the field
  // stays editable, so a check's answer applies only while the field still
  // names the address it asked about.
  const endpointFieldRef = useRef(endpoint);
  endpointFieldRef.current = endpoint;
  const fieldStillNames = (origin: string) => {
    try {
      return new URL(endpointFieldRef.current).origin === origin;
    } catch {
      return false;
    }
  };
  /**
   * Resolves whether a pairing code now exists for `target`. With `check`,
   * an address the Station did not report itself is first asked for this
   * Station's handshake; a definite other answer stops here with a
   * "Create anyway" choice.
   */
  const createOffer = async (
    target: string = endpoint,
    options: { check?: boolean } = {},
  ): Promise<boolean> => {
    if (creatingOffer.current || reconnecting) return false;
    pausedApiBase.current = null;
    setError(null);
    setEndpointCheck(null);
    setAuthBlocked(false);
    setOperatorHandoff(false);
    creatingOffer.current = true;
    setCreating(true);
    try {
      const address = new URL(target);
      // A pairing code carries a secret, so the phone's decoder accepts only
      // HTTPS; a loopback address would point the phone at itself.
      if (!isPairableEndpoint(address.href)) {
        setError(
          isLoopbackOrUnspecifiedUrl(address.href)
            ? `This address only works ${currentDeviceNoun().onStationComputer}. Use an HTTPS address your phone can reach, such as Tailscale HTTPS.`
            : 'Use a reachable HTTPS address for a pairing code. For a local HTTP address, choose Nearby Stations or enter the address on the phone and request access.',
        );
        return false;
      }
      if (
        options.check &&
        !(routes ?? []).some((route) => route.url === address.origin)
      ) {
        setCheckingEndpoint(true);
        try {
          const result = await checkPairingEndpoint(
            authenticatedFetch,
            address.origin,
          );
          // The operator changed the address while it was checked: this
          // answer is about an address no longer on screen, so neither
          // warn about it nor put it in a code.
          if (!fieldStillNames(address.origin)) return false;
          if (result === 'different-station' || result === 'unreachable') {
            setEndpointCheck({ endpoint: address.origin, result });
            return false;
          }
        } finally {
          setCheckingEndpoint(false);
        }
      }
      const response = await authenticatedFetch('/api/pairing/offers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: address.origin,
          scope:
            scopePreset === 'full-device'
              ? FULL_DEVICE_ACCESS_SCOPE
              : pairingScopePresetString(scopePreset),
          approval: 'on-request',
        }),
      });
      if (!response.ok) {
        const outcome = await pairingOfferError(response);
        setError(outcome.message);
        setAuthBlocked(outcome.auth);
        setOperatorHandoff(outcome.operatorHandoff ?? false);
        return false;
      }
      const value: unknown = await response.json();
      if (!isDevicePairingOffer(value)) throw new Error('Invalid offer');
      rememberPairingEndpoint(apiBase, address.origin);
      setOffer(value);
      return true;
    } catch {
      setError(
        'Could not create a pairing code. Check the connection and try again.',
      );
      return false;
    } finally {
      creatingOffer.current = false;
      setCreating(false);
    }
  };
  const createOfferRef = useRef(createOffer);
  createOfferRef.current = createOffer;

  // "Pair phone": learn every reachable route, then open on the best one.
  const [routes, setRoutes] = useState<PairingRoute[] | null>(null);
  const [showOtherOptions, setShowOtherOptions] = useState(!quickPair);
  const [noHttpsRoute, setNoHttpsRoute] = useState(false);
  const autoOfferAttempted = useRef(false);
  useEffect(() => {
    if (!quickPair) return;
    let cancelled = false;
    void (async () => {
      let reported: StationRoute[] = [];
      try {
        const response = await authenticatedFetch(STATION_ROUTES_PATH);
        if (response.ok)
          reported =
            parseStationRoutesResponse(await response.json())?.routes ?? [];
      } catch {
        // Routes are a convenience: the address this panel uses still counts.
      }
      if (!cancelled) setRoutes(pairingRoutesFrom(reported, publicEndpoint));
    })();
    return () => {
      cancelled = true;
    };
  }, [quickPair, authenticatedFetch, publicEndpoint]);
  useEffect(() => {
    if (!quickPair || routes === null || autoOfferAttempted.current) return;
    autoOfferAttempted.current = true;
    const preferred = preferredPairingRoute(
      routes,
      suggestPairingEndpoint(apiBase),
    );
    if (!preferred) {
      // Guidance, not a failure: start from an empty address field rather
      // than a loopback one the phone could never reach.
      setNoHttpsRoute(true);
      setEndpoint('');
      setShowOtherOptions(true);
      return;
    }
    setEndpoint(preferred.url);
    void createOfferRef.current(preferred.url).then((created) => {
      // A refusal or failure keeps its message and reveals the address and
      // access form, so there is always a next step.
      if (!created) setShowOtherOptions(true);
    });
  }, [quickPair, routes, apiBase]);
  // #6048: why no route exists, and the one fix (an older host with its
  // preview off answers 404 and this stays null).
  const { reachability, reload: reloadReachability } = useStationReachability(
    authenticatedFetch,
    quickPair,
  );
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  // A failed change that may have left this Station shared: it stays on
  // screen with Stop sharing until it is undone.
  const [stranded, setStranded] = useState<StrandedAddress | null>(null);
  const publishTailnet = async () => {
    if (publishing) return;
    setPublishing(true);
    setPublishError(null);
    try {
      const outcome = await publishOnTailnet(authenticatedFetch);
      if ('error' in outcome) {
        setPublishError(outcome.error);
        setStranded(outcome.stranded ?? null);
        void reloadReachability();
        return;
      }
      setStranded(null);
      const published = pairingRoutesFrom(
        [{ kind: 'tailscale-https', url: outcome.origin }],
        undefined,
      );
      setRoutes((current) => [
        ...published,
        ...(current ?? []).filter((route) => route.url !== outcome.origin),
      ]);
      setNoHttpsRoute(false);
      setShowOtherOptions(false);
      setEndpoint(outcome.origin);
      void reloadReachability();
      const created = await createOffer(outcome.origin);
      if (!created) setShowOtherOptions(true);
    } finally {
      setPublishing(false);
    }
  };
  const unpublishTailnet = async (origin: string) => {
    if (publishing) return;
    setPublishing(true);
    setPublishError(null);
    try {
      const failure = await unpublishFromTailnet(authenticatedFetch, origin);
      if (failure) {
        // Never claim it stopped: keep the address and the manual command.
        const message = failure.stranded?.teardown
          ? `${failure.error} To stop it by hand, run ${failure.stranded.teardown} ${currentDeviceNoun().onStationComputer}.`
          : failure.error;
        // Without a code on screen the fix panel shows the command itself.
        if (offer) setError(message);
        else setPublishError(failure.error);
        setStranded(failure.stranded ?? { origin });
        return;
      }
      setStranded(null);
      const previous = offer;
      if (previous?.endpoint === origin) {
        setOffer(null);
        void authenticatedFetch(
          `/api/pairing/offers/${encodeURIComponent(previous.offerId)}`,
          { method: 'DELETE' },
        ).catch(() => undefined);
      }
      const remaining = (routes ?? []).filter((route) => route.url !== origin);
      setRoutes(remaining);
      await reloadReachability();
      if (remaining.length === 0) {
        setNoHttpsRoute(true);
        setEndpoint('');
        setShowOtherOptions(true);
      }
    } finally {
      setPublishing(false);
    }
  };
  const selectRoute = async (route: PairingRoute) => {
    if (creatingOffer.current || offer?.endpoint === route.url) return;
    setEndpoint(route.url);
    const previous = offer;
    if (previous) {
      setOffer(null);
      // The replaced code must stop working; a failed cancel still expires.
      void authenticatedFetch(
        `/api/pairing/offers/${encodeURIComponent(previous.offerId)}`,
        { method: 'DELETE' },
      ).catch(() => undefined);
    }
    await createOffer(route.url);
  };

  // The access choice and address field: the whole form outside the quick
  // flow, and "Use another address" under a reachability diagnosis.
  const manualPairingForm = (
    <>
      <p style={{ margin: 0, color: 'var(--text-secondary, #999)' }}>
        Create a single-use invitation with the access selected below.
      </p>
      <fieldset
        style={{
          display: 'grid',
          gap: 8,
          border: '1px solid var(--border-primary, #333)',
          borderRadius: 8,
          padding: 12,
          margin: 0,
        }}
      >
        <legend
          style={{ color: 'var(--text-secondary, #999)', padding: '0 4px' }}
        >
          Access
        </legend>
        {OFFERED_SCOPE_PRESETS.map((preset) => (
          <label key={preset} className="requested-access__option choice-tile">
            <input
              type="radio"
              name="pairing-scope-preset"
              value={preset}
              checked={scopePreset === preset}
              onChange={() => setScopePreset(preset)}
            />
            <span>
              <strong>{SCOPE_PRESET_COPY[preset].label}</strong>
              <br />
              <small style={{ color: 'var(--text-secondary, #999)' }}>
                {SCOPE_PRESET_COPY[preset].description}
              </small>
            </span>
          </label>
        ))}
      </fieldset>
      <div>
        <label style={{ display: 'grid', gap: 6 }}>
          Station address
          <input
            aria-label="Pairing endpoint"
            className="pairing-field"
            placeholder="https://"
            inputMode="url"
            autoCapitalize="none"
            value={endpoint}
            onChange={(event) => {
              endpointFieldRef.current = event.target.value;
              setEndpoint(event.target.value);
              setEndpointCheck(null);
            }}
            style={
              endpointIsLoopback
                ? { borderColor: 'var(--status-error, #e66)' }
                : undefined
            }
          />
        </label>
        {endpointIsLoopback ? (
          <small role="note" style={{ color: 'var(--status-error, #e66)' }}>
            Localhost points to the phone. Use your computer’s reachable
            address.
          </small>
        ) : (
          <small style={{ color: 'var(--text-secondary, #999)' }}>
            Your phone must be able to reach this address.
          </small>
        )}
      </div>
      {endpointCheck && (
        <div
          role="status"
          data-testid="pairing-endpoint-check"
          style={{
            display: 'grid',
            gap: 'var(--k-space-2, 8px)',
            justifyItems: 'start',
          }}
        >
          <small style={{ color: 'var(--warning-text)' }}>
            {PAIRING_ENDPOINT_CHECK_COPY[endpointCheck.result]}
          </small>
          <button
            type="button"
            className="pairing-link-btn"
            disabled={creating || reconnecting}
            onClick={() => void createOffer(endpointCheck.endpoint)}
          >
            Create anyway
          </button>
        </div>
      )}
      <button
        type="button"
        onClick={() => void createOffer(endpoint, { check: true })}
        disabled={creating || reconnecting}
        style={primaryBtnStyle}
      >
        {checkingEndpoint ? 'Checking the address…' : 'Create pairing code'}
      </button>
    </>
  );
  const reconnect = async () => {
    if (!onReconnect || reconnecting) return;
    pausedApiBase.current = apiBase;
    refreshGeneration.current += 1;
    setReconnecting(true);
    try {
      const reconnected = await onReconnect().catch(() => false);
      if (pausedApiBase.current !== apiBase) return;
      if (!reconnected) {
        setError(
          'Station couldn’t reconnect. Try again or quit and reopen Station.',
        );
        return;
      }
      pausedApiBase.current = null;
      setError(null);
      setAuthBlocked(false);
    } finally {
      setReconnecting(false);
    }
  };

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      {decisionMessage && (
        <div className="pairing-error" role="alert" ref={decisionMessageRef}>
          {decisionMessage.title && <strong>{decisionMessage.title}</strong>}
          <p>{decisionMessage.message}</p>
        </div>
      )}
      {((focusRequestId && !error && visibleRequests.length === 0) ||
        (reviewEnded && requestsLoaded)) && (
        <p role="status">
          {reviewEnded
            ? 'This request is no longer waiting. Check Devices with access to see whether the phone connected. To try again, close this screen and choose Connect a device.'
            : requestsLoaded
              ? pairingApprovalCopy.decided
              : 'Loading access request…'}
        </p>
      )}
      {visibleRequests.length > 0 && (
        <RequestList
          aria-label="Device access requests"
          style={otherRequests ? undefined : { display: 'grid', gap: 10 }}
        >
          {otherRequests ? (
            <summary className="pairing-quick__requests">
              Other access requests ({visibleRequests.length})
            </summary>
          ) : (
            <strong>Access requests</strong>
          )}
          {visibleRequests.map((request) => (
            <div
              key={request.requestId}
              style={{
                display: 'grid',
                gap: 8,
                padding: 12,
                border: '1px solid var(--border-primary, #333)',
                borderRadius: 8,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'baseline',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <strong role={request === numberRequest ? 'status' : undefined}>
                  {request === numberRequest
                    ? `Check the number on ${request.deviceName}`
                    : request.deviceName}
                </strong>
                <span>
                  {request.kind === 'delegation'
                    ? 'Peer Station access'
                    : 'Device access'}
                </span>
                {request.source === 'tailnet' && request.requester && (
                  <span
                    style={{
                      color: 'var(--text-secondary, #999)',
                      fontSize: 13,
                    }}
                  >
                    {request.requester.displayName ?? request.requester.login}
                  </span>
                )}
              </div>
              {request.status === 'pending' &&
                !answerElsewhere(request) &&
                (needsPasskeyPage(request) ? (
                  <p
                    className="match-number__note"
                    role={request === phoneRequest ? 'status' : undefined}
                  >
                    {request === phoneRequest
                      ? 'Check the number on the passkey page'
                      : `Next, type the number ${request.deviceName} shows on the passkey page.`}
                  </p>
                ) : (
                  <MatchNumberField
                    deviceName={request.deviceName}
                    includeDeviceName={visibleRequests.length > 1}
                    value={entryFor(request).value}
                    error={entryFor(request).error}
                    onChange={(value) => setEntry(request, { value })}
                    onError={(error) => setEntry(request, { error })}
                    inputRef={(element) => {
                      const key = matchEntryKey(request);
                      if (element) matchInputs.current.set(key, element);
                      else matchInputs.current.delete(key);
                    }}
                    disabled={requestActionIds.has(request.requestId)}
                  />
                ))}
              {request.kind === 'delegation' ? (
                <>
                  <span style={{ color: 'var(--text-secondary, #999)' }}>
                    Lets this Station send work here. Project resource consent
                    is separate.
                  </span>
                  {request.offersLoadSharing && (
                    <ShareMachineLoadChoice
                      deviceName={request.deviceName}
                      checked={!keepsLoadPrivate.has(request.requestId)}
                      disabled={requestActionIds.has(request.requestId)}
                      onChange={(share) =>
                        setKeepsLoadPrivate((current) => {
                          const next = new Set(current);
                          if (share) next.delete(request.requestId);
                          else next.add(request.requestId);
                          return next;
                        })
                      }
                    />
                  )}
                </>
              ) : (
                <RequestedScopeChecklist
                  deviceName={request.deviceName}
                  requestedScope={
                    request.requireAccountBinding ||
                    accountBindingRequests.has(request.requestId)
                      ? 'orchestration:read'
                      : request.scope
                  }
                  // An account binding confirms the request as asked, so its
                  // list shows everything kept, not an earlier untick.
                  kept={
                    request.requireAccountBinding ||
                    accountBindingRequests.has(request.requestId)
                      ? new Set(requestedScopeTokens('orchestration:read'))
                      : keptScopeOf(request)
                  }
                  disabled={
                    requestActionIds.has(request.requestId) ||
                    accountBindingRequests.has(request.requestId)
                  }
                  allowLimit={
                    !request.requireAccountBinding &&
                    !accountBindingRequests.has(request.requestId)
                  }
                  ownDevice={
                    request.ownDeviceActsAsOwner === true &&
                    !request.requireAccountBinding &&
                    !accountBindingRequests.has(request.requestId) &&
                    !choseVerifiedLogin(request) &&
                    (request.deviceOwner === 'operator' ||
                      ownDeviceRequests.has(request.requestId) ||
                      personalApprovalRequests.has(request.requestId))
                  }
                  onChange={(next) =>
                    setKeptScopes((current) =>
                      new Map(current).set(request.requestId, next),
                    )
                  }
                />
              )}
              <small style={{ color: 'var(--text-secondary, #999)' }}>
                {request.source === 'tailnet'
                  ? `Verified by Tailscale${
                      request.requester?.displayName
                        ? ` · ${request.requester.displayName}`
                        : ''
                    }`
                  : request.source === 'same-origin'
                    ? 'Requested from this Station address'
                    : 'Requested with a pairing code'}
              </small>
              {request.source === 'tailnet' && request.requester?.login && (
                <small style={{ color: 'var(--text-secondary, #999)' }}>
                  {request.deviceOwner
                    ? `Asking as ${request.requester.login}`
                    : request.requester.login}
                </small>
              )}
              <small style={{ color: 'var(--text-secondary, #999)' }}>
                {requestExpiryLabel(request.expiresAt, now)}
              </small>
              {request.status === 'pending' &&
                request.deviceOwner === 'ask' &&
                !answerElsewhere(request) &&
                request.source === 'tailnet' &&
                request.requester &&
                !request.accountCandidate && (
                  <fieldset
                    style={{
                      display: 'grid',
                      minInlineSize: 0,
                      overflowWrap: 'anywhere',
                      gap: 'var(--k-space-2, 8px)',
                      border: '1px solid var(--border-primary, #333)',
                      borderRadius: 8,
                      padding: 'var(--k-space-3, 12px)',
                    }}
                  >
                    <legend>Whose device is this?</legend>
                    <small>
                      Your answer applies to everything under this sign-in.
                    </small>
                    {ownerUnanswered(request) && (
                      <small>Choose whose device this is first.</small>
                    )}
                    <label className="requested-access__option choice-tile">
                      <input
                        type="radio"
                        name={`device-owner-${request.requestId}`}
                        checked={ownDeviceRequests.has(request.requestId)}
                        disabled={requestActionIds.has(request.requestId)}
                        onChange={() =>
                          answerWhoseDevice(request.requestId, 'mine')
                        }
                      />
                      <span>This is my device</span>
                    </label>
                    <label className="requested-access__option choice-tile">
                      <input
                        type="radio"
                        name={`device-owner-${request.requestId}`}
                        checked={personBindingRequests.has(request.requestId)}
                        disabled={requestActionIds.has(request.requestId)}
                        onChange={() =>
                          answerWhoseDevice(request.requestId, 'theirs')
                        }
                      />
                      <span>
                        Somebody else’s device
                        <small
                          style={{
                            display: 'block',
                            color: 'var(--text-secondary, #999)',
                          }}
                        >
                          They use Station as themselves, in the Projects
                          they’re added to.
                        </small>
                      </span>
                    </label>
                    {ownDeviceRequests.has(request.requestId) &&
                      !request.ownerHostLogin && (
                        <small>
                          {confirmDeviceLogin(request.requester.login)}
                        </small>
                      )}
                    {personBindingRequests.has(request.requestId) &&
                      request.ownerHostLogin && (
                        <small>
                          {ownLoginWarning(request.requester.login)}
                        </small>
                      )}
                  </fieldset>
                )}
              {request.status === 'pending' &&
                request.deviceOwner === 'person' &&
                request.requester && (
                  <small style={{ color: 'var(--text-secondary, #999)' }}>
                    This device will belong to {request.requester.login}.
                  </small>
                )}
              {request.status === 'pending' &&
                request.deviceOwner === 'operator' &&
                !request.requester &&
                !request.accountCandidate && (
                  <small>{pairingApprovalCopy.operatorDevice}</small>
                )}
              {request.status === 'pending' && answerElsewhere(request) && (
                <small style={{ color: 'var(--text-secondary, #999)' }}>
                  {request.requester
                    ? pairingLoginCopy.answerElsewhere
                    : 'Only this Station’s operator can approve this device.'}
                </small>
              )}
              {request.status === 'pending' &&
                request.deviceOwner === undefined &&
                !needsPasskeyPage(request) &&
                request.source === 'tailnet' &&
                request.requester &&
                !request.accountCandidate && (
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      minHeight: 44,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={personBindingRequests.has(request.requestId)}
                      disabled={requestActionIds.has(request.requestId)}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setPersonBindingSelection((current) => {
                          const next = new Set(
                            current.apiBase === apiBase ? current.requests : [],
                          );
                          if (checked) next.add(request.requestId);
                          else next.delete(request.requestId);
                          return { apiBase, requests: next };
                        });
                        if (checked)
                          setAccountBindingSelection((accounts) => {
                            const withoutRequest = new Set(
                              accounts.apiBase === apiBase
                                ? accounts.requests
                                : [],
                            );
                            withoutRequest.delete(request.requestId);
                            return { apiBase, requests: withoutRequest };
                          });
                        if (checked)
                          setPersonalApprovalSelection((personal) => {
                            const withoutRequest = new Set(
                              personal.apiBase === apiBase
                                ? personal.requests
                                : [],
                            );
                            withoutRequest.delete(request.requestId);
                            return { apiBase, requests: withoutRequest };
                          });
                      }}
                    />
                    Recognize this device as {request.requester.login} at this
                    Station (operator approval required)
                  </label>
                )}
              {request.status === 'pending' && request.accountCandidate && (
                <fieldset
                  style={{
                    display: 'grid',
                    gap: 8,
                    border: '1px solid var(--border-primary, #333)',
                    borderRadius: 8,
                    padding: 10,
                  }}
                >
                  <legend>Whose device is this?</legend>
                  {(request.requireAccountBinding ||
                    request.source !== 'tailnet') && (
                    <label className="requested-access__option choice-tile">
                      <input
                        type="radio"
                        name={`approval-mode-${request.requestId}`}
                        checked={accountBindingRequests.has(request.requestId)}
                        disabled={requestActionIds.has(request.requestId)}
                        onChange={(event) => {
                          const checked = event.currentTarget.checked;
                          setAccountBindingSelection((current) => {
                            const next = new Set(
                              current.apiBase === apiBase
                                ? current.requests
                                : [],
                            );
                            if (checked) next.add(request.requestId);
                            else next.delete(request.requestId);
                            return { apiBase, requests: next };
                          });
                          if (checked)
                            setPersonBindingSelection((people) => {
                              const withoutRequest = new Set(
                                people.apiBase === apiBase
                                  ? people.requests
                                  : [],
                              );
                              withoutRequest.delete(request.requestId);
                              return { apiBase, requests: withoutRequest };
                            });
                          if (checked)
                            setPersonalApprovalSelection((personal) => {
                              const withoutRequest = new Set(
                                personal.apiBase === apiBase
                                  ? personal.requests
                                  : [],
                              );
                              withoutRequest.delete(request.requestId);
                              return { apiBase, requests: withoutRequest };
                            });
                        }}
                      />
                      <span>
                        {request.accountCandidate.displayName}’s device
                        <small
                          style={{
                            display: 'block',
                            color: 'var(--text-secondary, #999)',
                          }}
                        >
                          They use Station as themselves, in the Projects
                          they’re added to. At first they can only read shared
                          work. Station may ask for your passkey.
                        </small>
                      </span>
                    </label>
                  )}
                  <details>
                    <summary className="pairing-disclosure">
                      Account details
                    </summary>
                    <div style={{ overflowWrap: 'anywhere' }}>
                      Account provider: {request.accountCandidate.issuer}
                      <br />
                      Account ID: {request.accountCandidate.subject}
                    </div>
                  </details>
                  {!request.requireAccountBinding &&
                    request.source === 'tailnet' &&
                    request.requester &&
                    request.numberEntry === 'passkey-page' && (
                      <small>{pairingLoginCopy.answerInApp}</small>
                    )}
                  {!request.requireAccountBinding &&
                    request.source === 'tailnet' &&
                    request.requester &&
                    !loginRecordedAsOwners(request.requester.login) &&
                    request.numberEntry !== 'passkey-page' && (
                      <label className="requested-access__option choice-tile">
                        <input
                          type="radio"
                          name={`approval-mode-${request.requestId}`}
                          checked={personBindingRequests.has(request.requestId)}
                          disabled={requestActionIds.has(request.requestId)}
                          onChange={() => {
                            setPersonBindingSelection((current) => ({
                              apiBase,
                              requests: new Set([
                                ...(current.apiBase === apiBase
                                  ? current.requests
                                  : []),
                                request.requestId,
                              ]),
                            }));
                            setAccountBindingSelection((current) => {
                              const next = new Set(
                                current.apiBase === apiBase
                                  ? current.requests
                                  : [],
                              );
                              next.delete(request.requestId);
                              return { apiBase, requests: next };
                            });
                            setPersonalApprovalSelection((current) => {
                              const next = new Set(
                                current.apiBase === apiBase
                                  ? current.requests
                                  : [],
                              );
                              next.delete(request.requestId);
                              return { apiBase, requests: next };
                            });
                          }}
                        />
                        <span>
                          {request.requester.login}’s device
                          <small
                            style={{
                              display: 'block',
                              color: 'var(--text-secondary, #999)',
                            }}
                          >
                            They use Station as themselves, in the Projects
                            they’re added to.
                          </small>
                        </span>
                      </label>
                    )}
                  {!request.requireAccountBinding && (
                    <label className="requested-access__option choice-tile">
                      <input
                        type="radio"
                        name={`approval-mode-${request.requestId}`}
                        checked={personalApprovalRequests.has(
                          request.requestId,
                        )}
                        disabled={requestActionIds.has(request.requestId)}
                        onChange={(event) => {
                          const checked = event.currentTarget.checked;
                          setPersonalApprovalSelection((current) => {
                            const next = new Set(
                              current.apiBase === apiBase
                                ? current.requests
                                : [],
                            );
                            if (checked) next.add(request.requestId);
                            else next.delete(request.requestId);
                            return { apiBase, requests: next };
                          });
                          if (checked) {
                            setAccountBindingSelection((accounts) => {
                              const next = new Set(
                                accounts.apiBase === apiBase
                                  ? accounts.requests
                                  : [],
                              );
                              next.delete(request.requestId);
                              return { apiBase, requests: next };
                            });
                            setPersonBindingSelection((people) => {
                              const next = new Set(
                                people.apiBase === apiBase
                                  ? people.requests
                                  : [],
                              );
                              next.delete(request.requestId);
                              return { apiBase, requests: next };
                            });
                          }
                        }}
                      />
                      <span>
                        This is my device
                        <small
                          style={{
                            display: 'block',
                            color: 'var(--text-secondary, #999)',
                          }}
                        >
                          Once {request.accountCandidate.displayName} signs out
                          there, it acts as you, the Station owner, with the
                          access you approve here. That can include running
                          commands on Station's computer.
                          {request.requester?.login &&
                            !loginRecordedAsOwners(request.requester.login) &&
                            ` Station may also ask you whose ${request.requester.login} is.`}
                        </small>
                      </span>
                    </label>
                  )}
                  {!request.requireAccountBinding &&
                    request.source === 'tailnet' && (
                      <small>
                        To use {request.accountCandidate.displayName}’s account
                        instead, ask them to open the invitation without
                        Tailscale.
                      </small>
                    )}
                </fieldset>
              )}
              {request.status === 'pending' ? (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                    gap: 8,
                  }}
                >
                  <button
                    type="button"
                    aria-label={
                      visibleRequests.length > 1 && !needsPasskeyPage(request)
                        ? `Approve ${request.deviceName}`
                        : undefined
                    }
                    style={{
                      ...primaryBtnStyle,
                      ...(ownerUnanswered(request) ||
                      (request.accountCandidate !== undefined &&
                        !accountBindingRequests.has(request.requestId) &&
                        !choseVerifiedLogin(request) &&
                        !personalApprovalRequests.has(request.requestId))
                        ? { opacity: 0.45, cursor: 'not-allowed' }
                        : {}),
                    }}
                    disabled={
                      requestActionIds.has(request.requestId) ||
                      // Asked only for elevated access: choose one first.
                      (request.kind !== 'delegation' &&
                        !accountBindingRequests.has(request.requestId) &&
                        awaitsAccessChoice(
                          request.scope,
                          keptScopeOf(request),
                        )) ||
                      answerElsewhere(request) ||
                      ownerUnanswered(request) ||
                      (request.accountCandidate !== undefined &&
                        !accountBindingRequests.has(request.requestId) &&
                        !choseVerifiedLogin(request) &&
                        !personalApprovalRequests.has(request.requestId))
                    }
                    onClick={() => void actOnRequest(request, 'approve')}
                  >
                    {needsPasskeyPage(request) ? 'Continue' : 'Approve'}
                  </button>
                  <button
                    type="button"
                    style={secondaryBtnStyle}
                    disabled={requestActionIds.has(request.requestId)}
                    onClick={() => void actOnRequest(request, 'deny')}
                  >
                    Deny
                  </button>
                </div>
              ) : (
                <>
                  <span role="status">
                    {request === phoneRequest
                      ? `Finish connecting on ${request.deviceName}`
                      : 'Approved — waiting for device'}
                  </span>
                  <button
                    type="button"
                    style={secondaryBtnStyle}
                    disabled={requestActionIds.has(request.requestId)}
                    onClick={() => void actOnRequest(request, 'deny')}
                  >
                    Cancel approval
                  </button>
                </>
              )}
              {operatorLink?.requestId === request.requestId && (
                <p role="status">
                  {operatorLink.review
                    ? 'Approval is pending passkey confirmation. '
                    : ''}
                  <a
                    href={operatorLink.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {operatorLink.review
                      ? 'Review and confirm with passkey'
                      : 'Sign in as operator'}
                  </a>
                  {operatorLink.review
                    ? ''
                    : ', then return and approve again.'}
                </p>
              )}
            </div>
          ))}
          {accountReview && (
            <p role="status">
              Waiting for passkey confirmation.{' '}
              <a href={accountReview.url} target="_blank" rel="noreferrer">
                Review access change
              </a>
            </p>
          )}
          {accountPasskeyRequired && (
            <p role="status">
              Approving an invited person’s browser needs an owner passkey.{' '}
              {accountSignInUrl && (
                <>
                  <a href={accountSignInUrl} target="_blank" rel="noreferrer">
                    Sign in as operator
                  </a>{' '}
                  or{' '}
                  <a
                    href={accountSignInUrl.replace(
                      '/operator/sign-in',
                      '/operator/passkeys/enroll',
                    )}
                    target="_blank"
                    rel="noreferrer"
                  >
                    enroll an owner passkey
                  </a>
                  , then approve again.{' '}
                </>
              )}
              {!accountSignInUrl && (
                <>
                  Set <code>STATION_TRUSTED_CONSENT_ORIGIN</code> to the HTTPS
                  DNS origin serving the consent listener on this Station’s
                  browser host, then restart. Or run{' '}
                  <code>
                    station environment access approve {accountPasskeyRequired}{' '}
                    --bind-account
                  </code>{' '}
                  on the Station host.{' '}
                </>
              )}
              <a
                href="https://github.com/kontourai/station/blob/main/docs/guides/operator-passkeys.md"
                target="_blank"
                rel="noreferrer"
              >
                Passkey setup
              </a>
            </p>
          )}
        </RequestList>
      )}
      {focusRequestId || phoneRequest || reviewEnded ? null : quickPair &&
        (offer || !showOtherOptions) ? (
        <div className="pairing-quick">
          {/* A choice only when there is one to make; a single route is
              shown as its address under the code instead. */}
          {routes !== null && routes.length > 1 && (
            <div className="pairing-quick__routes">
              <PairingRouteChooser
                routes={routes}
                selected={offer?.endpoint ?? (creating ? endpoint : undefined)}
                disabled={creating || reconnecting}
                onSelect={(route) => void selectRoute(route)}
              />
            </div>
          )}
          <div className="pairing-quick__code">
            {offer && offer.expiresAt > now ? (
              <>
                <QRDisplay
                  url={qrTarget === 'app' ? (pairingLink ?? payload) : payload}
                  size={208}
                />
                {routes?.length === 1 && routes[0]!.url === offer.endpoint && (
                  <div className="pairing-quick__address">
                    <code>{offer.endpoint}</code>
                    <span className="pairing-quick__hint">
                      {routes[0]!.hint}
                    </span>
                  </div>
                )}
                {qrTarget === 'app' ? (
                  <p
                    className="pairing-quick__hint"
                    data-testid="pairing-qr-opens"
                  >
                    Scan it with your phone’s Camera app. Opens{' '}
                    <strong>{phoneAppName}</strong>.{' '}
                    <button
                      type="button"
                      className="pairing-link-btn"
                      onClick={changePhoneApp}
                      aria-label="Change which app the QR code opens"
                    >
                      Change
                    </button>
                  </p>
                ) : (
                  <p className="pairing-quick__hint">
                    In Station on your phone, choose {PAIRING_LABELS.scanQrCode}
                    .
                  </p>
                )}
                <p className="pairing-quick__manual">
                  <span>Code</span>
                  <code>{offer.manualCode}</code>
                </p>
                <p className="pairing-quick__hint" aria-live="polite">
                  {requestExpiryLabel(offer.expiresAt, now)}
                </p>
                <div className="pairing-quick__actions">
                  {pairingLink && (
                    <CopyCommandButton
                      command={pairingLink}
                      label="Copy link"
                      fieldLabel="Pairing link to copy"
                    />
                  )}
                  <CopyCommandButton
                    command={offer.manualCode}
                    label="Copy code"
                    fieldLabel="Pairing code to copy"
                  />
                </div>
              </>
            ) : offer ? (
              <>
                <p role="status" className="pairing-quick__placeholder">
                  This code expired.
                </p>
                <button
                  type="button"
                  style={primaryBtnStyle}
                  disabled={creating || reconnecting}
                  onClick={() => {
                    const target = offer.endpoint;
                    setOffer(null);
                    void createOffer(target);
                  }}
                >
                  New code
                </button>
              </>
            ) : (
              <p role="status" className="pairing-quick__placeholder">
                {routes === null
                  ? 'Finding the addresses your phone can use…'
                  : creating
                    ? 'Creating a pairing code…'
                    : 'Choose how your phone reaches this Station.'}
              </p>
            )}
          </div>
          {offer ? (
            <details className="pairing-quick__more" ref={moreOptionsRef}>
              <summary>More options</summary>
              <div className="pairing-quick__more-body">
                <p className="pairing-quick__hint">
                  Access: {describeDeviceScope(offer.scope)}
                </p>
                <label className="pairing-quick__field">
                  Scan with
                  <select
                    aria-label="Pairing QR destination"
                    value={qrTarget}
                    onChange={(event) =>
                      setQrTarget(event.target.value as 'app' | 'scanner')
                    }
                    className="pairing-select"
                  >
                    <option value="app">Phone’s Camera app</option>
                    <option value="scanner">
                      Station app: {PAIRING_LABELS.scanQrCode}
                    </option>
                  </select>
                </label>
                <label className="pairing-quick__field">
                  Station app on your phone
                  <select
                    ref={channelSelectRef}
                    aria-label="Pairing client channel"
                    value={clientChannel}
                    onChange={(event) =>
                      setClientChannel(
                        event.target.value as Exclude<
                          PairingDeepLinkChannel,
                          'dev'
                        >,
                      )
                    }
                    className="pairing-select"
                  >
                    <option value="stable">Station</option>
                    <option value="nightly">Station Nightly</option>
                  </select>
                </label>
                {(downloads.ios || downloads.android) && (
                  <p className="pairing-quick__links">
                    {downloads.ios && (
                      <a
                        href={downloads.ios}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {clientChannel === 'stable'
                          ? 'Download on the App Store'
                          : 'Join the iPhone beta'}
                      </a>
                    )}
                    {downloads.android && (
                      <a
                        href={downloads.android}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {clientChannel === 'stable'
                          ? 'Get it on Google Play'
                          : 'Join the Android beta'}
                      </a>
                    )}
                  </p>
                )}
                <label className="pairing-quick__field">
                  Browser app address
                  <input
                    aria-label="Browser app address"
                    type="url"
                    value={browserUrl}
                    onChange={(event) => setBrowserUrl(event.target.value)}
                    style={inputStyle}
                  />
                </label>
                {offer.expiresAt > now && browserPairingLink && (
                  <CopyCommandButton
                    command={browserPairingLink}
                    label="Copy browser link"
                    fieldLabel="Browser pairing link to copy"
                  />
                )}
                {/* Whenever this Station is sharing, so it can always be
                    undone. */}
                {reachability?.canPublish &&
                  reachability.published.length > 0 && (
                    <div className="pairing-quick__actions">
                      <button
                        type="button"
                        className="pairing-link-btn"
                        disabled={publishing}
                        onClick={() =>
                          void unpublishTailnet(
                            reachability.published.includes(offer.endpoint)
                              ? offer.endpoint
                              : reachability.published[0]!,
                          )
                        }
                      >
                        Stop sharing on my tailnet
                      </button>
                    </div>
                  )}
                <div className="pairing-quick__actions">
                  <button
                    type="button"
                    className="pairing-link-btn"
                    onClick={() => {
                      const previous = offer;
                      setOffer(null);
                      setShowOtherOptions(true);
                      void authenticatedFetch(
                        `/api/pairing/offers/${encodeURIComponent(previous.offerId)}`,
                        { method: 'DELETE' },
                      ).catch(() => undefined);
                    }}
                  >
                    Change access or address
                  </button>
                </div>
              </div>
            </details>
          ) : (
            <button
              type="button"
              className="pairing-link-btn pairing-quick__other"
              onClick={() => setShowOtherOptions(true)}
            >
              Other options
            </button>
          )}
        </div>
      ) : !offer ? (
        noHttpsRoute &&
        reachability &&
        (reachability.code !== 'reachable' || stranded) ? (
          <>
            <StationReachabilityFix
              reachability={reachability}
              developerTools={developerTools}
              publishing={publishing}
              error={publishError}
              stranded={stranded}
              onPublish={() => void publishTailnet()}
              onRecheck={() => void reloadReachability()}
              onStopSharing={(origin) => void unpublishTailnet(origin)}
            />
            <details className="pairing-reachability__manual">
              <summary>Use another address</summary>
              <div className="pairing-reachability__manual-body">
                {manualPairingForm}
              </div>
            </details>
          </>
        ) : (
          <>
            {noHttpsRoute && (
              <p role="note" className="pairing-quick__notice">
                Pairing by code needs an HTTPS address your phone can reach,
                such as Tailscale HTTPS. On a local network, choose Nearby
                Stations on the phone, or enter this Station's address there and
                request access.
              </p>
            )}
            {manualPairingForm}
          </>
        )
      ) : (
        <div style={{ display: 'grid', justifyItems: 'center', gap: 10 }}>
          <p style={{ margin: 0, overflowWrap: 'anywhere' }}>
            Connect to Station at <strong>{offer.endpoint}</strong>
          </p>
          <label style={{ display: 'grid', gap: 6, width: '100%' }}>
            Scan with
            <select
              aria-label="Pairing QR destination"
              value={qrTarget}
              onChange={(event) =>
                setQrTarget(event.target.value as 'app' | 'scanner')
              }
              className="pairing-select"
            >
              <option value="app">Phone’s Camera app</option>
              <option value="scanner">
                Station app: {PAIRING_LABELS.scanQrCode}
              </option>
            </select>
          </label>
          <QRDisplay
            url={qrTarget === 'app' ? (pairingLink ?? payload) : payload}
            size={240}
            label={
              qrTarget === 'app'
                ? `Opens ${phoneAppName} on your phone`
                : `In Station, choose ${PAIRING_LABELS.scanQrCode}`
            }
          />
          <div>
            Manual code: <strong>{offer.manualCode}</strong>
          </div>
          <button
            type="button"
            style={secondaryBtnStyle}
            onClick={async () => {
              setError(null);
              try {
                const response = await authenticatedFetch(
                  `/api/pairing/offers/${encodeURIComponent(offer.offerId)}`,
                  { method: 'DELETE' },
                );
                if (!response.ok)
                  throw new Error('Invitation cancellation refused');
                setOffer(null);
              } catch {
                setError(
                  'Could not cancel this invitation. Check the connection and try again.',
                );
              }
            }}
          >
            Cancel invitation
          </button>
          <small style={{ color: 'var(--text-secondary, #999)' }}>
            Access: {describeDeviceScope(offer.scope)}
          </small>
          <small>
            Expires {new Date(offer.expiresAt).toLocaleTimeString()}
          </small>
          <label style={{ display: 'grid', gap: 6, width: '100%' }}>
            Station app on your phone
            <select
              aria-label="Pairing client channel"
              value={clientChannel}
              onChange={(event) =>
                setClientChannel(
                  event.target.value as Exclude<PairingDeepLinkChannel, 'dev'>,
                )
              }
              className="pairing-select"
            >
              <option value="stable">Station</option>
              <option value="nightly">Station Nightly</option>
            </select>
          </label>
          <section
            aria-label="Get Station on your phone"
            style={{ display: 'grid', gap: 8 }}
          >
            {downloads.ios && (
              <a href={downloads.ios} target="_blank" rel="noopener noreferrer">
                {clientChannel === 'stable'
                  ? 'Download on the App Store'
                  : 'Join the iPhone beta'}
              </a>
            )}
            {downloads.android && (
              <a
                href={downloads.android}
                target="_blank"
                rel="noopener noreferrer"
              >
                {clientChannel === 'stable'
                  ? 'Get it on Google Play'
                  : 'Join the Android beta'}
              </a>
            )}
            {!downloads.ios && !downloads.android && (
              <small>
                Public mobile downloads for this channel are not available yet.
                You can pair an app you already have installed.
              </small>
            )}
          </section>
          <button
            type="button"
            onClick={() =>
              void navigator.clipboard?.writeText(pairingLink ?? '')
            }
            style={secondaryBtnStyle}
          >
            Copy pairing link
          </button>
          <label style={{ display: 'grid', gap: 6, width: '100%' }}>
            Browser app address
            <input
              aria-label="Browser app address"
              type="url"
              value={browserUrl}
              onChange={(event) => setBrowserUrl(event.target.value)}
              style={inputStyle}
            />
          </label>
          <small>
            Use an address the other device can open in its browser.
          </small>
          <button
            type="button"
            disabled={!browserPairingLink}
            onClick={() =>
              void navigator.clipboard?.writeText(browserPairingLink ?? '')
            }
            style={secondaryBtnStyle}
          >
            Copy browser link
          </button>
          <small style={{ color: 'var(--text-secondary, #999)' }}>
            Install {phoneAppName} on your phone before scanning with its Camera
            app. Already in Station? Choose “Station app:{' '}
            {PAIRING_LABELS.scanQrCode}” above, then {PAIRING_LABELS.scanQrCode}{' '}
            on your phone. Without a camera, choose{' '}
            {PAIRING_LABELS.enterPairingCode} and type the code and the Station
            address.
          </small>
        </div>
      )}

      {!focusRequestId && devices.length > 0 && (
        <section aria-label="Devices with access">
          <PairedDeviceList
            devices={devices}
            now={now}
            onRevoke={(device) => void revokeDevice(device)}
            onRemoveRevoked={(device, wasMine) =>
              void removeRevokedDevice(device, wasMine)
            }
            onChangeScope={(device, scope, expectedScope) =>
              void changeDeviceScope(device, scope, expectedScope)
            }
            busyIds={deviceActionIds}
          />
        </section>
      )}
      {revocation && (
        <FullAccessRevocationNotice
          outcome={revocation}
          onDismiss={() => setRevocation(null)}
          onStopSession={stopSession}
        />
      )}
      {operatorHandoff && (
        <section
          aria-label="Create an invitation on your computer"
          style={{ display: 'grid', gap: 8 }}
        >
          <p>
            Open Station on your computer and choose{' '}
            <strong>Connect a device</strong>.
          </p>
          <details>
            <summary>Running Station from a terminal?</summary>
            <p>For a Nightly installation:</p>
            <code>station-nightly environment offer</code>
            <CopyCommandButton command="station-nightly environment offer" />
            <p>
              Source checkout: <code>./station environment offer</code>.
            </p>
            <small>Use the same Station home and instance.</small>
          </details>
        </section>
      )}
      {typeof error === 'string' && error && (
        <div className="pairing-error" role="alert">
          <p>{error}</p>
          {operatorLink && !operatorLink.requestId && (
            <p>
              <a
                href={operatorLink.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {operatorLink.review
                  ? 'Review and confirm with passkey'
                  : 'Sign in as operator'}
              </a>
              {operatorLink.review
                ? ''
                : operatorLink.poll
                  ? ', then return and check the connection again.'
                  : ', then return and approve again.'}
            </p>
          )}
          {authBlocked && onReconnect && (
            <button
              type="button"
              onClick={() => void reconnect()}
              disabled={reconnecting}
              style={primaryBtnStyle}
            >
              {reconnecting ? 'Reconnecting…' : 'Reconnect this Station'}
            </button>
          )}
          {authBlocked && !onReconnect && (
            <button
              type="button"
              style={secondaryBtnStyle}
              onClick={() => {
                pausedApiBase.current = null;
                void refresh();
              }}
            >
              Check connection again
            </button>
          )}
        </div>
      )}
      {!focusRequestId && !phoneRequest && !reviewEnded && (
        <small style={{ color: 'var(--text-secondary, #999)' }}>
          {offer
            ? 'To approve, type the six digits shown on the requesting device.'
            : 'New devices appear in Devices with access once approved.'}
        </small>
      )}
      <button
        type="button"
        onClick={async () => {
          if (offer) {
            await authenticatedFetch(`/api/pairing/offers/${offer.offerId}`, {
              method: 'DELETE',
            });
          }
          onCancel();
        }}
        style={secondaryBtnStyle}
      >
        Done
      </button>
    </div>
  );
}
