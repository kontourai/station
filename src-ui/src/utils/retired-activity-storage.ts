// Private to this one-way migration; callers cannot supply storage keys.
const LEGACY_PREFIXES = [
  'station:activity-review:v1:',
  // Copies of shown pop-ups, for a list that is gone.
  'station:toast-recall:v1:',
];

export function purgeRetiredActivityStorage(): void {
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (LEGACY_PREFIXES.some((prefix) => key.startsWith(prefix)))
        window.localStorage.removeItem(key);
    }
  } catch {
    // Storage can be unavailable; the retired pane is never mounted.
  }
}
