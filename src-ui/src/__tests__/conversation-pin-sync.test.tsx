// @vitest-environment jsdom
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { markHomeStartPainted } from '../app-shell/after-home-paint';
import {
  ConversationWorkStateProvider,
  useConversationWorkState,
} from '../components/chat-dock/useConversationWorkState';
import { useInboxGroups } from '../components/chat-dock/useInboxGroups';
import { useChangeInboxPin } from '../components/inbox-row/useInboxRowIdentityActions';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { readSnoozes, writeSnooze } from '../utils/activity-snooze-store';
import { pinInboxItem, readInboxPins } from '../utils/inbox-pin-store';
import type { HomeWorkItem } from '../views/home/home-view-model';

const host = vi.hoisted(() => ({
  scope: {
    apiBase: 'https://station.test',
    authorityKey: 'owner',
    isCurrent: () => true,
  },
}));
vi.mock('../contexts/ApiBaseContext', async (original) => ({
  ...(await original<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => host.scope,
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(),
}));
vi.mock('../hooks/useInboxRowActionsPreview', () => ({
  useInboxRowActionsPreview: () => true,
}));

const chat: HomeWorkItem = {
  id: 'row',
  conversationId: 'conversation',
  kind: 'chat',
  title: 'Review changes',
  kindLabel: 'Direct chat',
  projectLabel: 'Station',
  agentLabel: 'Codex',
  modelLabel: 'GPT',
  lifecycleLabel: 'Running',
  updatedAt: Date.now(),
};
/** The Station's own rule: of two choices the later one stands. */
let records: Record<string, { pinnedAt: number | null; at: number }>;
let status: number | 'offline';
let puts: string[];
let keepsPins: boolean;

beforeEach(() => {
  markHomeStartPainted();
  localStorage.clear();
  records = {};
  status = 200;
  puts = [];
  keepsPins = true;
  setClientCredentialResolver(() => ({
    origin: host.scope.apiBase,
    requestAuthority: host.scope,
  }));
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      if (request.method === 'GET')
        return Response.json({
          success: true,
          data: {
            settled: {},
            hidden: {},
            snoozes: {},
            snoozeSnapshot: 1,
            keepsTasks: true,
            ...(keepsPins && {
              pins: Object.fromEntries(
                Object.entries(records).flatMap(([id, { pinnedAt }]) =>
                  pinnedAt === null ? [] : [[id, pinnedAt]],
                ),
              ),
            }),
          },
        });
      const id = decodeURIComponent(path.split('/').at(-2) ?? '');
      puts.push(id);
      if (status === 'offline') throw new TypeError('Disconnected');
      if (status !== 200)
        return Response.json({ success: false, error: 'Gone' }, { status });
      const { pinned, ago } = (await request.json()) as {
        pinned: boolean;
        ago: number;
      };
      const at = Date.now() - ago;
      if (!records[id] || records[id].at < at)
        records[id] = { pinnedAt: pinned ? at : null, at };
      return Response.json({ success: true });
    },
  );
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
});

function mount(namespace: string, item = chat) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const items = [item];
  return renderHook(
    () => {
      const groups = useInboxGroups(items, Date.now());
      return {
        work: useConversationWorkState(),
        pin: useChangeInboxPin(),
        pinned: groups.find(({ id }) => id === 'pinned')?.items.length === 1,
      };
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
          <AuthorityPersistenceContext.Provider
            value={{ status: 'verified', namespace, observation: null }}
          >
            <ConversationWorkStateProvider>
              {children}
            </ConversationWorkStateProvider>
          </AuthorityPersistenceContext.Provider>
        </QueryClientProvider>
      ),
    },
  );
}
const ready = (view: ReturnType<typeof mount>) =>
  waitFor(() => expect(view.result.current.work.supported).toBe(true));
const refresh = () =>
  act(() => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
  });

test.each([
  ['a chat', chat, 'conversation'],
  ['a Task', { ...chat, id: 't1', kind: 'task' as const }, 'task:t1'],
])('%s pinned on one device is pinned on the other', async (_, item, key) => {
  const [desktop, phone] = [mount('desktop', item), mount('phone', item)];
  await Promise.all([ready(desktop), ready(phone)]);
  act(() => desktop.result.current.pin(item, true));
  expect(desktop.result.current.pinned).toBe(true);
  await waitFor(() =>
    expect(records[key]?.pinnedAt).toEqual(expect.any(Number)),
  );
  refresh();
  await waitFor(() => expect(phone.result.current.pinned).toBe(true));
  act(() => phone.result.current.pin(item, false));
  await waitFor(() => expect(records[key].pinnedAt).toBeNull());
  refresh();
  await waitFor(() => expect(desktop.result.current.pinned).toBe(false));
});

test('a pin this browser kept moves to the Station with its own time', async () => {
  vi.spyOn(Date, 'now').mockReturnValueOnce(Date.now() - 3_600_000);
  pinInboxItem(chat, 'desktop');
  const { pinnedAt } = readInboxPins('desktop').row;
  const view = mount('desktop');
  await waitFor(() =>
    expect(records.conversation?.pinnedAt).toBeCloseTo(pinnedAt, -3),
  );
  expect(readInboxPins('desktop')).toEqual({});
  await waitFor(() => expect(view.result.current.pinned).toBe(true));
});

test('an old pin does not undo an unpin made since', async () => {
  vi.spyOn(Date, 'now').mockReturnValueOnce(Date.now() - 3_600_000);
  pinInboxItem(chat, 'phone');
  records.conversation = { pinnedAt: null, at: Date.now() - 60_000 };
  const phone = mount('phone');
  await waitFor(() => expect(puts).toEqual(['conversation']));
  await waitFor(() => expect(phone.result.current.pinned).toBe(false));
  expect(readInboxPins('phone')).toEqual({});
});

test('a pin made without a connection survives a reload and is sent later', async () => {
  const before = mount('phone');
  await ready(before);
  status = 'offline';
  act(() => before.result.current.pin(chat, true));
  await waitFor(() => expect(puts).toHaveLength(1));
  before.unmount();
  status = 200;
  const after = mount('phone');
  await waitFor(() => expect(after.result.current.pinned).toBe(true));
  await waitFor(() => expect(records.conversation?.pinnedAt).toBeTruthy());
});

test('the pin of a chat deleted since is dropped', async () => {
  pinInboxItem(chat, 'phone');
  status = 410;
  const phone = mount('phone');
  await waitFor(() => expect(puts).toHaveLength(1));
  await waitFor(() => expect(phone.result.current.pinned).toBe(false));
  refresh();
  await ready(phone);
  expect(puts).toHaveLength(1);
});

test.each([
  ['an older Station', chat, false],
  [
    'a chat of another app',
    { ...chat, controlMode: 'read-only-attached' as const },
    true,
  ],
])('%s leaves the pin on this device', async (_, item, station) => {
  keepsPins = station;
  const view = mount('desktop', item);
  await ready(view);
  act(() => view.result.current.pin(item, true));
  expect(view.result.current.pinned).toBe(true);
  expect(Object.keys(readInboxPins('desktop'))).toEqual(['row']);
  expect(puts).toEqual([]);
});

test('pinning a snoozed row wakes it', () => {
  const now = Date.now();
  writeSnooze(chat.id, now + 60_000, now, 'desktop');
  const view = mount('desktop');
  act(() => view.result.current.pin(chat, true));
  expect(readSnoozes(now, 'desktop')).toEqual({});
});
