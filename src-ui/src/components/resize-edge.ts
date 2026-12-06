/**
 * The arithmetic behind `ResizeEdge`, kept free of React and the DOM so the
 * rules (clamp, direction, keyboard steps) are asserted directly.
 */

/** Pixels one arrow press moves an edge. */
export const RESIZE_KEY_STEP = 16;
/** Pixels one Shift+arrow press moves an edge. */
export const RESIZE_KEY_STEP_LARGE = 64;

/**
 * Which side of its panel the handle sits on. An `end` handle belongs to a
 * panel anchored on the left (the project sidebar, the left region, the chat
 * inbox): dragging it right grows the panel. A `start` handle belongs to a
 * panel anchored on the right: dragging it left grows the panel.
 */
export type ResizeEdgeSide = 'start' | 'end';

export type ResizeBound = number | (() => number);

export function resolveResizeBound(bound: ResizeBound): number {
  return typeof bound === 'function' ? bound() : bound;
}

/** A max below the min (a narrow window) never pushes the size under the min. */
export function clampResize(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, Math.max(min, max)));
}

/** +1 when moving the pointer right grows the panel, -1 when it shrinks it. */
export function growDirection(edge: ResizeEdgeSide): 1 | -1 {
  return edge === 'end' ? 1 : -1;
}

/** The size a pointer drag resolves to, from where the drag began. */
export function dragSize(input: {
  startSize: number;
  startX: number;
  clientX: number;
  edge: ResizeEdgeSide;
  min: number;
  max: number;
}): number {
  const delta = (input.clientX - input.startX) * growDirection(input.edge);
  return clampResize(input.startSize + delta, input.min, input.max);
}

/**
 * The size a key press resolves to, or `null` when the key is not a resize
 * key (so the caller leaves it alone). The arrow that points the way the
 * panel grows grows it; Shift takes the large step; Home and End jump to the
 * bounds.
 */
export function keyboardSize(input: {
  key: string;
  shiftKey: boolean;
  current: number;
  edge: ResizeEdgeSide;
  min: number;
  max: number;
}): number | null {
  const step = input.shiftKey ? RESIZE_KEY_STEP_LARGE : RESIZE_KEY_STEP;
  let next: number;
  if (input.key === 'ArrowRight') {
    next = input.current + step * growDirection(input.edge);
  } else if (input.key === 'ArrowLeft') {
    next = input.current - step * growDirection(input.edge);
  } else if (input.key === 'Home') {
    next = input.min;
  } else if (input.key === 'End') {
    next = input.max;
  } else {
    return null;
  }
  return clampResize(next, input.min, input.max);
}
