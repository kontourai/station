import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  fetchSSE: vi.fn(),
}));
vi.mock('../client/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../client/http')>()),
  fetchSSE: mocks.fetchSSE,
}));

import {
  commandProjectTaskRoomLive,
  discoverProjectTaskRoom,
  fetchProjectTaskRoomDocument,
  fetchProjectTaskRoomHistory,
  parseAuthoritativeProjectTaskRoomDocumentEvent,
  planProjectTaskRoomEdit,
  submitProjectTaskRoomBatch,
  subscribeProjectTaskRoomEvents,
} from '../client/project-task-rooms';

function response(data: unknown) {
  return new Response(JSON.stringify({ success: true, data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function liveRead() {
  return {
    generation: 'generation-1',
    viewerActorId: 'actor-viewer',
    scope: { projectId: 'project-1', taskId: 'task-1' },
    state: 'active',
    participants: [
      {
        actor: { actorId: 'actor-1', kind: 'agent', label: 'Codex' },
        work: {
          sessionId: 'session-1',
          workName: 'Room UI',
          workState: 'working',
          startedAt: 1,
        },
        publication: 'published',
      },
    ],
    panes: [],
    cursors: [],
    result: { outcome: 'updated' },
  };
}

beforeEach(() => {
  mocks.fetch.mockReset();
  vi.stubGlobal('fetch', mocks.fetch);
  mocks.fetchSSE.mockReset();
});

afterEach(() => vi.unstubAllGlobals());

describe('ProjectTaskRoom SDK client', () => {
  test('uses the explicit credential on Task room reads and Plan edits and refuses a different origin before fetch', async () => {
    const origin = 'https://station.test';
    const options = {
      credential: 'example',
      credentialOrigin: origin,
      requireCredential: true,
    };
    const readAndEdit = (api: string) => [
      () => discoverProjectTaskRoom(api, 't', options),
      () => fetchProjectTaskRoomDocument(api, 't', undefined, options),
      () => fetchProjectTaskRoomHistory(api, 't', {}, options),
      () =>
        planProjectTaskRoomEdit(
          api,
          't',
          {
            intentId: 'i',
            desiredText: 'Plan',
            selection: { anchor: 0, focus: 0 },
          },
          options,
        ),
      () =>
        submitProjectTaskRoomBatch(
          api,
          't',
          { intentId: 'i', intentDigest: 'a'.repeat(64) },
          options,
        ),
    ];
    for (const call of readAndEdit('https://other.test'))
      await expect(call()).rejects.toThrow('credential for this target');
    expect(mocks.fetch).not.toHaveBeenCalled();
    for (const call of readAndEdit(origin)) {
      mocks.fetch.mockResolvedValueOnce(response({ kind: 'unavailable' }));
      await expect(call()).resolves.toMatchObject({ kind: 'unavailable' });
    }
    expect(mocks.fetch).toHaveBeenCalledTimes(5);
    for (const [, init] of mocks.fetch.mock.calls)
      expect(new Headers(init.headers).get('authorization')).toBe(
        'Bearer example',
      );
  });
  test.each([
    ['unknown', { event: 'future-event', id: 'bad-1', data: '{}' }],
    ['malformed', { event: 'document', id: 'bad-2', data: '{' }],
  ] as const)(
    'does not checkpoint a %s protocol frame after reporting it',
    (_label, message) => {
      let transportCallbacks: any;
      mocks.fetchSSE.mockImplementation((_url, callbacks) => {
        transportCallbacks = callbacks;
        return {
          close: vi.fn(),
          restart: vi.fn(),
          completed: Promise.resolve(),
        };
      });
      const onError = vi.fn();
      const onCheckpoint = vi.fn();
      const onEvent = vi.fn();

      subscribeProjectTaskRoomEvents('https://station.test', 'task-1', {
        onError,
        onCheckpoint,
        onEvent,
      });
      const accepted = transportCallbacks.onMessage(message);
      if (accepted !== false) {
        transportCallbacks.onCheckpoint({ id: message.id });
      }

      expect(accepted).toBe(false);
      expect(onError).toHaveBeenCalledOnce();
      expect(onEvent).not.toHaveBeenCalled();
      expect(onCheckpoint).not.toHaveBeenCalled();
    },
  );

  test.each([
    [{ kind: 'unchanged' }, { kind: 'unchanged' }],
    [
      { kind: 'refused', reason: 'stale authority' },
      { kind: 'refused', reason: 'stale authority' },
    ],
  ])('parses edit planning outcome %#', async (wire, expected) => {
    mocks.fetch.mockResolvedValue(response(wire));
    await expect(
      planProjectTaskRoomEdit('https://station.test', 'task-1', {
        intentId: 'intent-1',
        desiredText: 'draft',
        selection: { anchor: 5, focus: 5 },
      }),
    ).resolves.toEqual(expected);
  });

  test('preserves exact settled batch text for authoritative adoption', async () => {
    mocks.fetch.mockResolvedValue(
      response({
        kind: 'duplicate',
        revision: 'revision-2',
        text: 'server-settled text',
      }),
    );
    await expect(
      submitProjectTaskRoomBatch('https://station.test', 'task-1', {
        intentId: 'intent-1',
        intentDigest: 'a'.repeat(64),
      }),
    ).resolves.toEqual({
      kind: 'duplicate',
      revision: 'revision-2',
      text: 'server-settled text',
    });
  });

  test('normalizes only ordered committed document events without a GET', () => {
    expect(
      parseAuthoritativeProjectTaskRoomDocumentEvent({
        kind: 'committed',
        revision: 'swsr-v1:revision',
        text: 'authoritative document',
      }),
    ).toEqual({
      kind: 'snapshot',
      revision: 'swsr-v1:revision',
      text: 'authoritative document',
    });
    expect(
      parseAuthoritativeProjectTaskRoomDocumentEvent({
        kind: 'duplicate',
        revision: 'swsr-v1:old',
        text: 'older document',
      }),
    ).toBeUndefined();
    expect(
      parseAuthoritativeProjectTaskRoomDocumentEvent({ kind: 'committed' }),
    ).toBeUndefined();
  });

  test('returns only the parsed live snapshot and sends a closed watch command', async () => {
    mocks.fetch.mockResolvedValue(
      response({
        kind: 'available',
        generation: 'generation-1',
        viewerActorId: 'actor-viewer',
        snapshot: liveRead(),
        result: { outcome: 'updated' },
      }),
    );
    const result = await commandProjectTaskRoomLive(
      'https://station.test',
      'task-1',
      {
        command: 'watch',
        paneId: 'pane-1',
        targetActorId: 'actor-1',
      },
    );
    expect(result).toMatchObject({
      kind: 'available',
      snapshot: {
        participants: [{ work: { sessionId: 'session-1' } }],
      },
    });
    expect(result).not.toHaveProperty('result');
    expect(result).toHaveProperty('snapshot.result.outcome', 'updated');
    const request = mocks.fetch.mock.calls[0]?.[1] as RequestInit;
    expect(mocks.fetch.mock.calls[0]?.[0]).toBe(
      'https://station.test/api/tasks/task-1/room/live',
    );
    expect(JSON.parse(String(request.body))).toEqual({
      command: 'watch',
      paneId: 'pane-1',
      targetActorId: 'actor-1',
    });
  });

  test.each([
    [{ command: 'join' }, { command: 'join' }],
    [{ command: 'announce' }, { command: 'announce' }],
    [{ command: 'depart' }, { command: 'depart' }],
    [
      { command: 'stop', paneId: 'pane-1' },
      { command: 'stop', paneId: 'pane-1' },
    ],
    [
      { command: 'typing', active: true },
      { command: 'typing', active: true },
    ],
    [
      {
        command: 'cursor',
        generation: 'generation-1',
        workingRevision: 'revision-1',
        selection: { anchor: 1, focus: 2 },
      },
      {
        command: 'cursor',
        generation: 'generation-1',
        workingRevision: 'revision-1',
        selection: { anchor: 1, focus: 2 },
      },
    ],
  ] as const)(
    'sends supported closed live command %#',
    async (command, body) => {
      mocks.fetch.mockResolvedValue(
        response({
          kind: 'available',
          generation: 'generation-1',
          viewerActorId: 'actor-viewer',
          snapshot: liveRead(),
          result: { outcome: 'updated' },
        }),
      );
      await commandProjectTaskRoomLive(
        'https://station.test',
        'task-1',
        command,
      );
      const request = mocks.fetch.mock.calls[0]?.[1] as RequestInit;
      expect(JSON.parse(String(request.body))).toEqual(body);
    },
  );

  test('rejects discovery and live projections bound to another requested task', async () => {
    mocks.fetch.mockResolvedValueOnce(
      response({
        kind: 'existing',
        scope: { projectId: 'project-1', taskId: 'other-task' },
        channelId: 'channel-1',
        assurance: 'L0',
        capabilities: {
          historyRead: true,
          messageWrite: true,
          live: true,
          documentRead: true,
          documentWrite: true,
          revisionLinks: false,
        },
      }),
    );
    await expect(
      import('../client/project-task-rooms').then(
        ({ discoverProjectTaskRoom }) =>
          discoverProjectTaskRoom('https://station.test', 'task-1'),
      ),
    ).rejects.toThrow('Room discovery is invalid');
  });
});
