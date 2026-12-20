import type { DeviceSettings } from '@kontourai/station-contracts/device-settings';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { ActionOverflowMenu } from '../ActionOverflowMenu';
import { SettingsGlyph } from '../icons/Glyph';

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

export function useChatRowDetailActions() {
  const details = useChatRowDetails();
  return details
    ? fields.map(([key, label], index) => ({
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
      }))
    : [];
}

export function ChatRowDetailsMenu() {
  const actions = useChatRowDetailActions();
  return actions.length > 0 ? (
    <ActionOverflowMenu
      label="Row details"
      triggerGlyph={<SettingsGlyph />}
      actions={actions}
    />
  ) : null;
}
