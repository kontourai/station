import type { EnvironmentRef } from '@kontourai/station-contracts/execution-target';
import { useState } from 'react';
import {
  type ExecutionStation,
  effectiveExecutionStationId,
  useExecutionStations,
} from '../../hooks/useExecutionStationCatalog';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import {
  peerPlacementRefusals,
  peerStationLabel,
} from '../../utils/executionPlacement';
import { STATION_FLEET_PREVIEW } from '../../views/station/station-sections';
import { ArrowDownGlyph, MonitorGlyph } from '../icons/Glyph';
import type { StartPickerMenu } from './StartPickerMenus';

/**
 * Names the Station this start runs on ("Runs on attic-media"). When the
 * server reports another Station this caller may run on, it is a picker
 * trigger: `onOpen` opens the start menus' Station list, which only chooses
 * the destination — Start still does the starting. Fleet keeps setup reachable
 * even before the first remote Station is added. Failed discovery keeps
 * the list reachable so its error and retry action are not hidden.
 */
interface StationChoiceInput {
  /** The start's explicit Station choice, if any. */
  environmentId?: string;
  /** The Project's saved default, used when nothing is chosen. */
  defaultEnvironment?: EnvironmentRef;
  /** False when there is no Agent whose Station choice could change. */
  canChoose: boolean;
  /** A Project is selected, so SSH Stations are not offered. */
  projectSelected?: boolean;
  /** A first chat with no usable local engine. */
  offerConnected?: boolean;
}

/**
 * Whether this start can run somewhere else, and the control's words. One
 * answer for the control and for a caller that hides the row around it when
 * nothing else can be chosen.
 */
export function useStartStationChoice({
  environmentId,
  defaultEnvironment,
  canChoose,
  projectSelected = false,
  offerConnected = false,
}: StationChoiceInput) {
  const fleet = useSurfaceVisibilityFlags().has(STATION_FLEET_PREVIEW);
  const { stations, nameFor, settled, stationsUnavailable, peers } =
    useExecutionStations({
      projectSelected,
    });
  const selectedId = effectiveExecutionStationId(
    environmentId,
    defaultEnvironment,
  );
  // A remembered choice keeps its real name even when it is no longer
  // offered (or the lists that offer it could not be read).
  const name =
    nameFor(selectedId) ??
    (environmentId ? 'the selected Station' : 'the Project default');
  const label = `Runs on ${name === 'This Station' ? 'this Station' : name}`;
  // An unlisted current choice stays changeable, so a Station this caller
  // lost access to can always be replaced by one it still has.
  const choosable =
    canChoose &&
    settled &&
    (fleet ||
      stationsUnavailable ||
      stations.length > 1 ||
      selectedId !== 'current');
  const paired = stations.some(
    (station) => station.kind === 'paired' && station.id === environmentId,
  );
  const offers =
    offerConnected && selectedId === 'current' && settled
      ? stations.filter(
          (station) =>
            station.kind === 'paired' &&
            station.readiness?.status === 'online' &&
            !station.readiness.reason,
        )
      : [];
  return {
    choosable,
    label,
    name,
    stations,
    paired,
    offers,
    peerListUpdatedAt: peers.dataUpdatedAt,
    refresh: () => peers.refetch(),
  };
}

interface StationTriggerProps {
  disabled?: boolean;
  onOpen: (trigger: HTMLElement, offer?: StartPickerMenu['offer']) => void;
  onSetup?: () => void;
  onUse?: (station: ExecutionStation, trigger: HTMLElement) => void;
  onBack?: () => void;
  onUnavailable?: (reason: string) => void;
}

export function StationChoiceTrigger({
  disabled,
  onOpen,
  choosable,
  label,
  offers,
  peerListUpdatedAt,
  refresh,
  onSetup,
  onUse,
  onBack,
  onUnavailable,
}: StationTriggerProps & ReturnType<typeof useStartStationChoice>) {
  const [checking, setChecking] = useState<string>();
  const checkStation = async (
    station: ExecutionStation,
    trigger: HTMLElement,
  ) => {
    setChecking(station.name);
    const result = await refresh();
    setChecking(undefined);
    const peer = result.isSuccess
      ? result.data.find((entry) => entry.environmentId === station.id)
      : undefined;
    if (
      peer?.readiness?.status !== 'online' ||
      peer.readiness.reason ||
      peerPlacementRefusals(peer).length ||
      peerStationLabel(peer) !== station.name
    ) {
      onUnavailable?.(
        `${station.name} isn’t connected. Choose another Station or an engine here.`,
      );
      return;
    }
    if (trigger.isConnected) onUse?.(station, trigger);
  };
  if (onUse && onSetup && (offers.length || checking))
    return (
      <>
        <button
          type="button"
          className="choice-trigger start-composer__station"
          disabled={disabled || !!checking}
          onClick={onSetup}
        >
          Choose an engine
        </button>
        <button
          type="button"
          className="choice-trigger start-composer__station"
          aria-haspopup={offers.length > 1 ? 'dialog' : undefined}
          disabled={disabled || !!checking}
          onClick={(event) => {
            const trigger = event.currentTarget;
            if (offers.length === 1) void checkStation(offers[0], trigger);
            else
              onOpen(trigger, {
                stations: offers,
                peerListUpdatedAt,
                onChoose: (station) => void checkStation(station, trigger),
              });
          }}
        >
          <span role="status">
            {checking
              ? `Checking ${checking}…`
              : offers.length === 1
                ? `Use ${offers[0].name}`
                : 'Use another Station'}
          </span>
          {offers.length > 1 && <ArrowDownGlyph className="choice-caret" />}
        </button>
      </>
    );
  if (!choosable)
    return (
      <span className="choice-trigger start-composer__station start-composer__station--fixed">
        <MonitorGlyph className="start-composer__station-mark" />
        <span>{label}</span>
      </span>
    );
  return (
    <>
      <button
        type="button"
        className="choice-trigger start-composer__station"
        aria-haspopup="dialog"
        aria-label={`${label}. Choose where this work runs`}
        disabled={disabled}
        onClick={(event) => onOpen(event.currentTarget)}
      >
        <MonitorGlyph className="start-composer__station-mark" />
        <span>{label}</span>
        <ArrowDownGlyph className="choice-caret" />
      </button>
      {onBack && (
        <button
          type="button"
          className="choice-trigger start-composer__station"
          disabled={disabled}
          onClick={onBack}
        >
          Use this Station
        </button>
      )}
    </>
  );
}
