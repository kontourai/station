import type { ReactNode } from 'react';
import { Button } from '../Button';
import { Empty } from './Empty';

export function FilteredEmpty({
  query = '',
  noun = 'items',
  title,
  // The action says it ("Clear filter"); a line repeating it is a second
  // statement of one step.
  description = '',
  icon,
  variant = 'compact',
  onClear,
  clearLabel = 'Clear filter',
}: {
  /** The words searched for; none where only a filter hides the rows. */
  query?: string;
  noun?: string;
  title?: string;
  description?: string;
  icon?: ReactNode;
  variant?: 'compact' | 'prominent';
  onClear: () => void;
  clearLabel?: string;
}) {
  const visibleQuery = query.trim();
  return (
    <Empty
      variant={variant}
      icon={icon}
      label={title ?? `Nothing in ${noun} matches “${visibleQuery}”`}
      description={description}
      action={
        <Button variant="ghost" tone="link" size="sm" onClick={onClear}>
          {clearLabel}
        </Button>
      }
    />
  );
}
