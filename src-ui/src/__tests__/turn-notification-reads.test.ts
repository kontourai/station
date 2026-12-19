/**
 * @vitest-environment jsdom
 *
 * A turn-completion record is read once the person attends to its chat —
 * on screen in a focused window WITH recent input — so the server cancels a
 * watched failure's escalation to their other devices; focus alone (a
 * window left open on a long turn) never reads it. Driven through the real
 * chat and navigation stores and real DOM input events; only the read
 * request is stubbed.
 */

import type { Notification } from '@kontourai/station-contracts/notification';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const { markNotificationRead, notificationFeed } = vi.hoisted(() => ({
  markNotificationRead: vi.fn(),
  notificationFeed: { data: [] as Notification[] },
}));
vi.mock('@kontourai/station-sdk/notification-read', () => ({
  markNotificationRead,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useNotificationsQuery: () => notificationFeed,
}));

import { act, renderHook } from '@testing-library/react';
import { activeChatsStore } from '../contexts/active-chats-store';
import { navigationStore } from '../contexts/NavigationContext';
import { FOCUS_INPUT_RECENCY_MS } from '../hooks/focusReporter';
import {
  INPUT_RECHECK_MS,
  startTurnNotificationReads,
} from '../hooks/orchestration/turnNotificationReads';
import { useTurnNotificationReads } from '../hooks/useTurnNotificationReads';
import { activateNotification } from '../lib/notification-activation';
import { openNotificationTarget } from '../lib/notification-open-runtime';
import { subscribeToNotificationOpen } from '../lib/notificationOpen';

let principal = 'operator';
let readerBase = 'https://station.test';
vi.mock('../contexts/ApiBaseContext', async (original) => ({
  ...(await original<object>()),
  useHostRequestAuthorityScope: () => {
    const captured = principal;
    const apiBase = readerBase;
    return {
      apiBase,
      authorityKey: captured,
      isCurrent: () => captured === principal && apiBase === readerBase,
    };
  },
}));

const CHAT = 'thread-watched';
let focused = true;

function turnRecord(
  id: string,
  overrides: Partial<Notification> & { readAt?: string } = {},
): Notification {
  const { readAt, ...rest } = overrides;
  return {
    id,
    source: 'turn-completion',
    category: 'turn-failed',
    title: 'Your agent needs attention',
    priority: 'high',
    status: 'delivered',
    scheduledAt: null,
    deliveredAt: '2026-10-19T00:00:00.000Z',
    createdAt: '2026-10-19T00:00:00.000Z',
    updatedAt: '2026-10-19T00:00:00.000Z',
    metadata: {
      sessionId: CHAT,
      envelope: {
        v: 1,
        source: { kind: 'system', subsystem: 'turn-completion' },
        audience: { kind: 'session-readers', sessionId: CHAT },
        urgency: 'failed',
        target: { kind: 'session', sessionId: CHAT },
        interrupt: 'default',
        ...(readAt ? { readAt, readBy: 'device:phone' } : {}),
      },
    },
    ...rest,
  } as Notification;
}

const readIds = () =>
  markNotificationRead.mock.calls.map(([input]) => input.id);
