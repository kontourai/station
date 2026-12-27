/**
 * @vitest-environment jsdom
 */

import { DEFAULT_NOTIFICATION_SOUND_PREFERENCES } from '@kontourai/station-contracts/device-settings';
import type { FetchSseConnection, fetchSSE } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { publishSnoozedChats } from '../utils/snoozed-chats';

const host = vi.hoisted(() => ({ current: true }));
type StreamOptions = Parameters<typeof fetchSSE>[1];
const streams = vi.hoisted(
  () =>
    [] as Array<{
      url: string;
      options: StreamOptions;
      connection: FetchSseConnection;
    }>,
);
vi.mock('@kontourai/station-sdk', () => ({
  fetchSSE: vi.fn((url: string, options: StreamOptions): FetchSseConnection => {
    const controller = new AbortController();
    const completed = new Promise<void>((resolve) => {
      controller.signal.addEventListener('abort', () => resolve(), {
        once: true,
      });
    });
    const connection: FetchSseConnection = {
      signal: controller.signal,
      completed,
      close: () => controller.abort(),
      retry: vi.fn(),
      restart: vi.fn(),
    };
    streams.push({ url, options, connection });
    return connection;
  }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://station.test' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.test',
    authorityKey: host.current ? 'a:1' : 'b:1',
    isCurrent: host.current ? () => host.current : () => !host.current,
  }),
}));

const { show } = vi.hoisted(() => ({ show: vi.fn() }));
const { playDeliveredNotificationSound } = vi.hoisted(() => ({
  playDeliveredNotificationSound: vi.fn(),
}));

vi.mock('../contexts/ToastContext', () => ({
  toastStore: { show },
}));

vi.mock('../lib/notification-sounds', () => ({
  playDeliveredNotificationSound,
}));

import {
  handleNotificationDeliveredToast,
  NOTIFICATION_TOAST_DISPLAY_MS,
  useServerEvents,
} from '../hooks/useServerEvents';

