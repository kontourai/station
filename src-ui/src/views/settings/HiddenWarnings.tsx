import { useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { useHiddenWarnings } from '../../components/notifications/hidden-warnings';
import { PageRow } from '../../components/PageRow';
import { PageSectionGroup } from '../../components/PageSection';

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
      description="Warnings come back when the condition changes."
    >
      {!warnings.length && <p>No hidden warnings</p>}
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
