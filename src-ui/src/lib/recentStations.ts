// The header and recovery screen need the last Station IDs on startup.
// Keep the switcher’s network probes and row rendering out of that path.
const RECENT_KEY = 'station.switcher.recent';
const RECENT_LIMIT = 20;

/** Saved Station ids, most recently used first. */
export function readRecentStations(): string[] {
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(RECENT_KEY) ?? '[]',
    );
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string')
      : [];
  } catch {
    return [];
  }
}

export function recordStationUse(id: string): void {
  const recent = [id, ...readRecentStations().filter((item) => item !== id)];
  try {
    window.localStorage.setItem(
      RECENT_KEY,
      JSON.stringify(recent.slice(0, RECENT_LIMIT)),
    );
  } catch {
    // Ordering is a convenience; a full or blocked storage keeps saved order.
  }
}
