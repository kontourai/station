/** The guard asked and was told no: this caller no longer has access. */
export class ProjectAuthorizationEndedError extends Error {
  constructor() {
    super('Project authorization ended before response delivery.');
    this.name = 'ProjectAuthorizationEndedError';
  }
}
/**
 * Whether a chunk holds nothing but `revoked` frames: they carry a room's id
 * or a fixed reason, and tell the client its access ended, not the connection.
 */
export function isRevokedNotice(chunk: Uint8Array): boolean {
  return /^(?:event: revoked\ndata: \{"(?:key|reason)":"[\w-]{1,64}"\}\n\n)+$/.test(
    new TextDecoder().decode(chunk),
  );
}
/**
 * Recheck Project membership at transport release, including queued chunks.
 * `afterEnd` names what may still leave once membership has ended.
 */
export async function guardProjectResponse(
  response: Response,
  current: () => Promise<boolean>,
  atRelease?: (chunk: Uint8Array) => Uint8Array,
  afterEnd?: (chunk: Uint8Array) => boolean,
): Promise<Response> {
  if (!(await current())) {
    void response.body?.cancel().catch(() => {});
    return Response.json(
      { success: false, error: 'Project not found' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
  if (!response.body)
    return new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  const reader = response.body.getReader();
  let closed = false;
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (closed) return;
        try {
          const next = await reader.read();
          if (next.done) {
            closed = true;
            controller.close();
            return;
          }
          if (!(await current()) && !afterEnd?.(next.value))
            throw new ProjectAuthorizationEndedError();
          controller.enqueue(atRelease ? atRelease(next.value) : next.value);
        } catch (error) {
          closed = true;
          void reader.cancel().catch(() => {});
          controller.error(error);
        }
      },
      cancel(reason) {
        closed = true;
        void reader.cancel(reason).catch(() => {});
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
