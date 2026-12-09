import type { InboxStatusFilter } from '@kontourai/station-contracts/device-settings';
import { createContext, useContext } from 'react';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../contexts/DeviceSettingsContext';

export const MIN_SIDE_DOCK_WIDTH = 280;
export const MAX_SIDE_DOCK_WIDTH_FRACTION = 0.6;

export interface ChatWorkspacePreview {
  enabled: boolean;
  foldLeft: boolean;
  foldRight: boolean;
  foldSidebar: boolean;
  spanDock: boolean;
  workspaceWidth: number;
  leftWidthLimit?: number;
  rightWidthLimit?: number;
}

export const DEFAULT_CHAT_WORKSPACE_PREVIEW: ChatWorkspacePreview = {
  enabled: false,
  foldLeft: false,
  foldRight: false,
  foldSidebar: false,
  spanDock: false,
  workspaceWidth: 0,
};

export const ChatWorkspacePreviewContext = createContext(
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
);
export function useChatWorkspacePreview() {
  return useContext(ChatWorkspacePreviewContext);
}

export function useChatWorkspaceStatus() {
  const { chatWorkspaceStatus } = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  return {
    statusFilter: chatWorkspaceStatus,
    setStatusFilter: (status: InboxStatusFilter) =>
      setDeviceSetting('chatWorkspaceStatus', status),
  };
}
