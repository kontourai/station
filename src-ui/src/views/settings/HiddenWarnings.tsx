import { useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { useHiddenWarnings } from '../../components/notifications/hidden-warnings';
import { PageRow } from '../../components/PageRow';
import { PageSectionGroup } from '../../components/PageSection';
import { Empty } from '../../components/state';

export function HiddenWarnings() {
  const warnings = useHiddenWarnings();
  const [showEmpty, setShowEmpty] = useState(false);
  const heading = useRef<HTMLSpanElement>(null);
  if (!warnings.length && !showEmpty) return null;
  return (
    <PageSectionGroup
      title={
        <span ref={heading} tabIndex={-1}>
          Hidden warnings
        </span>
      }
      description="Hidden warnings come back if something changes."
    >
      {!warnings.length && (
        <Empty variant="compact" label="All warnings are visible" />
      )}
      {warnings.map(({ id, label, showAgain }) => (
        <PageRow
          key={id}
          label={label}
          control={
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Show again: ${label}`}
              onClick={() => {
                if (warnings.length === 1) setShowEmpty(true);
                heading.current?.focus();
                showAgain();
              }}
            >
              Show again
            </Button>
          }
        />
      ))}
    </PageSectionGroup>
  );
}
