/**
 * GuidedConnect — the first-run welcome a device shows before it has a real
 * saved Station. It is a full-screen welcome (not an error), so it rides the
 * recorded FullScreen* exception to the state-primitives rule rather than the
 * Empty primitive: there is nothing missing to report, only a first connection
 * to make.
 *
 * One column, one card. The code from the computer is typed right here,
 * inline (a phone's Camera app scanning the QR code opens the Station app
 * instead, never this page), so there is no button between a person and the
 * field they came to fill. Asking for access is a quieter row beneath it.
 * After a code connects, the screen says whose Station this is and what the
 * device may do there before it opens it.
 */

import {
  accessRequestNeedsOwnAddress,
  ConnectionManagerModal,
  JoinDevicePairingPanel,
  normalizeHostInput,
  stationAddressForDisplay,
} from '@kontourai/station-connect';
import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { pairingDeepLinkScheme } from '@kontourai/station-connect/pairing-deep-link';
import { authenticatedFetch } from '@kontourai/station-sdk';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDeviceSettings } from '../contexts/DeviceSettingsContext';
import { useDeveloperFeatures } from '../hooks/useDeveloperFeatures';
import { usePairingDeepLink } from '../hooks/usePairingDeepLink';
import { checkHostCompatibility } from '../lib/compatibilityLoader';
import type { LocalUiAccessNotice } from '../lib/local-ui-bootstrap';
import { checkServerHealthDetailed } from '../lib/serverHealth';
import { hasLocalStationForProfile } from '../platform/client-origin-surface';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import { AfterRefusal } from './AccountInTheWay';
import { ConnectedToStation } from './ConnectedToStation';
import { InvitedSignIn } from './InvitedSignIn';
import { ArrowRightGlyph, CopyGlyph, ExternalLinkGlyph } from './icons/Glyph';
import { LazyBoundary } from './LazyBoundary';
import { SkeletonBlock } from './state';
import './GuidedConnect.css';
import { reconnectLocalService } from '../platform/native/localServiceReconnect';
import { useCodePairing } from './useCodePairing';

const loadBrowserRelayRoutes = () =>
  import('../views/connections-hub/BrowserRelayRoutes').then((module) => ({
    default: module.BrowserRelayRoutes,
  }));

type GuidedConnectPanel = 'pair-device' | 'request-access';

const GET_STATION_URL = 'https://station.kontourai.io/#start';

interface GuidedConnectProps {
  /** Called when the person opens Station after a connection has committed a usable session. */
  onSessionEstablished?: () => void;
  /** Keep the gate mounted until the relay enrollment dialog closes. */
  onRelayOnboardingChange?: (open: boolean) => void;
  /**
   * Why this browser landed here (e.g. a used or replaced sign-in link).
   * Rendered inside the screen: it is a full-viewport layer, so anything the
   * gate renders beside it is covered (#2612).
   */
  notice?: LocalUiAccessNotice;
  /** The Station answered that this browser has no access. */
  stationAnswered?: boolean;
}

/**
 * What a refused sign-in link means, by status (#2612). The server answers the
 * same 403 for a token that was spent or replaced (links are single use, and a
 * new mint replaces any unspent one) and for a page origin it does not trust,
 * so a 403 names both. A 429 keeps the token retryable on purpose: asking for a
 * new link would only hit the same limit.
 */
function accessNotice(notice: Exclude<LocalUiAccessNotice, Response>): string {
  if (typeof notice === 'string') return notice;
  if (notice.kind === 'removed')
    return `${currentDeviceNoun().sentenceStart} was removed. Use a new sign-in link or code to reconnect.`;
  const { status } = notice;
  const freshLink =
    'Get a fresh one with `station open`, or from Station in the menu bar or tray.';
  if (status === 403)
    return `This sign-in link was already used or replaced, or this address isn't trusted. ${freshLink} (403)`;
  if (status === 429)
    return 'Too many sign-ins right now. Try this link again shortly (429).';
  return `Station refused this sign-in link. ${freshLink} (${status})`;
}

export default function GuidedConnect({
  notice,
  ...props
}: GuidedConnectProps) {
  return notice instanceof Response ? (
    <AfterRefusal
      refusal={notice}
      onAskAgain={props.onSessionEstablished}
      connect={<ConnectScreen {...props} />}
    />
  ) : (
    <ConnectScreen {...props} notice={notice} />
  );
}

