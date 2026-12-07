import type { RefObject } from 'react';
import { createContext, useContext, useLayoutEffect, useState } from 'react';
import { useDeviceSettings } from '../contexts/DeviceSettingsContext';
import { useRegionModelOptional } from '../contexts/RegionModelContext';
import { useIsMobile } from '../hooks/useIsMobile';

const MIN_CENTER_WIDTH = 480;
const RAIL_WIDTH = 44;
const SIDEBAR_WIDTH = 216;

interface ChatWorkspacePreview {
  enabled: boolean;
  foldLeft: boolean;
  foldRight: boolean;
  foldSidebar: boolean;
  spanDock: boolean;
  workspaceWidth: number;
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
  const sideWidth = (region: SideRegion) =>
    region.visible ? Math.min(region.size, width * 0.6) : 0;
  const leftWidth = sideWidth(left);
  const rightWidth = sideWidth(right);
  const savedSidebarWidth = Math.min(
    settings.projectSidebarWidth ?? SIDEBAR_WIDTH,
    Math.max(180, Math.min(480, width * 0.4)),
  );
  const sidebarWidth = settings.projectSidebarCollapsed
    ? RAIL_WIDTH
    : savedSidebarWidth;
  let center = width - sidebarWidth - leftWidth - rightWidth;
  const foldLeft =
    center < MIN_CENTER_WIDTH && leftWidth > RAIL_WIDTH && !left.maximized;
  if (foldLeft) center += leftWidth - RAIL_WIDTH;
  const foldRight =
    center < MIN_CENTER_WIDTH && rightWidth > RAIL_WIDTH && !right.maximized;
  if (foldRight) center += rightWidth - RAIL_WIDTH;
  const foldSidebar =
    center < MIN_CENTER_WIDTH && !settings.projectSidebarCollapsed;
  if (foldSidebar) center += sidebarWidth - RAIL_WIDTH;
  return {
    enabled: true,
    foldLeft,
    foldRight,
    foldSidebar,
    spanDock: center < MIN_CENTER_WIDTH,
    workspaceWidth: width - (foldSidebar ? RAIL_WIDTH : sidebarWidth),
  };
}
