// @vitest-environment jsdom
import type {
  TaskHistory,
  TaskHistoryActor,
  TaskHistoryEntry,
  TaskHistoryText,
} from '@kontourai/station-contracts/task-graph';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../client/http';
import {
  fetchTaskChildren,
  fetchTaskHistory,
  setTaskWorkChat,
} from '../client/task-relationships';
import {
  taskRelationshipKey,
  useSetTaskParentMutation,
} from '../query-domains/taskRelationships';

beforeEach(() =>
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
  })),
);
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});
const child = { taskId: 'child', taskCreatedAt: '2026-10-01T00:00:00.000Z' };
const old = { ...child, taskId: 'old' };
const next = { ...child, taskId: 'next' };
const scope = {
  apiBase: 'http://station.test',
  authorityKey: 'viewer',
  isCurrent: () => true,
};
const result = { child, parent: next, previousParent: old, revision: 2 };

function harness() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

test('reparent refreshes both parent lists and child, preserving other connection and unrelated relationship caches', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ success: true, data: result })),
  );
  const { client, wrapper } = harness();
  const keys = [child, old, next].map((task) =>
    taskRelationshipKey(scope, task, 'children'),
  );
  const unrelated = taskRelationshipKey(
    scope,
    { ...child, taskId: 'other' },
    'children',
  );
  const otherAuthority = taskRelationshipKey(
    { ...scope, authorityKey: 'another-viewer' },
    old,
    'children',
  );
  for (const key of [...keys, unrelated, otherAuthority])
    client.setQueryData(key, []);
  const hook = renderHook(() => useSetTaskParentMutation(scope), { wrapper });
  await act(async () => {
    await hook.result.current.mutateAsync({
      operationId: 'move',
      child,
      parent: next,
      expectedRevision: 1,
    });
  });
  expect(keys.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([
    true,
    true,
    true,
  ]);
  expect(client.getQueryState(unrelated)?.isInvalidated).toBe(false);
  expect(client.getQueryState(otherAuthority)?.isInvalidated).toBe(false);
});

test('lost authority rejects the waiting mutation and keeps the canonical relationship cache untouched', async () => {
  let deliver!: (response: Response) => void;
  const fetch = vi.fn<typeof globalThis.fetch>(
    () =>
      new Promise<Response>((resolve) => {
        deliver = resolve;
      }),
  );
  vi.stubGlobal('fetch', fetch);
  let valid = true;
  const captured = { ...scope, isCurrent: () => valid };
  const { client, wrapper } = harness();
  const key = taskRelationshipKey(captured, child, 'children');
  client.setQueryData(key, ['authorized baseline']);
  const hook = renderHook(() => useSetTaskParentMutation(captured), {
    wrapper,
  });
  let pending!: Promise<unknown>;
  act(() => {
    pending = hook.result.current.mutateAsync({
      operationId: 'move',
      child,
      parent: next,
      expectedRevision: 1,
    });
  });
  // Wait for transport admission, then retire the captured reader before settlement.
  await act(async () => {
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  });
  valid = false;
  await act(async () => {
    deliver(Response.json({ success: true, data: result }));
    await expect(pending).rejects.toThrow('connection changed');
  });
  expect(client.getQueryData(key)).toEqual(['authorized baseline']);
  expect(client.getQueryState(key)?.isInvalidated).toBe(false);
});

test('dedicated client sends exact canonical conversation identity, revision and incarnation using encoded paths', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      Response.json({
        success: true,
        data: { task: { ...child, taskId: 'child/slash' }, children: [] },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        success: true,
        data: {
          task: child,
          conversationId: 'conversation-not-session',
          linked: false,
          revision: 4,
        },
      }),
    );
  vi.stubGlobal('fetch', fetch);
  await fetchTaskChildren(
    scope.apiBase,
    { ...child, taskId: 'child/slash' },
    { requestScope: scope },
  );
  await setTaskWorkChat(
    scope.apiBase,
    {
      operationId: 'unlink',
      task: child,
      conversationId: 'conversation-not-session',
      expectedRevision: 3,
      linked: false,
    },
    { requestScope: scope },
  );
  expect(String(fetch.mock.calls[0][0])).toContain(
    '/api/tasks/child%2Fslash/children?taskCreatedAt=',
  );
  expect(fetch.mock.calls[1][1]).toMatchObject({
    method: 'DELETE',
    body: JSON.stringify({
      operationId: 'unlink',
      task: child,
      conversationId: 'conversation-not-session',
      expectedRevision: 3,
    }),
  });
});

test.each([
  { task: child, chats: [] },
  { task: child, children: [{ id: 'malformed' }] },
  { task: { taskId: child.taskId, taskCreatedAt: 'not-a-date' }, children: [] },
])(
  'rejects malformed relationship response before exposing child data (%j)',
  async (data) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ success: true, data })),
    );
    await expect(
      fetchTaskChildren(scope.apiBase, child, { requestScope: scope }),
    ).rejects.toThrow('Task relationship unavailable');
  },
);

test('cancels an oversized UTF-8 relationship stream before consuming the full response', async () => {
  const chunk = new TextEncoder().encode('界'.repeat(16384));
  const cancel = vi.fn();
  let pulls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              pulls++;
              if (pulls === 1)
                controller.enqueue(
                  new TextEncoder().encode('{"success":true,"data":{"task":'),
                );
              else if (pulls < 100) controller.enqueue(chunk);
              else controller.close();
            },
            cancel,
          }),
        ),
    ),
  );
  await expect(
    fetchTaskChildren(scope.apiBase, child, { requestScope: scope }),
  ).rejects.toThrow();
  expect(cancel).toHaveBeenCalledOnce();
  expect(pulls).toBeLessThan(50);
});

test('a complete history reaches the page as Station sent it', async () => {
  const named = { name: 'Maya', you: true, owner: true, former: true } as const;
  const person: TaskHistoryActor = { kind: 'person', ...named };
  const actors: TaskHistoryActor[] = [
    person,
    { kind: 'agent', id: 'scout', name: 'Scout', for: named, unverified: true },
    { kind: 'automation', name: 'Nightly check', setUpBy: named },
    { kind: 'station', reason: 'failed_start' },
    { kind: 'unknown' },
  ];
  const at = '2026-12-26T08:00:00.000Z';
  // Every field, so one this client does not know cannot get lost unnoticed.
  const text: Required<TaskHistoryText> = {
    field: 'chat',
    before: 'old',
    after: 'new',
    removed: true,
    link: 'added',
    opens: { kind: 'chat', conversationId: 'chat-1', title: 'Moorings' },
  };
  const entry: Required<TaskHistoryEntry> = {
    id: 'change-1',
    at,
    kind: 'change',
    by: person,
    agent: { id: 'scout', name: 'Scout' },
    status: { before: 'todo', after: 'review' },
    texts: [
      text,
      {
        field: 'parent',
        link: 'added',
        opens: { kind: 'task', taskId: 'regatta', title: 'Regatta' },
      },
    ],
    unconfirmed: true,
    textsRemovedBy: person,
  };
  const history: Required<TaskHistory> = {
    task: child,
    entries: [entry],
    total: 1,
    before: 4,
    states: actors.map((by) => ({ at, by, status: { after: 'todo' } })),
    complete: true,
    canRemoveTexts: true,
    planKeptForReview: true,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ success: true, data: history })),
  );
  expect(
    await fetchTaskHistory(scope.apiBase, child, {}, { requestScope: scope }),
  ).toEqual(history);
});
