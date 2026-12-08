import type { RefObject } from 'react';
import { createContext, useContext, useLayoutEffect, useState } from 'react';
import type { InboxPanelControllerOptions } from '../components/chat-dock/useInboxPanelController';
import { useDeviceSettings } from '../contexts/DeviceSettingsContext';
import { useRegionModelOptional } from '../contexts/RegionModelContext';
import { useIsMobile } from '../hooks/useIsMobile';

const MIN_CENTER_WIDTH = 480;
export const MIN_SIDE_DOCK_WIDTH = 280;
export const MAX_SIDE_DOCK_WIDTH_FRACTION = 0.6;
const RAIL_WIDTH = 44;
const SIDEBAR_WIDTH = 216;

interface ChatWorkspacePreview {
  enabled: boolean;
  foldLeft: boolean;
  foldRight: boolean;
  foldSidebar: boolean;
  spanDock: boolean;
  workspaceWidth: number;
  leftWidthLimit?: number;
  rightWidthLimit?: number;
}

const disabled: ChatWorkspacePreview = {
  enabled: false,
  foldLeft: false,
  foldRight: false,
  foldSidebar: false,
  spanDock: false,
  workspaceWidth: 0,
};

export const ChatWorkspacePreviewContext = createContext(disabled);
export const ChatWorkspaceStatusContext =
  createContext<InboxPanelControllerOptions['status']>(undefined);

export function useChatWorkspacePreview() {
  return useContext(ChatWorkspacePreviewContext);
}

export function useChatWorkspaceGeometry(
  enabled: boolean,
  root: RefObject<HTMLElement | null>,
): ChatWorkspacePreview {
  const mobile = useIsMobile();
  const model = useRegionModelOptional();
  const settings = useDeviceSettings();
  const [width, setWidth] = useState(() => window.innerWidth);
  useLayoutEffect(() => {
    const element = root.current;
    if (!enabled || mobile || !element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, mobile, root]);
  if (!enabled || mobile || !model) return { ...disabled, enabled };

  return resolveChatWorkspaceGeometry(width, model.regions, settings);
}

type SideRegion = { size: number; visible: boolean; maximized: boolean };

export function resolveChatWorkspaceGeometry(
  width: number,
  { left, right }: { left: SideRegion; right: SideRegion },
  settings: {
    projectSidebarWidth: number | null;
    projectSidebarCollapsed: boolean;
  },
): ChatWorkspacePreview {
  const savedSidebarWidth = Math.min(
    settings.projectSidebarWidth ?? SIDEBAR_WIDTH,
    Math.max(180, Math.min(480, width * 0.4)),
  );
  const sidebarWidth = settings.projectSidebarCollapsed
    ? RAIL_WIDTH
    : savedSidebarWidth;
  const leftMinimum = left.visible ? MIN_SIDE_DOCK_WIDTH : 0;
  const rightMinimum = right.visible ? MIN_SIDE_DOCK_WIDTH : 0;
  let center = width - sidebarWidth - leftMinimum - rightMinimum;
  const foldLeft = center < MIN_CENTER_WIDTH && left.visible && !left.maximized;
  if (foldLeft) center += leftMinimum - RAIL_WIDTH;
  const foldRight =
    center < MIN_CENTER_WIDTH && right.visible && !right.maximized;
  if (foldRight) center += rightMinimum - RAIL_WIDTH;
  const foldSidebar =
    center < MIN_CENTER_WIDTH && !settings.projectSidebarCollapsed;
  if (foldSidebar) center += sidebarWidth - RAIL_WIDTH;
  const workspaceWidth = width - (foldSidebar ? RAIL_WIDTH : sidebarWidth);
  const sideBudget = workspaceWidth - MIN_CENTER_WIDTH;
  const widthLimit = (available: number) =>
    Math.max(
      MIN_SIDE_DOCK_WIDTH,
      Math.min(available, workspaceWidth * MAX_SIDE_DOCK_WIDTH_FRACTION),
    );
  const rightWidth = right.visible
    ? foldRight
      ? RAIL_WIDTH
      : Math.min(
          Math.max(rightMinimum, right.size),
          widthLimit(sideBudget - (foldLeft ? RAIL_WIDTH : leftMinimum)),
        )
    : 0;
  const leftWidthLimit = widthLimit(sideBudget - rightWidth);
  const leftWidth = left.visible
    ? foldLeft
      ? RAIL_WIDTH
      : Math.min(Math.max(leftMinimum, left.size), leftWidthLimit)
    : 0;
  return {
    enabled: true,
    foldLeft,
    foldRight,
    foldSidebar,
    spanDock: center < MIN_CENTER_WIDTH,
    workspaceWidth,
    leftWidthLimit,
    rightWidthLimit: widthLimit(sideBudget - leftWidth),
  };
}
