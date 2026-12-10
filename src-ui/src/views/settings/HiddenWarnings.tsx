import { Button } from '../../components/Button';
import { useHiddenWarnings } from '../../components/notifications/hidden-warnings';
import { PageRow } from '../../components/PageRow';
import { PageSectionGroup } from '../../components/PageSection';

export function HiddenWarnings() {
  const warnings = useHiddenWarnings();
  if (!warnings.length) return null;
  return (
    <PageSectionGroup
      title="Hidden warnings"
      description="Warnings come back when the condition changes."
    >
      {warnings.map(({ id, label, showAgain }) => (
        <PageRow
          key={id}
          label={label}
          control={
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Show again: ${label}`}
              onClick={showAgain}
            >
              Show again
            </Button>
          }
        />
      ))}
    </PageSectionGroup>
  );
}
