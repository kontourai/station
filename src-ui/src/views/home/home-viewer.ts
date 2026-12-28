import { useEffect } from 'react';
import type { settingsStationAccess } from '../settings/SettingsStationAccess';

type Viewer = NonNullable<ReturnType<typeof settingsStationAccess>>;

const key = (apiBase: string) => `station.home-viewer.v1:${apiBase}`;

function lastViewer(apiBase: string): Viewer | undefined {
  try {
    const kept = localStorage.getItem(key(apiBase));
    return kept === 'Owner' || kept === 'Member' ? kept : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whose Home to show. Station says who is looking, but not while it can't be
 * reached or refuses a sign-in that ran out. Then it is the Home this device
 * showed last: an invited person never gets the owner's, without its content.
 * It only picks the page; what anybody may read is Station's to decide.
 */
export function useHomeViewer(
  apiBase: string,
  seen: Viewer | undefined,
): Viewer | undefined {
  useEffect(() => {
    if (!seen) return;
    try {
      localStorage.setItem(key(apiBase), seen);
    } catch {
      // Without it the owner's Home stands there, as on a first visit.
    }
  }, [apiBase, seen]);
  return seen ?? lastViewer(apiBase);
}
