/**
 * GuidedConnect — the first-run welcome a device shows before it has a real
 * saved Station. It is a full-screen welcome (not an error), so it rides the
 * recorded FullScreen* exception to the state-primitives rule rather than the
 * Empty primitive: there is nothing missing to report, only a first connection
 * to make.
 *
 * One column, one card. The code from the computer is typed (or the square code
 * scanned) right here, inline, so there is no button between a person and the
 * field they came to fill. Asking for access, and a first look at a sample, are
 * quieter rows beneath it. After a code connects, the screen says whose Station
 * this is now and what the device may do there before it opens it.
 */

import {
  accessRequestNeedsOwnAddress,
  ConnectionManagerModal,
  JoinDevicePairingPanel,
  normalizeHostInput,
  type PairedDeviceSummary,
  type PairingResult,
  stationAddressForDisplay,
  usePairedDeviceCompletion,
} from '@kontourai/station-connect';
import { pairingDeepLinkScheme } from '@kontourai/station-connect/pairing-deep-link';
import { authenticatedFetch } from '@kontourai/station-sdk';
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePairingDeepLink } from '../hooks/usePairingDeepLink';
import { checkHostCompatibility } from '../lib/compatibilityLoader';
import { checkServerHealthDetailed } from '../lib/serverHealth';
import { hasLocalStationForProfile } from '../platform/client-origin-surface';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import { ConnectedToStation } from './ConnectedToStation';
import { ArrowRightGlyph, CopyGlyph, ExternalLinkGlyph } from './icons/Glyph';
import './GuidedConnect.css';
import { triggerHaptic } from '../platform/native/haptics';
import { reconnectLocalService } from '../platform/native/localServiceReconnect';

type GuidedConnectPanel = 'pair-device' | 'request-access';

const GET_STATION_URL = 'https://station.kontourai.io/#start';

interface GuidedConnectProps {
  /** Called when the person opens Station after a connection has committed a usable session. */
  onSessionEstablished?: () => void;
  /**
   * archive#2652 / archive#1772: open the unpaired sample workspace so a reviewer
   * can look around without a Station host. `tour: false` opens it without the
   * coachmark tour.
   */
  onExploreSample?: (options?: { tour: boolean }) => void;
  /**
   * Broker routes are hidden for v1, so this screen never opens one; the gate
   * still offers the callback, and it is accepted so it can be handed over.
   */
  onRelayOnboardingChange?: (open: boolean) => void;
  /**
   * Why this browser landed here (e.g. a used or replaced sign-in link).
   * Rendered inside the screen: it is a full-viewport layer, so anything the
   * gate renders beside it is covered (#2612).
   */
  notice?: string;
}

