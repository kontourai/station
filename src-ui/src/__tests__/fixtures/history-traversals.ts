import { act } from '@testing-library/react';
import { vi } from 'vitest';
import { withoutDialogStamps } from '../../components/dialog-history';

/** Compare entry data independently of the dialog layer's stamps. */
export function entryState(state: unknown): unknown {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return state;
  const rest = withoutDialogStamps(state as Record<string, unknown>);
  return Object.keys(rest).length > 0 ? rest : null;
}

/**
 * Lets every history traversal already queued land. jsdom runs `history.back()`
 * as two chained 0ms tasks (the delta is resolved in the first, the entry
 * applied in the second), so each yield below is a task turn, not a wait for
 * time to pass; four covers a traversal started by the traversal's own
 * popstate handler as well.
 *
 * A suite that unmounts a dialog-history layer in its teardown must call this
 * before anything pushes history again. Unmounting folds the layer by
 * travelling back, and the dialog-history module holds its next layer
 * unpublished until that Back's popstate lands. jsdom, unlike a browser,
 * cancels a queued traversal on the next `pushState`, so a push from the next
 * test's setup strands that wait for the rest of the file: no later layer is
 * ever published, and every case that expects one times out.
 */
export async function flushHistoryTraversals(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  }
}

/**
 * A stand-in for the browser's Navigation API over jsdom's session history,
 * which has none: a key per entry, the current entry's position, and whether
 * an entry follows it. It follows what happens to the real history:
 *
 * - `pushState` drops every entry above the current one and adds one;
 * - a trusted popstate nobody asked for is the browser adding an entry for a
 *   fragment change, which does the same;
 * - `back`, `forward` and `go` move the position when their popstate lands.
 *
 * Install it before the test builds the history it travels over: entries
 * above the current one at that moment are unknown to it. It does not announce
 * traversals (no `navigate` event), so a reader learns the entry a traversal
 * left from the popstate before it.
 */
export function reportHistoryPositions() {
  let serial = 0;
  const nextKey = () => `entry-${++serial}`;
  let keys = [nextKey()];
  let index = 0;
  const asked: number[] = [];
  const history = window.history;
  const real = {
    pushState: history.pushState,
    go: history.go,
    back: history.back,
    forward: history.forward,
  };
  const patched = Object.keys(real) as Array<keyof typeof real>;
  const added = () => {
    keys = [...keys.slice(0, index + 1), nextKey()];
    index += 1;
  };
  const travel = (delta: number, run: () => void) => {
    // A traversal with nowhere to go fires nothing.
    if (delta <= 0 || index + delta < keys.length) asked.push(delta);
    run();
  };
  history.pushState = (...args: Parameters<History['pushState']>) => {
    real.pushState.apply(history, args);
    // jsdom cancels a traversal still queued when a push arrives.
    asked.length = 0;
    added();
  };
  history.go = (delta = 0) => travel(delta, () => real.go.call(history, delta));
  history.back = () => travel(-1, () => real.back.call(history));
  history.forward = () => travel(1, () => real.forward.call(history));
  const onPopState = (event: PopStateEvent) => {
    if (!event.isTrusted) return;
    const delta = asked.shift();
    if (delta === undefined) {
      added();
      return;
    }
    // An entry below the first one this stand-in saw.
    while (index + delta < 0) {
      keys = [nextKey(), ...keys];
      index += 1;
    }
    index += delta;
  };
  // Capture, so the position is the landed entry's before any reader runs.
  window.addEventListener('popstate', onPopState, true);
  const navigation = Object.defineProperties(new EventTarget(), {
    currentEntry: { get: () => ({ key: keys[index], index }) },
    canGoForward: { get: () => index < keys.length - 1 },
    entries: { value: () => keys.map((key, at) => ({ key, index: at })) },
  });
  vi.stubGlobal('navigation', navigation);
  return {
    position: () => index,
    /** The browser at its entry limit: the oldest entry goes, the rest shift. */
    dropOldest() {
      if (index === 0) throw new Error('The current entry is the oldest.');
      keys = keys.slice(1);
      index -= 1;
    },
    stop() {
      window.removeEventListener('popstate', onPopState, true);
      // The methods live on the prototype; the overrides were the instance's.
      for (const name of patched) Reflect.deleteProperty(history, name);
      vi.stubGlobal('navigation', undefined);
    },
  };
}
