import type { DeviceSettings } from '@kontourai/station-contracts/device-settings';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import { deviceSettingsStore } from '../../lib/device-settings-store';

const fields = [
  ['subagents', 'Subagents'],
  ['pullRequests', 'Pull requests'],
  ['issues', 'Issues'],
  ['browserTabs', 'Browser tabs'],
  ['engine', 'Engine'],
] as const satisfies ReadonlyArray<
  readonly [keyof DeviceSettings['chatRowDetails'], string]
>;

export function useChatRowDetails() {
  return useDeviceSettings().chatRowDetails;
}

export function useChatRowDetailActions() {
  const details = useChatRowDetails();
  return fields.map(([key, label], index) => ({
    key,
    label,
    checked: details[key],
    heading: index === 0 ? 'Row details' : undefined,
    separatorBefore: index === 0,
    onSelect: () =>
      deviceSettingsStore.update('chatRowDetails', (current) => ({
        ...current,
        [key]: !current[key],
      })),
  }));
}
