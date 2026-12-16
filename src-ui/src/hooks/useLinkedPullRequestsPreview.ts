import { useSyncExternalStore } from 'react';
import { deviceSettingsStore } from '../lib/device-settings-store';

function enabled() {
  return (
    deviceSettingsStore.get('developerToolsEnabled') &&
    deviceSettingsStore.get('experimentalLinkedPullRequestsEnabled') === true
  );
}

/** The device-only Linked pull requests preview: Developer tools and its own switch. */
export function useLinkedPullRequestsPreview() {
  return useSyncExternalStore(deviceSettingsStore.subscribe, enabled, enabled);
}
