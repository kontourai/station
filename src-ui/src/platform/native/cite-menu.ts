/**
 * Placeholder for the native "Cite" selection-menu bridge. The native lane
 * replaces this module with the Tauri iOS/Android implementation; outside a
 * native shell every function is inert.
 */
export function hasNativeCiteMenu(): boolean {
  return false;
}

export function setNativeCiteAvailable(_available: boolean): void {}

export function subscribeNativeCite(_listener: () => void): () => void {
  return () => {};
}
