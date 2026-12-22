import { ChecklistGlyph, MonitorGlyph } from './icons/Glyph';
import './StationRunLabel.css';

/** Keep unnamed peers distinct from this Station without exposing an internal ID. */
export function pairedStationName(name?: string): string {
  return name?.trim() || 'Paired Station';
}

/** Identifies where work runs, independent of the route used to reach it. */
export function StationRunLabel({
  label,
  peerTask,
  className,
}: {
  label: string;
  peerTask?: boolean;
  className?: string;
}) {
  const name = label.trim();
  if (!name) return null;
  return (
    <span
      className={
        className ? `station-run-label ${className}` : 'station-run-label'
      }
      title={peerTask ? `Delegated task on ${name}` : `Station: ${name}`}
    >
      {peerTask && (
        <>
          <ChecklistGlyph />
          <span className="sr-only">Delegated task</span>
          <span className="station-run-label__task" aria-hidden="true">
            Task
          </span>
        </>
      )}
      <MonitorGlyph />
      <span className="sr-only">Station:</span> <bdi>{name}</bdi>
    </span>
  );
}
