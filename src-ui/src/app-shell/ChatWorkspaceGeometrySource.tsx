import { type RefObject, useLayoutEffect, useMemo, useState } from 'react';
import { useDeviceSettings } from '../contexts/DeviceSettingsContext';
import { useRegionModelOptional } from '../contexts/RegionModelContext';
import { useCoarsePointer } from '../hooks/useCoarsePointer';
import {
  type ChatWorkspacePreview,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
  MAX_SIDE_DOCK_WIDTH_FRACTION,
  MIN_SIDE_DOCK_WIDTH,
} from './chat-workspace-preview';

const MIN_CENTER_WIDTH = 480;
const RAIL_WIDTH = 44;
const SIDEBAR_WIDTH = 216;

export default function ChatWorkspaceGeometrySource({
  root,
  book,
  onGeometry,
}: {
  book: { start: number; end: number } | null;
  root: RefObject<HTMLElement | null>;
  onGeometry: (geometry: ChatWorkspacePreview) => void;
}) {
  const regions = useRegionModelOptional()?.regions;
  const settings = useDeviceSettings();
  const touch = useCoarsePointer();
  const [width, setWidth] = useState(() => window.innerWidth);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);
  const geometry = useMemo(
    () =>
      regions
        ? {
            ...resolveChatWorkspaceGeometry(
              width,
              regions,
              settings,
              !!book ||
                (touch &&
                  regions.bottom.visible &&
                  regions.bottom.maximized &&
                  width < 1024),
            ),
            // Either side may carry the tool rail. The chat list can fold
            // away while the reader and a review pane stay open.
            bookPanels:
              !!book &&
              book.start >= 320 + RAIL_WIDTH &&
              book.end >= 320 + RAIL_WIDTH &&
              !regions.left.visible &&
              !regions.right.visible,
          }
        : { ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: true },
    [width, regions, settings, book, touch],
  );
  useLayoutEffect(() => onGeometry(geometry), [geometry, onGeometry]);
  return null;
}

type SideRegion = { size: number; visible: boolean; maximized: boolean };

export function resolveChatWorkspaceGeometry(
  width: number,
  { left, right }: { left: SideRegion; right: SideRegion },
  settings: {
    projectSidebarWidth: number | null;
    projectSidebarCollapsed: boolean;
  },
  preferRail = false,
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
    (preferRail || center < MIN_CENTER_WIDTH) &&
    !settings.projectSidebarCollapsed;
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
    pageWidth: workspaceWidth - leftWidth - rightWidth,
    leftWidthLimit,
    rightWidthLimit: widthLimit(sideBudget - leftWidth),
  };
}
