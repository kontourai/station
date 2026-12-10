import type { DeviceSettings } from '@kontourai/station-contracts/device-settings';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { isRecord } from '../../utils/isRecord';

function readPath(value: unknown, path: readonly string[]): unknown {
  if (path.length === 0) return value;
  const [step, ...rest] = path;
  return isRecord(value) && Object.hasOwn(value, step)
    ? readPath(value[step], rest)
    : undefined;
}

const REMOVE = Symbol('remove preference');

function updatePath(
  value: unknown,
  [step, ...rest]: readonly string[],
  next: unknown,
): unknown {
  const record = isRecord(value) ? value : {};
  if (rest.length === 0 && next === REMOVE) {
    const updated = { ...record };
    delete updated[step];
    return updated;
  }
  return {
    ...record,
    [step]: rest.length ? updatePath(record[step], rest, next) : next,
  };
}

export function useDevicePreference(
  key: keyof DeviceSettings,
  path: readonly string[],
  defaultValue: unknown,
) {
  const settings = useDeviceSettings();
  const { setDeviceSetting, resetDeviceSetting } = useDeviceSettingsActions();
  return {
    value: readPath(settings[key], path) ?? defaultValue,
    write(value: unknown) {
      if (path.length === 0)
        setDeviceSetting(key, value as DeviceSettings[typeof key]);
      else
        deviceSettingsStore.update(
          key,
          (current) =>
            updatePath(current, path, value) as DeviceSettings[typeof key],
        );
    },
    reset() {
      if (path.length === 0) resetDeviceSetting(key);
      else
        deviceSettingsStore.update(
          key,
          (current) =>
            updatePath(
              current,
              path,
              defaultValue,
            ) as DeviceSettings[typeof key],
        );
    },
  };
}
