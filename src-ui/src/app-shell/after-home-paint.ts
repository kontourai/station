const homePaint = new EventTarget();
let painted = false;

export function markHomeStartPainted(): void {
  if (painted) return;
  painted = true;
  homePaint.dispatchEvent(new Event('paint'));
}

export function afterHomeStartPaint(callback: () => void): () => void {
  if (painted) {
    callback();
    return () => {};
  }
  homePaint.addEventListener('paint', callback, { once: true });
  return () => homePaint.removeEventListener('paint', callback);
}

/** Runs `callback` in the browser's next idle period (2 s at the latest). */
export function onIdle(callback: () => void): () => void {
  if (typeof globalThis.requestIdleCallback === 'function') {
    const handle = globalThis.requestIdleCallback(callback, { timeout: 2_000 });
    return () => globalThis.cancelIdleCallback?.(handle);
  }
  const timer = setTimeout(callback, 0);
  return () => clearTimeout(timer);
}

/**
 * Work that may wait for the person's first view: on Home, the first idle
 * period after the composer has painted; elsewhere, the next idle period.
 */
export function idleAfterHomeStartPaint(
  onHome: boolean,
  callback: () => void,
): () => void {
  if (!onHome) return onIdle(callback);
  let cancelIdle = () => {};
  const stopWatching = afterHomeStartPaint(() => {
    cancelIdle = onIdle(callback);
  });
  return () => {
    stopWatching();
    cancelIdle();
  };
}
