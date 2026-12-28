import type { MiddlewareHandler } from 'hono';

/** How long a quiet stream may stay open after somebody signed in or out. */
export const DEVICE_PERSON_CHECK_MS = 5_000;

interface NodeResponse {
  readonly destroyed?: boolean;
  destroy(): unknown;
  once(event: 'close', listener: () => void): unknown;
}

/**
 * Ends a read that is still being sent once somebody signs in or out on its
 * device. Most streams ask before each thing they send, so nothing more
 * reaches the device; this is for one that is quiet, or that never asks.
 *
 * Only reads: a change that is still working finishes, whoever is there.
 * Install after sign-in is checked. Over the encrypted relay there is no web
 * server's response to close, so there the body itself is ended.
 */
export function endReadsOnPersonChange(
  changed: (request: Request) => boolean,
  watches: (request: Request) => boolean,
): MiddlewareHandler {
  return async (c, next) => {
    const request = c.req.raw;
    await next();
    if (c.req.method !== 'GET' || !watches(request)) return;
    const watch = (end: () => void): (() => void) => {
      const timer = setInterval(() => {
        if (!changed(request)) return;
        clearInterval(timer);
        end();
      }, DEVICE_PERSON_CHECK_MS);
      timer.unref?.();
      return () => clearInterval(timer);
    };
    const outgoing = nodeResponse(c.env);
    if (outgoing) {
      if (outgoing.destroyed) return;
      outgoing.once(
        'close',
        watch(() => outgoing.destroy()),
      );
      return;
    }
    if (!c.res.body) return;
    const { status, statusText, headers } = c.res;
    const body = endable(c.res.body, watch);
    c.res = undefined;
    c.res = new Response(body, { status, statusText, headers });
  };
}

function nodeResponse(env: unknown): NodeResponse | undefined {
  const outgoing = (env as { outgoing?: Partial<NodeResponse> } | undefined)
    ?.outgoing;
  return typeof outgoing?.destroy === 'function' &&
    typeof outgoing.once === 'function'
    ? (outgoing as NodeResponse)
    : undefined;
}

/** The same body, one piece at a time, that `watch` can end from outside. */
function endable(
  source: ReadableStream<Uint8Array>,
  watch: (end: () => void) => () => void,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let over = false;
  let release = () => {};
  const finish = () => {
    if (over) return false;
    over = true;
    release();
    return true;
  };
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        release = watch(() => {
          if (!finish()) return;
          controller.error(new Error('Somebody else signed in'));
          void reader.cancel().catch(() => {});
        });
      },
      async pull(controller) {
        try {
          const chunk = await reader.read();
          if (over) return;
          if (!chunk.done) controller.enqueue(chunk.value);
          else if (finish()) controller.close();
        } catch (error) {
          if (finish()) controller.error(error);
        }
      },
      async cancel(reason) {
        finish();
        await reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}