function ConnectScreen({
  onSessionEstablished,
  onRelayOnboardingChange,
  notice: access,
  stationAnswered = false,
}: Omit<GuidedConnectProps, 'notice'> & {
  notice?: Exclude<LocalUiAccessNotice, Response>;
}) {
  const notice = access && accessNotice(access);
  const [openPanel, setOpenPanel] = useState<GuidedConnectPanel | null>(null);
  const [pairingPayload, setPairingPayload] = useState<string>();
  const { paired, pairingError, setPairingError, succeeded, handlePaired } =
    useCodePairing();
  const [tabAccess, setTabAccess] = useState(false);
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
  const openBrowserInvitation = useCallback(
    (payload: string) => {
      setPairingPayload(payload);
      setPairingError(undefined);
      setOpenPanel('pair-device');
    },
    [setPairingError],
  );
  usePairingDeepLink({
    enabled: false,
    onPairingPayload: openBrowserInvitation,
    onError: setPairingError,
  });
  const profile = usePlatformProfile();
  // Make reachable on my tailnet is one of the Developer tools.
  const { developerToolsEnabled } = useDeviceSettings();
  const codeOnly =
    !profile.isTauri &&
    !!document.head.querySelector(
      'meta[name="station-pairing"][content="code-only"]',
    );
  const showRelay = useDeveloperFeatures().stationRoutes && !profile.isTauri;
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
  if (paired)
    return (
      <div className="guided-connect">
        <ConnectedToStation
          paired={paired}
          tabAccess={tabAccess}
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
          {codeOnly ? (
            <ol className="guided-connect__steps">
              <li>Create a pairing code for this address on your computer.</li>
              <li>
                Enter the code here, then confirm the digits on your computer.
              </li>
            </ol>
          ) : (
            <>
              <ol className="guided-connect__steps">
                <li>
                  On the computer running Station, open the{' '}
                  <strong>Station menu</strong> at the top right and choose{' '}
                  <strong>Connect a device</strong>.
                </li>
                <li>
                  Type the pairing code it shows, and the Station’s address,
                  here.
                </li>
              </ol>
              <p className="guided-connect__aside">
                On a phone with the Station app, you can scan the QR code with
                the Camera app instead. It opens the Station app, not this page.
              </p>
            </>
          )}
          <JoinDevicePairingPanel
            layout="card"
            initialMode="manual"
            initialManualEndpoint={
              codeOnly ? window.location.origin : undefined
            }
            hostAppName={profile.isTauri ? profile.productName : undefined}
            originIsStation={!profile.isTauri}
            onPaired={(result) => {
              setTabAccess(
                !profile.isTauri &&
                  !result.browserSession &&
                  Boolean(result.credential),
              );
              return handlePaired(result);
            }}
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
          {(!codeOnly || askElsewhere) && (
            <li>
              {askElsewhere && typedOrigin ? (
                <a className="guided-connect__row" href={typedOrigin}>
                  <span>
                    <strong>Ask from the Station’s own address</strong>
                    <small>
                      Open {stationAddressForDisplay(typedOrigin)} and ask
                      there, or use a code.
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
          )}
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
          {stationAnswered && !profile.isTauri && !codeOnly && (
            <InvitedSignIn
              // A refused link is explained here. After a removal, a guest's
              // own page is their way back.
              stay={
                access !== undefined &&
                (typeof access === 'string' || access.kind !== 'removed')
              }
            />
          )}
        </ul>
        {showRelay && (
          <div className="guided-connect__relay">
            <LazyBoundary
              load={loadBrowserRelayRoutes}
              componentProps={{
                onEnrollmentOpenChange: onRelayOnboardingChange,
              }}
              pending={<SkeletonBlock count={1} label="Opening relay setup" />}
            />
          </div>
        )}
        {onStationComputer && (
          <p className="guided-connect__footer">
            On the computer running Station?{' '}
            <a href={browserHandoff}>Open it in the Station app.</a>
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
        developerTools={developerToolsEnabled}
        onPairingSucceeded={succeeded}
      />
    </div>
  );
}
