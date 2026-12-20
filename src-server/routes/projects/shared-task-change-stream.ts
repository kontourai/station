import type { Context } from 'hono';
import type { SharedTaskChange } from '../../services/orchestration/project-task-room-runtime.js';
import { sseKeepalive, streamSSE } from '../sse-response.js';
import type { presenceFor } from './shared-task-presence.js';

// Hono writes one SSE frame per chunk. The optional projection has a
// narrower audience than history. Recheck even a frame already queued
// behind the history guard without terminating the underlying Brief watch.
export function guardSharedTaskHint(current: () => boolean) {
  const decoder = new TextDecoder();
  const unavailable = new TextEncoder().encode(
    'event: presence-unavailable\ndata: {}\n\n',
  );
  return (frame: Uint8Array) =>
    decoder.decode(frame).startsWith('event: presence-') && !current()
      ? unavailable
      : frame;
}

// Initial invalidations close the read/subscribe gap, including reconnects.
// Coalesce each projection independently while the receiver is busy.
export function sharedTaskChangeStream(
  c: Context,
  watch: (notify: (change: SharedTaskChange) => void) => () => void,
  presence?: ReturnType<typeof presenceFor>,
) {
  return streamSSE(c, async (stream) => {
    let closed = false;
    const pending = new Set(['changed', 'document-changed']);
    let wake: (() => void) | undefined;
    const stop = () => {
      closed = true;
      wake?.();
    };
    stream.onAbort(stop);
    const signal = c.req.raw.signal;
    signal.addEventListener('abort', stop, { once: true });
    const unwatch = watch((change) => {
      if (change === 'closed') stop();
      else {
        pending.add(change === 'document' ? 'document-changed' : 'changed');
        wake?.();
      }
    });
    const unwatchPresence = presence?.watch((hint) => {
      if (hint === 'presence-unavailable') {
        pending.delete('presence-available');
        pending.delete('presence-changed');
      }
      pending.add(hint);
      wake?.();
    });
    const stopPings = sseKeepalive(stream);
    try {
      while (!closed && !signal.aborted && !stream.aborted) {
        const event = pending.values().next().value;
        if (event) {
          pending.delete(event);
          await stream.writeSSE({ event, data: '{}' });
        } else {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
        }
      }
    } finally {
      stopPings();
      unwatchPresence?.();
      unwatch();
      signal.removeEventListener('abort', stop);
    }
  });
}
