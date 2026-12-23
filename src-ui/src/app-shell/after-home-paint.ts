/** Whether the code a first message needs is here (`chat-preload.ts`). */
export const chatCode = { ready: false };

const homePaint = new EventTarget();
let painted = false;

export function markHomeStartPainted(): void {
  if (painted) return;
  painted = true;
  homePaint.dispatchEvent(new Event('paint'));
}

function afterHomeStartPaint(callback: () => void): () => void {
  if (painted) {
    callback();
    return () => {};
  }
  homePaint.addEventListener('paint', callback, { once: true });
  return () => homePaint.removeEventListener('paint', callback);
}

/**
 * Whether this document opened on Home's composer. A chat link can open over
 * Home without painting that composer. Read once, as the document opens.
 */
const opensOnHomeComposer = (() => {
  if (typeof window === 'undefined') return false;
  const query = new URLSearchParams(window.location.search);
  return (
    ['/', '/home'].includes(window.location.pathname) &&
    !query.has('chat') &&
    query.get('dock') !== 'open'
  );
})();

/**
 * Runs `callback` once the person's first view has painted: in a document
 * that opened on Home's composer, when that composer paints, or after 30 s if
 * it never does (another surface placed at `/`, a Station that cannot be
 * reached); in any other document, now.
 */
export function afterFirstView(callback: () => void): () => void {
  if (painted || !opensOnHomeComposer) {
    callback();
    return () => {};
  }
  const timer = setTimeout(() => {
    stopWatching();
    callback();
  }, 30_000);
  const stopWatching = afterHomeStartPaint(() => {
    clearTimeout(timer);
    callback();
  });
  return () => {
    clearTimeout(timer);
    stopWatching();
  };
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

/**
 * Startup work that need not run before the person's first view: the first
 * idle period after it (`afterFirstView`).
 */
export function idleAfterFirstView(callback: () => void): () => void {
  let cancelIdle = () => {};
  const stopWatching = afterFirstView(() => {
    cancelIdle = onIdle(callback);
  });
  return () => {
    stopWatching();
    cancelIdle();
  };
}
