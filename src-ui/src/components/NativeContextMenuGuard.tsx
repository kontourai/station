import { useEffect, useState } from 'react';
import type { ContextMenuPoint } from '../hooks/useContextMenuGesture';
import { useCopyToClipboardToast } from '../hooks/useCopyToClipboardToast';
import { wantsNativeContextMenu } from '../lib/native-context-menu';
import { hasTauriRuntime } from '../platform/native';
import { ContextMenu } from './ContextMenu';

/**
 * Links the app's own menu can act on: the ones a copy is useful for. Not the
 * app's own pages: on Windows and Android the Tauri origin is itself
 * `http://tauri.localhost`, and a copied link into it opens nothing anywhere
 * else.
 */
function isWebLink(anchor: HTMLAnchorElement): boolean {
  return (
    (anchor.protocol === 'http:' || anchor.protocol === 'https:') &&
    anchor.origin !== window.location.origin
  );
}

/** Chromium reports a `contextmenu` from a finger or pen as a touch pointer. */
function isTouchHold(event: MouseEvent): boolean {
  const pointerType = (event as Partial<PointerEvent>).pointerType;
  return pointerType === 'touch' || pointerType === 'pen';
}

/**
 * The desktop and mobile apps' answer to the WebView's own context menu.
 *
 * In a browser tab that menu is the browser's, and Station leaves it alone. In
 * the Tauri app it is the WebView's: page commands such as Reload (which drops
 * a running chat's stream and every unsaved draft in the window) and — in a nightly or
 * dev build, which ships the inspector — Inspect Element. None of those is a
 * command a user means to give the app, so a right-click that no control
 * claimed opens nothing here.
 *
 * What still reaches the native menu is the rule in `wantsNativeContextMenu`:
 * selected text, an editable field, and Shift+right-click, which is the
 * deliberate route to Inspect Element where the build has it. A touch hold
 * also stays the platform's, because on Android it is how text gets selected. A control that
 * opens its own menu prevents the event first, and this listener (bubble
 * phase, on the document, after React's root listener) leaves it alone.
 *
 * A web link gets a small menu of its own — Open link, Copy link — because the
 * WebView's link menu is the worst of the set: its Open Link navigates the app
 * window itself away from Station. "Open link" is a click on the anchor, so it
 * goes wherever a left-click on that link goes (a chat link's pane, the
 * system browser); there is no second routing rule to drift from the first.
 */
export function NativeContextMenuGuard() {
  const [linkMenu, setLinkMenu] = useState<{
    at: ContextMenuPoint;
    anchor: HTMLAnchorElement;
  } | null>(null);
  const copy = useCopyToClipboardToast();

  useEffect(() => {
    if (!hasTauriRuntime()) return;
    const onContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented || wantsNativeContextMenu(event)) return;
      const target = event.target;
      const anchor =
        target instanceof Element
          ? target.closest<HTMLAnchorElement>('a[href]')
          : null;
      const webLink = anchor && isWebLink(anchor) ? anchor : null;
      // Android's WebView fires this event for a long-press before it selects
      // the word under the finger, and a prevented event cancels that
      // selection. A touch hold has no Reload or Inspect menu to keep away, so
      // it stays the platform's: text selection and its toolbar (Copy, Cite).
      if (!webLink && isTouchHold(event)) return;
      event.preventDefault();
      if (webLink) {
        setLinkMenu({
          at: { x: event.clientX, y: event.clientY },
          anchor: webLink,
        });
      }
    };
    document.addEventListener('contextmenu', onContextMenu);
    return () => document.removeEventListener('contextmenu', onContextMenu);
  }, []);

  if (!linkMenu) return null;
  const { anchor } = linkMenu;
  return (
    <ContextMenu
      at={linkMenu.at}
      origin={anchor}
      label="Link actions"
      onClose={() => setLinkMenu(null)}
      actions={[
        {
          key: 'open',
          label: 'Open link',
          onSelect: () => {
            if (anchor.isConnected) anchor.click();
          },
        },
        {
          key: 'copy',
          label: 'Copy link',
          onSelect: () => {
            void copy(anchor.href);
          },
        },
      ]}
    />
  );
}
