import { captureReturnFocus } from '@kontourai/station-shared/return-focus';
import { useEffect, useState } from 'react';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { useIsMobile } from '../../hooks/useIsMobile';

// Re-exported from the shared hook so existing importers of this module's
// `useIsMobile` keep working (the inline copy was unified into the shared hook).
export { useIsMobile };

export function useProjectSidebarState() {
  const isMobile = useIsMobile();
  const { enabled: chatWorkspace, foldSidebar } = useChatWorkspacePreview();
  // Persisted via the device-settings store (archive#settings-revamp slice
  // 2 — previously its own raw `station-sidebar-collapsed` localStorage
  // key). Defaults to expanded so the labels are visible on first run — an
  // unlabeled icon-only rail is hard to navigate.
  const { projectSidebarCollapsed: collapsed, sidebarSections } =
    useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  // A null chain means closed. Even an opener with no surviving ancestors
  // can open the drawer and use the shared landmark fallback on close.
  const [mobileOpener, setMobileOpener] = useState<HTMLElement[] | null>(null);

  useEffect(() => {
    const handler = (event: Event) => {
      if (!isMobile) {
        if (!foldSidebar)
          setDeviceSetting('projectSidebarCollapsed', !collapsed);
        return;
      }
      // Capture during the event, before the opening render can replace
      // the toolbar and detach the trigger from its ancestors.
      const trigger = event instanceof CustomEvent && event.detail?.trigger;
      const chain = captureReturnFocus(
        trigger instanceof HTMLElement ? trigger : undefined,
      );
      setMobileOpener((current) => (current ? null : chain));
    };
    window.addEventListener('toggle-sidebar', handler);
    return () => window.removeEventListener('toggle-sidebar', handler);
  }, [isMobile, collapsed, foldSidebar, setDeviceSetting]);

  return {
    effectiveCollapsed: foldSidebar || (isMobile ? !mobileOpener : collapsed),
    chatWorkspace,
    sidebarSections,
    isMobile,
    mobileOpener,
    closeMobile: () => setMobileOpener(null),
  };
}
