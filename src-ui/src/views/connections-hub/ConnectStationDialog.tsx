import {
  ConnectionManagerDiscoverPanel,
  completeVerifiedPairing,
  decodeDevicePairingPayload,
  hasCameraApi,
  JoinDevicePairingPanel,
  MatchNumber,
  MatchNumberApprovalLocations,
  normalizeHostInput,
  type PendingPairingExchange,
  QRScanner,
  readPairingCode,
  savePendingExchange,
  useConnectionCandidates,
  useConnections,
  usePendingPairingApproval,
} from '@kontourai/station-connect';
import { PUBLIC_STATION_HANDSHAKE_PATH } from '@kontourai/station-contracts';
import type { PeerEnrollment } from '@kontourai/station-contracts/environment-security';
import {
  pairingApprovalCopy,
  pairingStateCopy,
} from '@kontourai/station-contracts/pairing-copy';
import {
  useCancelPeerEnrollmentMutation,
  useCompletePeerEnrollmentMutation,
  usePeerEnrollmentQuery,
  useStartPeerEnrollmentMutation,
} from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { type Query, useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { useTaskConnectionAccess } from '../../hooks/useTaskConnectionAccess';
import { checkHostCompatibility } from '../../lib/compatibilityLoader';
import type { OpenConnectionsModalDetail } from '../../lib/connectionModalEvents';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { formatDateTime } from '../../utils/relativeTime';
import { StationUiError } from '../../utils/StationUiError';
import { describeStationFailure } from '../../utils/stationFailure';
import './ConnectStationDialog.css';

interface Destination {
  apiBase: string;
  environmentId: string;
  label: string;
}

const peerOutcome = {
  connected: 'Peer access approved.',
  cancelled: 'Task connection request cancelled.',
  denied: 'The receiving Station declined this request.',
  expired: 'This request expired. Ask again for a new number.',
  unavailable: 'The receiving Station no longer has this request.',
  'identity-changed':
    'A different Station answered. Check the address with its owner.',
  failed: 'Couldn’t connect for tasks.',
  'outcome-unknown':
    'Check the receiving Station for an existing grant before trying again.',
  'persistence-failed':
    'Access approved. The sending Station still needs to save it.',
} as const;

interface IdentifyStationInput {
  address: string;
  payload?: string;
  manualCode?: string;
}

export interface ConnectStationDialogProps {
  isOpen: boolean;
  intent: OpenConnectionsModalDetail;
  onClose: () => void;
  onReopen: () => void;
  onApprovalPending: (pending: PendingPairingExchange) => void;
}

/** A Station address is a URL: URL keyboard, no autocapitalize or autocorrect. */
// `inputMode`, not `type="url"`: a bare host such as `station.local` is a
// valid entry that URL constraint validation would refuse.
const STATION_ADDRESS_INPUT_PROPS = {
  inputMode: 'url',
  autoCapitalize: 'none',
  autoCorrect: 'off',
  autoComplete: 'url',
  spellCheck: false,
} as const;

export function ConnectStationDialog({
  isOpen,
  intent,
  onClose,
  onReopen,
  onApprovalPending,
}: ConnectStationDialogProps) {
  const connections = useConnections();
  const profile = usePlatformProfile();
  const currentScope = useHostRequestAuthorityScope();
  // Setup belongs to the Station that opened it, including late status reads.
  const scope = useRef(currentScope).current;
  // The name the Station reports for itself, as the Station page that hands
  // over calls it; the saved label ("Default" for the seeded entry) is only
  // what it reads until the Station has answered.
  const reportedName = useActiveStationName();
  const controller = useRef({
    apiBase: connections.apiBase,
    id: connections.activeConnection?.id,
    environmentId: connections.activeConnection?.environmentId,
    // Without a controlling Station there is no name to show; never render a
    // placeholder as if it were one.
    name: scope
      ? reportedName ||
        connections.activeConnection?.name ||
        connections.apiBase
      : undefined,
  }).current;
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [method, setMethod] = useState<'address' | 'code' | 'scan' | 'nearby'>(
    'address',
  );
  // Ask checked providers (desktop Nearby admission) each time the dialog
  // opens and whenever the selected Station changes; closed asks nothing.
  const discovery = useConnectionCandidates({
    availabilityKey: isOpen ? (connections.activeConnection?.id ?? '') : null,
  });
  const identificationInFlight = useRef(false);
  const {
    refresh: refreshCandidates,
    cancel: cancelCandidates,
    clear: clearCandidates,
  } = discovery;
  const nearbyOffered = discovery.providerCount > 0;
  // Reopening or another selected Station withdraws Nearby until it is
  // admitted again: leave the method and drop the earlier Station's results.
  useEffect(() => {
    if (nearbyOffered) return;
    clearCandidates();
    setMethod((current) => (current === 'nearby' ? 'address' : current));
  }, [nearbyOffered, clearCandidates]);
  // Offer scanning only where this browser can have a camera; a capture that
  // finds none also withdraws it.
  const [cameraUnavailable, setCameraUnavailable] = useState(
    () => !hasCameraApi(),
  );
  // Set when a scan found no camera and the dialog fell back to typing: the
  // code field takes focus and a polite status says why.
  const [fellBackToTyping, setFellBackToTyping] = useState(false);
  const pairingCodeRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (method === 'code' && fellBackToTyping) pairingCodeRef.current?.focus();
  }, [method, fellBackToTyping]);
  const [destination, setDestination] = useState<Destination | null>(null);
  useEffect(() => {
    if (!isOpen || method !== 'nearby' || destination || !nearbyOffered) return;
    refreshCandidates();
    return cancelCandidates;
  }, [
    isOpen,
    method,
    destination,
    nearbyOffered,
    refreshCandidates,
    cancelCandidates,
  ]);
  const [pairingPayload, setPairingPayload] = useState<string>();
  const [peerInvitation, setPeerInvitation] = useState(false);
  const [manualPairingCode, setManualPairingCode] = useState<string>();
  const [deviceSelected, setDeviceSelected] = useState(!intent.peerOnly);
  const [peerSelected, setPeerSelected] = useState(Boolean(intent.peerOnly));
  const [peerName, setPeerName] = useState('');
  const [deviceStarted, setDeviceStarted] = useState(false);
  const [deviceSaved, setDeviceSaved] = useState(false);
  const [devicePending, setDevicePending] = useState(false);
  const [reservation, setReservation] = useState<string>();
  const [enrollment, setEnrollment] = useState<PeerEnrollment>();
  const [error, setError] = useState<string>();
  const stale = Boolean(
    scope &&
      (scope.isCurrent() === false ||
        connections.apiBase !== controller.apiBase),
  );
  const isCurrentStation = (target: Destination) =>
    Boolean(
      controller.id &&
        (controller.environmentId === target.environmentId ||
          new URL(controller.apiBase).origin === target.apiBase),
    );
  const selectedControllerTarget = Boolean(
    destination && isCurrentStation(destination),
  );
  const access = useTaskConnectionAccess(scope, isOpen && !stale);
  const peerAvailable =
    access.isSuccess && access.data && !stale && !selectedControllerTarget;

  const reservationKey = (target: Destination) =>
    `station-peer-enrollment:${controller.apiBase}:${scope?.authorityKey ?? 'unscoped'}:${target.apiBase}:${target.environmentId}`;

  const identify = useMutation({
    mutationFn: async (input: IdentifyStationInput) => {
      const url = new URL(normalizeHostInput(input.address));
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (url.pathname !== '/' && url.pathname !== '')
      ) {
        throw new StationUiError(
          'Enter the Station address without a path, password, query, or fragment.',
        );
      }
      const apiBase = url.origin;
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 10_000);
      try {
        const compatibility = await checkHostCompatibility(
          apiBase,
          controller.signal,
        );
        if (compatibility.blocking) {
          throw new StationUiError(
            !profile.isTauri &&
              apiBase !== window.location.origin &&
              compatibility.verdict === 'unknown'
              ? 'This browser could not verify the Station. Check its address, connection and browser HTTPS settings.'
              : compatibility.reason,
          );
        }
        const transport = profile.isTauri
          ? (await import('../../platform/native/publicHandshakeTransport'))
              .nativePublicHandshakeTransport
          : fetch;
        const response = await transport(
          `${apiBase}${PUBLIC_STATION_HANDSHAKE_PATH}`,
          { signal: controller.signal, credentials: 'omit', redirect: 'error' },
        );
        if (!response.ok)
          throw new StationUiError(
            'The Station could not be identified. Check its address and retry.',
          );
        const reader = response.body?.getReader();
        if (!reader)
          throw new StationUiError(
            'The Station returned no identity response.',
          );
        let text = '';
        let bytes = 0;
        const decoder = new TextDecoder();
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > 32 * 1024) {
            await reader.cancel();
            throw new StationUiError(
              'The Station returned an oversized identity response.',
            );
          }
          text += decoder.decode(chunk.value, { stream: true });
        }
        text += decoder.decode();
        const handshake: unknown = JSON.parse(text);
        if (
          !handshake ||
          typeof handshake !== 'object' ||
          !('environmentId' in handshake) ||
          typeof handshake.environmentId !== 'string' ||
          !handshake.environmentId
        ) {
          throw new StationUiError(
            'This address did not return a Station identity.',
          );
        }
        const offer = input.payload
          ? decodeDevicePairingPayload(input.payload)
          : null;
        if (
          input.payload &&
          (!offer || offer.environmentId !== handshake.environmentId)
        )
          throw new StationUiError(
            'The pairing code and this Station report different identities. Request a fresh code.',
          );
        return {
          apiBase,
          environmentId: handshake.environmentId,
          label: apiBase,
        };
      } finally {
        window.clearTimeout(timeout);
      }
    },
    onSuccess: (result, input) => {
      if (
        scope &&
        (scope.isCurrent() === false ||
          connections.apiBase !== controller.apiBase)
      )
        return;
      // The name typed on the Station page labels the Station here and is saved with it.
      const handedName =
        intent.address !== undefined && input.address === intent.address
          ? intent.name?.trim()
          : undefined;
      setDestination(handedName ? { ...result, label: handedName } : result);
      setPeerName(handedName ?? '');
      setError(undefined);
      if (isCurrentStation(result)) {
        setDeviceSelected(false);
        setPeerSelected(false);
        setPeerInvitation(false);
        return;
      }
      setDeviceSelected(!intent.peerOnly);
      setPeerSelected(Boolean(intent.peerOnly));
      const invitation = input.payload
        ? decodeDevicePairingPayload(input.payload)
        : null;
      setManualPairingCode(input.manualCode);
      setPeerInvitation(invitation?.kind === 'delegation');
      setPairingPayload(
        invitation?.kind === 'delegation' ? undefined : input.payload,
      );
      if (invitation?.kind === 'delegation') {
        setDeviceSelected(false);
        setPeerSelected(true);
      }
      // The choices as they were ticked where the address was typed. The
      // gates above (a current Station, an invitation's own kind) still win.
      if (intent.address !== undefined && input.address === intent.address) {
        if (intent.deviceSelected !== undefined)
          setDeviceSelected(intent.deviceSelected);
        if (intent.peerSelected !== undefined)
          setPeerSelected(intent.peerSelected);
      }
      try {
        const saved = sessionStorage.getItem(reservationKey(result));
        if (saved) {
          const parsed: unknown = JSON.parse(saved);
          if (
            parsed &&
            typeof parsed === 'object' &&
            'apiBase' in parsed &&
            parsed.apiBase === result.apiBase &&
            'id' in parsed &&
            typeof parsed.id === 'string'
          ) {
            // A retry must send the original intent even after closing setup.
            // Earlier versions always sent the address when no name was given.
            setPeerName(
              'label' in parsed && typeof parsed.label === 'string'
                ? parsed.label
                : handedName || result.apiBase,
            );
            setReservation(parsed.id);
            setPeerSelected(true);
          } else {
            setError(
              'The saved request reference is invalid. Review existing peer access before starting another request.',
            );
          }
        }
      } catch {
        setError(
          'The saved request reference could not be read. Review existing peer access before starting another request.',
        );
      }
    },
  });
  // Handed an address (the Station page's form), the dialog identifies it at
  // once and opens at its consent step, instead of asking for it again.
  const handedAddress = useRef(false);
  const identifyStation = (input: IdentifyStationInput) => {
    if (identificationInFlight.current) return;
    identificationInFlight.current = true;
    identify.mutate(input, {
      onSettled: () => {
        identificationInFlight.current = false;
      },
    });
  };
  const start = useStartPeerEnrollmentMutation(controller.apiBase, scope);
  const peerStatus = usePeerEnrollmentQuery(
    controller.apiBase,
    reservation,
    scope,
    {
      enabled: Boolean(reservation) && peerAvailable && !start.isPending,
      refetchInterval: (query: Query<PeerEnrollment>) => {
        const status = query.state.data?.status ?? enrollment?.status;
        return status === 'pending' || !status ? 3_000 : false;
      },
    },
  );
  const observed =
    stale || peerStatus.isError ? undefined : (peerStatus.data ?? enrollment);
  const complete = useCompletePeerEnrollmentMutation(controller.apiBase, scope);
  const cancel = useCancelPeerEnrollmentMutation(controller.apiBase, scope);
  const acceptEnrollment = (result: PeerEnrollment) => {
    setEnrollment(result);
    start.reset();
    complete.reset();
    cancel.reset();
  };
  const requestPeer = (id = reservation ?? randomCorrelationId()) => {
    if (!destination || !peerAvailable) {
      setError(
        'Station access changed. Reopen setup from the original Station.',
      );
      return;
    }
    const label = peerName.trim();
    try {
      sessionStorage.setItem(
        reservationKey(destination),
        JSON.stringify({ id, apiBase: destination.apiBase, label }),
      );
    } catch {
      setError(
        'The request reference could not be saved on this device. Nothing was submitted. Restore browser storage before requesting access.',
      );
      return;
    }
    if (id !== reservation) setEnrollment(undefined);
    setReservation(id);
    start.mutate(
      {
        id,
        apiBase: destination.apiBase,
        environmentId: destination.environmentId,
        ...(label ? { label } : {}),
      },
      { onSuccess: acceptEnrollment },
    );
  };
  const cancelPeer = () => {
    if (!reservation || !peerAvailable) return;
    cancel.mutate(reservation, {
      onSuccess: (result) => {
        acceptEnrollment(result);
        if (destination) {
          try {
            sessionStorage.removeItem(reservationKey(destination));
          } catch {
            setError(
              'The cancelled request reference could not be removed. Its cancellation is retained on the sending Station.',
            );
          }
        }
      },
    });
  };

  useEffect(() => {
    const handed = intent.address?.trim();
    if (!isOpen || !handed || handedAddress.current) return;
    handedAddress.current = true;
    setAddress(handed);
    identifyStation({ address: intent.address as string });
  });

  const canContinue =
    !identify.isPending &&
    !stale &&
    Boolean(method === 'code' ? code.trim() : address.trim());
  // Device access is the only choice without a controlling Station (no peer
  // option to weigh), so the destination goes straight to its one request
  // instead of asking for the same confirmation twice.
  const deviceOnly =
    !scope && !peerInvitation && !selectedControllerTarget && deviceSelected;
  const deviceRequestOpen =
    deviceStarted || (deviceOnly && !devicePending && !reservation);
  const deviceSavedCopy = scope
    ? 'Device access saved. Switch to it from Stations.'
    : 'Device access saved. This Station is available in Stations.';
  // A scan or a typed/pasted value: the raw payload, the host's app link or
  // its browser link, or a short code for the address above.
  const acceptCode = (value: string) => {
    const reading = readPairingCode(value);
    const offer =
      reading.status === 'ok'
        ? decodeDevicePairingPayload(reading.payload)
        : null;
    if (reading.status === 'ok' && offer) {
      identifyStation({ address: offer.endpoint, payload: reading.payload });
      return;
    }
    if (reading.status === 'unusable') {
      setError(reading.message);
      return;
    }
    if (address.trim() && /^[A-Za-z0-9]{6,16}$/.test(value)) {
      identifyStation({ address, manualCode: value.toUpperCase() });
    } else
      setError(
        'Enter an unexpired invitation, or the Station address and its short pairing code.',
      );
  };
  const close = () => onClose();
  const status = observed?.status;
  const peerNumber =
    status === 'pending' && observed && observed.expiresAt > Date.now()
      ? observed.matchNumber
      : undefined;
  const peerWaitingCopy = pairingStateCopy(
    'waiting-for-approval',
    destination?.label,
    { matchNumber: peerNumber },
  );
  const peerMismatch =
    status === 'mismatch'
      ? pairingStateCopy('mismatch-access-request', destination?.label)
      : undefined;
  const peerMessage = !status
    ? 'Request outcome unknown. Check it before starting a new one.'
    : status === 'pending'
      ? `Waiting for ${destination?.label} to approve.`
      : status === 'mismatch'
        ? peerMismatch?.title
        : peerOutcome[status];
  const canChooseAgain =
    status === 'cancelled' ||
    status === 'failed' ||
    status === 'denied' ||
    status === 'unavailable' ||
    status === 'identity-changed' ||
    status === 'expired';
  const peerNeedsRetry = !observed;
  const outcomeUnknown = status === 'outcome-unknown';
  const peerBusy = start.isPending || complete.isPending || cancel.isPending;
  const peerAuthorityRefused = [
    start.error,
    complete.error,
    cancel.error,
    peerStatus.error,
  ].some(
    (failure) =>
      failure instanceof StationHttpError &&
      (failure.status === 401 || failure.status === 403),
  );
  const failure =
    error ||
    (identify.error
      ? describeStationFailure(identify.error).body
      : undefined) ||
    (!peerAuthorityRefused &&
      ([start.error, complete.error, cancel.error].some(Boolean)
        ? describeStationFailure(start.error ?? complete.error ?? cancel.error)
            .body
        : undefined));

  let failedBrowserOrigin: string | undefined;
  if (identify.isError && !profile.isTauri && identify.variables) {
    try {
      const target = new URL(normalizeHostInput(identify.variables.address));
      if (
        ['http:', 'https:'].includes(target.protocol) &&
        target.origin !== window.location.origin &&
        !target.username &&
        !target.password &&
        !target.search &&
        !target.hash &&
        target.pathname === '/'
      ) {
        failedBrowserOrigin = target.origin;
      }
    } catch {
      // Invalid addresses retain their input-validation message.
    }
  }

  if (!isOpen) {
    return reservation && status !== 'cancelled' ? (
      <aside className="connect-station-status" aria-live="polite">
        <span>
          {destination?.label}:{' '}
          {status === 'pending' ? (
            <>
              <span
                aria-hidden={
                  peerWaitingCopy.matchNumberDescription ? true : undefined
                }
              >
                {peerWaitingCopy.shortMessage ?? peerWaitingCopy.title}
              </span>
              {peerWaitingCopy.matchNumberDescription && (
                <span className="sr-only">
                  {peerWaitingCopy.title}.{' '}
                  {peerWaitingCopy.matchNumberDescription}
                </span>
              )}
            </>
          ) : (
            peerMessage
          )}
        </span>
        <Button onClick={onReopen}>Review Station connection</Button>
      </aside>
    ) : null;
  }

  return (
    <Dialog
      title="Connect a Station"
      closeLabel="Close Station setup"
      onClose={close}
      subtitle={
        intent.projectName
          ? `Keep ${intent.projectName} and its draft here while connecting another Station.`
          : 'Choose a destination, then approve each kind of access separately.'
      }
      footer={
        <Button onClick={close}>
          {intent.setupRequestId ? 'Return to task' : 'Done'}
        </Button>
      }
    >
      <div className="connect-station-setup">
        {controller.name ? (
          <p>
            Sending Station: <strong>{controller.name}</strong>
          </p>
        ) : null}
        {stale ? (
          <p role="alert">Station access changed. Reopen this setup.</p>
        ) : null}
        {!destination ? (
          <form
            noValidate
            className="connect-station-identify"
            onSubmit={(event) => {
              // Return in the address field submits, like Continue.
              event.preventDefault();
              if (method === 'scan' || method === 'nearby' || !canContinue)
                return;
              if (method === 'code') acceptCode(code.trim());
              else identifyStation({ address });
            }}
          >
            <fieldset
              className="connect-station-methods"
              aria-label="Identify a Station"
            >
              {discovery.providerCount > 0 && (
                <Button
                  onClick={() => setMethod('nearby')}
                  aria-pressed={method === 'nearby'}
                >
                  Nearby Stations
                </Button>
              )}
              <Button
                onClick={() => setMethod('address')}
                aria-pressed={method === 'address'}
              >
                Station address
              </Button>
              {!cameraUnavailable && (
                <Button
                  onClick={() => setMethod('scan')}
                  aria-pressed={method === 'scan'}
                >
                  Scan QR
                </Button>
              )}
              <Button
                onClick={() => setMethod('code')}
                aria-pressed={method === 'code'}
              >
                Pairing code
              </Button>
            </fieldset>
            {method === 'nearby' ? (
              <ConnectionManagerDiscoverPanel
                discovering={discovery.discovering}
                candidates={discovery.candidates}
                providers={discovery.providers}
                providerCount={discovery.providerCount}
                existingUrls={
                  new Set(
                    connections.connections.map((connection) => connection.url),
                  )
                }
                onRefresh={refreshCandidates}
                onSelect={(candidate) => {
                  cancelCandidates();
                  setAddress(candidate.url);
                  identifyStation({ address: candidate.url });
                }}
                onScanQr={
                  cameraUnavailable ? undefined : () => setMethod('scan')
                }
                onEnterPairingCode={() => setMethod('code')}
              />
            ) : method === 'scan' ? (
              <QRScanner
                onScan={acceptCode}
                onCancel={() => setMethod('address')}
                onManualEntry={() => setMethod('code')}
                onUnavailable={() => {
                  setCameraUnavailable(true);
                  setFellBackToTyping(true);
                  setMethod('code');
                }}
              />
            ) : method === 'code' ? (
              <>
                {fellBackToTyping ? (
                  <p role="status" aria-live="polite">
                    No camera here. Type the code instead.
                  </p>
                ) : null}
                <label className="editor-field">
                  Station address for a short code
                  <input
                    className="editor-input"
                    value={address}
                    onChange={(event) => setAddress(event.target.value)}
                    placeholder="https://station.example"
                    {...STATION_ADDRESS_INPUT_PROPS}
                  />
                </label>
                <label className="editor-field">
                  Pairing code
                  <textarea
                    ref={pairingCodeRef}
                    className="editor-input"
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                  />
                </label>
              </>
            ) : (
              <label className="editor-field">
                Station address
                <input
                  className="editor-input"
                  value={address}
                  onChange={(event) => setAddress(event.target.value)}
                  placeholder="https://station.example"
                  enterKeyHint="go"
                  onFocus={(event) => {
                    // Keep Continue reachable once the on-screen keyboard
                    // shrinks the visual viewport.
                    const field = event.currentTarget;
                    window.setTimeout(() => {
                      field.form
                        ?.querySelector('button[type="submit"]')
                        ?.scrollIntoView({ block: 'nearest' });
                    }, 300);
                  }}
                  {...STATION_ADDRESS_INPUT_PROPS}
                />
              </label>
            )}
            {method !== 'scan' && method !== 'nearby' ? (
              <Button type="submit" variant="primary" disabled={!canContinue}>
                {identify.isPending ? 'Checking Station…' : 'Continue'}
              </Button>
            ) : null}
          </form>
        ) : (
          <>
            <div className="connect-station-destination">
              <strong>{destination.label}</strong>
              {destination.label !== destination.apiBase ? (
                <span>{destination.apiBase}</span>
              ) : null}
              <code>{destination.environmentId}</code>
              {!selectedControllerTarget && (
                <span>Check this Station’s identity when you approve.</span>
              )}
            </div>
            {!reservation &&
            !deviceRequestOpen &&
            !devicePending &&
            !deviceSaved ? (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={deviceSelected}
                    disabled={peerInvitation || selectedControllerTarget}
                    onChange={(event) =>
                      setDeviceSelected(event.target.checked)
                    }
                  />{' '}
                  Use {destination.label} from this device
                </label>
                {controller.name ? (
                  <label>
                    <input
                      type="checkbox"
                      checked={peerSelected && peerAvailable}
                      disabled={!peerAvailable}
                      onChange={(event) =>
                        setPeerSelected(event.target.checked)
                      }
                    />{' '}
                    Let {controller.name} send work to {destination.label}
                  </label>
                ) : null}
                {scope &&
                  !stale &&
                  !selectedControllerTarget &&
                  !peerAvailable && (
                    <p role="status">
                      {access.isPending
                        ? 'Checking task access…'
                        : access.isError
                          ? 'Couldn’t check task access. Reopen setup to try again.'
                          : `An operator on ${controller.name} can connect this Station for tasks.`}
                    </p>
                  )}
                {selectedControllerTarget ? (
                  <p>
                    You’re already using this Station. Choose a different
                    Station to send work there, or use Reconnect in Stations to
                    update this device’s access.
                  </p>
                ) : null}
                {!scope ? (
                  <p>Sending work needs access to a controlling Station.</p>
                ) : null}
                {peerInvitation ? (
                  <p>
                    This code offers peer access. Device access needs its own
                    invitation.
                  </p>
                ) : null}
                {peerSelected && peerAvailable ? (
                  <>
                    <label className="editor-field">
                      Name in Fleet (optional)
                      <input
                        className="editor-input"
                        value={peerName}
                        maxLength={64}
                        placeholder="Office Mac"
                        onChange={(event) => setPeerName(event.target.value)}
                      />
                    </label>
                    {peerName.trim().length > 64 && (
                      <p role="alert">
                        Use 64 characters or fewer for the Fleet name.
                      </p>
                    )}
                    <p>
                      An operator on {controller.name} requests access. The
                      other Station approves it and chooses which Projects can
                      run.
                    </p>
                  </>
                ) : null}
                <Button
                  variant="primary"
                  disabled={
                    stale ||
                    Boolean(error) ||
                    (peerSelected &&
                      peerAvailable &&
                      peerName.trim().length > 64) ||
                    (!deviceSelected && !(peerSelected && peerAvailable))
                  }
                  onClick={() => {
                    if (peerSelected && peerAvailable) requestPeer();
                    if (deviceSelected && !selectedControllerTarget)
                      setDeviceStarted(true);
                  }}
                >
                  Request selected access
                </Button>
                <Button
                  onClick={() => {
                    setDestination(null);
                    identify.reset();
                  }}
                >
                  Choose another Station
                </Button>
              </>
            ) : null}
            {peerSelected && reservation ? (
              <section
                aria-label="Peer access"
                className="connect-station-peer"
              >
                <h3>
                  {controller.name} → {destination.label}
                </h3>
                {peerMismatch && !peerAuthorityRefused ? (
                  <div role="alert">
                    <strong>{peerMismatch.title}</strong>
                    <p>{peerMismatch.message}</p>
                  </div>
                ) : (
                  <p role="status">
                    {peerAuthorityRefused
                      ? `Peer setup needs operator access on ${controller.name}.`
                      : peerMessage}
                  </p>
                )}
                {peerNumber && (
                  <>
                    <MatchNumber
                      value={peerNumber}
                      note={pairingApprovalCopy.numberNote}
                    />
                    <MatchNumberApprovalLocations
                      stationName={destination.label}
                    />
                  </>
                )}
                {observed?.error && !peerMismatch ? (
                  <p role="alert">{observed.error}</p>
                ) : null}
                {peerStatus.error && !peerAuthorityRefused ? (
                  <p role="alert">
                    Couldn't read the request status. Peer setup needs a trusted
                    operator session on {controller.name}.
                  </p>
                ) : null}
                {observed?.status === 'pending' && !peerAuthorityRefused ? (
                  <p>Approval expires: {formatDateTime(observed.expiresAt)}</p>
                ) : null}
                {peerNeedsRetry && !peerAuthorityRefused ? (
                  <p>
                    The sending Station hasn’t confirmed this request. Retry
                    uses the same request. Check the destination before starting
                    another one.
                  </p>
                ) : null}
                {peerAuthorityRefused ? (
                  <p>
                    Open setup from an operator session, then retry this same
                    request.
                  </p>
                ) : null}
                {peerMismatch || status === 'expired' ? (
                  <Button
                    variant="primary"
                    className="connect-station-peer-retry"
                    disabled={
                      peerBusy || !peerAvailable || peerAuthorityRefused
                    }
                    onClick={() => requestPeer(randomCorrelationId())}
                  >
                    Ask again
                  </Button>
                ) : status !== 'connected' && !canChooseAgain ? (
                  <ActionRow
                    label="Peer request actions"
                    overflowLabel="More peer request actions"
                    primary={
                      outcomeUnknown ? undefined : peerNeedsRetry ? (
                        <Button
                          disabled={peerBusy || !peerAvailable}
                          onClick={() => requestPeer()}
                        >
                          Retry this same request
                        </Button>
                      ) : (
                        <Button
                          disabled={peerBusy || !peerAvailable}
                          onClick={() =>
                            complete.mutate(reservation, {
                              onSuccess: acceptEnrollment,
                            })
                          }
                        >
                          {status === 'persistence-failed'
                            ? 'Retry saving'
                            : 'Check approval'}
                        </Button>
                      )
                    }
                    secondary={
                      <Button
                        disabled={peerBusy || !peerAvailable}
                        onClick={cancelPeer}
                      >
                        Cancel peer request
                      </Button>
                    }
                  />
                ) : null}
              </section>
            ) : null}
            {peerSelected &&
            reservation &&
            !deviceStarted &&
            !devicePending &&
            !deviceSaved ? (
              <section aria-label="Connection setup recovery">
                <ActionRow
                  label="Connection setup actions"
                  overflowLabel="More connection setup actions"
                  primary={
                    !peerInvitation && !selectedControllerTarget ? (
                      <Button
                        disabled={stale}
                        onClick={() => setDeviceStarted(true)}
                      >
                        Request access for this device
                      </Button>
                    ) : undefined
                  }
                  secondary={
                    canChooseAgain ? (
                      <Button
                        disabled={stale || Boolean(error)}
                        onClick={() => {
                          try {
                            sessionStorage.removeItem(
                              reservationKey(destination),
                            );
                          } catch {
                            setError(
                              'Couldn’t clear this request. Check browser storage and reopen setup.',
                            );
                            return;
                          }
                          setReservation(undefined);
                          setEnrollment(undefined);
                          setDestination(null);
                          setPeerInvitation(false);
                          setPairingPayload(undefined);
                          setManualPairingCode(undefined);
                          identify.reset();
                        }}
                      >
                        Choose another Station
                      </Button>
                    ) : undefined
                  }
                />
              </section>
            ) : null}
            {deviceRequestOpen && !deviceSaved && !stale ? (
              <section
                aria-label="Device access"
                className="connect-station-device"
              >
                <h3>This device → {destination.label}</h3>
                <JoinDevicePairingPanel
                  ownAddressNotSavedHere
                  initialMode={
                    pairingPayload || manualPairingCode ? 'manual' : 'direct'
                  }
                  initialManualEndpoint={destination.apiBase}
                  initialManualCode={manualPairingCode}
                  initialPairingPayload={pairingPayload}
                  directEndpoint={destination.apiBase}
                  directLabel={destination.label}
                  originIsStation={!profile.isTauri}
                  hostAppName={
                    profile.isTauri ? profile.productName : undefined
                  }
                  onCancel={() => {
                    setDeviceStarted(false);
                    if (deviceOnly) {
                      setDestination(null);
                      identify.reset();
                    }
                  }}
                  onApprovalPending={(pending) => {
                    const existing = connections.connections.find(
                      (connection) => connection.url === destination.apiBase,
                    );
                    const target =
                      existing ??
                      connections.addConnection(
                        destination.label,
                        destination.apiBase,
                      );
                    const persisted = {
                      ...pending,
                      expectedEnvironmentId: destination.environmentId,
                      targetConnectionId: target.id,
                      targetConnectionLabel: destination.label,
                      activateConnection: false,
                      preserveSelectedStation: Boolean(controller.id),
                    };
                    savePendingExchange(persisted);
                    onApprovalPending(persisted);
                    setDeviceStarted(false);
                    setDevicePending(true);
                  }}
                  onPaired={async (result) => {
                    if (
                      scope &&
                      (scope.isCurrent() === false ||
                        connections.apiBase !== controller.apiBase)
                    )
                      throw new StationUiError(
                        'Station access changed. Nothing was saved.',
                      );
                    if (
                      result.environmentId !== destination.environmentId ||
                      new URL(result.endpoint).origin !== destination.apiBase
                    )
                      throw new StationUiError(
                        'Approved Station identity changed. Nothing was saved.',
                      );
                    const compatibility = await checkHostCompatibility(
                      destination.apiBase,
                    );
                    if (compatibility.blocking)
                      throw new StationUiError(compatibility.reason);
                    if (
                      scope &&
                      (scope.isCurrent() === false ||
                        connections.apiBase !== controller.apiBase)
                    )
                      throw new StationUiError(
                        'Station access changed. Nothing was saved.',
                      );
                    const existing = connections.connections.find(
                      (connection) => connection.url === destination.apiBase,
                    );
                    const target =
                      existing ??
                      connections.addConnection(
                        destination.label,
                        destination.apiBase,
                      );
                    const committedId = await completeVerifiedPairing(
                      connections,
                      {
                        connectionId: target.id,
                        name: target.name,
                        endpoint: destination.apiBase,
                        activate: false,
                        bindApprovedEndpoint: true,
                        preserveSelectedStation: Boolean(controller.id),
                      },
                      result,
                    );
                    connections.reconcileHandshake(committedId, {
                      environmentId: result.environmentId,
                      authentication: { scheme: 'bearer', protocolVersion: 1 },
                    });
                    if (
                      scope &&
                      (scope.isCurrent() === false ||
                        connections.apiBase !== controller.apiBase)
                    )
                      throw new StationUiError(
                        'Device access was saved, but Station access changed. Return to the original Station to review it.',
                      );
                    setDeviceSaved(true);
                  }}
                />
              </section>
            ) : null}
            {devicePending ? (
              <DeviceRequestStatus
                endpoint={destination.apiBase}
                label={destination.label}
                savedCopy={deviceSavedCopy}
              />
            ) : null}
            {deviceSaved ? <p role="status">{deviceSavedCopy}</p> : null}
          </>
        )}
        {failure ? <p role="alert">{failure}</p> : null}
        {failedBrowserOrigin ? (
          <section aria-label="Browser connection help">
            <p>
              Ask the destination operator to start it with{' '}
              <code>{`--allowed-origin=${window.location.origin}`}</code>, then
              retry. HTTPS pages can't reach HTTP Stations.
            </p>
            <p>
              Or use the native app, or{' '}
              <a
                href={failedBrowserOrigin}
                target="_blank"
                rel="noopener noreferrer"
              >
                open the destination Station directly
              </a>
              .
            </p>
            <p>Station didn’t send an access request.</p>
          </section>
        ) : null}
      </div>
    </Dialog>
  );
}

/**
 * What became of the Device request this dialog handed to the shell. Read
 * from the same pending-request fact the header and Stations use, plus the
 * saved connection the shell's completion writes, so this line cannot keep
 * saying "requested" after the Station approved it.
 */
function DeviceRequestStatus({
  endpoint,
  label,
  savedCopy,
}: {
  endpoint: string;
  label: string;
  savedCopy: string;
}) {
  const { connections } = useConnections();
  const approval = usePendingPairingApproval(endpoint);
  const saved = connections.some(
    (connection) =>
      connection.url === endpoint &&
      (connection.credentialState === 'saved' ||
        connection.credentialState === 'device-session'),
  );
  return (
    <p role="status">
      {saved
        ? savedCopy
        : approval
          ? pairingStateCopy(
              approval.requestKind === 'code'
                ? 'waiting-for-code-approval'
                : 'waiting-for-approval',
              label,
              { matchNumber: approval.matchNumber },
            ).message
          : `This request to ${label} has ended. Stations shows what happened.`}
    </p>
  );
}