let stop: (() => void) | undefined;
/** Real input, as the person would make it; moves past the recheck throttle. */
function input() {
  vi.advanceTimersByTime(1_000);
  window.dispatchEvent(new Event('keydown'));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-10-19T12:00:00Z'));
  focused = true;
  principal = 'operator';
  readerBase = 'https://station.test';
  notificationFeed.data = [];
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  markNotificationRead.mockReset().mockResolvedValue('read');
  activeChatsStore.initChat(CHAT, {
    agentSlug: 'dev-agent',
    agentName: 'Dev Agent',
    title: 'Watched chat',
    conversationId: CHAT,
    currentSessionId: CHAT,
  });
  navigationStore.setDockState(true);
  navigationStore.setActiveChat(CHAT);
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
  stop?.();
  stop = undefined;
  activeChatsStore.removeChat(CHAT);
  navigationStore.setActiveChat(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function start() {
  const reads = startTurnNotificationReads();
  stop = reads.stop;
  return reads;
}

test('a failure in the chat on screen, in a focused window with recent input, is read once', () => {
  const reads = start();
  input();
  reads.update([turnRecord('n-1')]);
  reads.update([turnRecord('n-1')]);
  expect(readIds()).toEqual(['n-1']);
});

test('a focused window nobody is touching does not read a failure; the first input does', () => {
  const reads = start();
  reads.update([turnRecord('n-1')]);
  window.dispatchEvent(new Event('focus'));
  expect(readIds()).toEqual([]);
  input();
  expect(readIds()).toEqual(['n-1']);
});

test('input older than the recency window no longer counts as attention', () => {
  const reads = start();
  input();
  vi.advanceTimersByTime(FOCUS_INPUT_RECENCY_MS + 1);
  reads.update([turnRecord('n-1')]);
  expect(readIds()).toEqual([]);
});

test('not while the window is unfocused, even with input', () => {
  focused = false;
  const reads = start();
  input();
  reads.update([turnRecord('n-1')]);
  expect(readIds()).toEqual([]);
  focused = true;
  input();
  expect(readIds()).toEqual(['n-1']);
});

test('a chat that is not on screen is not read until it is opened', () => {
  navigationStore.setActiveChat('another-chat');
  const reads = start();
  input();
  reads.update([turnRecord('n-1')]);
  expect(readIds()).toEqual([]);
  navigationStore.setActiveChat(CHAT);
  expect(readIds()).toEqual(['n-1']);
});

test('only unread turn-completion records are read', () => {
  const reads = start();
  input();
  reads.update([
    turnRecord('already-read', { readAt: '2026-10-19T00:00:01.000Z' }),
    turnRecord('dismissed', { status: 'dismissed' }),
    turnRecord('other-writer', { source: 'agent' }),
    turnRecord('n-1'),
  ]);
  expect(readIds()).toEqual(['n-1']);
});

test('a failed read is retried on the next change', async () => {
  markNotificationRead.mockRejectedValueOnce(new Error('offline'));
  const reads = start();
  input();
  reads.update([turnRecord('n-1')]);
  await Promise.resolve();
  await Promise.resolve();
  reads.evaluate();
  expect(readIds()).toEqual(['n-1', 'n-1']);
});

// An OS alert's open link names its record (`openedNotification`, added by
// the server's link builder). Opening it reads that record with no input.
test('input before the reader loads counts for the first live turn, only while recent', async () => {
  const view = renderHook(() => useTurnNotificationReads());
  try {
    input();
    vi.advanceTimersByTime(FOCUS_INPUT_RECENCY_MS - 1);
    notificationFeed.data = [turnRecord('first')];
    view.rerender();
    await vi.dynamicImportSettled();
    expect(readIds()).toEqual(['first']);

    vi.advanceTimersByTime(2);
    notificationFeed.data = [turnRecord('next')];
    view.rerender();
    expect(readIds()).toEqual(['first']);
    input();
    expect(readIds()).toEqual(['first', 'next']);
  } finally {
    view.unmount();
  }
});

test('a Web Push tap: the page loads on the link, the parameter leaves the URL on mount, and the record is read', async () => {
  window.history.replaceState(
    null,
    '',
    '/?surface=activity&session=thread-watched&openedNotification=n-tapped',
  );
  const view = renderHook(() => useTurnNotificationReads(), {
    reactStrictMode: true,
  });
  // Taken off the URL on mount, before the reader's chunk has loaded.
  const params = new URLSearchParams(window.location.search);
  expect(params.has('openedNotification')).toBe(false);
  expect(params.get('session')).toBe('thread-watched');
  await vi.dynamicImportSettled();
  expect(readIds()).toEqual(['n-tapped']);
  view.unmount();
});

test('an alert opened before the reader loads is still read once it does', async () => {
  const view = renderHook(() => useTurnNotificationReads());
  navigationStore.navigate('/', {
    surface: 'chat',
    session: 'thread-watched',
    openedNotification: 'n-early',
  });
  expect(
    new URLSearchParams(window.location.search).has('openedNotification'),
  ).toBe(false);
  await vi.dynamicImportSettled();
  expect(readIds()).toEqual(['n-early']);
  view.unmount();
});

test('the first input starts the reader and marks the notification for the visible chat', async () => {
  notificationFeed.data.push(turnRecord('n-attended'));
  const view = renderHook(() => useTurnNotificationReads());
  try {
    expect(readIds()).toEqual([]);
    input();
    await vi.dynamicImportSettled();
    expect(readIds()).toEqual(['n-attended']);
  } finally {
    view.unmount();
  }
});

test('a desktop alert click: the app navigates to the link and reads the record it names', async () => {
  const view = renderHook(() => useTurnNotificationReads());
  await vi.dynamicImportSettled();
  const unsubscribe = subscribeToNotificationOpen(
    ({ pathname, params }) => navigationStore.navigate(pathname, params),
    Promise.resolve({
      listen: async () => () => {},
      take: async () =>
        '/?surface=activity&session=thread-watched&openedNotification=n-clicked',
    }),
  );
  await vi.waitFor(() => expect(readIds()).toEqual(['n-clicked']));
  expect(
    new URLSearchParams(window.location.search).has('openedNotification'),
  ).toBe(false);
  unsubscribe();
  view.unmount();
});

test('an alert opened before the reader loads cannot mark a record under a replacement authority', async () => {
  const view = renderHook(() => useTurnNotificationReads());
  navigationStore.navigate('/inbox', { openedNotification: 'n-previous' });
  principal = 'replacement';
  view.rerender();
  await vi.dynamicImportSettled();
  expect(readIds()).toEqual([]);
  view.unmount();
});

test('an Inbox alert from a saved Station reads only after the verified origin is selected', async () => {
  const sending = {
    id: 'sending',
    name: 'Reports',
    url: 'https://reports.test',
    environmentId: 'reports',
  };
  const other = {
    id: 'other',
    name: 'Other',
    url: 'https://other.test',
    environmentId: 'other',
  };
  let active = other;
  readerBase = other.url;
  const view = renderHook(() => useTurnNotificationReads());
  expect(markNotificationRead).not.toHaveBeenCalled();
  const deps = {
    connections: () => [sending, other],
    active: () => active,
    committedActiveId: () => active.id,
    setActiveConnection: async (id: string) => {
      expect(id).toBe(sending.id);
      active = sending;
      principal = 'reports-owner';
      readerBase = sending.url;
      await act(async () => view.rerender());
    },
    navigate: (pathname: string, params: Record<string, string>) =>
      navigationStore.navigate(pathname, params),
  };
  await expect(
    openNotificationTarget(
      {
        pathname: '/inbox',
        origin: sending.url,
        stationId: 'reports',
        params: { openedNotification: 'n-report' },
      },
      deps,
    ),
  ).resolves.toBe('switched');
  await vi.dynamicImportSettled();
  expect(markNotificationRead).toHaveBeenCalledExactlyOnceWith({
    id: 'n-report',
    clientSessionId: expect.any(String),
    requestScope: expect.objectContaining({
      apiBase: sending.url,
      authorityKey: 'reports-owner',
    }),
  });
  await expect(
    openNotificationTarget(
      {
        pathname: '/inbox',
        origin: sending.url,
        stationId: 'other',
        params: { openedNotification: 'n-foreign' },
      },
      deps,
    ),
  ).resolves.toBe('not-saved');
  expect(readIds()).toEqual(['n-report']);
  view.unmount();
});

// The reviewer's probe: an agent's (or REST) link naming another record.
// Opened from the inbox or a toast it must not read that record, which
// would stop its escalation; only the server's OS-alert links name one.
test('opening a stored link that names another record does not read that record', async () => {
  const view = renderHook(() => useTurnNotificationReads());
  await vi.dynamicImportSettled();
  const hostile = {
    ...turnRecord('n-hostile'),
    source: 'agent',
    metadata: {
      envelope: {
        v: 1,
        source: { kind: 'agent', sessionId: 's1', assurance: 'bound' },
        audience: { kind: 'session-readers', sessionId: 's1' },
        urgency: 'attention',
        target: {
          kind: 'path',
          path: '/notifications?openedNotification=victim',
        },
        interrupt: 'default',
      },
    },
  } as Notification;
  await activateNotification(hostile);
  // Any navigation would have run synchronously above; let reads settle.
  await Promise.resolve();
  expect(readIds()).not.toContain('victim');
  expect(
    new URLSearchParams(window.location.search).get('openedNotification'),
  ).toBeNull();
  view.unmount();
});

test('plain focus with no opened link and no input reads nothing', () => {
  const reads = start();
  reads.update([turnRecord('n-1')]);
  window.dispatchEvent(new Event('focus'));
  navigationStore.setActiveChat(CHAT);
  expect(readIds()).toEqual([]);
});

test('input inside the recheck window is checked once more when it closes', () => {
  focused = false;
  const reads = start();
  input();
  reads.update([turnRecord('n-1')]);
  expect(readIds()).toEqual([]);
  // The window gains focus with no event, and the person types again before
  // the throttle window closes: only the trailing check can see it.
  focused = true;
  window.dispatchEvent(new Event('keydown'));
  expect(readIds()).toEqual([]);
  vi.advanceTimersByTime(INPUT_RECHECK_MS);
  expect(readIds()).toEqual(['n-1']);
});
