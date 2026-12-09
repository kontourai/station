import type { InboxStatusFilter } from '@kontourai/station-contracts/device-settings';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';

export function useChatWorkspaceStatus() {
  const { inboxStatus } = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  return {
    statusFilter: inboxStatus,
    setStatusFilter: (status: InboxStatusFilter) =>
      setDeviceSetting('inboxStatus', status),
  };
}
