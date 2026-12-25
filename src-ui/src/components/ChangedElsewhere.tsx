import { Button } from './Button';
import { WarningGlyph } from './icons/Glyph';
import './ChangedElsewhere.css';

/** Takes over a line that is always there, so the form does not move. */
export function ChangedElsewhereLine({
  thing,
  onCompare,
}: {
  /** What was changed, as in "This skill". */
  thing: string;
  onCompare: () => void;
}) {
  return (
    <span className="changed-elsewhere" role="status">
      <WarningGlyph /> {thing} was changed elsewhere.{' '}
      <Button variant="ghost" tone="link" onClick={onCompare}>
        Compare
      </Button>
    </span>
  );
}
