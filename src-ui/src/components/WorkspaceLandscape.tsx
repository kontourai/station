import { useSyncExternalStore } from 'react';
import {
  getCustomAppearanceSnapshot,
  subscribePresentation,
} from '../lib/custom-appearance/presentation';
import { StationLandscape } from './StationLandscape';

export default function WorkspaceLandscape() {
  const { previewing, active } = useSyncExternalStore(
    subscribePresentation,
    getCustomAppearanceSnapshot,
  );
  return (
    <div className="workspace-landscape" aria-hidden="true">
      <StationLandscape scene={(previewing ?? active)?.visual?.scene} />
    </div>
  );
}
