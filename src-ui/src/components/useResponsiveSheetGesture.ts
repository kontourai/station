import {
  type ComponentPropsWithRef,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffectEvent,
  useLayoutEffect,
  useState,
} from 'react';
import { motionTokenMs } from '../lib/reduced-motion';
import { TAP_MOVE_THRESHOLD } from './chat-dock/dockSnap';
import {
  resolveSheetSnap,
  type SheetSnap,
  sheetCanExpand,
  sheetDragHeight,
} from './sheetSnap';

/**
 * How far (px) a panel's bottom edge may sit from its overlay's bottom edge
 * and still count as docked to it. Anything further is a floating card or a
 * centred dialog, which gets no handle: dragging it down would not read as
 * putting it away.
 */
const DOCKED_TOLERANCE = 12;

/** The handle's hit area reaches this far (px) above the panel's top edge. */
const HANDLE_REACH_ABOVE = 28;

/**
 * Width (px) of the handle's hit area, centred on the panel. Kept narrow so it
 * covers no title-row control: titles sit at the start edge and close buttons
 * at the end edge of every shared sheet header.
 */
const HANDLE_WIDTH = 120;

/**
 * Attribute the shared stylesheet keys the Full height on. Set imperatively:
 * the resting state belongs to this gesture, and a React state flip would
 * re-render every consumer for a change only CSS reads.
 */
const EXPANDED_ATTRIBUTE = 'data-sheet-expanded';

interface UseResponsiveSheetGestureOptions {
  enabled: boolean;
  startFull?: boolean;
  overlayRef: RefObject<HTMLDivElement | null>;
  panelRef: RefObject<HTMLDivElement | null>;
  onDismiss: () => void;
}

/**
 * The gap the Full state leaves above the sheet: the top safe area plus a
 * spacing step. It is declared once, in CSS, as the handle's
 * `scroll-margin-top`, because `env()` only resolves inside a real property;
 * reading it back here keeps the live drag's ceiling and the resting Full
 * height the same number.
 */
function fullTopGap(handle: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(handle).scrollMarginTop) || 0;
}

/**
 * Publish (or, with `null`, withdraw) the Full height the shared stylesheet
 * sizes the expanded panel from. The one writer of the property; its name is
 * spelled out literally so the undefined-custom-property scan sees it defined.
 */
function publishFullHeight(overlay: HTMLElement, height: number | null) {
  overlay.style.setProperty(
    '--responsive-sheet-full-height',
    height === null ? '' : `${height}px`,
  );
}

function clearInlineGeometry(panel: HTMLElement) {
  Object.assign(panel.style, {
    transition: '',
    transform: '',
    height: '',
    maxHeight: '',
  });
}

/**
 * Drag-to-expand and drag-to-dismiss for a `ResponsiveDialogSurface` sheet on
 * a phone.
 *
 * The gesture lives on a handle the surface renders next to (not inside) the
 * panel, so it needs no knowledge of the consumer's markup and never competes
 * with the panel's own scrolling or its controls. The handle appears only
 * while the panel is measured docked to the overlay's bottom edge.
 *
 * Live geometry is written to the panel's inline style, never through React
 * state, so a drag re-renders nothing. Pulling up grows the panel's height;
 * pulling down shrinks it back to its Default height, then slides it down.
 * Dismissal plays the slide out and calls the surface's ordinary `onClose`,
 * so history entries, unsaved-change guards and focus return behave exactly
 * as they do for the close button. A consumer that refuses to close gets its
 * sheet back.
 */
export function useResponsiveSheetGesture({
  enabled,
  startFull,
  overlayRef,
  panelRef,
  onDismiss,
}: UseResponsiveSheetGestureOptions) {
  const [handleProps, setHandleProps] =
    useState<ComponentPropsWithRef<'div'>>();
  const dismiss = useEffectEvent(onDismiss);

  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    const panel = panelRef.current;
    if (!enabled || !panel || !overlay) return;
    return observeSheet(overlay, panel, startFull, dismiss, setHandleProps);
  }, [enabled, overlayRef, panelRef, startFull]);

  return { showHandle: enabled && !!handleProps, handleProps };
}

