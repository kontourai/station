import { createContext, useContext } from 'react';

export const MIN_SIDE_DOCK_WIDTH = 280;
export const MAX_SIDE_DOCK_WIDTH_FRACTION = 0.6;

export interface ChatWorkspacePreview {
  enabled: boolean;
  bookPanels?: boolean;
  foldLeft: boolean;
  foldRight: boolean;
  foldSidebar: boolean;
  spanDock: boolean;
  workspaceWidth: number;
  /** What the side panels leave of it for the page between them. */
  pageWidth?: number;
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
