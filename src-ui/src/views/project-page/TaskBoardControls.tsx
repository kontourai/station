import type { ReactNode } from 'react';
import '../../components/Segmented.css';

export function TaskBoardControl<T extends string>({
  label,
  options,
  selected,
  onChange,
}: {
  label: string;
  options: readonly { id: T; label: ReactNode }[];
  selected: T;
  onChange(id: T): void;
}) {
  return (
    <fieldset className="segmented task-board-control" aria-label={label}>
      {options.map(({ id, label }) => (
        <button
          type="button"
          key={id}
          className="segmented__option"
          aria-pressed={id === selected}
          onClick={() => onChange(id)}
        >
          {label}
        </button>
      ))}
    </fieldset>
  );
}
