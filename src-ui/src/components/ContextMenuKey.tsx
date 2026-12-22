import { useEffect } from 'react';
import { wantsNativeContextMenu } from '../lib/native-context-menu';

/**
 * macOS raises no `contextmenu` for the menu key or Shift+F10, as Windows and
 * Linux do, so an item's right-click menu had no keyboard route there. This
 * raises one on what is focused, once for the whole app: whatever answers a
 * right-click answers the key. A field or a terminal keeps the key, and a
 * control that already handled it is left alone.
 */
function raiseContextMenu(event: KeyboardEvent) {
  const { key, shiftKey, target } = event;
  if (
    !target ||
    event.defaultPrevented ||
    !(key === 'ContextMenu' || (shiftKey && key === 'F10')) ||
    wantsNativeContextMenu({
      shiftKey: false,
      button: 0,
      target,
      clientX: 0,
      clientY: 0,
    })
  )
    return;
  target.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
  );
}

export function ContextMenuKey() {
  useEffect(() => {
    if (!navigator.platform.startsWith('Mac')) return;
    document.addEventListener('keydown', raiseContextMenu);
    return () => document.removeEventListener('keydown', raiseContextMenu);
  }, []);
  return null;
}
