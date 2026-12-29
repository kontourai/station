import { inItsPlace, latePart } from '../components/LazyBoundary';
import type { BasisPaneHostScope } from './BasisPaneLauncher';

const LazyConnectedSessionInventory = latePart(
  () =>
    import('./ConnectedSessionInventory').then(
      ({ ConnectedSessionInventory }) => ({
        default: ConnectedSessionInventory,
      }),
    ),
  inItsPlace('Basis'),
);
const LazyConnectedStationBasisPane = latePart(
  () =>
    import('./ConnectedStationBasisPane').then(
      ({ ConnectedStationBasisPane }) => ({
        default: ConnectedStationBasisPane,
      }),
    ),
  inItsPlace('Basis'),
);

/** One fallback dispatcher with per-scope chunks; neither pane is eager here. */
export function ConnectedBasisFallbackPane({
  scope,
  currentProjectId,
  onDismiss,
}: {
  scope: BasisPaneHostScope;
  currentProjectId?: string;
  onDismiss?(): void;
}) {
  return scope.kind === 'session-inventory' ? (
    <LazyConnectedSessionInventory
      sessionId={scope.sessionId}
      currentProjectId={currentProjectId}
      initialScope={scope.initialScope}
      onDismiss={onDismiss}
      // The fallback dialog's chrome names this surface (#4176).
      titleOwner="host"
    />
  ) : (
    <LazyConnectedStationBasisPane
      scope={scope}
      currentProjectId={currentProjectId}
    />
  );
}
