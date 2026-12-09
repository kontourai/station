/** Settles with the operation or its deadline result. Late values can be released. */
export function withinDeadline<T, F>(
  pending: Promise<T>,
  timeoutMs: number,
  onTimeout: () => F | PromiseLike<F>,
  onLate?: (value: T) => void,
): Promise<T | F> {
  return new Promise((resolve, reject) => {
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      Promise.resolve().then(onTimeout).then(resolve, reject);
    }, timeoutMs);
    timer.unref?.();
    pending.then(
      (value) => {
        clearTimeout(timer);
        if (expired) onLate?.(value);
        else resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        if (!expired) reject(error);
      },
    );
  });
}
