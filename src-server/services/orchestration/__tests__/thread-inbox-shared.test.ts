import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { InboxEntryRecord } from '@kontourai/monument';
import { openSqliteKernelStorage } from '@kontourai/monument/sqlite';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { deliverPostToolInbox } from '../post-tool-inbox.js';
import {
  createSqliteThreadInboxStore,
  decodePayload,
  ThreadInboxDelivery,
  type ThreadInboxDeliveryPorts,
  type ThreadInboxStore,
} from '../thread-inbox.js';

const makeTempDir = trackTempDirs();
const inboxId = `shared-task:v1:${'a'.repeat(64)}`;
const digest = 'b'.repeat(64);
const request = { inboxId, digest, key: 'request', now: 10 };
const payload = { actor: { userId: 'owner' }, message: 'Personal message' };
const personal = {
  conversationId: inboxId,
  clientTurnId: request.key,
  payload,
};
const resources: Array<() => void> = [];

afterEach(() => {
  for (const close of resources.splice(0).reverse()) close();
  vi.useRealTimers();
});

function storage(file = ':memory:') {
  const db = new DatabaseSync(file);
  resources.push(() => {
    if (db.isOpen) db.close();
  });
  const changed = vi.fn();
  const store = createSqliteThreadInboxStore(db, changed);
  return { store, db, changed };
}

function enqueue(store: ThreadInboxStore, key = request.key) {
  const result = store.submitShared({ ...request, key });
  if (result.kind !== 'accepted')
    throw new Error('Expected a new shared request.');
  return result.entry;
}

function delivery(
  store: ThreadInboxStore,
  sharedTask?: ThreadInboxDeliveryPorts['sharedTask'],
) {
  const personalPort = vi.fn((): never => {
    throw new Error('Shared request reached personal delivery');
  });
  const warn = vi.fn();
  const owner = new ThreadInboxDelivery({
    store,
    sharedTask,
    conversationOf: (id) => (id === 'alias' ? inboxId : personalPort()),
    currentSessionId: personalPort,
    foldEvents: personalPort,
    headSequence: personalPort,
    coordinatorBusy: personalPort,
    mayContinue: personalPort,
    inspectDelivery: personalPort,
    start: personalPort,
    subscribe: () => () => {},
    retryDelaysMs: [50],
    maxRetries: 2,
    placementDeadlineMs: 1,
    logger: { warn },
  });
  owner.start();
  resources.push(() => owner.stop());
  return { owner, personalPort, warn };
}

test('shared submission stores only a digest and never revives a withdrawn or refused key', () => {
  const { store, changed } = storage();
  for (const invalid of [
    { digest: 'not a digest' },
    { key: '' },
    { inboxId: 'ordinary' },
    { inboxId: `shared-task:v1:${'C'.repeat(64)}` },
  ])
    expect(store.submitShared({ ...request, ...invalid })).toEqual({
      kind: 'conflict',
    });
  const first = enqueue(store);
  const second = enqueue(store, 'second');
  expect(first.payload).toBe(JSON.stringify({ sharedTask: 1, digest }));
  expect(decodePayload(first.payload)).toBeUndefined();
  expect(
    decodePayload(JSON.stringify({ ...payload, sharedTask: null })),
  ).toBeUndefined();
  expect(store.submitShared({ ...request, digest: 'd'.repeat(64) })).toEqual({
    kind: 'conflict',
  });
  expect(store.cancelShared({ ...second, sequence: 8 }, 11)).toEqual({
    kind: 'stale',
  });
  expect(
    store.cancelShared({ ...second, payload: `${first.payload} ` }, 11),
  ).toEqual({ kind: 'stale' });
  expect(store.cancelShared(second, 11)).toMatchObject({
    kind: 'applied',
    entry: { state: 'cancelled' },
  });
  expect(store.cancelShared(second, 12)).toEqual({ kind: 'stale' });
  expect(store.refuseQueued(first, { reasonCode: 'denied' }, 12).kind).toBe(
    'applied',
  );
  for (const entry of [first, second]) {
    const retained = store.read(inboxId, entry.key);
    expect(
      store.submitShared({ ...request, key: entry.key, now: 100 }),
    ).toEqual({ kind: 'existing', entry: retained });
  }
  expect(store.listOpen()).toEqual([]);
  expect(changed).not.toHaveBeenCalled();
  expect(
    store.submit({ ...personal, conversationId: 'mine', now: 99 }).kind,
  ).toBe('accepted');
  expect(changed).toHaveBeenCalledExactlyOnceWith('mine');
});

