import { Button } from './Button';
import './FilterChips.css';

export function FilterChips<T extends string>({
  label,
  options,
  value,
  onSelect,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onSelect: (value: T) => void;
}) {
  return (
    <fieldset className="filter-chips">
      <legend className="sr-only">{label}</legend>
      {options.map(({ value: choice, label: title }) => (
        <Button
          key={choice}
          variant="secondary"
          size="sm"
          aria-pressed={choice === value}
          onClick={() => onSelect(choice)}
        >
          {title}
        </Button>
      ))}
    </fieldset>
  );
}
