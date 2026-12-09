import { type ComponentProps, lazy, Suspense } from 'react';

const RecoveryLink = lazy(() => import('./ProviderAmbiguityRecoveryLink'));

export function ProviderAmbiguityRecovery(
  props: ComponentProps<typeof RecoveryLink>,
) {
  return (
    <Suspense fallback={null}>
      <RecoveryLink {...props} />
    </Suspense>
  );
}
