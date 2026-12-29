/**
 * Opens the reader of this browser's saved copies from the Station menu. The
 * reader lives outside the access gate (`OfflineReadingBoundary`), above
 * everything the menu could reach through React.
 */
const OPEN = 'station:read-saved-copies';

export function openOfflineReader() {
  window.dispatchEvent(new Event(OPEN));
}

export function onOpenOfflineReader(listener: () => void) {
  window.addEventListener(OPEN, listener);
  return () => window.removeEventListener(OPEN, listener);
}
