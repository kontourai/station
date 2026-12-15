import { deviceSettingsStore } from './device-settings-store';

// Identity and usage have different scopes. Keep their serialized snapshots
// independent so editing one never overwrites another account's preferences.
export function readDisplay(key: string) {
  return deviceSettingsStore.get('accountDisplay')?.[key] ?? null;
}

export function saveDisplay(key: string, value: unknown) {
  deviceSettingsStore.update('accountDisplay', (current) => ({
    ...current,
    [key]: JSON.stringify(value),
  }));
  return !deviceSettingsStore.isPersistenceFailed();
}
