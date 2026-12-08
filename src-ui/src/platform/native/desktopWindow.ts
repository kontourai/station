import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';

export function quitStation(): Promise<void> {
  return invoke('station_desktop_quit');
}

export function openDesktopDevTools(): Promise<void> {
  return invoke('station_desktop_open_devtools');
}

export function getCaptionWindow() {
  return getCurrentWindow();
}

type MaximizeHitTargetState = 'idle' | 'hover' | 'pressed' | 'activate';

export function listenForMaximizeHitTarget(
  handle: (state: MaximizeHitTargetState) => void,
) {
  return getCurrentWebview().listen<unknown>(
    'station://windows-maximize-hit-target',
    ({ payload }) => {
      if (
        payload === 'idle' ||
        payload === 'hover' ||
        payload === 'pressed' ||
        payload === 'activate'
      ) {
        handle(payload);
      }
    },
  );
}

export function setMaximizeHitTarget(
  button: HTMLButtonElement | null,
  ratio = window.devicePixelRatio,
) {
  if (!button) {
    return invoke('station_windows_maximize_hit_target', { bounds: null });
  }
  const rect = button.getBoundingClientRect();
  return invoke('station_windows_maximize_hit_target', {
    bounds: {
      right: Math.round(
        (document.documentElement.clientWidth - rect.right) * ratio,
      ),
      top: Math.round(rect.top * ratio),
      width: Math.round(rect.width * ratio),
      height: Math.round(rect.height * ratio),
    },
  });
}
