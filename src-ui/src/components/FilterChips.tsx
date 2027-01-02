import { Button } from './Button';
import './FilterChips.css';

export function FilterChips<T extends string>({
  label,
  options,
  value,
  onSelect,
}: {
  label: string;
  options: readonly { value: T; label: string; disabled?: boolean }[];
  value: T;
  onSelect: (value: T) => void;
}) {
  return (
    <fieldset className="filter-chips">
      <legend className="sr-only">{label}</legend>
      {options.map(({ value: choice, label: title, disabled }) => (
        <Button
          key={choice}
          variant="secondary"
          size="sm"
          aria-pressed={choice === value}
          disabled={disabled}
          onClick={() => onSelect(choice)}
        >
          {title}
        </Button>
      ))}
    </fieldset>
  );
}
