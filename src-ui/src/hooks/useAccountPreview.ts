import { useSyncExternalStore } from 'react';
import { deviceSettingsStore } from '../lib/device-settings-store';

function enabled() {
  return (
    deviceSettingsStore.get('developerToolsEnabled') &&
    deviceSettingsStore.get('experimentalAccountEnabled') === true
  );
}

export function useAccountPreview() {
  return useSyncExternalStore(deviceSettingsStore.subscribe, enabled, enabled);
}
