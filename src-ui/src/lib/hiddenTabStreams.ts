import { setSseRelease } from '@kontourai/station-sdk/client';
import { idleAfterFirstView } from '../app-shell/after-home-paint';
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from './documentVisibility';

/**
 * The part of the hidden-tab rules (`hiddenTabRules.ts`) that the first load
 * needs. The rules follow after the first view, or when the tab is hidden.
 */
const holds = new Set<() => boolean>();

/** Keep this tab's streams while `busy` answers true. Each owner adds its own. */
export function holdTabStreamsWhile(busy: () => boolean): () => void {
  holds.add(busy);
  return () => {
    holds.delete(busy);
  };
}

export const tabIsBusy = () => [...holds].some((busy) => busy());

export function installHiddenTabStreamRelease(): () => void {
  let stop: (() => void) | undefined;
  let ended = false;
  const start = () =>
    import('./hiddenTabRules').then(
      ({ startHiddenTabRules }) => {
        if (!ended) stop ??= startHiddenTabRules(tabIsBusy);
        unsubscribe();
      },
      // Without the rules a tab stays connected, as it always was.
      () => setSseRelease('none'),
    );
  // Several tabs opened at once can use up the browser's connections, and then
  // the rules could not load. So a hidden tab lets go before it asks for them.
  const letGo = () => {
    if (stop) return;
    const visible = isDocumentVisible();
    setSseRelease(visible || tabIsBusy() ? 'none' : 'all');
    if (!visible) void start();
  };
  const unsubscribe = subscribeDocumentVisibility(letGo);
  const cancel = idleAfterFirstView(() => void start());
  letGo();
  return () => {
    ended = true;
    unsubscribe();
    cancel();
    stop?.();
  };
}
