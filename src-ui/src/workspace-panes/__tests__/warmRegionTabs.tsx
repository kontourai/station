import { render, waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import { LazyBoundary } from '../../components/LazyBoundary';
import { loadRegionTabMoveMenu, loadRegionTabStrip } from '../RegionChromeBar';

const TAB = { surfaceId: 'warm', instanceId: 'warm', title: 'Warm' };

/**
 * The bar's tab strip and its move menu load when they are first needed, and
 * every later mount draws them in the same commit. Call this from `beforeAll`
 * in a file about what they do, not about how they arrive.
 */
export async function warmRegionTabs(): Promise<void> {
  const noop = () => {};
  const view = render(
    <>
      <LazyBoundary
        load={loadRegionTabStrip}
        shareAcrossMounts
        pending={null}
        componentProps={{
          groupId: 'warm',
          tabs: [TAB],
          selectedSurfaceId: undefined,
          onSelect: noop,
          onClose: undefined,
          onReorder: noop,
          canMove: () => false,
          onOpenMove: noop,
        }}
      />
      <LazyBoundary
        load={loadRegionTabMoveMenu}
        shareAcrossMounts
        pending={null}
        componentProps={{
          tab: TAB,
          regions: ['right'],
          anchor: { x: 0, y: 0, top: 0 },
          onMove: noop,
          onClose: noop,
        }}
      />
    </>,
  );
  await waitFor(
    () => {
      expect(
        view.getByRole('tab', { name: 'Warm', hidden: true }),
      ).toBeTruthy();
      expect(view.getByRole('menu', { hidden: true })).toBeTruthy();
    },
    { timeout: 60_000 },
  );
  view.unmount();
}
