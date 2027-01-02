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
import { useSnoozeOnlyHere } from '../components/chat-dock/useWorkSnoozes';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { readSnoozes, writeSnooze } from '../utils/activity-snooze-store';
import type { HomeWorkItem } from '../views/home/home-view-model';
import { useHomeWorkLanes } from '../views/home/useHomeWorkLanes';
import type { WorkFactsById } from '../views/home/work-facts';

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
let records: Record<string, { until: number | null; revision: number }>;
let online: boolean;
let supportsWorkState: boolean;
let supportsSnoozes: boolean;
let supportsTasks: boolean;
let writes: string[];
beforeEach(() => {
  markHomeStartPainted();
  localStorage.clear();
  records = {};
  online = true;
  supportsWorkState = supportsSnoozes = supportsTasks = true;
  writes = [];
  vi.spyOn(globalThis, 'setInterval');
  vi.spyOn(globalThis, 'clearInterval');
  setClientCredentialResolver(() => ({
    origin: host.scope.apiBase,
    requestAuthority: host.scope,
  }));
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      if (
        path === '/api/conversations/work-state' &&
        request.method === 'GET'
      ) {
        if (!supportsWorkState) return new Response(null, { status: 404 });
        return Response.json({
          success: true,
          data: {
            settled: {},
            hidden: {},
            ...(supportsSnoozes && { snoozes: records, snoozeSnapshot: 12345 }),
            ...(supportsTasks && { keepsTasks: true }),
          },
        });
      }
      const put = /^\/api\/conversations\/([^/]+)\/work-state$/.exec(path);
      if (put && request.method === 'PUT') {
        const id = decodeURIComponent(put[1]);
        const { snoozeUntil, expectedRevision, snapshot } =
          (await request.json()) as {
            snapshot: number;
            snoozeUntil: number | null;
            expectedRevision: number;
          };
        writes.push(path);
        if (!online) throw new TypeError('Disconnected');
        if (
          snapshot !== 12345 ||
          (records[id]?.revision ?? 0) !== expectedRevision
        )
          return Response.json(
            { success: false, error: 'Snooze changed' },
            { status: 409 },
          );
        records[id] = {
          until: snoozeUntil,
          revision: expectedRevision + 1,
        };
        return Response.json({ success: true });
      }
      throw new Error(`Unexpected request ${request.method} ${path}`);
    },
  );
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
});

