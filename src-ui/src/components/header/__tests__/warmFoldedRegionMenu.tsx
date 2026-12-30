import { render } from '@testing-library/react';
import { LazyBoundary } from '../../LazyBoundary';
import { loadFoldedRegionMenu } from '../RegionToolbarControls';

/**
 * The touch tablet's menu loads with the first press that opens it; every
 * later one is there in the same commit. Call this from `beforeAll` in a file
 * about what the menu does, not about how it arrives.
 */
export async function warmFoldedRegionMenu(): Promise<void> {
  const view = render(
    <LazyBoundary
      load={loadFoldedRegionMenu}
      shareAcrossMounts
      pending={null}
      componentProps={{ items: [], anchorRight: 0, onClose: () => {} }}
    />,
  );
  await view.findByRole('menu', { hidden: true }, { timeout: 60_000 });
  view.unmount();
}
