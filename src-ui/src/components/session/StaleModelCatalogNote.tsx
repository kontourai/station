import { Button } from '../Button';
import { useWarningVisibility } from '../notifications/hidden-warnings';
import { Empty } from '../state';

/**
 * The retained catalog's notice, in this picker and the shared Agent & model
 * picker. Hidden, it stays hidden for this catalog until the models it holds
 * change; a confirmed refresh forgets the choice.
 */
export function StaleModelCatalogNote({
  stale,
  catalog,
  catalogName,
  modelKeys,
  className,
}: {
  stale: boolean;
  catalog: string;
  catalogName?: string;
  modelKeys: readonly string[];
  className?: string;
}) {
  const { hidden, onHide } = useWarningVisibility(
    `model-catalog:${catalog}`,
    stale
      ? {
          label: catalogName
            ? `Models for ${catalogName} could not be refreshed`
            : 'Models could not be refreshed',
          fingerprint: JSON.stringify([catalog, [...modelKeys].sort()]),
        }
      : null,
  );
  if (!stale || hidden) return null;
  return (
    <Empty
      className={className}
      variant="compact"
      label="Model data could not be refreshed"
      description="Existing models, if shown, may be out of date."
      action={
        onHide && (
          <Button variant="ghost" size="sm" onClick={onHide}>
            Hide until it changes
          </Button>
        )
      }
    />
  );
}