test('a competing withdrawal cannot cancel a claimed, pinned or uncertain request', () => {
  const file = join(makeTempDir('shared-inbox-'), 'queue.sqlite');
  const { store, changed } = storage(file);
  const peer = storage(file).store;
  const queued = enqueue(store);
  const claim = peer.claimExpected(queued, 'room', 11);
  if (claim.kind !== 'applied')
    throw new Error('Expected the other owner to claim.');
  expect(store.cancelShared(queued, 12)).toEqual({ kind: 'stale' });
  const released = peer.release(claim.entry, true, 13);
  if (released.kind !== 'applied')
    throw new Error('Expected the original placement to be retained.');
  expect(store.cancelShared(released.entry, 14)).toEqual({ kind: 'stale' });
  const retry = peer.claimExpected(released.entry, 'other', 15);
  if (retry.kind !== 'applied') throw new Error('Expected a pinned retry.');
  const held = peer.settle(
    retry.entry,
    'unconfirmed',
    { reasonCode: 'start_deadline' },
    16,
  );
  if (held.kind !== 'applied')
    throw new Error('Expected an uncertain placement.');
  expect(store.cancelShared(held.entry, 17)).toEqual({ kind: 'stale' });
  expect(store.cancel(inboxId, queued.key, 18)).toEqual({ kind: 'missing' });
  expect(store.resolveUnconfirmed(held.entry, 'queued', {}, 19)).toEqual({
    kind: 'stale',
  });
  store.forget(inboxId);
  expect(store.read(inboxId, queued.key)).toEqual(held.entry);
  expect(changed).not.toHaveBeenCalled();
});

test('personal APIs reject direct, aliased and malformed reserved inboxes', async () => {
  const { store, changed } = storage();
  const entry = enqueue(store);
  const { owner, personalPort } = delivery(store);
  for (const conversationId of [inboxId, 'alias', 'shared-task:v1:broken']) {
    const input = { ...personal, conversationId, expectedHead: 'old' };
    expect(owner.submit(input).outcome).toBe('conflict');
    expect(owner.submitSteer(input).outcome).toBe('conflict');
    expect(owner.submitDisplay(input).outcome).toBe('conflict');
    expect(
      (await owner.promoteQueued({ ...input, expectedTurn: 'x' }, entry.key))
        .outcome,
    ).toBe('conflict');
    expect(
      owner.editQueued(
        conversationId,
        entry.key,
        '',
        'changed',
        'owner',
        undefined,
      ),
    ).toBe(false);
    expect(
      owner.moveQueued(conversationId, entry.key, 'other', 'up', 'owner'),
    ).toBe(false);
    expect(owner.cancel(conversationId, entry.key, 'owner').kind).toBe(
      'missing',
    );
    expect(owner.cancelQueued(conversationId, [entry.key], 'owner')).toEqual(
      [],
    );
    expect(owner.mayContinue(conversationId, 'owner')).toBe(false);
    expect(owner.heldByOther(conversationId, entry.key, 'owner')).toBe(true);
    expect(owner.entry(conversationId, entry.key)).toBeUndefined();
    expect(owner.list(conversationId, 'owner')).toEqual([]);
    expect(owner.currentSteerHead(conversationId)).toBeNull();
    const capture = vi.fn();
    deliverPostToolInbox(conversationId, 'turn', capture);
    expect(capture).not.toHaveBeenCalled();
  }
  expect(store.submit({ ...personal, now: 11 }).kind).toBe('conflict');
  expect(store.readPendingSubmission(inboxId, entry.key)).toBeUndefined();
  expect(store.move(inboxId, entry.key, 'other', 'up').kind).toBe('conflict');
  expect(store.edit(entry, payload, 12).kind).toBe('conflict');
  expect(store.claimNext(inboxId, 'mine', 13).kind).toBe('empty');
  await owner.reconcile();
  owner.nudge(inboxId);
  await owner.idle();
  expect(personalPort).not.toHaveBeenCalled();
  expect(store.list(inboxId)).toEqual([entry]);
  expect(changed).not.toHaveBeenCalled();
});

