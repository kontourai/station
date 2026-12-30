import { useLayoutEffect } from 'react';
import { useRegionModel } from '../../contexts/RegionModelContext';

/** For model tests that stand in for the region renderer and inspect its input. */
export function RegionSurfaceHost() {
  const { registerRegionSurfaceHost } = useRegionModel();
  useLayoutEffect(
    () => registerRegionSurfaceHost(),
    [registerRegionSurfaceHost],
  );
  return null;
}
