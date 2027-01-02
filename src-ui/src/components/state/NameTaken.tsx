import { Button } from '../Button';
import { StatusChip } from '../StatusChip';
import './NameTaken.css';

/** Beside a name field: the name is taken, and one that is free. */
export function NameTaken({
  id,
  suggestedName,
  onUse,
}: {
  id: string;
  suggestedName: string;
  onUse: (name: string) => void;
}) {
  return (
    <div className="name-taken" id={id}>
      <span role="alert">
        <StatusChip tone="negative">Name taken</StatusChip>
      </span>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => onUse(suggestedName)}
      >
        Use {suggestedName}
      </Button>
    </div>
  );
}
