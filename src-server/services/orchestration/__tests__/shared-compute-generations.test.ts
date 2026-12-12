import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';

const temp = trackTempDirs();
const stores = new Set<EventStore>();
afterEach(() => {
  for (const store of stores) store.close();
  stores.clear();
});

function open(file = join(temp('shared-compute-'), 'orchestration.sqlite')) {
  const store = new EventStore(file);
  stores.add(store);
  return store;
}

const config = { name: 'Support', model: 'local', policy: { shared: true } };

test.each(['agent', 'provider'] as const)(
  '%s publication fails closed across delete, restart and identical recreation',
  (kind) => {
    const file = join(temp('shared-compute-'), 'orchestration.sqlite');
    const store = open(file);
    const owner = store.sharedComputeGenerations();
    expect(owner.capture(kind, 'writer', config)).toBeUndefined();
    const finish = owner.begin(kind, 'writer');
    expect(owner.capture(kind, 'writer', config)).toBeUndefined();
    finish(config);
    const first = owner.capture(kind, 'writer', config);
    expect(first).toMatchObject({
      epoch: store.eventStreamEpoch(),
      generation: 1,
      kind,
      subject: 'writer',
    });
    expect(
      owner.capture(kind, 'writer', {
        policy: { shared: true },
        model: 'local',
        name: 'Support',
      }),
    ).toEqual(first);
    expect(
      owner.capture(kind, 'writer', { ...config, model: 'other' }),
    ).toBeUndefined();
    expect(() => finish(config)).toThrow(/changed/);
    store.close();
    stores.delete(store);
    const restarted = open(file).sharedComputeGenerations();
    expect(restarted.capture(kind, 'writer', config)).toEqual(first);
    restarted.begin(kind, 'writer')(null);
    expect(restarted.capture(kind, 'writer', config)).toBeUndefined();
    restarted.begin(kind, 'writer')(config);
    expect(restarted.capture(kind, 'writer', config)).toEqual({
      ...first,
      generation: 3,
    });
  },
);

test('a lost finish remains unavailable on restart until another serialized publication', () => {
  const file = join(temp('shared-compute-'), 'orchestration.sqlite');
  const store = open(file);
  const owner = store.sharedComputeGenerations();
  owner.begin('provider', 'writer')(config);
  owner.begin('provider', 'writer');
  store.close();
  stores.delete(store);
  const reopened = open(file).sharedComputeGenerations();
  expect(reopened.capture('provider', 'writer', config)).toBeUndefined();
  reopened.begin('provider', 'writer')(config);
  expect(reopened.capture('provider', 'writer', config)?.generation).toBe(3);
});

test('invalidation is visible on a second connection before completion and late finish cannot overwrite the winner', () => {
  const file = join(temp('shared-compute-'), 'orchestration.sqlite');
  const first = open(file).sharedComputeGenerations();
  const second = open(file).sharedComputeGenerations();
  first.begin('agent', 'writer')(config);
  first.begin('provider', 'writer')(config);
  const original = second.capture('provider', 'writer', config);
  expect(original?.generation).toBe(1);
  const stale = first.begin('agent', 'writer');
  expect(second.capture('agent', 'writer', config)).toBeUndefined();
  expect(second.capture('provider', 'writer', config)).toEqual(original);
  const publish = second.begin('agent', 'writer');
  expect(() => stale(config)).toThrow(/changed/);
  expect(second.capture('agent', 'writer', config)).toBeUndefined();
  publish(config);
  expect(first.capture('agent', 'writer', config)?.generation).toBe(3);
});

test('no invalidation or finish can escape a transaction the caller can roll back', () => {
  const store = open();
  const owner = store.sharedComputeGenerations();
  const finish = owner.begin('agent', 'writer');
  store['db'].exec('BEGIN IMMEDIATE');
  try {
    expect(() => owner.begin('provider', 'writer')).toThrow(/independent/);
    expect(() => finish(config)).toThrow(/independent/);
    expect(() => owner.capture('agent', 'writer', config)).toThrow(
      /independent/,
    );
  } finally {
    store['db'].exec('ROLLBACK');
  }
  expect(owner.capture('agent', 'writer', config)).toBeUndefined();
});

test('restoring a Station changes the witness and rejects a pending finish', () => {
  const store = open();
  let recovery: string | undefined;
  store.bindStreamRecoveryId(() => recovery);
  const owner = store.sharedComputeGenerations();
  owner.begin('agent', 'writer')(config);
  const original = owner.capture('agent', 'writer', config);
  const finish = owner.begin('provider', 'writer');
  recovery = 'restored-home';
  expect(() => finish(config)).toThrow(/changed/);
  expect(owner.capture('provider', 'writer', config)).toBeUndefined();
  const after = owner.capture('agent', 'writer', config);
  expect(after).toMatchObject({
    generation: 1,
    epoch: store.eventStreamEpoch(),
  });
  expect(after?.epoch).not.toBe(original?.epoch);
});
