import {
  type FleetPlacementCandidate,
  type FleetPlacementRequest,
  type FleetPlacementResult,
  MAX_PLACEMENT_PEERS,
  PLACEMENT_FRESHNESS_MS,
} from '@kontourai/station-contracts/contribution';
import {
  type ApiRequestScope,
  checkFleetPlacement,
  type PeerCredentialSummary,
  StationHttpError,
} from '@kontourai/station-sdk';
import { useTaskConnectionOwner } from '@kontourai/station-sdk/project-task-connections';
import { useEffect, useId, useRef, useState } from 'react';
import {
  peerPlacementRefusals,
  peerStationLabel,
} from '../../utils/executionPlacement';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import { StatusChip } from '../StatusChip';
import { ErrorState } from '../state';
// First: this file's own rules narrow the launcher's.
import './DelegationLauncher.css';
import './FleetPlacement.css';

type Intent = Omit<FleetPlacementRequest, 'destinations'>;
const reasons: Record<FleetPlacementCandidate['outcome'], string> = {
  available: 'Available',
  'access-denied': 'Task access denied',
  'connection-changed': 'Connection changed',
  offline: 'Couldn’t verify this Station',
  'not-offered': 'Folder not shared',
  'folder-unavailable': 'Folder unavailable',
  'capacity-unknown': 'Capacity not shared',
  stale: 'Outdated reading',
  draining: 'Paused',
  full: 'At capacity',
  'agent-unavailable': 'Worker unavailable',
  'model-unavailable': 'Model unavailable',
  unavailable: 'Check failed',
};

export function FleetPlacement({
  scope,
  peers,
  intent,
  resourceName,
  onChoose,
}: {
  scope: ApiRequestScope & { isCurrent(): boolean };
  peers: PeerCredentialSummary[];
  intent: Intent;
  resourceName: string;
  onChoose: (request: FleetPlacementRequest) => void;
}) {
  const owner = useTaskConnectionOwner(scope);
  const panel = useId();
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [reading, setReading] = useState<FleetPlacementResult>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!reading) return;
    const timer = setTimeout(() => {
      setReading(undefined);
      setError('Capacity may have changed. Check again.');
    }, PLACEMENT_FRESHNESS_MS);
    return () => clearTimeout(timer);
  }, [reading]);
  if (!owner.isSuccess || !owner.data) return null;
  const destinations = peers
    .filter((peer) => selected.includes(peer.environmentId))
    .map(({ environmentId, updatedAt }) => ({ environmentId, updatedAt }));
  const recommended = peers.find(
    (peer) => peer.environmentId === reading?.recommendedId,
  );
  const suggestedName = recommended && peerStationLabel(recommended);
  async function compare() {
    if (!scope.isCurrent() || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setReading(undefined);
    setError('');
    setBusy(true);
    try {
      const result = await checkFleetPlacement(
        scope,
        { ...intent, destinations },
        controller.signal,
      );
      if (!controller.signal.aborted && scope.isCurrent()) setReading(result);
    } catch (cause) {
      if (!controller.signal.aborted && scope.isCurrent())
        setError(
          cause instanceof StationHttpError && cause.status === 404
            ? 'Comparison is unavailable. Check that both Stations support the fleet preview.'
            : cause instanceof StationHttpError && cause.status === 403
              ? 'Only the Station owner can compare task destinations.'
              : 'Couldn’t compare Stations. Check your connection and try again.',
        );
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }
  return (
    <div className="delegation-launcher__comparison content-stack">
      <DisclosureToggle
        expanded={expanded}
        controls={panel}
        onToggle={() => setExpanded(!expanded)}
      >
        Find an available Station
      </DisclosureToggle>
      {expanded && (
        <div id={panel} className="content-stack">
          <p className="delegation-launcher__hint">
            Choose up to {MAX_PLACEMENT_PEERS} Stations for {resourceName}. Only
            Project and folder IDs are shared during this check.
          </p>
          {peers.map((peer) => {
            const id = peer.environmentId;
            const checked = selected.includes(id);
            const blocked = peerPlacementRefusals(peer).length > 0;
            const row = reading?.candidates.find(
              (item) => item.environmentId === id,
            );
            return (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={
                    busy ||
                    blocked ||
                    (!checked && selected.length >= MAX_PLACEMENT_PEERS)
                  }
                  onChange={() => {
                    setReading(undefined);
                    setError('');
                    setSelected(
                      checked
                        ? selected.filter((item) => item !== id)
                        : [...selected, id],
                    );
                  }}
                />
                <span
                  id={peer === recommended ? `${panel}-suggestion` : undefined}
                >
                  {peerStationLabel(peer)}
                  {peer.label && <small>{peer.apiBase}</small>}
                </span>
                {blocked ? (
                  <span>Needs task access</span>
                ) : (
                  row && (
                    <span>
                      {peer === recommended ? (
                        <StatusChip tone="positive">Recommended</StatusChip>
                      ) : (
                        reasons[row.outcome]
                      )}
                      {row.capacity && (
                        <small>
                          {row.capacity.active} active
                          {row.capacity.available !== null
                            ? ` · ${row.capacity.available} free`
                            : ''}
                        </small>
                      )}
                    </span>
                  )
                )}
              </label>
            );
          })}
          {reading && (
            <p role="status">
              {recommended
                ? 'The recommended Station has the fewest active remote tasks. You’ll review it before sending.'
                : 'No selected Station is ready. Your current destination is unchanged.'}
            </p>
          )}
          {error && <ErrorState variant="compact" title={error} />}
          <ActionRow
            overflowLabel="Compare task destinations"
            primary={
              recommended ? (
                <Button
                  variant="primary"
                  aria-describedby={`${panel}-suggestion`}
                  onClick={() => {
                    if (!scope.isCurrent()) return;
                    onChoose({
                      ...intent,
                      destinations: destinations.filter(
                        (item) =>
                          item.environmentId === recommended.environmentId,
                      ),
                    });
                  }}
                >
                  {suggestedName && suggestedName.length <= 24
                    ? `Use ${suggestedName}`
                    : 'Use recommendation'}
                </Button>
              ) : undefined
            }
            secondary={
              <Button
                disabled={busy || !destinations.length}
                onClick={() => void compare()}
              >
                {busy
                  ? 'Checking…'
                  : reading
                    ? 'Check again'
                    : 'Check availability'}
              </Button>
            }
          />
        </div>
      )}
    </div>
  );
}
