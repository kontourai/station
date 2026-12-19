import type { EnvironmentRef } from '@kontourai/station-contracts/execution-target';
import {
  effectiveExecutionStationId,
  useExecutionStations,
} from '../../hooks/useExecutionStationCatalog';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { STATION_FLEET_PREVIEW } from '../../views/station/station-sections';
import { ArrowDownGlyph, MonitorGlyph } from '../icons/Glyph';

/**
 * Names the Station this start runs on ("Runs on brian-media"). When the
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
}: StationChoiceInput) {
  const fleet = useSurfaceVisibilityFlags().has(STATION_FLEET_PREVIEW);
  const { stations, nameFor, settled, stationsUnavailable } =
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
  const label = `Runs on ${name}`;
  // An unlisted current choice stays changeable, so a Station this caller
  // lost access to can always be replaced by one it still has.
  const choosable =
    canChoose &&
    settled &&
    (fleet ||
      stationsUnavailable ||
      stations.length > 1 ||
      selectedId !== 'current');
  return { choosable, label };
}

interface StationTriggerProps {
  disabled?: boolean;
  onOpen: (trigger: HTMLElement) => void;
}

export function StartStationControl(
  input: StationChoiceInput & StationTriggerProps,
) {
  return (
    <StationChoiceTrigger
      {...useStartStationChoice(input)}
      disabled={input.disabled}
      onOpen={input.onOpen}
    />
  );
}

export function StationChoiceTrigger({
  disabled,
  onOpen,
  choosable,
  label,
}: StationTriggerProps & ReturnType<typeof useStartStationChoice>) {
  if (!choosable)
    return (
      <span className="choice-trigger start-composer__station start-composer__station--fixed">
        <MonitorGlyph className="start-composer__station-mark" />
        <span>{label}</span>
      </span>
    );
  return (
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
  );
}
