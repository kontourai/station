import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';
import { SessionInventoryReader } from '../session-inventory-reader.js';
import type { SessionReadModelReadOptions } from '../session-read-model-purpose.js';

const makeTempDir = trackTempDirs();
const workerRead = SessionInventoryReader.prototype.read;
const workerProject = SessionInventoryReader.prototype.project;

let activeStore: EventStore | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  activeStore?.close();
  activeStore = undefined;
});

function listing(owners = ['owner', 'other']) {
  const store = new EventStore(
    join(makeTempDir('station-listing-deadline-'), 'orchestration.sqlite'),
  );
  activeStore = store;
  const createdAt = '2026-01-01T00:00:00.000Z';
  function seed(userId: string) {
    store.upsertSession({
      provider: 'claude',
      threadId: userId,
      status: 'ready',
      createdAt,
      updatedAt: createdAt,
    });
    store.appendEvent({
      eventId: `${userId}:start`,
      provider: 'claude',
      threadId: userId,
      createdAt,
      method: 'session.started',
      sessionId: userId,
      metadata: { userId, agentSlug: 'claude' },
    } as never);
  }
  for (const owner of owners) seed(owner);
  const service = new OrchestrationService({
    eventStore: store,
    adoptionLedger: store.createAdoptionLedger(),
    eventBus: new EventBus(),
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    logger: { debug() {}, warn() {} },
  } as never);
  service.initialize();
  const authority = sessionReadAuthorityFromRequest(
    'owner',
    undefined,
    undefined,
  );
  const list = (
    options: Pick<
      SessionReadModelReadOptions,
      'signal' | 'selectThreadIds'
    > = {},
  ) =>
    service.listSessionReadModel(authority, {
      purpose: 'attention',
      ...options,
    });
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  const project = vi.spyOn(SessionInventoryReader.prototype, 'project');
  function lateInventory() {
    return vi
      .spyOn(SessionInventoryReader.prototype, 'read')
      .mockImplementationOnce(async function (
        this: SessionInventoryReader,
        signal,
      ) {
        const snapshot = await workerRead.call(this, signal);
        clock.mockReturnValue(10_001);
        return snapshot;
      });
  }

  function lateProjection(afterSnapshot?: () => void) {
    project.mockImplementationOnce(async function (
      this: SessionInventoryReader,
      ...args
    ) {
      const snapshot = await workerProject.call(this, ...args);
      clock.mockReturnValue(10_001);
      afterSnapshot?.();
      return snapshot;
    });
  }
  return { store, list, seed, lateInventory, project, lateProjection };
}

test('a stable projection arriving after the deadline returns the readable sessions', async () => {
  const { list, project, lateProjection } = listing();
  lateProjection();
  await expect(list()).resolves.toMatchObject([{ threadId: 'owner' }]);
  expect(project).toHaveBeenCalledTimes(1);
});

test('a write invalidating a late projection fails without requesting another projection', async () => {
  const { store, list, project, lateProjection } = listing();
  lateProjection(() => {
    store.appendEvent({
      eventId: 'owner:turn',
      provider: 'claude',
      threadId: 'owner',
      turnId: 'turn',
      createdAt: '2026-01-02T00:00:00.000Z',
      method: 'turn.started',
      prompt: 'hello',
    } as never);
  });
  await expect(list()).rejects.toThrow(
    'Session projections changed throughout the read',
  );
  expect(project).toHaveBeenCalledTimes(1);
});

test('a late projection cannot return a session that changed owners during the read', async () => {
  const { store, list, project, lateProjection } = listing();
  const selection = vi.spyOn(store, 'listingProjections');
  const peer = new DatabaseSync(store.databasePath);
  try {
    lateProjection(() => {
      expect(store.findSessionOwnerUserId('owner')).toBe('owner');
      peer.exec(
        `UPDATE orchestration_events
         SET payload = json_set(payload, '$.metadata.userId', 'other')
         WHERE id = 'owner:start'`,
      );
      expect(store.findSessionOwnerUserId('owner')).toBe('other');
    });
    // Reread the inventory even after the deadline. The changed selection
    // needs a new projection, so this read cannot return the old result.
    await expect(list()).rejects.toThrow(
      'Session projections changed throughout the read',
    );
    expect(selection.mock.calls.map(([ids]) => ids)).toEqual([['owner'], []]);
    expect(project).toHaveBeenCalledTimes(1);
    await expect(list()).resolves.toEqual([]);
  } finally {
    peer.close();
  }
});

test('a rejected projection request propagates the worker error', async () => {
  const { list, project } = listing();
  const failure = new Error('Projection worker failed');
  project.mockRejectedValueOnce(failure);
  await expect(list()).rejects.toBe(failure);
  expect(project).toHaveBeenCalledTimes(1);
});

test('a late initial inventory times out without starting a projection', async () => {
  const { list, lateInventory, project } = listing();
  lateInventory();
  await expect(list()).rejects.toThrow('Session listing took too long');
  expect(project).not.toHaveBeenCalled();
});

test('a late empty inventory needs no projection and the next read sees a new session', async () => {
  const { list, seed, lateInventory, project } = listing([]);
  const read = lateInventory();
  await expect(list()).resolves.toEqual([]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(project).not.toHaveBeenCalled();

  seed('owner');
  await expect(list()).resolves.toMatchObject([{ threadId: 'owner' }]);
  expect(project).toHaveBeenCalledTimes(1);
});

test('an empty selection from a nonempty inventory still observes the deadline', async () => {
  const { list, lateInventory, project } = listing(['other']);
  lateInventory();
  await expect(list()).rejects.toThrow('Session listing took too long');
  expect(project).not.toHaveBeenCalled();
});

test('an empty inventory still observes cancellation during selection', async () => {
  const { list } = listing([]);
  const controller = new AbortController();
  const error = new Error('cancelled during selection');
  await expect(
    list({
      signal: controller.signal,
      selectThreadIds: () => {
        controller.abort(error);
        return [];
      },
    }),
  ).rejects.toBe(error);
});

test('an empty inventory still observes the store closing during selection', async () => {
  const { list, store } = listing([]);
  await expect(
    list({
      selectThreadIds: () => {
        store.close();
        return [];
      },
    }),
  ).rejects.toThrow('Session inventory reader closed');
});
