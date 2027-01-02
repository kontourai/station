import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  ConversationWorkStateStore,
  MAX_HIDDEN_SESSIONS_PER_PERSON,
  MAX_PINS_PER_PERSON,
} from '../../../services/orchestration/conversation-work-state-store.js';
import { createConversationWorkStateRoutes } from '../conversation-work-state.js';

const temp = trackTempDirs();
type WorkStateEnvelope = {
  data: { settled: Record<string, string>; hidden: Record<string, string> };
};
function setup(
  review?: Parameters<typeof createConversationWorkStateRoutes>[0]['review'],
) {
  let enabled = false;
  let current = true;
  const directory = temp('station-work-state-');
  const store = new ConversationWorkStateStore(directory);
  const write = vi.spyOn(store, 'set');
  const hide = vi.spyOn(store, 'setHidden');
  const canRead = vi.fn(async (id: string) => id === 'conversation');
  const canReadSession = vi.fn((id: string) => id === 'external-thread');
  let tasks: { id: string; conversationId?: string; updatedAt: string }[] = [];
  const app = new Hono();
  app.route(
    '/',
    createConversationWorkStateRoutes({
      store,
      review,
      canReview: (request) => !request.headers.has('x-tool'),
      canReviewChat: (id) => id === 'conversation' || id === 'here',
      canRead,
      canReadSession,
      tasks: {
        live: () => tasks,
        read: (_, id) => tasks.find((task) => task.id === id),
      },
      authorityFor: (request) =>
        sessionReadAuthorityFromRequest(
          request.headers.get('x-person') ?? 'human:local:operator',
          undefined,
          undefined,
        ),
      isOwnerDevice: (id) => id === 'phone',
      current: () => current,
      preview: {
        select: (branches) =>
          enabled ? branches.enabled() : branches.disabled(),
      },
    }),
  );
  app.get('/unrelated', (c) => c.text('ordinary conversation route'));
  const put = (settled: unknown, person?: string, id = 'conversation') =>
    app.request(`/${id}/work-state`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(person ? { 'x-person': person } : {}),
      },
      body: JSON.stringify({ settled }),
    });
  const snooze = (
    snoozeUntil: number | null,
    expectedRevision: number,
    person = 'human:local:operator',
    id = 'conversation',
  ) =>
    app.request(`/${id}/work-state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-person': person },
      body: JSON.stringify({
        snoozeUntil,
        expectedRevision,
        snapshot: store.snoozeSnapshot(),
      }),
    });
  const snoozes = async (person: string) => {
    const response = await app.request('/work-state', {
      headers: { 'x-person': person },
    });
    expect(response.status).toBe(200);
    return (
      (await response.json()) as { data: { snoozes: Record<string, unknown> } }
    ).data.snoozes;
  };
  const putHidden = (
    hidden: unknown,
    person?: string,
    id = 'external-thread',
  ) =>
    app.request(`/${id}/inbox-hidden`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(person ? { 'x-person': person } : {}),
      },
      body: JSON.stringify({ hidden }),
    });
  return {
    app,
    store,
    write,
    hide,
    canRead,
    canReadSession,
    directory,
    put,
    putHidden,
    snooze,
    snoozes,
    enable: () => {
      enabled = true;
    },
    disable: () => {
      enabled = false;
    },
    expire: () => {
      current = false;
    },
    haveTasks: (next: typeof tasks) => {
      tasks = next;
    },
  };
}
describe('personal conversation resolution through its routes', () => {
  test('off preview refuses reads and writes with no side effects and leaves ordinary routes available', async () => {
    const h = setup();
    expect((await h.app.request('/work-state')).status).toBe(404);
    expect((await h.put(true)).status).toBe(404);
    expect((await h.putHidden(true)).status).toBe(404);
    expect(h.write).not.toHaveBeenCalled();
    expect(h.hide).not.toHaveBeenCalled();
    expect(h.canRead).not.toHaveBeenCalled();
    expect(h.canReadSession).not.toHaveBeenCalled();
    expect((await h.app.request('/unrelated')).status).toBe(200);
  });
  test('turning the preview off while a write checks access refuses the settlement, snooze or hide with nothing written', async () => {
    const h = setup();
    h.enable();
    const snoozeWrite = vi.spyOn(h.store, 'setSnooze');
    h.canRead.mockImplementation(async (id: string) => {
      h.disable();
      return id === 'conversation';
    });
    h.canReadSession.mockImplementation((id: string) => {
      h.disable();
      return id === 'external-thread';
    });
    for (const write of [
      () => h.put(true),
      () => h.snooze(Date.now() + 60_000, 0),
      () => h.putHidden(true),
    ]) {
      h.enable();
      const response = await write();
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({
        code: 'feature_preview_disabled',
        previewId: 'conversation-resolution',
      });
    }
    expect(h.canRead).toHaveBeenCalledTimes(2);
    expect(h.canReadSession).toHaveBeenCalledOnce();
    expect(h.write).not.toHaveBeenCalled();
    expect(snoozeWrite).not.toHaveBeenCalled();
    expect(h.hide).not.toHaveBeenCalled();
    h.enable();
    h.canRead.mockImplementation(async (id: string) => id === 'conversation');
    const after = await h.app.request('/work-state');
    expect(await after.json()).toMatchObject({
      data: { settled: {}, hidden: {}, snoozes: {}, pins: {} },
    });
  });

  test('snoozing and waking survive restarts and reject stale changes across owner devices', async () => {
    const h = setup();
    const until = Date.now() + 60_000;
    const phone = 'human:device:phone';
    expect((await h.snooze(until, 0)).status).toBe(404);
    h.enable();
    expect((await h.snooze(until, 0)).status).toBe(200);
    await h.put(true);
    const state = { conversation: { until, revision: 1 } };
    expect(await h.snoozes(phone)).toEqual(state);
    expect(
      new ConversationWorkStateStore(h.directory).readSnoozes('personal:owner'),
    ).toEqual({
      conversation: { until, revision: 1, at: expect.any(Number) },
    });
    expect(await h.snoozes('human:tailnet:other')).toEqual({});
    expect((await h.snooze(null, 1, phone)).status).toBe(200);
    expect((await h.snooze(until, 1)).status).toBe(409);
    expect((await h.snooze(until, 0)).status).toBe(409);
    expect(await h.snoozes(phone)).toEqual({
      conversation: { until: null, revision: 2 },
    });
    expect(h.store.read('personal:owner')).toHaveProperty('conversation');
    h.store.forget(['conversation']);
    expect(await h.snoozes(phone)).toEqual({});
  });
  test('a Task is put off under its own name, and shares the snooze of its chat', async () => {
    const h = setup();
    h.enable();
    const owner = 'human:local:operator';
    const until = Date.now() + 60_000;
    const updatedAt = new Date(Date.now() - 60_000).toISOString();
    h.haveTasks([
      { id: 'alone', updatedAt },
      { id: 'with-chat', conversationId: 'conversation', updatedAt },
    ]);
    expect((await h.snooze(until, 0, owner, 'task:alone')).status).toBe(200);
    expect((await h.snooze(until, 0, owner, 'task:with-chat')).status).toBe(
      200,
    );
    expect(await h.snoozes(owner)).toEqual({
      'task:alone': { until, revision: 1 },
      'task:with-chat': { until, revision: 1 },
      conversation: { until, revision: 1 },
    });
    // Waking the chat wakes its Task.
    expect((await h.snooze(null, 1, owner)).status).toBe(200);
    expect(await h.snoozes(owner)).toMatchObject({
      'task:with-chat': { until: null, revision: 2 },
    });
    // A Task this person can't read, or that is finished, is not listed.
    expect((await h.snooze(until, 0, owner, 'task:other')).status).toBe(404);
  });
  test("a pin is the person's on each device, and the later choice stands", async () => {
    const h = setup();
    h.enable();
    const owner = 'human:local:operator';
    const phone = 'human:device:phone';
    const pin = async (
      pinned: boolean,
      ago: number,
      person = owner,
      id = 'conversation',
    ) =>
      (
        await h.app.request(`/${id}/work-state`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'x-person': person },
          body: JSON.stringify({ pinned, ago }),
        })
      ).status;
    const pins = async (person: string) =>
      (
        (await (
          await h.app.request('/work-state', {
            headers: { 'x-person': person },
          })
        ).json()) as { data: { pins: Record<string, number> } }
      ).data.pins;
    expect(await pin(true, 0)).toBe(200);
    expect(await pins(phone)).toEqual({ conversation: expect.any(Number) });
    expect(await pins('human:tailnet:other')).toEqual({});
    expect(await pin(false, 0, phone)).toBe(200);
    // A browser that was away hands over a pin from an hour ago.
    expect(await pin(true, 3_600_000)).toBe(200);
    expect(await pins(owner)).toEqual({});

    // A Task and its chat are two rows, and are pinned apart.
    h.haveTasks([
      {
        id: 't',
        conversationId: 'conversation',
        updatedAt: new Date().toISOString(),
      },
    ]);
    expect(await pin(true, 0, owner, 'task:t')).toBe(200);
    expect(Object.keys(await pins(owner))).toEqual(['task:t']);
    expect(await pin(true, 0, owner, 'task:other')).toBe(404);
    expect(await pin(true, 0, 'service:automation')).toBe(403);
    expect(await pin(true, -1)).toBe(400);
  });
  test('a Task that only changed stays put off', async () => {
    const h = setup();
    h.enable();
    const owner = 'human:local:operator';
    const until = Date.now() + 60_000;
    h.haveTasks([{ id: 't', updatedAt: new Date(0).toISOString() }]);
    await h.snooze(until, 0, owner, 'task:t');
    h.haveTasks([
      { id: 't', updatedAt: new Date(Date.now() + 1000).toISOString() },
    ]);
    expect(await h.snoozes(owner)).toEqual({
      'task:t': { until, revision: 1 },
    });
  });
  test('invalid snoozes, unreadable conversations and a lost authority cannot write', async () => {
    const h = setup();
    h.enable();
    const until = Date.now() + 60_000;
    expect((await h.snooze(Date.now() - 1, 0)).status).toBe(400);
    expect((await h.snooze(Date.now() + 31 * 86_400_000, 0)).status).toBe(400);
    expect((await h.snooze(until, -1)).status).toBe(400);
    expect((await h.snooze(until, 0, 'service:automation')).status).toBe(403);
    expect((await h.snooze(until, 0, undefined, 'unreadable')).status).toBe(
      404,
    );
    h.canRead.mockImplementationOnce(async () => {
      h.expire();
      return true;
    });
    expect((await h.snooze(until, 0)).status).toBe(403);
    expect(h.store.readSnoozes('personal:owner')).toEqual({});
  });
  test('settlement survives restart, syncs owner devices, stays personal and can be reopened', async () => {
    const h = setup();
    h.enable();
    expect((await h.put(true)).status).toBe(200);
    const response = await h.app.request('/work-state', {
      headers: { 'x-person': 'human:device:phone' },
    });
    const body = (await response.json()) as WorkStateEnvelope;
    expect(body.data.settled.conversation).toEqual(expect.any(String));
    expect(
      new ConversationWorkStateStore(h.directory).read('personal:owner')
        .conversation,
    ).toBe(body.data.settled.conversation);
    const other = await h.app.request('/work-state', {
      headers: { 'x-person': 'human:tailnet:other' },
    });
    expect(((await other.json()) as WorkStateEnvelope).data.settled).toEqual(
      {},
    );
    expect((await h.put(false)).status).toBe(200);
    expect(
      ((await (await h.app.request('/work-state')).json()) as WorkStateEnvelope)
        .data.settled,
    ).toEqual({});
  });
  test('unknown conversations, service callers, invalid bodies and expired requests never write', async () => {
    const h = setup();
    h.enable();
    expect((await h.put(true, undefined, 'unreadable')).status).toBe(404);
    expect((await h.put(true, 'service:automation')).status).toBe(403);
    expect((await h.put('yes')).status).toBe(400);
    h.expire();
    expect((await h.put(true)).status).toBe(403);
    expect(h.write).not.toHaveBeenCalled();
  });
  test('a hidden third-party Session stays hidden across devices and restarts, per person, until unhidden', async () => {
    const h = setup();
    h.enable();
    expect((await h.putHidden(true)).status).toBe(200);
    expect(h.canReadSession).toHaveBeenCalledWith(
      'external-thread',
      expect.anything(),
    );
    const phone = (await (
      await h.app.request('/work-state', {
        headers: { 'x-person': 'human:device:phone' },
      })
    ).json()) as WorkStateEnvelope;
    expect(phone.data.hidden['external-thread']).toEqual(expect.any(String));
    expect(phone.data.settled).toEqual({});
    expect(
      new ConversationWorkStateStore(h.directory).readHidden('personal:owner'),
    ).toEqual(phone.data.hidden);
    const other = (await (
      await h.app.request('/work-state', {
        headers: { 'x-person': 'human:tailnet:other' },
      })
    ).json()) as WorkStateEnvelope;
    expect(other.data.hidden).toEqual({});
    // Hiding is independent of settlement: settling leaves it hidden.
    expect((await h.put(true)).status).toBe(200);
    expect(
      new ConversationWorkStateStore(h.directory).readHidden('personal:owner'),
    ).toEqual(phone.data.hidden);
    expect((await h.putHidden(false, 'human:device:phone')).status).toBe(200);
    expect(
      ((await (await h.app.request('/work-state')).json()) as WorkStateEnvelope)
        .data.hidden,
    ).toEqual({});
  });
  test('an unreadable Session, a service caller, an invalid body or an expired request never hides', async () => {
    const h = setup();
    h.enable();
    expect((await h.putHidden(true, undefined, 'conversation')).status).toBe(
      404,
    );
    expect((await h.putHidden(true, 'service:automation')).status).toBe(403);
    expect((await h.putHidden('yes')).status).toBe(400);
    h.expire();
    expect((await h.putHidden(true)).status).toBe(403);
    expect(h.hide).not.toHaveBeenCalled();
  });
});

describe('conversation work-state store growth', () => {
  test("forget drops every person's settled and hidden records for the ids, and nothing else", () => {
    const directory = temp('station-work-state-forget-');
    const store = new ConversationWorkStateStore(directory);
    store.set('a', 'gone', true, '2026-11-01T00:00:00.000Z');
    store.set('a', 'kept', true, '2026-11-01T00:00:00.000Z');
    store.set('b', 'gone', true, '2026-11-01T00:00:00.000Z');
    store.setHidden('a', 'gone', true, '2026-11-01T00:00:00.000Z');
    store.setHidden('b', 'other', true, '2026-11-01T00:00:00.000Z');
    store.forget(['gone']);
    expect(store.read('a')).toEqual({ kept: '2026-11-01T00:00:00.000Z' });
    expect(store.read('b')).toEqual({});
    expect(store.readHidden('a')).toEqual({});
    expect(store.readHidden('b')).toEqual({
      other: '2026-11-01T00:00:00.000Z',
    });
  });
  test("forget removes the pin of a deleted chat and keeps its Task's", () => {
    const store = new ConversationWorkStateStore(
      temp('station-work-state-pins-'),
    );
    store.setPin('a', 'gone', true, 1);
    store.setPin('a', 'task:t1', true, 2);
    store.setPin('b', 'gone', true, 3);
    store.forget(['gone'], ['t1']);
    expect(store.readPins('a')).toEqual({ 'task:t1': 2 });
    expect(store.readPins('b')).toEqual({});
  });
  test('pins outlast what was unpinned when the record is full', () => {
    const directory = temp('station-work-state-pin-bound-');
    const unpinned = Array.from({ length: MAX_PINS_PER_PERSON }, (_, index) => [
      `unpinned-${index}`,
      { pinnedAt: null, at: index + 2 },
    ]);
    writeFileSync(
      join(directory, 'conversation-work-state.json'),
      JSON.stringify({
        version: 1,
        settled: {},
        pins: {
          a: { kept: { pinnedAt: 1, at: 1 }, ...Object.fromEntries(unpinned) },
        },
      }),
    );
    const store = new ConversationWorkStateStore(directory);
    store.setPin('a', 'new', true, 5000);
    expect(store.readPins('a')).toEqual({ kept: 1, new: 5000 });
  });
  test('forget leaves the shared snooze with a Task that stays, for each person', () => {
    const store = new ConversationWorkStateStore(
      temp('station-work-state-task-'),
    );
    const until = Date.now() + 60_000;
    store.setSnooze('a', 'gone', until, 0);
    store.setSnooze('b', 'gone', until, 0);
    store.setSnooze('b', 'gone', null, 1);
    store.setSnooze('c', 'other', until, 0);
    store.forget(['gone', 'alias'], ['t1']);
    expect(store.readSnoozes('a')).toEqual({
      'task:t1': { until, revision: 1, at: expect.any(Number) },
    });
    // Awake before, and a chat nobody deleted.
    expect(store.readSnoozes('b')).toEqual({});
    expect(Object.keys(store.readSnoozes('c'))).toEqual(['other']);
  });
  test('the hidden map keeps only the newest records per person', () => {
    const directory = temp('station-work-state-bound-');
    const at = (second: number) =>
      new Date(Date.UTC(2026, 0, 1) + second * 1000).toISOString();
    // A full map as the store writes it. Every real write is synced to the
    // disk, so filling it one by one took half a minute on a busy computer.
    writeFileSync(
      join(directory, 'conversation-inbox-hidden.json'),
      JSON.stringify({
        version: 1,
        hidden: {
          a: Object.fromEntries(
            Array.from(
              { length: MAX_HIDDEN_SESSIONS_PER_PERSON },
              (_, index) => [`thread-${index}`, at(index)],
            ),
          ),
          b: { other: at(0) },
        },
      }),
    );
    const store = new ConversationWorkStateStore(directory);
    expect(Object.keys(store.readHidden('a'))).toHaveLength(
      MAX_HIDDEN_SESSIONS_PER_PERSON,
    );

    store.setHidden('a', 'newer', true, at(MAX_HIDDEN_SESSIONS_PER_PERSON));
    store.setHidden(
      'a',
      'newest',
      true,
      at(MAX_HIDDEN_SESSIONS_PER_PERSON + 1),
    );
    // By time, not by the order they came in.
    store.setHidden('a', 'older than all', true, at(-1));

    const hidden = store.readHidden('a');
    expect(Object.keys(hidden)).toHaveLength(MAX_HIDDEN_SESSIONS_PER_PERSON);
    expect(hidden).toMatchObject({
      newest: at(MAX_HIDDEN_SESSIONS_PER_PERSON + 1),
      newer: at(MAX_HIDDEN_SESSIONS_PER_PERSON),
      'thread-2': at(2),
    });
    for (const dropped of ['thread-0', 'thread-1', 'older than all'])
      expect(hidden).not.toHaveProperty([dropped]);
    // The bound is each person's own.
    expect(store.readHidden('b')).toEqual({ other: at(0) });
  });
});

describe('personal Inbox review', () => {
  test('scopes review to the owner, bounds the request and rechecks before writing or undoing', async () => {
    const revision = 'a'.repeat(64);
    const review = {
      currentChat: 'here',
      requirePullRequest: true,
      requireWorktree: false,
    };
    const check = vi.fn(() => ({ revision, merged: 1, removed: 0 }));
    const h = setup(check);
    const route =
      '/work-state?review=conversation&review=other&currentChat=here&requirePullRequest=1';
    expect((await h.app.request(route)).status).toBe(404);
    h.enable();
    expect(
      (
        await h.app.request(route, {
          headers: { 'x-person': 'human:other:member' },
        })
      ).status,
    ).toBe(403);
    expect(
      (await h.app.request(route, { headers: { 'x-tool': 'true' } })).status,
    ).toBe(403);
    expect(
      (await h.app.request('/work-state?' + 'review=conversation&'.repeat(11)))
        .status,
    ).toBe(400);
    expect(
      await (
        await h.app.request('/work-state?share=conversation&destination=here')
      ).json(),
    ).toMatchObject({ data: { allowed: true } });
    expect(
      await (
        await h.app.request('/work-state?share=conversation&destination=other')
      ).json(),
    ).toMatchObject({ data: { allowed: false } });
    expect(check).not.toHaveBeenCalled();
    expect(await (await h.app.request(route)).json()).toMatchObject({
      data: {
        review: [
          { id: 'conversation', revision },
          { id: 'other', reason: expect.any(String) },
        ],
      },
    });
    expect(check).toHaveBeenCalledWith(
      'conversation',
      review,
      expect.anything(),
    );
    expect(h.write).not.toHaveBeenCalled();
    const send = (body: unknown) =>
      h.app.request('/conversation/work-state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const save = { settled: true, revision, review };
    check.mockReturnValueOnce({
      revision: 'b'.repeat(64),
      merged: 1,
      removed: 0,
    });
    expect((await send(save)).status).toBe(409);
    expect(h.write).not.toHaveBeenCalled();
    const receipt = await send(save);
    expect(receipt.status).toBe(200);
    const {
      data: { at },
    } = (await receipt.json()) as { data: { at: string } };
    expect((await send(save)).status).toBe(409);
    expect(
      (await send({ settled: false, undoAt: '2021-01-01T00:00:00Z' })).status,
    ).toBe(409);
    expect(h.write).toHaveBeenCalledTimes(1);
    expect((await send({ settled: false, undoAt: at })).status).toBe(200);
    expect(h.write).toHaveBeenCalledTimes(2);
    h.canRead.mockImplementationOnce(async () => {
      h.expire();
      return true;
    });
    expect((await send(save)).status).toBe(403);
    expect(h.write).toHaveBeenCalledTimes(2);
  });
});
