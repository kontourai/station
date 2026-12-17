import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../client/http';
import {
  fetchTaskWriteBack,
  reviewTrackerWrite,
} from '../query-domains/taskWriteBack';

beforeEach(() => vi.stubGlobal('fetch', vi.fn()));
afterEach(() => {
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});
test('reads the selected Task and rejects another Task or an unsupported host', async () => {
  const entry = {
    id: 'attempt',
    taskId: 'task one',
    taskCreatedAt: '2026-10-24T00:00:00.000Z',
    ordinal: 1,
    target: {
      kind: 'chat',
      system: 'discord',
      destination: 'channel',
      action: 'message',
    },
    initiatedBy: { kind: 'person', id: 'owner' },
    attemptedAt: '2026-10-24T00:00:00.000Z',
    retryOf: null,
    state: 'failed',
    failureReason: 'Unavailable',
    settledAt: '2026-10-24T00:00:01.000Z',
  };
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(JSON.stringify({ success: true, data: { entries: [entry] } })),
  );
  expect(
    await fetchTaskWriteBack('https://station.example', 'task one'),
  ).toEqual({ entries: [entry] });
  expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe(
    'https://station.example/api/tasks/task%20one/write-back',
  );
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(JSON.stringify({ success: true, data: { entries: [entry] } })),
  );
  await expect(
    fetchTaskWriteBack('https://station.example', 'another'),
  ).rejects.toThrow('invalid');
  vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 404 }));
  await expect(
    fetchTaskWriteBack('https://station.example', 'task one'),
  ).rejects.toThrow('not supported');
});

test('sends only the reviewed update to its Station and refuses a mismatched confirmation', async () => {
  const scope = { apiBase: 'https://station.example', authorityKey: 'owner' };
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    credential: 'fixture',
    requestAuthority: { ...scope, isCurrent: () => true },
  }));
  const input = {
    taskCreatedAt: '2026-10-24T00:00:00.000Z',
    action: 'comment' as const,
    comment: 'A note',
  };
  const data = {
    destination: 'github:acme/demo#3',
    actor: '@sam',
    action: 'Post comment',
    content: 'A note',
    revision: 'a'.repeat(64),
  };
  vi.mocked(fetch).mockImplementation(async () =>
    Response.json({ success: true, data }),
  );
  expect(await reviewTrackerWrite(scope, 'task one', input)).toEqual(data);
  const [url, request] = vi.mocked(fetch).mock.calls[0];
  expect(url).toBe('https://station.example/api/tasks/task%20one/write-back');
  expect(request?.method).toBe('POST');
  expect(JSON.parse(String(request?.body))).toEqual(input);
  await expect(
    reviewTrackerWrite(scope, 'task one', {
      ...input,
      revision: 'b'.repeat(64),
    }),
  ).rejects.toThrow('Invalid tracker');
  vi.mocked(fetch).mockResolvedValueOnce(
    Response.json({ success: true, data: { ...data, blocked: 42 } }),
  );
  await expect(reviewTrackerWrite(scope, 'task one', input)).rejects.toThrow(
    'Invalid tracker',
  );
});
