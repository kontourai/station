interface DragHandlers {
  /** Read every matching event for velocity, tap thresholds and preventDefault. */
  onMove?: (event: PointerEvent) => void;
  /** Paint only the most recent position in a frame. */
  onFrame: (event: PointerEvent) => void;
  /** Only a pointerup commits. Lost capture, cancellation and teardown pass null. */
  onFinish: (release: PointerEvent | null) => void;
}

/** Capture one pointer for a dock or sheet resize. A previous touch may
 * still deliver lostpointercapture to the same grip after a new press. */
export function captureDragPointer(
  { currentTarget: target, pointerId }: React.PointerEvent<HTMLElement>,
  { onMove, onFrame, onFinish }: DragHandlers,
) {
  let latest: PointerEvent | undefined;
  let frame: number | undefined;
  let finished = false;
  target.setPointerCapture?.(pointerId);

  function flush() {
    const event = latest;
    latest = undefined;
    if (event) onFrame(event);
  }

  function move(event: PointerEvent) {
    if (event.pointerId !== pointerId) return;
    onMove?.(event);
    const queued = latest !== undefined;
    latest = event;
    if (!queued) frame = requestAnimationFrame(flush);
  }

  function finish(event?: PointerEvent) {
    if (finished || (event && event.pointerId !== pointerId)) return;
    finished = true;
    if (latest && frame !== undefined) cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', finish);
    target.removeEventListener('lostpointercapture', finish);
    if (target.hasPointerCapture?.(pointerId))
      target.releasePointerCapture?.(pointerId);
    onFinish(event?.type === 'pointerup' ? event : null);
  }

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
  target.addEventListener('lostpointercapture', finish);
  return finish;
}
