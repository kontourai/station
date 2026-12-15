/**
 * Where a foldable display's crease is, as one shape every layout reads.
 *
 * Two sources produce it: the iOS shell's `station-fold` plugin (iOS 27.1
 * reserved division regions plus `UIHingeInteraction`; see
 * `src-desktop/plugins/station-fold`), and the CSS Viewport Segments API
 * (`window.viewport.segments`) where an engine has one. Safari 27.1 previews
 * segments behind a flag. The default web experience uses responsive sizing.
 *
 * Pure functions only: the store (`foldStore.ts`) owns publication, the
 * sources (`foldSources.ts`) own subscription.
 */

/**
 * `folded`: the hinge is partially open, so the crease is a physical valley
 * text should not run across (Book). `flat`: the display is open as far as it
 * goes; the crease is known but content may cross it.
 */
export type FoldPosture = 'folded' | 'flat';

/**
 * The direction of the crease LINE. A `vertical` crease divides the display
 * into side-by-side segments (Book); a `horizontal` one into top and bottom
 * segments (Laptop).
 */
export type FoldAxis = 'vertical' | 'horizontal';

export interface FoldRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FoldGeometry {
  source: 'native' | 'viewport-segments';
  posture: FoldPosture;
  axis: FoldAxis;
  /** The crease, in CSS pixels of the layout viewport. Width or height may be 0. */
  hinge: FoldRect;
}

/** What the iOS plugin's `state` command returns (`StationFoldPlugin.swift`). */
export interface NativeFoldSnapshot {
  revision: number;
  supported: boolean;
  hinge: { status: string; angle: number } | null;
  regions: FoldRect[];
  viewport: { width: number; height: number };
}

/**
 * Where the crease divides one element, measured from that element's own
 * edges, or null when it does not cross the element (or the display is
 * flat).
 *
 * `start` is the room before the crease (left of a vertical one, above a
 * horizontal one), `gap` the crease itself, `end` the room after it. A
 * layout that splits places its first pane in `start` and its second after
 * `start + gap`; a single column moves into the `larger` side.
 */
export interface FoldSplit {
  axis: FoldAxis;
  start: number;
  gap: number;
  end: number;
  larger: 'start' | 'end';
}

/** A crease closer than this to an element's edge leaves no usable side. */
export const FOLD_SPLIT_MIN_SIDE = 48;

export function foldSplitWithin(
  rect: { left: number; top: number; width: number; height: number },
  geometry: FoldGeometry | null,
): FoldSplit | null {
  if (geometry?.posture !== 'folded') return null;
  const vertical = geometry.axis === 'vertical';
  const origin = vertical ? rect.left : rect.top;
  const extent = vertical ? rect.width : rect.height;
  const creaseStart = vertical ? geometry.hinge.x : geometry.hinge.y;
  const gap = vertical ? geometry.hinge.width : geometry.hinge.height;
  const start = Math.round(creaseStart - origin);
  const end = Math.round(origin + extent - (creaseStart + gap));
  if (start < FOLD_SPLIT_MIN_SIDE || end < FOLD_SPLIT_MIN_SIDE) return null;
  return {
    axis: geometry.axis,
    start,
    gap: Math.round(gap),
    end,
    larger: end >= start ? 'end' : 'start',
  };
}

export function sameFoldGeometry(
  a: FoldGeometry | null,
  b: FoldGeometry | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.source === b.source &&
    a.posture === b.posture &&
    a.axis === b.axis &&
    a.hinge.x === b.hinge.x &&
    a.hinge.y === b.hinge.y &&
    a.hinge.width === b.hinge.width &&
    a.hinge.height === b.hinge.height
  );
}

export function sameFoldSplit(a: FoldSplit | null, b: FoldSplit | null) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.axis === b.axis &&
    a.start === b.start &&
    a.gap === b.gap &&
    a.end === b.end &&
    a.larger === b.larger
  );
}