function mount(namespace: string, item = chat, facts?: WorkFactsById) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderHook(
    (row: HomeWorkItem) => {
      const work = useConversationWorkState();
      const home = useHomeWorkLanes([row], facts);
      const inbox = useInboxGroups([row], Date.now(), facts);
      return {
        work,
        home,
        onlyHere: useSnoozeOnlyHere(row, facts?.get(row.id)),
        shelf: inbox.find((group) => group.items.length)?.id,
      };
    },
    {
      initialProps: item,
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

// Exercise the registered foreground refetch without a real 15 second sleep.
function tickInboxes() {
  const timers = vi.mocked(globalThis.setInterval).mock;
  const cleared = vi.mocked(globalThis.clearInterval).mock.calls;
  const active = timers.calls.filter(
    ([, ms], index) =>
      ms === 15_000 &&
      !cleared.some(([id]) => id === timers.results[index].value),
  );
  expect(active).toHaveLength(2);
  act(() => {
    for (const [tick] of active) if (typeof tick === 'function') tick();
  });
}

test('a snooze follows a chat to a second live inbox and an approval wakes both devices', async () => {
  const desktop = mount('desktop');
  const phone = mount('phone');
  for (const device of [desktop, phone])
    await waitFor(() =>
      expect(device.result.current.work.snoozes).toBeDefined(),
    );
  const until = Date.now() + 60_000;
  act(() => desktop.result.current.home.snooze(chat.id, until));
  await waitFor(() =>
    expect(records.conversation).toEqual({ until, revision: 1 }),
  );
  tickInboxes();
  for (const device of [desktop, phone]) {
    await waitFor(() => expect(device.result.current.shelf).toBe('snoozed'));
    expect(device.result.current.home.snoozedUntil.get(chat.id)).toBe(until);
  }
  // The request.opened observer clears the record on the host.
  records.conversation = { until: null, revision: 2 };
  for (const device of [desktop, phone])
    device.rerender({ ...chat, lifecycleLabel: 'Needs attention' });
  tickInboxes();
  for (const device of [desktop, phone]) {
    await waitFor(() => expect(device.result.current.shelf).toBe('needsYou'));
    expect(device.result.current.home.needsYou[0].id).toBe(chat.id);
  }
});

test.each([true, false])(
  'an offline change survives a remount and yields to newer Station state (%s)',
  async (newer) => {
    const desktop = mount('desktop');
    await waitFor(() =>
      expect(desktop.result.current.work.snoozes).toBeDefined(),
    );
    online = false;
    const until = Date.now() + 60_000;
    act(() => desktop.result.current.home.snooze(chat.id, until));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(desktop.result.current.shelf).toBe('snoozed');
    desktop.unmount();
    online = true;
    if (newer) records.conversation = { until: null, revision: 2 };
    const restored = mount('desktop');
    await waitFor(() =>
      expect(restored.result.current.work.snoozes).toBeDefined(),
    );
    await waitFor(() =>
      expect(records.conversation).toEqual(
        newer ? { until: null, revision: 2 } : { until, revision: 1 },
      ),
    );
    expect(restored.result.current.shelf).toBe(newer ? 'running' : 'snoozed');
    expect(writes).toHaveLength(newer ? 1 : 2);
  },
);

test('Wake now clears the personal record without waiting for expiry', async () => {
  records.conversation = { until: Date.now() + 60_000, revision: 4 };
  const phone = mount('phone');
  await waitFor(() => expect(phone.result.current.shelf).toBe('snoozed'));
  act(() => phone.result.current.home.wake(chat.id));
  await waitFor(() =>
    expect(records.conversation).toEqual({ until: null, revision: 5 }),
  );
  expect(phone.result.current.shelf).toBe('running');
});

test('an unseen change on the host wins a race with a write', async () => {
  const phone = mount('phone');
  await waitFor(() => expect(phone.result.current.work.snoozes).toBeDefined());
  const until = Date.now() + 60_000;
  records.conversation = { until, revision: 3 };
  act(() => phone.result.current.home.snooze(chat.id, until + 60_000));
  await waitFor(() =>
    expect(phone.result.current.home.snoozedUntil.get(chat.id)).toBe(until),
  );
  expect(writes).toHaveLength(1);
});

test('a network failure retries on reconnect while the same page stays mounted', async () => {
  const phone = mount('phone');
  await waitFor(() => expect(phone.result.current.work.snoozes).toBeDefined());
  online = false;
  const until = Date.now() + 60_000;
  act(() => phone.result.current.home.snooze(chat.id, until));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(phone.result.current.shelf).toBe('snoozed');
  online = true;
  act(() => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
  });
  await waitFor(() =>
    expect(records.conversation).toEqual({ until, revision: 1 }),
  );
});

test('a Task is put off on the Station, like a chat', async () => {
  const task = { ...chat, id: 't1', kind: 'task' as const };
  const view = mount('desktop', task);
  await waitFor(() => expect(view.result.current.work.snoozes).toBeDefined());
  const until = Date.now() + 60_000;
  act(() => view.result.current.home.snooze('t1', until));
  await waitFor(() =>
    expect(records).toEqual({ 'task:t1': { until, revision: 1 } }),
  );
  expect(view.result.current.shelf).toBe('snoozed');
  expect(view.result.current.onlyHere).toBe(false);
});

test.each([
  ['nothing', undefined, 'device'],
  ['a shorter snooze', 30_000, 'device'],
  ['a longer snooze', 90_000, 'station'],
  ['a chat somebody woke', null, 'awake'],
] as const)(
  'what this device kept moves to a Station that holds %s',
  async (_, held, wins) => {
    const now = Date.now();
    const kept = now + 60_000;
    writeSnooze(chat.id, kept, now, 'desktop');
    const until = held && now + held;
    if (until !== undefined) records.conversation = { until, revision: 4 };
    const view = mount('desktop');
    await waitFor(() => expect(readSnoozes(now, 'desktop')).toEqual({}));
    await waitFor(() =>
      expect(records.conversation.until).toBe(wins === 'device' ? kept : until),
    );
    expect(writes).toHaveLength(wins === 'device' ? 1 : 0);
    await waitFor(() =>
      expect(view.result.current.shelf).toBe(
        wins === 'awake' ? 'running' : 'snoozed',
      ),
    );
  },
);

test.each(['no work-state route', 'older', 'peer', 'task', 'third-party'])(
  '%s keeps snoozes local',
  async (kind) => {
    supportsWorkState = kind !== 'no work-state route';
    supportsSnoozes = kind !== 'older';
    // A Station from before Tasks could be put off there.
    supportsTasks = kind !== 'task';
    const row = { ...chat };
    if (kind === 'task') row.kind = 'task';
    if (kind === 'third-party') row.controlMode = 'read-only-attached';
    const view = mount(
      'desktop',
      row,
      new Map([[row.id, { hostDetails: kind !== 'peer' }]]),
    );
    await waitFor(() =>
      expect(view.result.current.work.query.dataUpdatedAt).toBeGreaterThan(0),
    );
    expect(view.result.current.work.supported).toBe(supportsWorkState);
    act(() => view.result.current.home.snooze(chat.id, Date.now() + 60_000));
    expect(view.result.current.shelf).toBe('snoozed');
    expect(writes).toEqual([]);
    // Said where the others are not local too.
    expect(view.result.current.onlyHere).toBe(
      ['peer', 'task', 'third-party'].includes(kind),
    );
  },
);

test('a chat asked in a channel comes back when its snooze is over, on Home and in the list', async () => {
  const facts: WorkFactsById = new Map([
    [
      'row',
      {
        askedIn: {
          kind: 'channel',
          projectSlug: 'island',
          channelId: 'general',
          messageId: 'question',
        },
      },
    ],
  ]);
  const never = mount('never', chat, facts);
  await waitFor(() => expect(never.result.current.work.snoozes).toBeDefined());
  expect(never.result.current.shelf).toBeUndefined();
  expect(never.result.current.home.running).toEqual([]);

  // Its time is over, or the person woke it early.
  for (const until of [Date.now() - 1_000, null]) {
    records = { conversation: { until, revision: 1 } };
    const after = mount(`after-${until}`, chat, facts);
    await waitFor(() => expect(after.result.current.shelf).toBe('running'));
    expect(after.result.current.home.running).toHaveLength(1);
  }
});
