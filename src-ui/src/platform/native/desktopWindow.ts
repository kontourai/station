import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';

export async function quitStation(): Promise<void> {
  try {
    await invoke('station_desktop_quit');
  } catch (error) {
    console.error(error);
    window.alert(
      'Could not save your background preference. Try quitting again.',
    );
  }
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

export function setMaximizeHitTarget(button: HTMLButtonElement | null) {
  if (!button) {
    return invoke('station_windows_maximize_hit_target', { bounds: null });
  }
  const rect = button.getBoundingClientRect();
  const ratio = window.devicePixelRatio;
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
