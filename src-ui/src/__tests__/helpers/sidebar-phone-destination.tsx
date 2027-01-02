import { act, screen } from '@testing-library/react';
import { useLayoutEffect, useState } from 'react';
import { expect, type Mock } from 'vitest';
import type { OpenInRegionOutcome } from '../../contexts/RegionModelContext';
import {
  DEFAULT_DEVICE_REGION_ARRANGEMENT,
  placeSurface,
  type RegionId,
} from '../../regions/region-model';

/** Use the phone's explicit placement rule and render the selected pane only. */
export function PhoneDestination({ open }: { open: Mock }) {
  const [regions, setRegions] = useState(DEFAULT_DEVICE_REGION_ARRANGEMENT);
  useLayoutEffect(() => {
    open.mockImplementation(
      (
        surfaceId: string,
        { region }: { region: RegionId },
      ): OpenInRegionOutcome => {
        const next = placeSurface(regions, surfaceId, region);
        if (next[region].occupant !== surfaceId)
          return { ok: false, reason: 'refused' };
        setRegions(next);
        return { ok: true, region, surfaceId, existing: false };
      },
    );
    return () => {
      open.mockReset();
    };
  }, [open, regions]);
  return (
    <main className="app__main">
      {regions.bottom.visible && regions.bottom.occupant && (
        <button type="button">{regions.bottom.occupant}</button>
      )}
    </main>
  );
}

export function openPhoneDrawer() {
  act(() => {
    window.dispatchEvent(new CustomEvent('toggle-sidebar'));
  });
  expect(screen.getByRole('main').hasAttribute('inert')).toBe(true);
}

export function expectPhoneDestination(surfaceId: string) {
  const pane = screen.getByRole('button', { name: surfaceId });
  expect(pane.closest('[inert]')).toBeNull();
  expect(document.querySelector('.sidebar-backdrop')).toBeNull();
  expect(
    screen.queryByRole('navigation', { name: 'Mobile navigation' }),
  ).toBeNull();
  pane.focus();
  expect(document.activeElement).toBe(pane);
}
