import { useConnections } from '@kontourai/station-connect';
import { useLayoutEffect } from 'react';
import { navigationStore } from '../contexts/navigation-store';
import {
  captureLocalUiBootstrapToken,
  resolveLocalUiSession,
} from '../lib/local-ui-bootstrap';
import { Button } from './Button';
import { StartupHandoff } from './StartupHandoff';

/** A host launch chooses the UI's own server, never a URL from the query. */
export default function LocalManagementLaunch({
  apiBase,
  destination,
  onReady,
}: {
  apiBase: string;
  destination: string;
  onReady: () => void;
}) {
  const {
    activeConnection,
    apiBase: selected,
    resetToDefault,
  } = useConnections();
  const override = apiBase !== window.location.origin;
  const matches =
    selected === apiBase &&
    !activeConnection?.brokerRoute &&
    !activeConnection?.nativeBrokerRoute;
  useLayoutEffect(() => {
    // A configured API override must never receive a local launcher token.
    if (override) {
      captureLocalUiBootstrapToken();
      return;
    }
    const acceptLink = () => {
      if (
        new URLSearchParams(window.location.hash.slice(1)).has(
          'station-ui-bootstrap',
        )
      )
        void resolveLocalUiSession(apiBase);
    };
    // Switching can change the URL. The browser gate shares this exchange.
    acceptLink();
    if (!matches) {
      window.addEventListener('hashchange', acceptLink);
      return () => window.removeEventListener('hashchange', acceptLink);
    }
    const target = new URL(destination, window.location.origin);
    const clear: Record<string, null> = {};
    for (const key of new URLSearchParams(window.location.search).keys()) {
      if (!target.searchParams.has(key)) clear[key] = null;
    }
    navigationStore.navigate(destination, clear, { replace: true });
    onReady();
  }, [apiBase, destination, matches, onReady, override]);

  if (override)
    return (
      <main className="local-management-launch">
        <StartupHandoff recovery />
        <h1>Local controls unavailable</h1>
        <p>This browser uses a different server address.</p>
        <p>
          Run <code>station service</code> on the host.
        </p>
      </main>
    );
  if (matches) return null;
  return (
    <main className="local-management-launch">
      <StartupHandoff recovery />
      <h1>Manage the local Station?</h1>
      <p>{window.location.host}</p>
      <p>Other tabs on this site will switch too.</p>
      <Button variant="primary" onClick={resetToDefault}>
        Switch to local Station
      </Button>
    </main>
  );
}
