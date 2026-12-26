/** @vitest-environment jsdom */
import { setSseRelease } from '@kontourai/station-sdk/client';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import {
  ensureOrchestrationEventStream,
  resetSessionReadModelRefreshForTests,
} from '../hooks/orchestration/ensureOrchestrationEventStream';
import { getStreamConnectionState } from '../hooks/orchestration/streamConnectionState';

afterEach(() => {
  setSseRelease('none');
  resetSessionReadModelRefreshForTests();
  vi.unstubAllGlobals();
});

test('a tab that comes back is not current until the server says it caught up', async () => {
  const origin = 'https://hidden-tab.example.test';
  const connections: {
    lastEventId: string | null;
    push(frame: string): void;
  }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes('/api/orchestration/events'))
        return Response.json({ success: true, data: [] });
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            connections.push({
              lastEventId: new Headers(init?.headers).get('Last-Event-ID'),
              push: (frame) =>
                controller.enqueue(new TextEncoder().encode(frame)),
            });
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    }),
  );
  const phase = () => getStreamConnectionState(origin).phase;
  const caughtUp = (id: number) =>
    `id: ${id}\nevent: orchestration:caughtUp\ndata: {}\n\n`;
  const client = new QueryClient();
  const release = ensureOrchestrationEventStream(origin, client);
  try {
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    connections[0]!.push(caughtUp(7));
    await vi.waitFor(() => expect(phase()).toBe('caught-up'));

    setSseRelease('all');
    await vi.waitFor(() => expect(phase()).toBe('interrupted'));

    setSseRelease('none');
    await vi.waitFor(() => expect(connections).toHaveLength(2));
    // It asks for what it missed, and says it is catching up meanwhile.
    expect(connections[1]!.lastEventId).toBe('7');
    expect(phase()).toBe('receiving');
    connections[1]!.push(caughtUp(9));
    await vi.waitFor(() => expect(phase()).toBe('caught-up'));
  } finally {
    release();
    client.clear();
  }
});
