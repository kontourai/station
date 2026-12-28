import { useSyncExternalStore } from 'react';
import {
  getCustomAppearanceSnapshot,
  subscribePresentation,
} from '../lib/custom-appearance/presentation';
import { LazyBoundary } from './LazyBoundary';

const loadLandscape = () => import('./WorkspaceLandscape');

/** One canvas for the page, and one shared by all columns of each visible dock. */
export function LandscapeSlot() {
  const { active, previewing, safe } = useSyncExternalStore(
    subscribePresentation,
    getCustomAppearanceSnapshot,
  );
  if (safe || !(previewing ?? active)?.visual?.landscape) return null;
  return (
    <LazyBoundary
      load={loadLandscape}
      componentProps={{}}
      pending={null}
      unavailable={() => null}
    />
  );
}
