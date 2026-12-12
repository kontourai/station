import { useSyncExternalStore } from 'react';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { developerFeatures } from './developer-features';

export function useSheetGesturesPreview(): boolean {
  return developerFeatures(
    useSyncExternalStore(
      deviceSettingsStore.subscribe,
      deviceSettingsStore.getSnapshot,
      deviceSettingsStore.getSnapshot,
    ),
  ).sheetGestures;
}
