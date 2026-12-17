import {
  type ApplicationChannelTarget,
  createApplicationChannelFetch,
} from './applicationChannel.js';
import type {
  BrowserPionConnectionSnapshot,
  createBrowserPionConnection,
} from './browserPionConnection.js';

type BrowserPionConnection = ReturnType<typeof createBrowserPionConnection>;

// Leave headroom under Station’s 10 simultaneous account checks. Reserve
// through body completion, including while the reader applies backpressure.
function channelSlots() {
  let active = 0;
  const waiting = new Set<() => void>();
  function release() {
    const next = waiting.values().next().value;
    if (next) next();
    else active--;
  }
  return async (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (active < 6) active++;
    else {
      if (waiting.size >= 128) throw new Error('browser_transport_queue_full');
      await new Promise<void>((resolve, reject) => {
        const ready = () => {
          waiting.delete(ready);
          signal.removeEventListener('abort', abort);
          resolve();
        };
        const abort = () => {
          waiting.delete(ready);
          reject(signal.reason);
        };
        waiting.add(ready);
        signal.addEventListener('abort', abort, { once: true });
      });
    }
    return release;
  };
}

export function createSelfHostedApplicationTransport(input: {
  owner: BrowserPionConnection;
  snapshot: BrowserPionConnectionSnapshot;
  applicationOrigin: string;
  signal: AbortSignal;
}): {
  transport: ApplicationChannelTarget['fetch'];
  transportBindingIsCurrent(): boolean;
  close(): void;
} {
  if (new URL(input.applicationOrigin).origin !== input.applicationOrigin)
    throw new Error('Canonical Station application origin required');
  if (input.snapshot.applicationOrigin !== input.applicationOrigin)
    throw new Error('Station browser transport origin mismatch');
  // Owned bounded composition without AbortSignal.any: manual link to caller.
  const lifetime = new AbortController();
  const parent = input.signal;
  if (parent.aborted) lifetime.abort(parent.reason ?? new Error('cancelled'));
  const onParent = () =>
    lifetime.abort(parent.reason ?? new Error('cancelled'));
  parent.addEventListener('abort', onParent, { once: true });
  const signal = lifetime.signal;
  let current = true;
  const acquire = channelSlots();
  const transport = createApplicationChannelFetch({
    origin: input.applicationOrigin,
    signal,
    open: async (openSignal) => {
      const release = await acquire(openSignal);
      try {
        openSignal.throwIfAborted();
        const channel = await input.owner.openApplicationChannel(
          input.snapshot,
          openSignal,
        );
        let closed = false;
        return {
          ...channel,
          close() {
            if (closed) return;
            closed = true;
            try {
              channel.close();
            } finally {
              release();
            }
          },
        };
      } catch (error) {
        release();
        throw error;
      }
    },
    assertCurrent: async () => {
      if (
        !current ||
        signal.aborted ||
        !(await input.owner.isCurrent(input.snapshot))
      )
        throw new Error('Station browser transport retired');
    },
  });
  return Object.freeze({
    transport,
    transportBindingIsCurrent: () => current && !signal.aborted,
    close() {
      if (!current) return;
      current = false;
      lifetime.abort(new Error('Station browser transport retired'));
      parent.removeEventListener('abort', onParent);
    },
  });
}
