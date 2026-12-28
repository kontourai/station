import { deviceSettingsStore } from './device-settings-store';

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
