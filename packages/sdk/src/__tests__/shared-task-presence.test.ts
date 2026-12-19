import type { ProjectSharedTaskSummary } from '@kontourai/station-contracts/project-shared-task';
import { afterEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../client/http';
import {
  changeProjectSharedTaskPresence,
  readProjectSharedTaskPresence,
  watchProjectSharedTaskHistory,
} from '../client/project-shared-tasks';

const apiBase = 'https://station.example';
const principalId = `human:deployment:${'a'.repeat(64)}`;
const shared = {
  version: 'station.shared-project-task/v1',
  shareId: '11111111-1111-4111-8111-111111111111',
  project: {
    stationId: 'station',
    localProjectId: 'project',
    localProjectSlug: 'demo',
    portableProjectId: 'portable',
  },
  task: {
    id: 'task',
    createdAt: '2026-12-12T00:00:00.000Z',
    status: 'ready',
    title: 'Private title',
  },
  sharedAt: '2026-12-12T01:00:00.000Z',
} satisfies ProjectSharedTaskSummary;
const generation = '22222222-2222-4222-8222-222222222222';
const visitId = '33333333-3333-4333-8333-333333333333';
const leaseId = '44444444-4444-4444-8444-444444444444';
const person = {
  key: '55555555-5555-4555-8555-555555555555',
  label: 'Participant 7',
};
const view = {
  version: 'station.shared-task-presence/v1',
  shareId: shared.shareId,
  generation,
  canPublish: true,
  selfLabel: 'Participant 5',
  people: [person],
};
const ok = (data: unknown) => Response.json({ success: true, data });
afterEach(() => {
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
});

test('binds account and publication in headers only, without using the app bearer or any Task content', async () => {
  setClientCredentialResolver(() => ({
    origin: apiBase,
    credential: 'operator-credential',
  }));
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(ok(view))
    .mockResolvedValueOnce(ok({ ...view, leaseId }))
    .mockResolvedValueOnce(ok({ ...view, leaseId }))
    .mockResolvedValueOnce(ok(view));
  vi.stubGlobal('fetch', fetch);
  await expect(
    readProjectSharedTaskPresence(apiBase, shared, { principalId }),
  ).resolves.toEqual(view);
  const actions = [
    { command: 'show', generation, visitId },
    { command: 'renew', generation, visitId, leaseId },
    { command: 'hide', generation, visitId, leaseId },
  ] as const;
  for (const action of actions) {
    const value = await changeProjectSharedTaskPresence(
      apiBase,
      shared,
      action,
      { principalId },
    );
    expect(value.leaseId).toBe(action.command === 'hide' ? undefined : leaseId);
  }
  for (const [index, [url, init]] of fetch.mock.calls.entries()) {
    expect(url).toBe(
      `${apiBase}/api/projects/demo/shared-work/task/presence?share=${shared.shareId}`,
    );
    const headers = new Headers(init?.headers);
    expect(headers.has('Authorization')).toBe(false);
    expect(headers.get('X-Station-Typing')).toBe('1');
    expect(
      JSON.parse(decodeURIComponent(headers.get('X-Station-Presence')!)),
    ).toEqual({
      project: shared.project,
      task: { id: 'task', createdAt: shared.task.createdAt },
      principalId,
    });
    expect(init?.body).toBe(
      index ? JSON.stringify(actions[index - 1]) : undefined,
    );
  }
});

test.each([
  { shareId: visitId },
  { leaseId },
  { unexpected: 'private' },
  { selfLabel: undefined },
  { canPublish: false },
  { canType: false },
  { canPublish: false, selfLabel: undefined, canType: true },
  { people: [{ ...person, typing: false }] },
  { people: [{ ...person, typing: 'text' }] },
  { people: [{ ...person, typing: true, caret: 3 }] },
  { people: [{ ...person, principalId }] },
  { people: [{ ...person, label: 'guest@example.org' }] },
  { people: [person, person] },
  { people: [{ ...person, label: view.selfLabel }] },
  { people: new Array(33).fill(person) },
])('refuses stale or identifying roster data %j', async (change) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ok({ ...view, ...change })),
  );
  await expect(
    readProjectSharedTaskPresence(apiBase, shared, { principalId }),
  ).rejects.toThrow(/shared Task presence/);
});

