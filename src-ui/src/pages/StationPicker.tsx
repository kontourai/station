import {
  type SavedConnection,
  useConnections,
} from '@kontourai/station-connect';
import { getAuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import { DEFAULT_CLIENT_REQUEST_TIMEOUT_MS } from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../components/Button';
import { MonitorGlyph } from '../components/icons/Glyph';
import { ErrorState, Skeleton } from '../components/state';
import { captureStationConnectionAuthority } from '../connections/station-connection-authority';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import {
  navigationStore,
  useNavigationActions,
} from '../contexts/NavigationContext';
import { needsAccess } from '../lib/stationSwitcher';
import { settingsStationAccess } from '../views/settings/SettingsStationAccess';

function StationRow({
  connection,
  choose,
  pending,
}: {
  connection: SavedConnection;
  choose: () => void;
  pending: boolean;
}) {
  const scope = useHostRequestAuthorityScope();
  const blocked = needsAccess(connection);
  const offline =
    connection.injected &&
    connection.injectedStatus &&
    ['starting', 'stopped', 'failed'].includes(connection.injectedStatus);
  const enabled = Boolean(
    scope?.isCurrent() && connection.environmentId && !blocked && !offline,
  );
  const observation = useQuery({
    queryKey: [
      'account-station-role',
      scope?.authorityKey,
      connection.id,
      connection.environmentId,
      connection.url,
      connection.credentialState,
    ],
    enabled,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const authority = await captureStationConnectionAuthority(
        connection.id,
        () => Boolean(scope?.isCurrent() && !signal.aborted),
      );
      try {
        const { requestScope } = authority;
        const result = await getAuthorityObservation(requestScope.apiBase, {
          requestScope,
          signal,
          timeoutMs: DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
        });
        if (!authority.isCurrent()) throw new Error('Station changed');
        if (result.environmentId !== connection.environmentId)
          return 'Different Station';
        return settingsStationAccess(result) === 'Owner'
          ? 'Operator'
          : 'Member';
      } finally {
        authority.release();
      }
    },
  });
  const role = blocked
    ? 'Access required'
    : offline
      ? 'Offline'
      : !enabled
        ? 'Check on switch'
        : observation.isError
          ? 'Unavailable'
          : observation.data;
  return (
    <li className="account-line">
      <MonitorGlyph />
      <div>
        <strong>{connection.name}</strong>
        {role ? <small>{role}</small> : <Skeleton variant="line" />}
      </div>
      <Button
        size="sm"
        variant="ghost"
        aria-label={`Switch to ${connection.name}`}
        disabled={
          pending ||
          blocked ||
          Boolean(offline) ||
          role === 'Different Station' ||
          observation.isFetching
        }
        onClick={choose}
      >
        Switch
      </Button>
    </li>
  );
}

export function StationPicker({ section }: { section: 'usage' | 'access' }) {
  const {
    connections,
    activeConnection,
    setActiveConnection,
    captureSelectionIntent,
  } = useConnections();
  const { navigate } = useNavigationActions();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const others = connections.filter((c) => c.id !== activeConnection?.id);
  if (!others.length) return null;
  function choose(connection: SavedConnection) {
    setPending(true);
    setError('');
    navigationStore.runNavigationGuards(
      () => {
        const switching = setActiveConnection(connection.id);
        const intent = captureSelectionIntent();
        void switching
          .then(() => {
            if (intent === captureSelectionIntent())
              navigate(`/profile?section=${section}`);
          })
          .catch(() =>
            setError(
              `Could not switch to ${connection.name}. Check the connection in the header.`,
            ),
          )
          .finally(() => setPending(false));
      },
      () => setPending(false),
    );
  }
  return (
    <details
      className="account-stations"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Switch between Stations ({connections.length})</summary>
      <p>Switching changes the active Station throughout the app.</p>
      {error && <ErrorState variant="compact" title={error} />}
      {open && (
        <ul>
          {others.map((connection) => (
            <StationRow
              key={connection.id}
              connection={connection}
              pending={pending}
              choose={() => choose(connection)}
            />
          ))}
        </ul>
      )}
    </details>
  );
}
