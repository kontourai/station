/**
 * @vitest-environment jsdom
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, test, vi } from 'vitest';

const host = vi.hoisted(() => ({ current: true }));
const streams = vi.hoisted(
  () =>
    [] as Array<{
      url: string;
      onMessage: (message: { event: string; data: string }) => void;
    }>,
);
vi.mock('@kontourai/station-sdk', () => ({
  fetchSSE: vi.fn(
    (url: string, options: Omit<(typeof streams)[number], 'url'>) => {
      const controller = new AbortController();
      streams.push({ ...options, url });
      return {
        close: vi.fn(() => controller.abort()),
        signal: controller.signal,
        completed: new Promise<void>(() => {}),
        retry: vi.fn(),
        restart: vi.fn(),
      };
    },
  ),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://station.test' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.test',
    authorityKey: host.current ? 'a:1' : 'b:1',
    isCurrent: host.current ? () => host.current : () => !host.current,
  }),
}));

const { show, playSound } = vi.hoisted(() => ({
  show: vi.fn(),
  playSound: vi.fn(),
}));
vi.mock('../contexts/ToastContext', () => ({ toastStore: { show } }));
vi.mock('../lib/notification-sounds', () => ({
  playDeliveredNotificationSound: playSound,
}));
// Fail each delivery, including calls after the module has loaded.
const failRender = vi.hoisted(() =>
  vi.fn<() => void | Promise<void>>(() => {
    throw new Error('Envelope renderer unavailable');
  }),
);
vi.mock('../lib/notification-envelope-toast', () => ({
  showEnvelopeNotificationToast: failRender,
}));

import {
  handleNotificationDeliveredToast,
  NOTIFICATION_TOAST_DISPLAY_MS,
  useServerEvents,
} from '../hooks/useServerEvents';

describe('enveloped delivery toast fallback (#2587 review L6)', () => {
  test('a failed envelope render preserves a malformed fallback and honors valid silence', async () => {
    handleNotificationDeliveredToast({
      id: 'silent-1',
      category: 'agent-done',
      title: 'Silent history entry',
      metadata: {
        envelope: {
          v: 1,
          source: { kind: 'system', subsystem: 'fixture' },
          audience: { kind: 'owner' },
          urgency: 'done',
          interrupt: 'silent',
        },
      },
    });
    handleNotificationDeliveredToast({
      id: 'n-1',
      category: 'agent-done',
      title: 'Tests pass',
      body: 'All green.',
      metadata: { envelope: { v: 1, interrupt: 'silent' } },
    });
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    expect(failRender).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(playSound).toHaveBeenCalledTimes(1));
    expect(show).toHaveBeenCalledWith(
      'Tests pass — All green.',
      undefined,
      NOTIFICATION_TOAST_DISPLAY_MS,
      undefined,
      { envelope: { v: 1, interrupt: 'silent' } },
      undefined,
    );
  });
});

test('a renderer failure after a Station switch cannot show the old fallback', async () => {
  show.mockClear();
  failRender.mockClear();
  let fail!: (error: Error) => void;
  failRender.mockReturnValueOnce(
    new Promise<void>((_, reject) => {
      fail = reject;
    }),
  );
  let current = true;
  handleNotificationDeliveredToast(
    { title: 'Private result', metadata: { envelope: { v: 1 } } },
    () => current,
  );
  await vi.waitFor(() => expect(failRender).toHaveBeenCalledTimes(1));
  current = false;
  fail(new Error('Renderer failed'));
  await vi.dynamicImportSettled();
  expect(show).not.toHaveBeenCalled();
});

test('a Station switch before envelope validation suppresses A and preserves B’s fallback', async () => {
  show.mockClear();
  playSound.mockClear();
  failRender.mockClear();
  host.current = true;
  streams.length = 0;
  const client = new QueryClient();
  const hook = renderHook(() => useServerEvents(), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children),
  });
  const deliver = (index: number, title: string) =>
    streams
      .filter((stream) => stream.url === 'https://station.test/events')
      [index]!.onMessage({
        event: 'notification:delivered',
        data: JSON.stringify({
          title,
          category: 'job-failure',
          metadata: { envelope: { v: 1 } },
        }),
      });
  try {
    act(() => {
      deliver(0, 'Private A result');
      host.current = false;
    });
    hook.rerender();
    // Let A finish under B's authority before sending B's own delivery.
    await vi.dynamicImportSettled();
    expect(failRender).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    expect(playSound).not.toHaveBeenCalled();
    await act(async () => deliver(1, 'Current B result'));
    await vi.waitFor(() =>
      expect(show).toHaveBeenCalledWith(
        'Current B result',
        undefined,
        NOTIFICATION_TOAST_DISPLAY_MS,
        undefined,
        { envelope: { v: 1 } },
        'error',
      ),
    );
    expect(failRender).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(playSound).toHaveBeenCalledTimes(1));
    expect(show.mock.calls.map(([message]) => message)).toEqual([
      'Current B result',
    ]);
  } finally {
    hook.unmount();
    client.clear();
  }
});
