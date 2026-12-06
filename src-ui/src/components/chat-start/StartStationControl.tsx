import type { EnvironmentRef } from '@kontourai/station-contracts/execution-target';
import {
  effectiveExecutionStationId,
  useExecutionStations,
} from '../../hooks/useExecutionStationCatalog';
import { ArrowDownGlyph, MonitorGlyph } from '../icons/Glyph';

/**
 * Names the Station this start runs on ("Runs on brian-media"). When the
 * server reports another Station this caller may run on, it is a picker
 * trigger: `onOpen` opens the start menus' Station list, which only chooses
 * the destination — Start still does the starting. With nothing else to
 * choose after successful reads, it is plain text. Failed discovery keeps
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
  const { stations, nameFor, settled, stationsUnavailable } =
    useExecutionStations({
      projectSelected,
    });
  const selectedId = effectiveExecutionStationId(
    environmentId,
    defaultEnvironment,
  );
  const selected = stations.find((station) => station.id === selectedId);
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
    (stationsUnavailable ||
      stations.length > 1 ||
      !selected ||
      selectedId !== 'current');
  return { choosable, label };
}

export function StartStationControl({
  disabled,
  onOpen,
  hideWhenFixed = false,
  ...input
}: StationChoiceInput & {
  disabled?: boolean;
  onOpen: (trigger: HTMLElement) => void;
  /** Render nothing when there is nothing else to choose (first-run Home). */
  hideWhenFixed?: boolean;
}) {
  const { choosable, label } = useStartStationChoice(input);
  if (!choosable && hideWhenFixed) return null;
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
