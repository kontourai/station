import type { DeviceSettings } from '@kontourai/station-contracts/device-settings';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { ActionOverflowMenu } from '../ActionOverflowMenu';
import { ArrowDownGlyph } from '../icons/Glyph';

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
  const { enabled } = useChatWorkspacePreview();
  const { chatRowDetails } = useDeviceSettings();
  return enabled ? chatRowDetails : undefined;
}

export function ChatRowDetailsMenu({
  details,
}: {
  details: DeviceSettings['chatRowDetails'];
}) {
  return (
    <ActionOverflowMenu
      label="Row details"
      triggerClassName="chat-row-details-trigger"
      triggerText="Row details"
      triggerGlyph={<ArrowDownGlyph />}
      actions={fields.map(([key, label]) => ({
        key,
        label,
        checked: details[key],
        onSelect: () =>
          deviceSettingsStore.update('chatRowDetails', (current) => ({
            ...current,
            [key]: !current[key],
          })),
      }))}
    />
  );
}