test('a personal-looking row under a malformed reserved id is never resumed', async () => {
  const { db, store } = storage();
  const kernel = openSqliteKernelStorage({ database: db });
  const malformed = 'shared-task:v1:';
  const result = kernel.executeSync(
    {
      type: 'inbox.submit',
      inboxId: malformed,
      key: 'old',
      digest,
      kind: 'steer',
      payload: JSON.stringify(payload),
      now: 1,
    },
    { liveness: () => 'unknown' },
  );
  if (result.kind !== 'accepted')
    throw new Error('Expected a durable legacy row.');
  const drive = vi.fn(async () => 'held' as const);
  const { owner, personalPort } = delivery(store, { drive });
  await owner.reconcile();
  owner.nudge(malformed);
  await owner.idle();
  expect(drive).not.toHaveBeenCalled();
  expect(personalPort).not.toHaveBeenCalled();
  expect(store.list(malformed)).toEqual([result.entry]);
});

test('waiting keeps the request queued past the personal deadline and a retry advances in order', async () => {
  vi.useFakeTimers();
  const { store } = storage();
  const first = enqueue(store);
  const next = enqueue(store, 'next');
  let ready = false;
  const drive = vi.fn(async (head: InboxEntryRecord) => {
    if (!ready) return 'waiting' as const;
    if (head.key === next.key) return 'held' as const;
    store.refuseQueued(head, { reasonCode: 'access' }, 12);
    return 'advanced' as const;
  });
  const { owner, personalPort } = delivery(store, { drive });
  owner.nudge(inboxId);
  await owner.idle();
  await vi.advanceTimersByTimeAsync(49);
  expect(store.list(inboxId)).toEqual([first, next]);
  expect(drive).toHaveBeenCalledExactlyOnceWith(first);
  ready = true;
  await vi.advanceTimersByTimeAsync(1);
  await owner.idle();
  await vi.advanceTimersByTimeAsync(500);
  expect(drive.mock.calls.map(([entry]) => entry.key)).toEqual([
    first.key,
    first.key,
    next.key,
  ]);
  expect(store.listOpen()).toEqual([next]);
  expect(personalPort).not.toHaveBeenCalled();
});

test('a failed shared check holds the row and cancels a previously scheduled retry', async () => {
  vi.useFakeTimers();
  const { store } = storage();
  const first = enqueue(store);
  const drive = vi.fn(async () => 'waiting' as const);
  const { owner, personalPort, warn } = delivery(store, { drive });
  owner.nudge(inboxId);
  await owner.idle();
  drive.mockRejectedValueOnce(new Error('private diagnostic'));
  owner.nudge(inboxId);
  await owner.idle();
  await vi.advanceTimersByTimeAsync(500);
  expect(drive).toHaveBeenCalledTimes(2);
  expect(warn).toHaveBeenCalledOnce();
  expect(JSON.stringify(warn.mock.calls)).not.toContain('private diagnostic');
  expect(personalPort).not.toHaveBeenCalled();
  expect(store.listOpen()).toEqual([first]);
});

test.each(['queued', 'placing', 'unconfirmed'] as const)(
  'recovery of %s shared work holds without an owner and returns to the shared hook on restart',
  async (state) => {
    const file = join(makeTempDir('shared-inbox-'), 'queue.sqlite');
    const { store, db } = storage(file);
    const queued = enqueue(store);
    if (state !== 'queued') {
      const claim = store.claimExpected(queued, 'room', 11);
      if (claim.kind !== 'applied')
        throw new Error('Expected an in-flight request.');
      if (state === 'unconfirmed')
        store.settle(claim.entry, state, { reasonCode: 'start_deadline' }, 12);
    }
    const saved = store.read(inboxId, queued.key);
    expect(saved?.state).toBe(state);
    const first = delivery(store);
    await first.owner.reconcile();
    expect(store.read(inboxId, queued.key)).toEqual(saved);
    expect(first.personalPort).not.toHaveBeenCalled();
    first.owner.stop();
    db.close();
    const reopened = storage(file).store;
    const drive = vi.fn(async () => 'held' as const);
    const second = delivery(reopened, { drive });
    await second.owner.reconcile();
    expect(drive).toHaveBeenCalledExactlyOnceWith(saved);
    expect(second.personalPort).not.toHaveBeenCalled();
    expect(reopened.read(inboxId, queued.key)).toEqual(saved);
  },
);
