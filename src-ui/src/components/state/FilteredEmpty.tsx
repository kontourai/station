import type { ReactNode } from 'react';
import { Button } from '../Button';
import { Empty } from './Empty';

export function FilteredEmpty({
  query,
  noun = 'items',
  title,
  description = 'Clear the filter to see everything again.',
  icon,
  variant = 'compact',
  onClear,
  clearLabel = 'Clear filter',
}: {
  query: string;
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
