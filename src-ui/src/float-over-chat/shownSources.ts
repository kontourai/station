import {
  type RefObject,
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
} from 'react';

/**
 * Which live sources a pane is showing right now (#90 D9), so the
 * float-over-chat can hide while the SAME source is on screen in a pane.
 *
 * The pane announces it, rather than the floater inferring it from a region
 * arrangement: a Browser pane can be a dock tab, a project Layout's panel or
 * a Coding layout's, and only the pane knows it rendered the live view. It
 * announces only while its live view is on screen (an IntersectionObserver
 * on the element it passes), so a pane behind another tab or scrolled away
 * does not hide the floater and leave the source shown nowhere.
 *
 * Hiding is also the ADR 0018 connection budget: a hidden floater unmounts
 * its canvas, so one source never streams to the pane and the floater at
 * once.
 *
 * A module store rather than a context: panes and the floater mount under
 * different providers (a region host, a Layout, the chat dock), and a count
 * per key lets competing panes and floats elect one viewer.
 */

const counts = new Map<string, number>();
type Placement = 'pane' | 'inline' | 'float';
const owners = new Map<string, Record<Placement, string[]>>();
const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version += 1;
  for (const listener of listeners) listener();
}

/** Mark `key` shown until the returned release is called. */
export function announceShownSource(key: string): () => void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
  emit();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (counts.get(key) ?? 1) - 1;
    if (next <= 0) counts.delete(key);
    else counts.set(key, next);
    emit();
  };
}

export function isSourceShown(key: string): boolean {
  const claims = owners.get(key);
  return (
    (counts.get(key) ?? 0) > 0 ||
    (claims?.pane.length ?? 0) > 0 ||
    (claims?.inline.length ?? 0) > 0
  );
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether a pane is showing `key` now; false for no key. */
export function useSourceShown(key: string | null): boolean {
  return useSyncExternalStore(
    subscribe,
    () => (key === null ? false : isSourceShown(key)),
    () => false,
  );
}

/** Changes whenever any source becomes shown or stops being shown. */
export function useShownSourcesVersion(): number {
  return useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
}

/**
 * A pane's announcement: `key` is shown while `ref`'s element is on screen.
 * Where there is no IntersectionObserver (a test environment, an old
 * webview) a mounted view counts as shown, which errs toward hiding the
 * floater rather than streaming one source twice.
 */
export function useAnnounceShownSource(
  key: string | null,
  ref: RefObject<Element | null>,
): void {
  const [onScreen, setOnScreen] = useState(true);
  // Re-observed when the key changes: a pane renders its live view (and so
  // the observed element) only once it has a source to show.
  // biome-ignore lint/correctness/useExhaustiveDependencies: key is the change signal for the element behind ref.
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setOnScreen(entry.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, key]);
  useEffect(() => {
    if (key === null || !onScreen) return;
    return announceShownSource(key);
  }, [key, onScreen]);
}

/** All eligible viewers register, including losers, so priority changes do not oscillate. */
function useViewerClaim(
  key: string | null,
  placement: Placement,
  eligible: boolean,
) {
  const owner = useId();
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  useEffect(() => {
    if (!key || !eligible) return;
    const claims = owners.get(key) ?? { pane: [], inline: [], float: [] };
    claims[placement].push(owner);
    owners.set(key, claims);
    emit();
    return () => {
      const current = owners.get(key);
      if (!current) return;
      current[placement] = current[placement].filter((id) => id !== owner);
      if (
        !current.pane.length &&
        !current.inline.length &&
        !current.float.length
      )
        owners.delete(key);
      emit();
    };
  }, [key, placement, eligible, owner]);
  const claims = key ? owners.get(key) : undefined;
  const paneShown =
    key !== null &&
    ((counts.get(key) ?? 0) > 0 || (claims?.pane.length ?? 0) > 0);
  const winner =
    key && !(counts.get(key) ?? 0) && claims
      ? (claims.pane[0] ?? claims.inline[0] ?? claims.float[0])
      : undefined;
  return { visible: eligible && winner === owner, paneShown };
}

function useOnScreen(
  key: string | null,
  ref: RefObject<Element | null>,
  immersive = false,
): boolean {
  const [observation, setObservation] = useState<{
    key: string | null;
    visible: boolean;
  }>({
    key: null,
    visible: false,
  });
  useEffect(() => {
    // In full screen the canvas fills the viewport. Its original card can
    // scroll away as the transcript grows. Keep the last observation for
    // this source until the canvas returns to the card.
    if (!key || immersive) return;
    const element = ref.current;
    if (!element || typeof IntersectionObserver === 'undefined') {
      setObservation({ key, visible: true });
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setObservation({ key, visible: entry.isIntersecting });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, key, immersive]);
  return key !== null && observation.key === key && observation.visible;
}

/** Panes retain a stable observed stage even when another pane wins. */
export function usePaneSourceVisibility(
  key: string | null,
  ref: RefObject<Element | null>,
): boolean {
  const onScreen = useOnScreen(key, ref);
  return useViewerClaim(key, 'pane', onScreen).visible;
}

/** Inline yields to a pane, and only visible inline instances can win. */
export function useInlineSourceVisibility(
  key: string | null,
  ref: RefObject<Element | null>,
  immersive = false,
): { visible: boolean; paneShown: boolean; onScreen: boolean } {
  const onScreen = useOnScreen(key, ref, immersive);
  const claim = useViewerClaim(key, 'inline', onScreen);
  return { ...claim, onScreen };
}

/** Browser floats yield to visible pane and inline viewers and to one another. */
export function useFloatSourceVisibility(key: string | null): boolean {
  return useViewerClaim(key, 'float', true).visible;
}
