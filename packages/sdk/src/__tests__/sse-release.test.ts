import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchSSE } from '../client/http';
import {
  type SseRelease,
  StationStreamReleasedError,
  setSseRelease,
} from '../client/sse-release';

/** A server whose streams stay open until the client closes them. */
function openStreams() {
  const requests: { lastEventId: string | null; open: boolean }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const request = {
        lastEventId: new Headers(init?.headers).get('Last-Event-ID'),
        open: true,
      };
      requests.push(request);
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(`id: ${requests.length}\ndata: x\n\n`),
            );
          },
          cancel() {
            request.open = false;
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    }),
  );
  return requests;
}

const settle = () => new Promise((done) => setTimeout(done, 5));

function subscribe(primary = false) {
  const onError = vi.fn();
  const onRetry = vi.fn();
  const stream = fetchSSE('https://station.example.test/events', {
    primary,
    // A resume that waited out the ladder would time the test out.
    retryDelayMs: 60_000,
    maxRetryDelayMs: 60_000,
    onMessage: () => {},
    onError,
    onRetry,
  });
  return { stream, onError, onRetry };
}

describe('releasing SSE streams (#6937)', () => {
  const closers: (() => void)[] = [];
  const open = (primary?: boolean) => {
    const result = subscribe(primary);
    closers.push(() => result.stream.close());
    return result;
  };

  afterEach(() => {
    for (const close of closers.splice(0)) close();
    setSseRelease('none');
    vi.unstubAllGlobals();
  });

  it('closes the connection, says so, and resumes from the last event', async () => {
    const requests = openStreams();
    const { onError, onRetry } = open();
    await settle();
    setSseRelease('all');
    await settle();
    expect(onRetry).not.toHaveBeenCalled();
    expect(requests.map(({ open }) => open)).toEqual([false]);
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      expect.any(StationStreamReleasedError),
    );

    setSseRelease('none');
    await settle();
    expect(onRetry).toHaveBeenCalledOnce();
    expect(requests).toEqual([
      { lastEventId: null, open: false },
      { lastEventId: '1', open: true },
    ]);
  });

  it.each<[SseRelease, boolean, boolean]>([
    ['secondary', true, true],
    ['secondary', false, false],
    ['all', true, false],
  ])(
    'release %s with primary %s leaves the stream open: %s',
    async (release, primary, stays) => {
      const requests = openStreams();
      open(primary);
      await settle();
      setSseRelease(release);
      await settle();
      expect(requests.map(({ open }) => open)).toEqual([stays]);
    },
  );

  it('opens nothing for a stream created while released', async () => {
    const requests = openStreams();
    setSseRelease('all');
    open();
    await settle();
    expect(requests).toEqual([]);
    setSseRelease('none');
    await settle();
    expect(requests).toHaveLength(1);
  });

  it('connects at once when the page returns before the close settles', async () => {
    const requests = openStreams();
    const { onError } = open();
    await settle();
    setSseRelease('all');
    setSseRelease('none');
    await settle();
    expect(requests.map(({ open }) => open)).toEqual([false, true]);
    expect(onError).toHaveBeenCalledOnce();
  });

  it('makes one request when a restart lands with the return', async () => {
    const requests = openStreams();
    const { stream } = open();
    await settle();
    setSseRelease('all');
    await settle();
    stream.restart();
    setSseRelease('none');
    await settle();
    expect(requests).toHaveLength(2);
  });

  it('still closes for good while released', async () => {
    const requests = openStreams();
    const { stream } = open();
    await settle();
    setSseRelease('all');
    await settle();
    stream.close();
    await stream.completed;
    setSseRelease('none');
    await settle();
    expect(requests).toHaveLength(1);
  });
});
