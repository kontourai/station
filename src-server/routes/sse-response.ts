import type { Context } from 'hono';
import type { SSEStreamingApi } from 'hono/streaming';
import { streamSSE as honoStreamSSE } from 'hono/streaming';
import { SSE_KEEPALIVE_INTERVAL_MS } from '../constants.js';
import { beginSyncWork, endSyncWork } from '../utils/sync-work-timing.js';

/**
 * Construct an SSE response that reverse proxies must deliver incrementally.
 * Route code must use this seam instead of importing Hono's helper directly.
 */
export const streamSSE: typeof honoStreamSSE = (c, callback, onError) => {
  c.header('X-Accel-Buffering', 'no');
  return honoStreamSSE(c, callback, onError);
};

/** Response for streams that check authority at the consumer's pull boundary. */
export function demandSseResponse(
  c: Context,
  body: ReadableStream<Uint8Array>,
): Response {
  c.header('X-Accel-Buffering', 'no');
  c.header('Content-Type', 'text/event-stream');
  c.header('Cache-Control', 'private, no-store');
  return c.body(body);
}

/**
 * The `event: ping` keepalive frame shared by the four event-style ping
 * streams under `routes/`: `operations/scheduler.ts`,
 * `orchestration/orchestration.ts` (both through `sseKeepalive` below),
 * `orchestration/events.ts` and `orchestration/project-task-rooms.ts` (both
 * keeping their own loops, for the reasons on `sseKeepalive`). One definition
 * so a fifth event-style stream cannot quietly invent `keepalive` or
 * `heartbeat`.
 *
 * BOTH fields are load-bearing on the wire, and each has a different consumer:
 * `packages/sdk/src/client/project-task-rooms.ts` is the only code that reads
 * the event NAME (`message.event === 'ping'`), so renaming it breaks that
 * stream live. The CLI never reads the name at all — `consumeSseFrames`
 * (`packages/cli/src/commands/session-client.ts`) pulls only the `data: `
 * line and skips the frame because that payload is EMPTY, so it is merely
 * tolerant: give the frame a non-empty `data` and it reaches the CLI's
 * `JSON.parse` and is handed to `onFrame` as though it were a chat event.
 * `scheduler.routes.test.ts` asserts the emitted bytes for both fields.
 *
 * NOT every Station SSE stream. The chat stream keeps a separate, deliberate
 * wire shape: `runtime/conversation/stream-orchestrator.ts`
 * `startSSEKeepalive` (used by `routes/chat/chat-primary-stream.ts`) writes a
 * bare SSE comment, `':ping\n\n'`, on its own 15s
 * `SSE_KEEPALIVE_INTERVAL_MS` — a different constant from `constants.ts`'s.
 * That shape is pinned in both directions (`stream-orchestrator.test.ts`
 * asserts it is not a `data: ` frame; the SDK's `chatRuntimeStream.test.ts`
 * asserts its parser ignores it), because its consumer only acts on `data: `
 * lines. Do not fold the two together.
 */
export const SSE_KEEPALIVE_FRAME: {
  readonly event: string;
  readonly data: string;
} = { event: 'ping', data: '' };

export interface SseKeepaliveOptions {
  /** A lost grant ends the stream even when no events arrive. */
  isCurrent?: () => boolean;
  /**
   * Called when a keepalive write rejects. Default: swallowed. A rejected
   * write must never escape the interval callback as an unhandled rejection,
   * which is why this is a hook rather than a returned promise.
   */
  onWriteError?: (error: unknown) => void;
}

/**
 * Writes `SSE_KEEPALIVE_FRAME` to `stream` every `intervalMs` and returns the
 * function that stops it. Also stops on abort — but callers must still call
 * the returned stop from their own cleanup, because Hono only notifies
 * subscribers registered before `abort()` ran (`utils/stream.ts`: `abort()`
 * sets `aborted` and drains `abortSubscribers` once), so a stream that
 * aborted during setup never calls back.
 *
 * Only for streams that write the keepalive straight to the stream at the
 * shared cadence. Four other keepalive loops deliberately keep their own:
 * `routes/operations/monitoring.ts` (a synthetic `MonitoringEvent`
 * heartbeat, not this frame); `routes/orchestration/events.ts` (writes
 * through its paired-device `writeFrame` and touches a connection lease on
 * success); `routes/orchestration/project-task-rooms.ts` (a 15s
 * authorization cadence that pings as a side effect); and
 * `runtime/conversation/stream-orchestrator.ts` `startSSEKeepalive`, which is
 * outside `routes/` entirely and writes the comment-style `':ping\n\n'`
 * described on `SSE_KEEPALIVE_FRAME` above.
 */
export function sseKeepalive(
  stream: SSEStreamingApi,
  intervalMs: number = SSE_KEEPALIVE_INTERVAL_MS,
  options: SseKeepaliveOptions = {},
): () => void {
  let pending = false;
  const timer = setInterval(() => {
    const startedAt = beginSyncWork();
    try {
      if (stream.aborted || stream.closed) return;
      if (options.isCurrent?.() === false) {
        stream.abort();
        return;
      }
      if (pending) return;
      pending = true;
      stream
        .writeSSE(SSE_KEEPALIVE_FRAME)
        .catch((error: unknown) => {
          options.onWriteError?.(error);
        })
        .finally(() => {
          pending = false;
        });
    } finally {
      endSyncWork('timer.sse-keepalive', startedAt);
    }
  }, intervalMs);
  const stop = (): void => {
    clearInterval(timer);
  };
  stream.onAbort(stop);
  return stop;
}
