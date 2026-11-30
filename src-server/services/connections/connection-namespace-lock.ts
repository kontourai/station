/**
 * One critical section per connection for everything that decides or uses the
 * credential namespace a sign-in lands in: a write of the settings that choose
 * it (`useAppHome`, `configHome`, the env selectors) and a sign-in start, which
 * reads those settings, asks the engine about that namespace and then spawns.
 *
 * Without it a write admitted before a start can commit while the start is
 * still checking the engine, and the login runs in a namespace the person never
 * saw. With it the two never overlap: a write waits for a start that is under
 * way (and then finds its live or pending login and is refused), and a start
 * waits for a write that has begun (and then reads, and compares against, what
 * was written).
 */

const tails = new Map<string, Promise<unknown>>();

export async function withConnectionNamespaceLock<T>(
  connectionId: string,
  work: () => Promise<T>,
): Promise<T> {
  const prior = tails.get(connectionId) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prior.then(() => gate);
  tails.set(connectionId, tail);
  try {
    await prior.catch(() => undefined);
    return await work();
  } finally {
    release();
    if (tails.get(connectionId) === tail) tails.delete(connectionId);
  }
}