test('refuses surplus command fields before transport and mismatched generations, leases and oversized replies on return', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(ok({ ...view, generation: visitId, leaseId }))
    .mockResolvedValueOnce(ok({ ...view, leaseId: visitId }))
    .mockResolvedValueOnce(ok({ ...view, selfLabel: 'x'.repeat(10000) }));
  vi.stubGlobal('fetch', fetch);
  const command = { command: 'renew', generation, visitId, leaseId } as const;
  const extra = { ...command, draft: 'not shared' };
  await expect(
    changeProjectSharedTaskPresence(apiBase, shared, extra, { principalId }),
  ).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  for (let index = 0; index < 2; index++) {
    await expect(
      changeProjectSharedTaskPresence(apiBase, shared, command, {
        principalId,
      }),
    ).rejects.toThrow(/Mismatched/);
  }
  await expect(
    readProjectSharedTaskPresence(apiBase, shared, { principalId }),
  ).rejects.toThrow();
});

test.each([true, false])(
  'presence hint is opt-in (%s) and malformed frames never disturb history or the Brief',
  async (enabled) => {
    const frames = [
      ['presence-changed', '{}'],
      ['presence-available', '{}'],
      ['presence-changed', '{}'],
      ['presence-changed', '{"private":"text"}'],
      ['changed', '{}'],
      ['document-changed', '{}'],
      ['presence-available', '{}'],
      ['presence-unavailable', '{}'],
      ['presence-available', '{}'],
    ]
      .map(([event, data]) => `event: ${event}\ndata: ${data}\n\n`)
      .join('');
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frames));
      },
    });
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () =>
        new Response(stream, {
          headers: { 'Content-Type': 'text/event-stream' },
        }),
    );
    vi.stubGlobal('fetch', fetch);
    const events: string[] = [];
    const changed = vi.fn();
    const document = vi.fn();
    const watch = watchProjectSharedTaskHistory(apiBase, shared, changed, {
      authentication: 'omit',
      onDocumentChanged: document,
      presence: enabled
        ? { principalId, onEvent: (event) => events.push(event) }
        : undefined,
    });
    try {
      await vi.waitFor(() => expect(document).toHaveBeenCalledOnce());
      expect(changed).toHaveBeenCalledOnce();
      expect(
        new Headers(fetch.mock.calls[0]?.[1]?.headers).has('X-Station-Typing'),
      ).toBe(false);
      expect(
        new Headers(fetch.mock.calls[0]?.[1]?.headers).has(
          'X-Station-Presence',
        ),
      ).toBe(enabled);
    } finally {
      watch.close();
      await watch.completed;
    }
    expect(events).toEqual(
      enabled
        ? [
            'available',
            'changed',
            'unavailable',
            'available',
            'unavailable',
            'available',
            'unavailable',
          ]
        : [],
    );
  },
);

test('typing requires a positive sequence and the exact live lease without any text or caret fields', async () => {
  const active = {
    ...view,
    canType: true,
    people: [{ ...person, typing: true }],
  };
  const approved = { ...active, leaseId };
  const typing = {
    command: 'typing',
    generation,
    visitId,
    leaseId,
    typing: true,
    sequence: 1,
  } as const;
  const transport = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(ok(active))
    .mockResolvedValueOnce(ok(approved))
    .mockResolvedValueOnce(ok(approved))
    .mockResolvedValueOnce(ok({ ...approved, leaseId: visitId }))
    .mockResolvedValueOnce(ok({ ...view, leaseId }));
  vi.stubGlobal('fetch', transport);
  const options = { principalId };
  for (const patch of [
    { text: 'secret' },
    { caret: 1 },
    { sequence: 0 },
    { sequence: 1.1 },
    { sequence: Number.MAX_SAFE_INTEGER + 1 },
    { typing: 0 },
    { leaseId: undefined },
  ]) {
    await expect(
      changeProjectSharedTaskPresence(
        apiBase,
        shared,
        { ...typing, ...patch } as typeof typing,
        options,
      ),
    ).rejects.toThrow();
  }
  expect(transport).not.toHaveBeenCalled();
  await expect(
    readProjectSharedTaskPresence(apiBase, shared, options),
  ).resolves.toEqual(active);
  for (const command of [typing, { ...typing, typing: false, sequence: 2 }]) {
    await expect(
      changeProjectSharedTaskPresence(apiBase, shared, command, options),
    ).resolves.toEqual(approved);
    const init = transport.mock.calls[transport.mock.calls.length - 1]?.[1];
    expect(JSON.parse(String(init?.body))).toEqual(command);
    expect(new Headers(init?.headers).get('X-Station-Typing')).toBe('1');
  }
  await expect(
    changeProjectSharedTaskPresence(apiBase, shared, typing, options),
  ).rejects.toThrow(/Mismatched/);
  await expect(
    changeProjectSharedTaskPresence(apiBase, shared, typing, options),
  ).rejects.toThrow(/Mismatched/);
});
