import { capture, type Frame } from './frames';

const recentMs = 15_000;

function recentFrames(history: Frame[], frame: Frame) {
  const recent = history.filter((item) => frame.at - item.at <= recentMs);
  if (recent.at(-1)?.url === frame.url) recent.pop();
  return [...recent.slice(-3), frame];
}

// Bound JPEG work independently of the stream’s paint rate.
export function watchView(
  canvas: HTMLCanvasElement,
  subscribe: (fn: () => void) => () => void,
  onChange: () => void,
  onFailure: () => void,
) {
  let history: Frame[] = [];
  let lastAt = -Infinity;
  let activeUntil = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  function expire() {
    clearTimeout(expiry);
    const now = performance.now();
    history = history.filter((item) => item.at + recentMs > now);
    if (history.length)
      expiry = setTimeout(expire, Math.ceil(history[0]!.at + recentMs - now));
  }
  function sample() {
    clearTimeout(timer);
    timer = undefined;
    if (
      document.hidden ||
      !canvas.isConnected ||
      !canvas.clientWidth ||
      !canvas.clientHeight
    ) {
      throw new Error('View hidden');
    }
    lastAt = performance.now();
    const picture = capture(canvas, Math.round(lastAt));
    if (history.at(-1)?.url !== picture.url) onChange();
    history = recentFrames(history, picture);
    expire();
    return history;
  }
  const take = () => {
    try {
      sample();
    } catch {
      onFailure();
    }
  };
  function schedule() {
    if (timer !== undefined) return;
    const now = performance.now();
    timer = setTimeout(
      take,
      Math.max(0, lastAt + (now < activeUntil ? 250 : 1200) - now),
    );
  }
  const interact = () => {
    const now = performance.now();
    if (now >= activeUntil) take();
    activeUntil = now + 1600;
  };
  const host = canvas.closest('.live-surface');
  const key = (event: Event) => {
    if (
      event.target instanceof HTMLElement &&
      event.target.hasAttribute('data-live-surface-keyboard')
    )
      interact();
  };
  canvas.addEventListener('pointerdown', interact);
  canvas.addEventListener('wheel', interact, { passive: true });
  host?.addEventListener('keydown', key);
  const unsubscribe = subscribe(schedule);
  take();
  return {
    sample,
    stop() {
      clearTimeout(timer);
      clearTimeout(expiry);
      unsubscribe();
      canvas.removeEventListener('pointerdown', interact);
      canvas.removeEventListener('wheel', interact);
      host?.removeEventListener('keydown', key);
      history = [];
    },
  };
}
