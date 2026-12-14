import type { Context } from 'hono';
import type { SharedTaskChange } from '../../services/orchestration/project-task-room-runtime.js';
import { sseKeepalive, streamSSE } from '../sse-response.js';

// Initial invalidations close the read/subscribe gap, including reconnects.
// Coalesce each projection independently while the receiver is busy.
export function sharedTaskChangeStream(
  c: Context,
  watch: (notify: (change: SharedTaskChange) => void) => () => void,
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
      unwatch();
      signal.removeEventListener('abort', stop);
    }
  });
}
