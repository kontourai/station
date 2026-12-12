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
