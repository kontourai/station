import { useEffect, useEffectEvent } from 'react';

/** Hardware controls belong only to an explicitly started, foreground call. */
export function useCallKeys(
  active: boolean,
  toggle: () => void,
  end: () => void,
) {
  const changeMic = useEffectEvent(() => toggle());
  const hangUp = useEffectEvent(() => end());
  useEffect(() => {
    if (!active) return;
    const keys = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        document.hidden
      )
        return;
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey)
        return;
      if (event.code === 'KeyM') {
        event.preventDefault();
        changeMic();
      }
    };
    window.addEventListener('keydown', keys);
    // Calling actions are newer than the DOM declarations in this workspace.
    const media = navigator.mediaSession;
    const installed: string[] = [];
    if (media) {
      for (const action of ['togglemicrophone', 'hangup'] as const) {
        try {
          media.setActionHandler(action as MediaSessionAction, () => {
            if (action === 'hangup') hangUp();
            else if (!document.hidden) changeMic();
          });
          installed.push(action);
        } catch {
          // Media Session support varies by action and browser.
        }
      }
    }
    return () => {
      window.removeEventListener('keydown', keys);
      for (const action of installed)
        media?.setActionHandler(action as MediaSessionAction, null);
    };
  }, [active]);
}
