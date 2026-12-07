import { useEffect } from 'react';
import { KERNEL_RESERVED_SHORTCUTS } from '../../contexts/kernelReservedShortcuts';
import { usePlatformProfile } from '../PlatformProfileContext';

export function DesktopWindowShortcuts() {
  const { isTauri, isDesktop, target, channel, isDevBuild } =
    usePlatformProfile();
  const enabled =
    isTauri && isDesktop && (target === 'windows' || target === 'linux');
  const devTools = channel === 'nightly' || isDevBuild;

  useEffect(() => {
    if (!enabled) return;

    function onKeyDown(event: KeyboardEvent) {
      if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing)
        return;
      const key = event.key.toLowerCase();
      const quit =
        key === KERNEL_RESERVED_SHORTCUTS.desktopQuit.binding.key &&
        !event.shiftKey;
      const inspect = devTools && key === 'i' && event.shiftKey;
      if (!quit && !inspect) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      void import('./desktopWindow')
        .then((desktop) =>
          quit ? desktop.quitStation() : desktop.openDesktopDevTools(),
        )
        .catch((error: unknown) => console.error(error));
    }

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [enabled, devTools]);

  return null;
}
