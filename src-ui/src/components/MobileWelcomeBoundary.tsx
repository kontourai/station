/**
 * The welcome a phone shows before it has a Station (first-run-09, #6048).
 *
 * One primary route: the phone's own Camera app scans the QR code on the
 * computer, and the link it carries opens Station here with the pairing offer
 * (the pairing deep link the connection owner already handles). It is
 * explained in steps, because the in-app camera is never the first thing a
 * person meets. The fallback is the same inline code card the browser connect
 * screen draws: the code and the Station's address, checked before the code is
 * spent. Station's own scanner, nearby Stations and the sample workspace are
 * the quieter ways in, below it.
 */

import {
  JoinDevicePairingPanel,
  type PairingResult,
  useConnections,
} from '@kontourai/station-connect';
import { PAIRING_LABELS } from '@kontourai/station-contracts/pairing-copy';
import { type ReactNode, useState } from 'react';
import { openConnectionsModal } from '../lib/connectionModalEvents';
import { hasRealSavedConnection } from '../lib/saved-connections';
import { primeNativeNotifications } from '../platform/native/notify';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import { ActionRow } from './ActionRow';
import { Button } from './Button';
import { ConnectedToStation } from './ConnectedToStation';
import { LazyBoundary } from './LazyBoundary';
import { SkeletonBlock } from './state';
import { useCodePairing } from './useCodePairing';
import './MobileWelcomeBoundary.css';

const loadSampleWorkspace = () =>
  import('./first-run/UnpairedSampleWorkspace').then((module) => ({
    default: module.UnpairedSampleWorkspace,
  }));

/** The same first-connection prime the connection manager's success runs. */
const primeAfterPairing = () => void primeNativeNotifications();

/** Native profiles hydrate before this boundary mounts. A saved but offline
 * Station belongs to the recovery shell, never the fresh-device welcome. */
export function MobileWelcomeBoundary({ children }: { children: ReactNode }) {
  const profile = usePlatformProfile();
  const { connections } = useConnections();
  const [sampleOpen, setSampleOpen] = useState(false);
  const { paired, pairingError, handlePaired, dismissPaired } = useCodePairing({
    onSucceeded: primeAfterPairing,
  });
  if (!profile.isMobile) return children;
  // A code typed here saves the Station before its success screen is read, so
  // that screen outranks the hand-off below until the person opens Station.
  if (paired)
    return (
      <main className="mobile-welcome" aria-label="Connected to your Station">
        <div className="mobile-welcome__content">
          <ConnectedToStation paired={paired} onOpen={dismissPaired} />
        </div>
      </main>
    );
  if (hasRealSavedConnection(connections)) return children;
  if (sampleOpen) {
    return (
      <LazyBoundary
        load={loadSampleWorkspace}
        componentProps={{ onConnect: () => setSampleOpen(false), tour: false }}
        pending={
          <SkeletonBlock count={2} label="Opening the sample workspace" />
        }
      />
    );
  }

  // Keep the application query tree unmounted until there is a real target.
  // The connection manager and pending pairing owner live outside this boundary.
  return (
    <MobileWelcome
      productName={profile.productName || 'Station'}
      pairingError={pairingError}
      onPaired={handlePaired}
      onOpenSample={() => setSampleOpen(true)}
    />
  );
}

/**
 * The welcome itself, without the boundary's decisions about when to show it.
 * It needs no Station connection, so the component catalog renders it in a
 * browser, where the boundary never shows (it is phone-only).
 */
export function MobileWelcome({
  productName,
  pairingError,
  onPaired,
  onOpenSample,
}: {
  productName: string;
  pairingError?: string;
  onPaired: (result: PairingResult) => void | Promise<void>;
  onOpenSample: () => void;
}) {
  return (
    <main className="mobile-welcome" aria-labelledby="mobile-welcome-title">
      <div className="mobile-welcome__content">
        <p className="mobile-welcome__eyebrow">Station on your phone</p>
        <h1 id="mobile-welcome-title">Connect to your Station</h1>
        <p className="mobile-welcome__intro">
          Station runs on your computer, with your agents and files. Connect
          this phone to it to chat and follow your work from here.
        </p>
        {pairingError && (
          <p role="alert" className="mobile-welcome__notice">
            {pairingError}
          </p>
        )}
        <section
          className="mobile-welcome__card"
          aria-labelledby="mobile-welcome-camera-title"
        >
          <h2 id="mobile-welcome-camera-title">
            Scan the code on your computer with your phone’s Camera app
          </h2>
          <ol>
            <li>
              On the computer running Station, open the{' '}
              <strong>Station menu</strong> at the top right and choose{' '}
              <strong>{PAIRING_LABELS.connectDevice}</strong>.
            </li>
            <li>
              Open your phone’s <strong>Camera</strong> app and point it at the
              QR code.
            </li>
            <li>
              Tap the Station link the camera shows. This app opens and asks you
              to confirm.
            </li>
          </ol>
          <p className="mobile-welcome__aside">
            Under the code, the computer says which app it opens. If it names
            another one, choose <strong>Change</strong> there.
          </p>
        </section>
        <section
          className="mobile-welcome__card"
          aria-labelledby="mobile-welcome-code-title"
        >
          <h2 id="mobile-welcome-code-title">
            {PAIRING_LABELS.enterPairingCode}
          </h2>
          <p className="mobile-welcome__aside">
            The code and the Station’s address are under the QR code on the
            computer.
          </p>
          <JoinDevicePairingPanel
            layout="card"
            initialMode="manual"
            hostAppName={productName}
            originIsStation={false}
            focusOnOpen={false}
            onPaired={onPaired}
            onCancel={() => undefined}
          />
        </section>
        <div className="mobile-welcome__alternatives">
          <ActionRow
            label="Other ways to connect"
            overflowLabel="More ways to connect"
            primary={
              // Station's own scanner, for a phone already in the app.
              <Button
                onClick={() => openConnectionsModal({ mode: 'pair-device' })}
              >
                {PAIRING_LABELS.scanQrCode}
              </Button>
            }
            secondary={
              <Button
                onClick={() => openConnectionsModal({ mode: 'discover' })}
              >
                Find nearby Stations
              </Button>
            }
            overflow={[
              {
                key: 'connect-station',
                label: 'Enter Station address',
                onSelect: () =>
                  openConnectionsModal({ mode: 'connect-station' }),
              },
              {
                key: 'list',
                label: 'Manage Stations',
                onSelect: () => openConnectionsModal({ mode: 'list' }),
              },
            ]}
          />
        </div>
        <details>
          <summary>Which address should I use?</summary>
          <p>
            Use the address shown under the QR code on the computer. localhost
            points to this phone, not your computer. For a Tailscale address,
            both devices need access to the same tailnet.
          </p>
          <p>
            A pairing code grants access; it does not create a network route.
          </p>
        </details>
        <p className="mobile-welcome__footnote">
          No Station yet? Install Station on your computer to get started.
        </p>
        <p className="mobile-welcome__footnote">
          You can also{' '}
          <Button variant="ghost" tone="link" onClick={onOpenSample}>
            look around a sample
          </Button>{' '}
          before connecting.
        </p>
      </div>
    </main>
  );
}
