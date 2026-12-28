import { useSyncExternalStore } from 'react';
import { navigationStore } from '../../contexts/navigation-store';

function subscribeSearch(listener: () => void) {
  const unsubscribe = navigationStore.subscribe(listener);
  window.addEventListener('popstate', listener);
  return () => {
    unsubscribe();
    window.removeEventListener('popstate', listener);
  };
}

/** The live query string, for the Project page and the sidebar's rows. */
export function useProjectSearch() {
  return useSyncExternalStore(subscribeSearch, () => window.location.search);
}

/**
 * Whether the page is a Project's channels. Each Project's row in the sidebar
 * asks, so only the answer draws it again, not every change of the address.
 */
export function useInProjectRoom() {
  return useSyncExternalStore(
    subscribeSearch,
    () => new URLSearchParams(window.location.search).get('section') === 'room',
  );
}

export function projectPath(slug: string) {
  return `/projects/${encodeURIComponent(slug)}`;
}

/**
 * Open a Project's room at a channel (#4794, #4795): a pushed entry, so Back
 * returns to where the reader came from. A channel is its own room, so the
 * room's unsaved-send guard is asked first.
 */
export function openProjectRoom(slug: string, channelId: string | undefined) {
  navigationStore.runNavigationGuards(() =>
    navigationStore.navigate(projectPath(slug), {
      section: 'room',
      channel: channelId ?? null,
      thread: null,
    }),
  );
}

/** The Project's settings, from a room that may stand outside the app's shell. */
export function openProjectSettings(slug: string, section: string) {
  navigationStore.runNavigationGuards(() =>
    navigationStore.navigate(`${projectPath(slug)}/settings`, {
      section,
      channel: null,
      thread: null,
    }),
  );
}
