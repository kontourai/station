/**
 * The height a section last settled at, remembered per device so its loading
 * state can hold that height on the next launch instead of a generic
 * placeholder's.
 *
 * A section whose settled shape depends on data (a Project room that was
 * never opened is one line; an open one shows its latest messages) cannot
 * know its height before that data answers, and a placeholder sized for one
 * outcome moved everything under it for the other. What the same section
 * looked like last time on this device is the best guess there is: it is
 * almost always the same.
 *
 * Presentation memory only: a bounded map of section id to whole pixels,
 * never content, never sent anywhere. Read once per page; written at most
 * once a second while heights change.
 */
import { useMemo } from 'react';

const STORAGE_KEY = 'station.settled-heights.v1';
/** Most recently settled sections kept; the oldest go first. */
const MAX_ENTRIES = 48;
/** Taller than any section reserves for; a larger value is not trusted. */
const MAX_HEIGHT = 4000;
const WRITE_DELAY_MS = 1000;

let heights: Map<string, number> | undefined;
let writeTimer: ReturnType<typeof setTimeout> | undefined;

function load(): Map<string, number> {
  if (heights) return heights;
  heights = new Map();
  try {
    const parsed: unknown = JSON.parse(
      globalThis.localStorage?.getItem(STORAGE_KEY) ?? '[]',
    );
    if (Array.isArray(parsed))
      for (const entry of parsed.slice(-MAX_ENTRIES)) {
        if (
          Array.isArray(entry) &&
          typeof entry[0] === 'string' &&
          Number.isInteger(entry[1]) &&
          entry[1] > 0 &&
          entry[1] <= MAX_HEIGHT
        )
          heights.set(entry[0], entry[1]);
      }
  } catch {
    // Unreadable memory is no memory: sections fall back to placeholders.
  }
  return heights;
}

function write(): void {
  if (writeTimer !== undefined) clearTimeout(writeTimer);
  writeTimer = undefined;
  try {
    globalThis.localStorage?.setItem(
      STORAGE_KEY,
      JSON.stringify([...load()].slice(-MAX_ENTRIES)),
    );
  } catch {
    // Without storage the next launch shows the plain placeholder.
  }
}

let flushOnHide = false;

function scheduleWrite(): void {
  // A page closed or reloaded within the write delay still keeps what it
  // settled at: the pending write happens as the page hides.
  if (!flushOnHide && typeof window !== 'undefined') {
    flushOnHide = true;
    window.addEventListener('pagehide', () => {
      if (writeTimer !== undefined) write();
    });
  }
  if (writeTimer !== undefined) return;
  writeTimer = setTimeout(write, WRITE_DELAY_MS);
}

/** The height `id` last settled at on this device, if it has one. */
export function settledHeight(id: string | undefined): number | undefined {
  return id === undefined ? undefined : load().get(id);
}

/**
 * Records `height` as where `id` settled; a change under 2px is ignored, so
 * subpixel layout does not keep the memory writing.
 */
export function rememberSettledHeight(id: string, height: number): void {
  const rounded = Math.round(height);
  if (rounded <= 0 || rounded > MAX_HEIGHT) return;
  const map = load();
  const previous = map.get(id);
  if (previous !== undefined && Math.abs(previous - rounded) < 2) return;
  // Re-inserted so the map's order is most recently settled last.
  map.delete(id);
  map.set(id, rounded);
  while (map.size > MAX_ENTRIES) map.delete(map.keys().next().value as string);
  scheduleWrite();
}

/**
 * A ref for a settled section: it records the section's border-box height
 * whenever that changes, for `settledHeight` to answer on the next launch.
 * `undefined` records nothing (a section with no stable identity yet).
 * `inline` records its width instead, for an element in a row whose
 * neighbours move when it arrives (its id names it as a width).
 */
function settledHeightRef(
  id: string | undefined,
  axis: 'block' | 'inline',
): (element: HTMLElement | null) => (() => void) | undefined {
  return (element) => {
    if (!element || id === undefined) return undefined;
    const size = (rect: DOMRect) =>
      axis === 'inline' ? rect.width : rect.height;
    if (typeof ResizeObserver === 'undefined') {
      rememberSettledHeight(id, size(element.getBoundingClientRect()));
      return undefined;
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      const box = entry?.borderBoxSize?.[0];
      rememberSettledHeight(
        id,
        box
          ? axis === 'inline'
            ? box.inlineSize
            : box.blockSize
          : size(element.getBoundingClientRect()),
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  };
}

/** `settledHeightRef`, stable for as long as `id` is. */
export function useSettledHeightRef(
  id: string | undefined,
  axis: 'block' | 'inline' = 'block',
) {
  return useMemo(() => settledHeightRef(id, axis), [id, axis]);
}

/** Test seam: forget the in-memory copy so the next read loads storage. */
export function resetSettledHeightsForTest(): void {
  heights = undefined;
  if (writeTimer !== undefined) clearTimeout(writeTimer);
  writeTimer = undefined;
}
