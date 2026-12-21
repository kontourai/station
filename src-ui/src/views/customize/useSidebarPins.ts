import { useMemo } from 'react';
import {
  APP_DESTINATION_REGISTRY,
  type CustomizeNavEntry,
} from '../../app-shell/destination-registry';
import { getPathForView } from '../../app-shell/routing';
import { useAccountPreferences } from '../../contexts/AccountPreferencesContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useLocale } from '../../i18n/LocaleContext';

const NO_PINS: readonly string[] = [];

export type SidebarPin = Pick<CustomizeNavEntry, 'id' | 'route' | 'label'> & {
  orbitId?: string;
};

/** Read sidebar rows without loading pin editing and account error handling on Home. */
export function useSidebarPins() {
  const locale = useLocale();
  const account = useAccountPreferences();
  const flags = useSurfaceVisibilityFlags();
  const list =
    account.status === 'account'
      ? account.data?.values.customizePins
      : undefined;
  const stored = list ?? NO_PINS;
  const pinned = useMemo<readonly SidebarPin[]>(() => {
    const entries = APP_DESTINATION_REGISTRY.resolveCustomizePins(
      stored,
      flags,
    ).map((entry) => ({ ...entry, label: locale.builtIn(entry.label) }));
    if (!flags.has('standing-agents')) return entries;
    // Preferences store only opaque ids. Resolve names from this person's
    // current Station inventory in the lazy sidebar, never from a saved label.
    const pins: SidebarPin[] = [...entries];
    for (const id of new Set(stored)) {
      const orbitId =
        /^orbit-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.exec(id)?.[1];
      if (!orbitId) continue;
      const route = getPathForView({ type: 'standing-agents', orbitId });
      if (route)
        pins.push({ id, orbitId, route, label: 'Orbit agent unavailable' });
    }
    return pins;
  }, [stored, flags, locale]);
  return {
    account,
    list,
    stored,
    pinned,
    orbitEnabled: flags.has('standing-agents'),
  };
}