describe('handleNotificationDeliveredToast (station#1100 review fix, HIGH)', () => {
  beforeEach(() => {
    show.mockReset();
    playDeliveredNotificationSound.mockReset();
    const featureSettings = deviceSettingsStore.get('featureSettings');
    deviceSettingsStore.set('featureSettings', {
      ...featureSettings,
      notificationSounds: { ...DEFAULT_NOTIFICATION_SOUND_PREFERENCES },
    });
  });

  test('a job-failure delivery shows a toast bounded to the fixed display duration, not the 24h record TTL', async () => {
    const featureSettings = deviceSettingsStore.get('featureSettings');
    deviceSettingsStore.set('featureSettings', {
      ...featureSettings,
      notificationSounds: {
        ...featureSettings.notificationSounds,
        'job-failure': 'bell',
      },
    });
    handleNotificationDeliveredToast({
      category: 'job-failure',
      title: 'Job "nightly-sync" failed',
      body: 'Something went wrong.',
      // The stored/pushed Notification.ttl for a job-failure is now 24h
      // (WAITING_TTL_MS) — this must NOT reach the toast as its duration.
      ttl: 24 * 60 * 60 * 1000,
      metadata: { link: '/schedule?job=nightly-sync' },
    });

    expect(show).toHaveBeenCalledTimes(1);
    const [message, sessionId, duration, actions, metadata] =
      show.mock.calls[0];
    expect(message).toBe('Job "nightly-sync" failed — Something went wrong.');
    expect(sessionId).toBeUndefined();
    expect(duration).toBe(NOTIFICATION_TOAST_DISPLAY_MS);
    expect(duration).toBeLessThan(60_000); // sanity: nowhere near 24h
    expect(actions).toBeUndefined();
    expect(metadata).toEqual({ link: '/schedule?job=nightly-sync' });
    await vi.waitFor(() =>
      expect(playDeliveredNotificationSound).toHaveBeenCalledWith(
        'job-failure',
        expect.objectContaining({ 'job-failure': 'bell' }),
        undefined,
      ),
    );
  });

  test('an approval-request delivery is still excluded (has its own dedicated UI)', () => {
    handleNotificationDeliveredToast({
      category: 'approval-request',
      title: 'Approval needed',
      body: 'An agent wants to use a tool.',
      ttl: 24 * 60 * 60 * 1000,
    });

    expect(show).not.toHaveBeenCalled();
  });

  // The client's own end-of-turn toast (turnAttentionNotifications.ts) owns
  // these: it toasts a background chat and stays quiet for the chat in front
  // of the user. The server record must not add a second toast.
  test.each(['turn-completed', 'turn-failed', 'turn-stopped'])(
    'a turn-completion %s delivery is not toasted but still chimes',
    async (category) => {
      handleNotificationDeliveredToast({
        source: 'turn-completion',
        category,
        title: 'Your agent finished',
        body: 'Agent finished in session thread-1',
        metadata: { sessionId: 'thread-1', turnId: 'turn-1' },
      });

      expect(show).not.toHaveBeenCalled();
      await vi.waitFor(() =>
        expect(playDeliveredNotificationSound).toHaveBeenCalledWith(
          category,
          expect.any(Object),
          undefined,
        ),
      );
    },
  );

  test('a snoozed chat finishes without a sound, and still chimes when it fails', async () => {
    const release = publishSnoozedChats(
      new Map([['thread-1', Date.now() + 60_000]]),
    );
    const ended = (category: string, urgency: 'done' | 'failed') =>
      handleNotificationDeliveredToast({
        source: 'turn-completion',
        category,
        title: 'Your agent finished',
        metadata: {
          sessionId: 'thread-1',
          envelope: {
            v: 1,
            source: { kind: 'system', subsystem: 'turn-completion' },
            audience: { kind: 'session-readers', sessionId: 'thread-1' },
            urgency,
            interrupt: 'default',
          },
        },
      });
    ended('turn-completed', 'done');
    ended('turn-failed', 'failed');
    await vi.waitFor(() =>
      expect(playDeliveredNotificationSound).toHaveBeenCalled(),
    );
    expect(
      playDeliveredNotificationSound.mock.calls.map(([category]) => category),
    ).toEqual(['turn-failed']);
    release();
  });

  // The skip is keyed on the writer, not the category name: another
  // producer's record in a turn category still toasts.
  test('a turn category from another source still toasts', () => {
    handleNotificationDeliveredToast({
      source: 'plugin-x',
      category: 'turn-completed',
      title: 'Plugin turn finished',
    });
    expect(show).toHaveBeenCalledTimes(1);
  });

  test.each(['scheduler-unhealthy', 'job-missed', 'agent-failed'])(
    'keeps %s visible as a failure',
    (category) => {
      handleNotificationDeliveredToast({ title: 'Needs attention', category });
      expect(show.mock.calls[0][5]).toBe('error');
    },
  );

  test.each(['high', 'urgent'])(
    'preserves %s priority for Important only',
    (priority) => {
      handleNotificationDeliveredToast({ title: 'Action needed', priority });
      expect(show.mock.calls[0][5]).toBe('warning');
    },
  );

  test('a delivery with no title is a no-op (nothing to show)', () => {
    handleNotificationDeliveredToast({ category: 'job-failure', body: 'x' });
    expect(show).not.toHaveBeenCalled();
  });

  test('the fixed duration applies even when ttl is absent entirely', () => {
    handleNotificationDeliveredToast({
      category: 'general',
      title: 'Plain notice',
    });

    expect(show).toHaveBeenCalledTimes(1);
    expect(show.mock.calls[0][2]).toBe(NOTIFICATION_TOAST_DISPLAY_MS);
  });

  test('preserves navigateTo metadata for the notification card action', () => {
    const navigateTo = { project: 'research', layout: 'rss-reader' };

    handleNotificationDeliveredToast({
      category: 'rss-update',
      title: 'New article in Tech Feed',
      metadata: { navigateTo },
    });

    expect(show).toHaveBeenCalledWith(
      'New article in Tech Feed',
      undefined,
      NOTIFICATION_TOAST_DISPLAY_MS,
      undefined,
      { navigateTo },
      undefined,
    );
  });
});

