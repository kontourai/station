import { MonitorGlyph } from './icons/Glyph';
import './StationRunLabel.css';

/** Identifies where work runs, independent of the route used to reach it. */
export function StationRunLabel({
  label,
  className,
}: {
  label: string;
  className?: string;
}) {
  const name = label.trim();
  if (!name) return null;
  return (
    <span
      className={
        className ? `station-run-label ${className}` : 'station-run-label'
      }
      title={`Station: ${name}`}
    >
      <MonitorGlyph />
      <span className="sr-only">Station:</span> <bdi>{name}</bdi>
    </span>
  );
}
