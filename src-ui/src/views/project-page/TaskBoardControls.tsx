import type { ReactNode } from 'react';
import { Button } from '../../components/Button';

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
    <fieldset className="task-board-control" aria-label={label}>
      {options.map(({ id, label }) => (
        <Button
          key={id}
          size="sm"
          active={id === selected}
          aria-pressed={id === selected}
          onClick={() => onChange(id)}
        >
          {label}
        </Button>
      ))}
    </fieldset>
  );
}
