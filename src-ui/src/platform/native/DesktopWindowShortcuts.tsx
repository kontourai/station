import { useEffect } from 'react';
import { KERNEL_RESERVED_SHORTCUTS } from '../../contexts/kernelReservedShortcuts';
import { useKeyboardShortcut } from '../../hooks/useKeyboardShortcut';
import { usePlatformProfile } from '../PlatformProfileContext';

export function DesktopWindowShortcuts() {
  const { isTauri, isDesktop, target, channel, isDevBuild } =
    usePlatformProfile();
  const quit = KERNEL_RESERVED_SHORTCUTS.desktopQuit;
  const desktopQuit =
    isTauri && isDesktop && (target === 'windows' || target === 'linux');
  const linuxDevTools =
    isTauri &&
    isDesktop &&
    target === 'linux' &&
    (channel === 'nightly' || isDevBuild);

  useKeyboardShortcut(
    quit.id,
    quit.binding.key,
    [...quit.binding.modifiers],
    'Quit Station',
    () => {
      void import('./desktopWindow')
        .then(({ quitStation }) => quitStation())
        .catch(console.error);
    },
    desktopQuit,
  );

  useEffect(() => {
    if (!linuxDevTools) return;
    function onKeyDown(event: KeyboardEvent) {
      if (
        !event.ctrlKey ||
        !event.shiftKey ||
        event.altKey ||
        event.metaKey ||
        event.isComposing ||
        event.key.toLowerCase() !== 'i'
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      void import('./desktopWindow')
        .then(({ openDesktopDevTools }) => openDesktopDevTools())
        .catch(console.error);
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [linuxDevTools]);

  return null;
}
