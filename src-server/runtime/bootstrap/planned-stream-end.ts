/**
 * A live stream whose caller can be decided only by asking again ends itself
 * after a while, so that the next connection is decided afresh. Today that is
 * an account sign-in from a provider that cannot re-read a session live: a
 * stream asks it nothing per frame, so it is bounded in time instead. Local
 * accounts, devices, the owner and other Stations are asked on every frame
 * and are not bounded (`isRequestAskerUnchanged` in `runtime-routes.ts`).
 *
 * The end is announced, never a failure: a last frame
 * ({@link SSE_PLANNED_RECONNECT_EVENT}) tells the client to come back after a
 * short, spread delay from the same resume position (`Last-Event-ID` for the
 * Session stream; the general stream's resumed notice re-reads what it shows).
 * The frame is inserted between two of the handler's frames, which Hono writes
 * one per chunk, and the handler's stream is then cancelled, so it cleans up
 * exactly as for a client that went away.
 */
import { SSE_PLANNED_RECONNECT_EVENT } from '@kontourai/station-contracts/http';

/** How long such a stream lives, at most. */
export const PLANNED_STREAM_LIFETIME_MS = 5 * 60_000;
/** Ends are spread over this much before the lifetime, so they never all come at once. */
const END_SPREAD_MS = 30_000;
/** And each client waits up to this long before it reconnects. */
const RECONNECT_SPREAD_MS = 2_000;

export interface PlannedStreamEndDeps {
  /** Whether this request's stream is bounded (see the module). */
  bounded(request: Request): boolean;
  random?: () => number;
  lifetimeMs?: number;
}

/** When a bounded stream ends: within the spread before its lifetime. */
export function plannedStreamEndInMs(
  random: () => number = Math.random,
  lifetimeMs = PLANNED_STREAM_LIFETIME_MS,
): number {
  return Math.max(
    0,
    lifetimeMs - Math.floor(random() * Math.min(END_SPREAD_MS, lifetimeMs)),
  );
}

/** The last frame of a bounded stream. */
export function plannedReconnectFrame(
  random: () => number = Math.random,
): string {
  const afterMs = Math.floor(random() * RECONNECT_SPREAD_MS);
  return `event: ${SSE_PLANNED_RECONNECT_EVENT}\ndata: ${JSON.stringify({ afterMs })}\n\n`;
}

/**
 * The same body, ended after `endInMs` with `lastFrame`. Each chunk of the
 * source passes whole; the last frame goes between two of them.
 */
export function withPlannedEnd(
  body: ReadableStream<Uint8Array>,
  endInMs: number,
  lastFrame: string,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ended = false;
  const stopSource = (reason?: unknown) => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    void reader.cancel(reason).catch(() => {});
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      timer = setTimeout(() => {
        if (ended) return;
        ended = true;
        try {
          controller.enqueue(new TextEncoder().encode(lastFrame));
          controller.close();
        } catch {
          // The client went away first; nothing is waiting for the frame.
        }
        stopSource();
      }, endInMs);
      (timer as { unref?: () => void }).unref?.();
    },
    async pull(controller) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch (error) {
        if (ended) return;
        ended = true;
        stopSource();
        controller.error(error);
        return;
      }
      if (ended) return;
      if (chunk.done) {
        ended = true;
        stopSource();
        controller.close();
        return;
      }
      controller.enqueue(chunk.value);
    },
    cancel(reason) {
      ended = true;
      stopSource(reason);
    },
  });
}

/**
 * Bounds every event stream of a request {@link PlannedStreamEndDeps.bounded}
 * says is bounded. Mounted before the routes, it wraps the answer they give.
 */
export function installPlannedStreamEnd(
  app: {
    use(
      path: '*',
      handler: (
        c: {
          req: { raw: Request };
          res: Response;
        },
        next: () => Promise<void>,
      ) => Promise<void>,
    ): unknown;
  },
  deps: PlannedStreamEndDeps,
): void {
  app.use('*', async (c, next) => {
    await next();
    const response = c.res;
    if (
      !response.body ||
      !response.headers.get('content-type')?.startsWith('text/event-stream') ||
      !deps.bounded(c.req.raw)
    )
      return;
    const random = deps.random ?? Math.random;
    c.res = new Response(
      withPlannedEnd(
        response.body,
        plannedStreamEndInMs(random, deps.lifetimeMs),
        plannedReconnectFrame(random),
      ),
      {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      },
    );
  });
}
