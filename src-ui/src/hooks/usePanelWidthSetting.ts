import { useCallback, useState } from 'react';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../contexts/DeviceSettingsContext';

/**
 * A panel's width as `ResizeEdge` drives it, saved the way the dock's own
 * sizes are: one device-scoped setting, written when a drag or key press
 * commits, never per frame. A drag shows its live width from local state, so
 * the settings store and every subscriber to it see one write per gesture.
 *
 * `null` in the store means "the stylesheet's default"; committing the default
 * width clears the setting rather than pinning a number that would stop
 * following a window-relative default.
 */
export function usePanelWidthSetting(defaultSize: number) {
  const stored = useDeviceSettings().projectSidebarWidth;
  const { setDeviceSetting } = useDeviceSettingsActions();
  const [live, setLive] = useState<number | null>(null);
  const onCommit = useCallback(
    (px: number) => {
      setLive(null);
      const next = Math.round(px);
      setDeviceSetting(
        'projectSidebarWidth',
        next === Math.round(defaultSize) ? null : next,
      );
    },
    [defaultSize, setDeviceSetting],
  );
  const width = live ?? stored;
  return {
    /** The width to apply, or `null` while the default applies. */
    width,
    /** The width for the separator's value: the applied one, else the default. */
    size: width ?? defaultSize,
    onResize: setLive,
    onCommit,
  };
}
