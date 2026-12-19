/**
 * The native text-selection **Cite** item on the mobile shells.
 *
 * The station-media-intake plugin adds a fixed Cite item to Android's
 * floating selection toolbar and to the iOS edit menu
 * (`src-desktop/plugins/media-intake`). The page owns every decision about
 * what is citable: it reports availability with {@link setNativeCiteAvailable}
 * and the shell shows the item only while that report is true, the webview is
 * on the bundled app origin and the selection is read-only. A tap dispatches
 * {@link NATIVE_CITE_EVENT} on `window`; listeners run before the shell closes
 * its menu, so `window.getSelection()` still holds the cited text.
 *
 * The plugin's init script defines {@link NATIVE_CITE_MENU_MARKER}, which is
 * how this module answers {@link hasNativeCiteMenu} synchronously. The marker
 * selects UI only; the availability command stays gated by the plugin's ACL,
 * which admits only the bundled app origin.
 */
import { invokeTauri } from './tauriInvoke';

/** Mirrors `SelectionCite.EVENT` (Android) and `SelectionCite.event` (iOS). */
export const NATIVE_CITE_EVENT = 'station:native-cite';
/** Defined by `src-desktop/plugins/media-intake/src/lib.rs`. */
export const NATIVE_CITE_MENU_MARKER = '__STATION_NATIVE_CITE_MENU__';
const SET_CITE_AVAILABLE = 'plugin:station-media-intake|set_cite_available';

/** The last value the shell accepted; `null` until one succeeds or after a failure. */
let reported: boolean | null = null;

/** True when this shell's native text-selection menu can show "Cite" (Tauri iOS/Android with the hook installed). */
export function hasNativeCiteMenu(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    Object.hasOwn(window, '__TAURI_INTERNALS__') &&
    Reflect.get(window, NATIVE_CITE_MENU_MARKER) === 1
  );
}

/** Tell the native shell whether the current DOM selection is citable. Cheap; called on settled selectionchange. No-op off native. */
export function setNativeCiteAvailable(available: boolean): void {
  if (!hasNativeCiteMenu() || reported === available) return;
  reported = available;
  invokeTauri<void>(SET_CITE_AVAILABLE, { available }).catch(
    (error: unknown) => {
      // Unknown again, so the next report is sent rather than deduplicated.
      if (reported === available) reported = null;
      console.warn('station: native Cite availability failed', error);
    },
  );
}

/** Subscribe to taps on the native "Cite" item. Returns unsubscribe. The page then reads window.getSelection(), which must still be live. */
export function subscribeNativeCite(listener: () => void): () => void {
  if (!hasNativeCiteMenu()) return () => {};
  const handle = () => listener();
  window.addEventListener(NATIVE_CITE_EVENT, handle);
  return () => window.removeEventListener(NATIVE_CITE_EVENT, handle);
}