function observeSheet(
  overlay: HTMLElement,
  panel: HTMLElement,
  startFull: boolean | undefined,
  dismiss: () => void,
  setHandleProps: (props?: ComponentPropsWithRef<'div'>) => void,
) {
  let openFull = startFull;
  let handle: HTMLDivElement | null = null;
  let settleTimer: number | undefined;
  let detachDrag: (() => void) | undefined;
  const props = {
    ref: (node: HTMLDivElement | null) => {
      handle = node;
      if (node) syncHandle();
    },
    className: 'responsive-sheet-handle',
    style: { width: HANDLE_WIDTH },
    onPointerDown,
    'aria-hidden': true,
    'data-sheet-handle': '',
  };

  // Measure the actual bottom edge to account for overlay padding and
  // the keyboard. Snapshot it at the start of a drag.
  function fullHeightAt(bottom: number, grip: HTMLElement) {
    return Math.max(
      0,
      Math.round(
        bottom - overlay.getBoundingClientRect().top - fullTopGap(grip),
      ),
    );
  }

  function syncHandle() {
    const rect = panel.getBoundingClientRect();
    if (!detachDrag && settleTimer === undefined) {
      const docked =
        rect.height > 0 &&
        Math.abs(overlay.getBoundingClientRect().bottom - rect.bottom) <=
          DOCKED_TOLERANCE;
      setHandleProps(docked ? props : undefined);
      if (!docked || !handle) return;
      if (openFull || overlay.hasAttribute(EXPANDED_ATTRIBUTE)) {
        publishFullHeight(overlay, fullHeightAt(rect.bottom, handle));
        if (openFull) {
          overlay.setAttribute(EXPANDED_ATTRIBUTE, '');
          overlay.removeAttribute('data-sheet-start-full');
          openFull = false;
        }
      }
    }
    // ResizeObserver runs just before paint. Waiting for a React render
    // leaves the grip across newly disclosed content for one frame.
    if (handle) {
      handle.style.top = `${Math.round(rect.top - HANDLE_REACH_ABOVE)}px`;
      handle.style.left = `${Math.round(rect.left + (rect.width - HANDLE_WIDTH) / 2)}px`;
    }
  }

  syncHandle();
  const listeners = new AbortController();
  const { signal } = listeners;
  // Entry translates the panel without resizing it.
  const onPanelMotionEnd = (event: AnimationEvent) => {
    if (event.target === panel && !detachDrag && settleTimer === undefined)
      syncHandle();
  };
  panel.addEventListener('animationend', onPanelMotionEnd, { signal });
  panel.addEventListener('animationcancel', onPanelMotionEnd, { signal });
  window.addEventListener('resize', syncHandle, { signal });
  window.visualViewport?.addEventListener('resize', syncHandle, { signal });
  const observer =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(syncHandle);
  observer?.observe(panel);
  observer?.observe(overlay);
  return () => {
    setHandleProps(undefined);
    listeners.abort();
    observer?.disconnect();
    detachDrag?.();
    window.clearTimeout(settleTimer);
    overlay.removeAttribute(EXPANDED_ATTRIBUTE);
    publishFullHeight(overlay, null);
    clearInlineGeometry(panel);
  };

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || detachDrag) return;
    event.preventDefault();
    window.clearTimeout(settleTimer);
    settleTimer = undefined;
    const grip = event.currentTarget;
    const wasExpanded = overlay.hasAttribute(EXPANDED_ATTRIBUTE);
    const start = wasExpanded ? 'full' : 'default';
    const panelRect = panel.getBoundingClientRect();
    const startHeight = panelRect.height;
    // Read the current CSS default again after rotation or a keyboard resize.
    if (wasExpanded) overlay.removeAttribute(EXPANDED_ATTRIBUTE);
    const defaultHeight = wasExpanded
      ? panel.getBoundingClientRect().height
      : startHeight;
    // Snapshotted per gesture, like the dock's drag (archive#1052): the
    // Android URL bar collapsing mid-drag must not move the ceiling.
    const fullHeight = Math.max(
      defaultHeight,
      fullHeightAt(panelRect.bottom, grip),
    );
    const canExpand = sheetCanExpand(defaultHeight, fullHeight);

    // From here the inline style owns the geometry: freeze the current
    // height before painting and lift the consumer’s height cap.
    panel.style.transition = 'none';
    panel.style.height = `${startHeight}px`;
    panel.style.maxHeight = 'none';

    const pointerId = event.pointerId;
    const startY = event.clientY;
    let lastY = startY;
    let lastTime = event.timeStamp;
    let velocityY = 0;
    let moved = false;
    let frame: number | null = null;
    grip.setPointerCapture?.(pointerId);

    const apply = () => {
      frame = null;
      const deltaY = lastY - startY;
      const ceiling = canExpand ? fullHeight : defaultHeight;
      const height = sheetDragHeight(startHeight, deltaY, ceiling);
      panel.style.height = `${Math.max(defaultHeight, height)}px`;
      panel.style.transform = `translateY(${Math.max(0, defaultHeight - height)}px)`;
      syncHandle();
    };

    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      if (!moved && Math.abs(move.clientY - startY) < TAP_MOVE_THRESHOLD)
        return;
      moved = true;
      if (move.cancelable) move.preventDefault();
      const elapsed = Math.max(1, move.timeStamp - lastTime);
      velocityY = (move.clientY - lastY) / elapsed;
      lastY = move.clientY;
      lastTime = move.timeStamp;
      if (frame === null) frame = requestAnimationFrame(apply);
    };

    const drag = new AbortController();
    const options = { signal: drag.signal };
    const detach = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      drag.abort();
      if (grip.hasPointerCapture?.(pointerId))
        grip.releasePointerCapture?.(pointerId);
      detachDrag = undefined;
    };

    function settle(snap: SheetSnap) {
      const duration = motionTokenMs(
        getComputedStyle(document.documentElement),
        '--motion-base',
        200,
      );
      const easing = 'var(--ease-emphasized)';
      panel.style.transition = `height ${duration}ms ${easing}, transform ${duration}ms ${easing}`;
      const full = snap === 'full';
      if (snap === 'dismiss') {
        const height = panel.getBoundingClientRect().height;
        panel.style.transform = `translateY(${Math.ceil(height + HANDLE_REACH_ABOVE)}px)`;
      } else {
        panel.style.transform = 'translateY(0)';
        if (full) publishFullHeight(overlay, fullHeight);
        panel.style.height = `${full ? fullHeight : defaultHeight}px`;
      }
      const restore = () => {
        if (signal.aborted) return;
        overlay.toggleAttribute(EXPANDED_ATTRIBUTE, full);
        clearInlineGeometry(panel);
        syncHandle();
      };
      settleTimer = window.setTimeout(() => {
        settleTimer = undefined;
        if (snap !== 'dismiss') return restore();
        dismiss();
        // A consumer can refuse to close, for example to protect a draft.
        requestAnimationFrame(() => requestAnimationFrame(restore));
      }, duration);
    }

    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== pointerId) return;
      detach();
      if (!moved) {
        // A tap toggles between the two resting heights.
        settle(start === 'full' || !canExpand ? 'default' : 'full');
        return;
      }
      // A finger held still before lifting is not a fling.
      const releaseVelocity = up.timeStamp - lastTime > 100 ? 0 : velocityY;
      settle(
        resolveSheetSnap({
          start,
          startHeight,
          defaultHeight,
          fullHeight,
          deltaY: up.clientY - startY,
          velocityY: releaseVelocity,
        }),
      );
    };

    // An interrupted gesture returns to where it began.
    const onCancel = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      detach();
      settle(start);
    };

    detachDrag = detach;
    window.addEventListener('pointermove', onMove, options);
    window.addEventListener('pointerup', onUp, options);
    window.addEventListener('pointercancel', onCancel, options);
    grip.addEventListener('lostpointercapture', onCancel, options);
  }
}
