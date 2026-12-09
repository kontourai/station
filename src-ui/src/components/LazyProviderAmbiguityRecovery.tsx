import { LazyBoundary } from './LazyBoundary';
import type { ProviderAmbiguityRecoveryProps } from './ProviderAmbiguityRecovery';

const loadRecovery = () =>
  import('./ProviderAmbiguityRecovery').then(
    ({ ProviderAmbiguityRecovery }) => ({
      default: ProviderAmbiguityRecovery,
    }),
  );

export function LazyProviderAmbiguityRecovery(
  props: ProviderAmbiguityRecoveryProps,
) {
  return (
    <LazyBoundary
      load={loadRecovery}
      componentProps={props}
      shareAcrossMounts
      pending={
        <span role="status" aria-busy="true" aria-label="Loading provider help">
          …
        </span>
      }
      unavailable={() => (
        <span>
          Couldn’t load provider help.{' '}
          <button type="button" onClick={() => window.location.reload()}>
            Reload
          </button>
        </span>
      )}
    />
  );
}
