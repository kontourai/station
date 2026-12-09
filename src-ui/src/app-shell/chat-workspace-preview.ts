import { createContext, useContext } from 'react';
import type { InboxPanelControllerOptions } from '../components/chat-dock/useInboxPanelController';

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
export const ChatWorkspaceStatusContext =
  createContext<InboxPanelControllerOptions['status']>(undefined);

export function useChatWorkspacePreview() {
  return useContext(ChatWorkspacePreviewContext);
}
