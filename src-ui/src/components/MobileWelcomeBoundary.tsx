import { useConnections } from '@kontourai/station-connect';
import { type ReactNode, useState } from 'react';
import { openConnectionsModal } from '../lib/connectionModalEvents';
import { hasRealSavedConnection } from '../lib/saved-connections';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import { ActionRow } from './ActionRow';
import { Button } from './Button';
import { LazyBoundary } from './LazyBoundary';
import { SkeletonBlock } from './state';
import './MobileWelcomeBoundary.css';

const loadSampleWorkspace = () =>
  import('./first-run/UnpairedSampleWorkspace').then((module) => ({
    default: module.UnpairedSampleWorkspace,
  }));

/** Native profiles hydrate before this boundary mounts. A saved but offline
 * Station belongs to the recovery shell, never the fresh-device welcome. */
export function MobileWelcomeBoundary({ children }: { children: ReactNode }) {
  const profile = usePlatformProfile();
  const { connections } = useConnections();
  const [sampleOpen, setSampleOpen] = useState(false);
  if (!profile.isMobile || hasRealSavedConnection(connections)) return children;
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
    <main className="mobile-welcome" aria-labelledby="mobile-welcome-title">
      <div className="mobile-welcome__content">
        <p className="mobile-welcome__eyebrow">Station on your phone</p>
        <h1 id="mobile-welcome-title">Connect to your Station</h1>
        <p className="mobile-welcome__intro">
          Connect to a Station on your computer to continue chats and review
          work. Your computer runs the agents and keeps your files.
        </p>
        <Button
          variant="primary"
          onClick={() => openConnectionsModal({ mode: 'pair-device' })}
        >
          Scan pairing QR code
        </Button>
        {/* One group under the QR action: the two direct routes, with the
            rest in the row's overflow (two labelled actions per row, #3045).
            No heading or nested disclosure on top of it. */}
        <div className="mobile-welcome__alternatives">
          <ActionRow
            label="Other ways to connect"
            overflowLabel="More ways to connect"
            primary={
              <Button
                onClick={() => openConnectionsModal({ mode: 'pair-code' })}
              >
                Enter a pairing code
              </Button>
            }
            secondary={
              <Button
                onClick={() =>
                  openConnectionsModal({ mode: 'connect-station' })
                }
              >
                Enter Station address
              </Button>
            }
            overflow={[
              {
                key: 'discover',
                label: 'Find nearby Stations',
                onSelect: () => openConnectionsModal({ mode: 'discover' }),
              },
              {
                key: 'list',
                label: 'Manage Stations',
                onSelect: () => openConnectionsModal({ mode: 'list' }),
              },
            ]}
          />
        </div>
        <section className="mobile-welcome__steps" aria-label="How to connect">
          <h2>Start on your computer</h2>
          <ol>
            <li>Open Station and keep it running.</li>
            <li>Open the Station menu and choose Connect a device.</li>
            <li>Connect here using the invitation from your computer.</li>
          </ol>
        </section>
        <details>
          <summary>Which address should I use?</summary>
          <p>
            Use the reachable address shown in the computer’s pairing flow.
            localhost points to this phone, not your computer. For a Tailscale
            address, both devices need access to the same tailnet.
          </p>
          <p>
            A pairing invitation grants access; it does not create a network
            route.
          </p>
        </details>
        <p className="mobile-welcome__footnote">
          No Station yet? Install Station on your computer to get started.
        </p>
        <p className="mobile-welcome__footnote">
          You can also{' '}
          <Button
            variant="ghost"
            tone="link"
            onClick={() => setSampleOpen(true)}
          >
            look around a sample
          </Button>{' '}
          before connecting.
        </p>
      </div>
    </main>
  );
}
