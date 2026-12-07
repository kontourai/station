import { type ReactNode, useCallback, useEffect, useRef } from 'react';
import {
  clampResize,
  dragSize,
  keyboardSize,
  type ResizeBound,
  type ResizeEdgeSide,
  resolveResizeBound,
} from './resize-edge';
import './ResizeEdge.css';

export interface ResizeEdgeProps {
  /** The separator's accessible name, e.g. "Resize project sidebar". */
  label: string;
  /** The panel's committed width in pixels. */
  size: number;
  min: number;
  /** A function so a viewport-relative bound is read when it is used. */
  max: ResizeBound;
  /** What double-click and "reset" restore. */
  defaultSize: number;
  /** Which side of the panel the handle sits on; see `ResizeEdgeSide`. */
  edge: ResizeEdgeSide;
  /** Live width while dragging, one call per animation frame. */
  onResize: (px: number) => void;
  /**
   * The final width after a drag, a key press or a double-click: the call
   * that persists. Receives the already-clamped value.
   */
  onCommit: (px: number) => void;
  /** Once, synchronously, before the first size of a drag is applied. */
  onDragStart?: () => void;
  onDragStateChange?: (dragging: boolean) => void;
  /**
   * Maps the pointer to a size directly instead of by distance moved. For a
   * panel pinned to a viewport edge, where the pointer's position IS the
   * size (the dock's side regions keep this behaviour).
   */
  pointerToSize?: (clientX: number) => number;
  className?: string;
  /** An optional grip drawn inside the strip. */
  children?: ReactNode;
}

/**
 * The one resize edge of a side panel: a vertical `separator` the pointer
 * drags and the arrow keys nudge (16px, 64px with Shift; Home and End jump to
 * the bounds; double-click restores the default). It owns the gesture and the
 * ARIA values; the caller owns the width and where it is saved, so every panel
 * persists the way its own owner already does.
 *
 * Pointer capture keeps a drag alive when the pointer crosses an iframe or
 * leaves the window; `pointerup`, `pointercancel` and `lostpointercapture`
 * all end it, so it cannot strand in a dragging state. Live sizes are
 * coalesced to one call per animation frame.
 */
export function ResizeEdge({
  label,
  size,
  min,
  max,
  defaultSize,
  edge,
  onResize,
  onCommit,
  onDragStart,
  onDragStateChange,
  pointerToSize,
  className,
  children,
}: ResizeEdgeProps) {
  const cleanupRef = useRef<(() => void) | null>(null);
  const sizeRef = useRef(size);
  sizeRef.current = size;

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (event.button > 0 || cleanupRef.current) return;
      event.preventDefault();
      onDragStart?.();
      onDragStateChange?.(true);

      const pointerId = event.pointerId;
      const target = event.currentTarget;
      const startX = event.clientX;
      const startSize = clampResize(
        sizeRef.current,
        min,
        resolveResizeBound(max),
      );
      target.setPointerCapture?.(pointerId);

      const resolve = (clientX: number) => {
        const upper = resolveResizeBound(max);
        return pointerToSize
          ? clampResize(pointerToSize(clientX), min, upper)
          : dragSize({ startSize, startX, clientX, edge, min, max: upper });
      };
      let last = pointerToSize ? resolve(startX) : startSize;
      if (pointerToSize) onResize(last);

      let rafId: number | null = null;
      let pendingX: number | null = null;
      let settled = false;

      const flush = () => {
        rafId = null;
        if (pendingX === null) return;
        last = resolve(pendingX);
        pendingX = null;
        onResize(last);
      };
      const onMove = (move: PointerEvent) => {
        if (move.pointerId !== pointerId) return;
        pendingX = move.clientX;
        if (rafId === null) rafId = requestAnimationFrame(flush);
      };
      const cleanup = () => {
        if (settled) return;
        settled = true;
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        // A move still waiting for its frame is part of the gesture.
        if (pendingX !== null) last = resolve(pendingX);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        target.removeEventListener('lostpointercapture', onUp);
        if (target.hasPointerCapture?.(pointerId)) {
          target.releasePointerCapture?.(pointerId);
        }
        if (cleanupRef.current === cleanup) cleanupRef.current = null;
        onCommit(last);
        onDragStateChange?.(false);
      };
      const onUp = (up: PointerEvent) => {
        if (up.pointerId !== pointerId) return;
        cleanup();
      };

      cleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      target.addEventListener('lostpointercapture', onUp);
    },
    [
      edge,
      max,
      min,
      onCommit,
      onDragStart,
      onDragStateChange,
      onResize,
      pointerToSize,
    ],
  );

  // A drag the component unmounts in the middle of still ends.
  useEffect(() => () => cleanupRef.current?.(), []);

  const upper = Math.max(min, resolveResizeBound(max));
  const current = clampResize(size, min, upper);

  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot hold the grip a dock edge draws, and this is the focusable, operable splitter of the WAI-ARIA window-splitter pattern (same rationale as SplitPaneLayout's divider).
    <div
      role="separator"
      className={`resize-edge resize-edge--${edge}${className ? ` ${className}` : ''}`}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={upper}
      aria-valuenow={Math.round(current)}
      aria-valuetext={`${Math.round(current)} pixels wide`}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onKeyDown={(event) => {
        const next = keyboardSize({
          key: event.key,
          shiftKey: event.shiftKey,
          current,
          edge,
          min,
          max: upper,
        });
        if (next === null) return;
        event.preventDefault();
        onResize(next);
        onCommit(next);
      }}
      onDoubleClick={() => {
        const next = clampResize(defaultSize, min, upper);
        onResize(next);
        onCommit(next);
      }}
      // Dropping a file on the strip must not navigate the window to it.
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => event.preventDefault()}
    >
      {children}
    </div>
  );
}