describe('handleNotificationDeliveredToast for an enveloped delivery (#2587)', () => {
  beforeEach(() => show.mockReset());

  test('a silent envelope stays out of toast and sound while an audible delivery still presents', async () => {
    playDeliveredNotificationSound.mockClear();
    const envelope = {
      v: 1,
      source: { kind: 'system', subsystem: 'fixture' },
      audience: { kind: 'owner' },
      urgency: 'failed',
      target: { kind: 'session', sessionId: 'another-session' },
    };
    handleNotificationDeliveredToast({
      id: 'silent-history-1',
      category: 'agent-failed',
      title: 'Silent record',
      metadata: { envelope: { ...envelope, interrupt: 'silent' } },
    });
    handleNotificationDeliveredToast({
      id: 'audible-history-1',
      category: 'agent-failed',
      title: 'Other chat failed',
      metadata: { envelope: { ...envelope, interrupt: 'default' } },
    });
    await vi.waitFor(() => {
      expect(show.mock.calls.map(([title]) => title)).toContain(
        'Other chat failed',
      );
    });
    expect(show.mock.calls.map(([title]) => title)).toEqual([
      'Other chat failed',
    ]);
    await vi.waitFor(() =>
      expect(playDeliveredNotificationSound).toHaveBeenCalledTimes(1),
    );
  });

  test('adds the agent attribution and an Open action', async () => {
    handleNotificationDeliveredToast({
      id: 'n-1',
      category: 'agent-done',
      title: 'Tests pass on fix-login',
      body: 'All green.',
      metadata: {
        chatTitle: 'Fix login',
        envelope: {
          v: 1,
          source: {
            kind: 'agent',
            sessionId: 'session-1',
            agent: 'builder',
            assurance: 'bound',
          },
          audience: { kind: 'session-readers', sessionId: 'session-1' },
          urgency: 'done',
          interrupt: 'default',
        },
      },
    });

    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    const [message, , duration, actions, metadata] = show.mock.calls[0];
    expect(message).toBe('Tests pass on fix-login — All green.');
    expect(duration).toBe(NOTIFICATION_TOAST_DISPLAY_MS);
    expect(actions?.map((action: { label: string }) => action.label)).toEqual([
      'Open',
    ]);
    expect(metadata.attribution).toBe('from builder · Fix login');
  });
});

test('a deferred envelope success cannot show an A delivery after the SSE authority switches to B', async () => {
  show.mockClear();
  host.current = true;
  streams.length = 0;
  const client = new QueryClient();
  const hook = renderHook(() => useServerEvents(), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children),
  });
  const deliver = (index: number, title: string) =>
    streams[index]!.options.onMessage({
      event: 'notification:delivered',
      data: JSON.stringify({ title, metadata: { envelope: { v: 1 } } }),
    });
  try {
    expect(streams.map(({ url }) => new URL(url).pathname)).toEqual([
      '/api/orchestration/events',
      '/events',
    ]);
    act(() => {
      deliver(1, 'Private A result');
      host.current = false;
    });
    hook.rerender();
    expect(streams[0]!.connection.signal.aborted).toBe(true);
    expect(streams[1]!.connection.signal.aborted).toBe(true);
    expect(streams.map(({ url }) => new URL(url).pathname)).toEqual([
      '/api/orchestration/events',
      '/events',
      '/api/orchestration/events',
      '/events',
    ]);
    await act(async () => deliver(3, 'Current B result'));
    await vi.waitFor(() =>
      expect(show).toHaveBeenCalledWith(
        'Current B result',
        undefined,
        NOTIFICATION_TOAST_DISPLAY_MS,
        undefined,
        { envelope: { v: 1 } },
      ),
    );
    expect(show.mock.calls.map(([message]) => message)).toEqual([
      'Current B result',
    ]);
  } finally {
    hook.unmount();
    client.clear();
  }
});