export function GuidedConnect({
  onSessionEstablished,
  onExploreSample,
  notice,
}: GuidedConnectProps) {
  const [openPanel, setOpenPanel] = useState<GuidedConnectPanel | null>(null);
  const [pairingPayload, setPairingPayload] = useState<string>();
  const [pairingError, setPairingError] = useState<string>();
  const [paired, setPaired] = useState<PairedDeviceSummary | null>(null);
  // What the code form knows that the rows beneath it depend on: the address
  // typed there, and this page's own address while the Station refuses it.
  const [typedAddress, setTypedAddress] = useState('');
  const [refusedAddress, setRefusedAddress] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );
  const openBrowserInvitation = useCallback((payload: string) => {
    setPairingPayload(payload);
    setPairingError(undefined);
    setOpenPanel('pair-device');
  }, []);
  usePairingDeepLink({
    enabled: false,
    onPairingPayload: openBrowserInvitation,
    onError: setPairingError,
  });
  const profile = usePlatformProfile();
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(
    window.location.hostname,
  );
  // A web page cannot reliably enumerate installed desktop apps. Open the
  // production app's own workspace without guessing a channel or local port.
  const browserHandoff = `${pairingDeepLinkScheme('stable')}://open-browser`;
  // On the computer that runs Station there is no other screen to scan with.
  const onStationComputer = isLocal && !profile.isTauri;

  // An access request goes to the page's own Station. When the address typed
  // above is another one, the row would ask the wrong Station: a browser page
  // cannot send it there, so the row points at that Station's own address.
  const typedOrigin = (() => {
    try {
      return typedAddress.trim()
        ? new URL(normalizeHostInput(typedAddress)).origin
        : null;
    } catch {
      return null;
    }
  })();
  const askElsewhere =
    typedOrigin !== null &&
    accessRequestNeedsOwnAddress(typedOrigin, profile.isTauri);
  const copyPageAddress = () => {
    if (!refusedAddress) return;
    void navigator.clipboard
      ?.writeText(refusedAddress)
      .then(() => {
        setCopied(true);
        if (copiedTimer.current) clearTimeout(copiedTimer.current);
        copiedTimer.current = setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => undefined);
  };
  const succeeded = useCallback((summary: PairedDeviceSummary) => {
    triggerHaptic('success');
    setPaired(summary);
  }, []);
  const passesCompatibility = useCallback(
    async (endpoint: string, credential?: string) => {
      try {
        const result = await checkHostCompatibility(
          endpoint,
          undefined,
          credential,
        );
        if (!result.blocking && result.verdict === 'compatible') return true;
        setPairingError(
          result.verdict === 'unknown'
            ? result.reason
            : 'This Station and this app can’t work together until one of them is updated.',
        );
      } catch {
        setPairingError(
          'Station compatibility could not be verified. Check that this device can reach the Station, then try again.',
        );
      }
      return false;
    },
    [],
  );
  const completePairing = usePairedDeviceCompletion({
    passesCompatibility,
    onPairingSucceeded: succeeded,
  });
  const handlePaired = useCallback(
    async (result: PairingResult) => {
      setPairingError(undefined);
      await completePairing(result);
    },
    [completePairing],
  );

  if (paired)
    return (
      <div className="guided-connect">
        <ConnectedToStation
          paired={paired}
          onOpen={() => onSessionEstablished?.()}
        />
      </div>
    );

  return (
    <div className="guided-connect">
      <div className="guided-connect__inner">
        <img src="/favicon.png" alt="" className="guided-connect__logo" />
        <h1 className="guided-connect__title">Connect to your Station</h1>
        <p className="guided-connect__description">
          Station runs on your computer. Connect this device to it to chat and
          follow your work from here.
        </p>
        {(notice || pairingError) && (
          <p role="alert" className="guided-connect__notice">
            {pairingError ?? notice}
          </p>
        )}
        <section
          className="guided-connect__card"
          aria-labelledby="guided-connect-code-title"
        >
          <h2
            id="guided-connect-code-title"
            className="guided-connect__heading"
          >
            Use the code from your computer
          </h2>
          <ol className="guided-connect__steps">
            <li>
              On the computer running Station, open the{' '}
              <strong>Station menu</strong> at the top right and choose{' '}
              <strong>Connect a device</strong>.
            </li>
            <li>
              Scan the square code with this device’s camera. It opens Station
              here, already connected.
            </li>
          </ol>
          <JoinDevicePairingPanel
            layout="card"
            initialMode="manual"
            hostAppName={profile.isTauri ? profile.productName : undefined}
            originIsStation={!profile.isTauri}
            onPaired={handlePaired}
            onCancel={() => undefined}
            onAddressChange={setTypedAddress}
            onAddressRefused={setRefusedAddress}
          />
        </section>
        <ul className="guided-connect__rows" aria-label="Other ways to start">
          {refusedAddress ? (
            <li>
              <button
                type="button"
                className="guided-connect__row"
                onClick={copyPageAddress}
              >
                <span>
                  <strong>Copy this address</strong>
                  <small>
                    {copied
                      ? 'Copied'
                      : 'To paste into the Station’s allowed addresses'}
                  </small>
                </span>
                <CopyGlyph className="guided-connect__row-mark" />
              </button>
              <span role="status" aria-live="polite" className="sr-only">
                {copied ? 'Address copied' : ''}
              </span>
            </li>
          ) : null}
          <li>
            {askElsewhere && typedOrigin ? (
              <a className="guided-connect__row" href={typedOrigin}>
                <span>
                  <strong>No code? Ask from the Station’s own address</strong>
                  <small>
                    The Station takes access requests only from its own address.
                    Open {stationAddressForDisplay(typedOrigin)} and ask there,
                    or use a code.
                  </small>
                </span>
                <ExternalLinkGlyph className="guided-connect__row-mark" />
              </a>
            ) : (
              <button
                type="button"
                className="guided-connect__row"
                onClick={() => setOpenPanel('request-access')}
              >
                <span>
                  <strong>No code? Ask for access</strong>
                  <small>Someone at the computer approves this device.</small>
                </span>
                <ArrowRightGlyph className="guided-connect__row-mark" />
              </button>
            )}
          </li>
          <li>
            <a
              className="guided-connect__row"
              href={GET_STATION_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>
                <strong>Don’t have Station yet?</strong>
                <small>Install it on the computer you code on.</small>
              </span>
              <ExternalLinkGlyph className="guided-connect__row-mark" />
            </a>
          </li>
        </ul>
        {onStationComputer && (
          <p className="guided-connect__footer">
            On the computer running Station?{' '}
            <a href={browserHandoff}>Open it in the Station app.</a>
          </p>
        )}
        {profile.isTauri && profile.isMobile && onExploreSample && (
          <p className="guided-connect__footer">
            You can also{' '}
            <button
              type="button"
              className="guided-connect__tour"
              onClick={() => onExploreSample({ tour: false })}
            >
              look around a sample
            </button>{' '}
            before connecting.
          </p>
        )}
      </div>
      <ConnectionManagerModal
        isOpen={openPanel !== null}
        onClose={() => setOpenPanel(null)}
        checkHealth={checkServerHealthDetailed}
        checkCompatibility={checkHostCompatibility}
        initialPanel={openPanel ?? undefined}
        initialPairingPayload={pairingPayload}
        pairingLinkError={pairingError}
        onPairingReviewDismissed={() => setPairingPayload(undefined)}
        originIsStation={!profile.isTauri}
        hasLocalStation={hasLocalStationForProfile(profile)}
        hostAppName={
          profile.isTauri ? profile.productName || 'Station' : undefined
        }
        allowManualCredentials={!profile.isDesktop}
        authenticatedRequest={
          profile.isDesktop ? authenticatedFetch : undefined
        }
        onReconnectLocalService={
          profile.isDesktop ? reconnectLocalService : undefined
        }
        onPairingSucceeded={succeeded}
      />
    </div>
  );
}
