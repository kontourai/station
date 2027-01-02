import { getPathForView } from '../../app-shell/routing';
import { navigationStore } from '../../contexts/navigation-store';

// The phone's page link and the lazy desktop toolbar mount independently.
// Focus the actual link when it arrives, only on entry from the list.
export function focusProviderLink(link: HTMLSpanElement | null) {
  if (
    link &&
    !navigationStore.captureLocation().pathname.endsWith('/new') &&
    navigationStore.adjacentLocation(-1)?.pathname ===
      getPathForView({ type: 'connections-models' })
  ) {
    link.focus({ preventScroll: true });
  }
}
