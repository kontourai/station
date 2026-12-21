/**
 * #4992: same-authority, same-scope `listSessionReadModel` calls share one
 * build that started after each of them arrived.
 *
 * Real file-backed EventStore, real read-only SQLite worker and a real
 * OrchestrationService. Worker reads are counted at the
 * `SessionInventoryReader` boundary; builds at the service's private build
 * entry point.
 */
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';
import { SessionInventoryReader } from '../session-inventory-reader.js';
import type { SessionReadModelPurpose } from '../session-read-model-purpose.js';

const makeTempDir = trackTempDirs();
const cleanup: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) close();
});

const authority = (userId: string) =>
  sessionReadAuthorityFromRequest(userId, undefined, undefined);
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function seed(store: EventStore, threadId: string, owner: string, index = 0) {
  const createdAt = new Date(2026, 0, 1, 0, 0, index).toISOString();
  store.upsertSession({
    provider: 'claude',
    threadId,
    status: 'ready',
    createdAt,
    updatedAt: createdAt,
  });
  store.appendEvent({
    eventId: `${threadId}:start`,
    provider: 'claude',
    threadId,
    createdAt,
    method: 'session.started',
    sessionId: threadId,
    metadata: { userId: owner, agentSlug: 'claude' },
  } as never);
}

function turn(store: EventStore, threadId: string, turnId: string) {
  store.appendEvent({
    eventId: `${threadId}:${turnId}`,
    provider: 'claude',
    threadId,
    turnId,
    createdAt: new Date(2026, 0, 2).toISOString(),
    method: 'turn.started',
    prompt: 'hello',
  } as never);
}

function world(owned: number) {
  const path = join(
    makeTempDir('station-read-model-coalescing-'),
    'orchestration.sqlite',
  );
  const store = new EventStore(path);
  cleanup.push(() => store.close());
  for (let index = 0; index < owned; index += 1)
    seed(store, `owned-${index}`, 'owner', index);
  seed(store, 'other-0', 'other', owned);
  const service = new OrchestrationService({
    eventStore: store,
    adoptionLedger: store.createAdoptionLedger(),
    eventBus: new EventBus(),
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    logger: { debug() {}, warn() {} },
  } as never);
  service.initialize();
  // Every build the service starts, whether or not a caller is left for it.
  const build = vi.spyOn(
    service as unknown as {
      buildListedSessionReadModel: (...args: unknown[]) => unknown;
    },
    'buildListedSessionReadModel',
  );
  const builds = () => build.mock.calls.length;
  const counters = () => ({
    project: vi.spyOn(SessionInventoryReader.prototype, 'project'),
    read: vi.spyOn(SessionInventoryReader.prototype, 'read'),
  });
  return { path, store, service, builds, counters };
}

const PURPOSES: SessionReadModelPurpose[] = [
  'session-list',
  'sse-snapshot',
  'attention',
  'agent-activity',
  'project-activity',
  'work-search',
  'conversation-store',
  'loaded-session-list',
];

describe('session read model coalescing (#4992)', () => {
  test('N concurrent callers with one authority run one build and one listing read, each with an isolated result', async () => {
    const { service, builds, counters } = world(24);
    const { project, read } = counters();
    const callers = 16;
    const results = await Promise.all(
      Array.from({ length: callers }, (_, index) =>
        service.listSessionReadModel(authority('owner'), {
          purpose: PURPOSES[index % PURPOSES.length]!,
        }),
      ),
    );
    expect(builds()).toBe(1);
    expect(project).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    const byPurpose = service.sessionReadModelMeasurement().byPurpose;
    const totals = Object.values(byPurpose);
    expect(totals.reduce((sum, t) => sum + (t?.reads ?? 0), 0)).toBe(callers);
    expect(totals.reduce((sum, t) => sum + (t?.joinedReads ?? 0), 0)).toBe(
      callers - 1,
    );
    // The build's thread count is recorded once, not once per caller.
    expect(
      totals.reduce((sum, t) => sum + (t?.threadsConsidered ?? 0), 0),
    ).toBe(24);

    for (const result of results) {
      expect(result.map((s) => s.threadId)).toHaveLength(24);
      expect(result).toEqual(results[0]);
    }
    expect(new Set(results).size).toBe(callers);
    expect(new Set(results.map((result) => result[0])).size).toBe(callers);
    // One caller's changes reach no other caller.
    const pristine = structuredClone(results[2]);
    results[0]![0]!.threadId = 'mutated';
    (results[1]![0] as { answerability?: unknown }).answerability = undefined;
    results[1]!.pop();
    for (const result of results.slice(2)) expect(result).toEqual(pristine);
  });

  test('a different authority never shares a build and sees only its own Sessions', async () => {
    const { service, builds, counters } = world(3);
    const { project } = counters();
    const [owner, other] = await Promise.all([
      service.listSessionReadModel(authority('owner'), {
        purpose: 'session-list',
      }),
      service.listSessionReadModel(authority('other'), {
        purpose: 'session-list',
      }),
    ]);
    expect(builds()).toBe(2);
    expect(project).toHaveBeenCalledTimes(2);
    expect(owner.map((s) => s.threadId)).toEqual([
      'owned-0',
      'owned-1',
      'owned-2',
    ]);
    expect(other.map((s) => s.threadId)).toEqual(['other-0']);
  });

  test('N callers over M revision bumps run at most M builds, and each result includes every event appended before its caller arrived', async () => {
    const { store, service, builds, counters } = world(12);
    const { project } = counters();
    const rounds = 6;
    const perRound = 5;
    const reads: Array<{
      result: Promise<Awaited<ReturnType<typeof service.listSessionReadModel>>>;
      atLeast: number;
    }> = [];
    for (let round = 0; round < rounds; round += 1) {
      turn(store, 'owned-3', `turn-${round}`);
      // session.started plus every turn so far.
      const atLeast = round + 2;
      for (let index = 0; index < perRound; index += 1)
        reads.push({
          result: service.listSessionReadModel(authority('owner'), {
            purpose: PURPOSES[(round + index) % PURPOSES.length]!,
          }),
          atLeast,
        });
      await flush();
    }
    for (const { result, atLeast } of reads) {
      const busy = (await result).find((s) => s.threadId === 'owned-3');
      expect(busy?.eventCount).toBeGreaterThanOrEqual(atLeast);
    }
    const built = builds();
    expect(built).toBeGreaterThanOrEqual(1);
    expect(built).toBeLessThanOrEqual(rounds);
    expect(built).toBeLessThan(rounds * perRound);
    // A build repeats a listing read only for an append during that build.
    expect(project.mock.calls.length).toBeLessThanOrEqual(built + rounds);
  });

  test("a caller arriving during a build sees a peer connection's write made before it arrived", async () => {
    const { path, service } = world(4);
    const peer = new EventStore(path);
    cleanup.push(() => peer.close());
    const before = service.listSessionReadModel(authority('owner'), {
      purpose: 'session-list',
    });
    await flush();
    seed(peer, 'peer-created', 'owner', 50);
    turn(peer, 'owned-1', 'peer-turn');
    const after = await service.listSessionReadModel(authority('owner'), {
      purpose: 'sse-snapshot',
    });
    await before;
    expect(after.map((s) => s.threadId)).toContain('peer-created');
    expect(after.find((s) => s.threadId === 'owned-1')?.eventCount).toBe(2);
  });

  test('a caller arriving during a build is held to permissions as they are when it arrived', async () => {
    const { path, store, service } = world(2);
    const peer = new DatabaseSync(path);
    cleanup.push(() => peer.close());
    const earlier = service.listSessionReadModel(authority('owner'), {
      purpose: 'session-list',
    });
    await flush();
    peer.exec(
      `UPDATE orchestration_events
         SET payload = json_set(payload, '$.metadata.userId', 'other')
       WHERE id = 'owned-1:start'`,
    );
    const [owner, other] = await Promise.all([
      service.listSessionReadModel(authority('owner'), {
        purpose: 'attention',
      }),
      service.listSessionReadModel(authority('other'), {
        purpose: 'attention',
      }),
    ]);
    await earlier;
    expect(owner.map((s) => s.threadId)).toEqual(['owned-0']);
    expect(other.map((s) => s.threadId).sort()).toEqual(['other-0', 'owned-1']);
    expect(store.readSessionByThread('owned-1')).toBeDefined();
  });

  test('a caller can cancel without failing the callers sharing its build', async () => {
    const { service, builds } = world(5);
    const leaving = new AbortController();
    const reason = new Error('client went away');
    const reads = [
      service.listSessionReadModel(authority('owner'), {
        purpose: 'session-list',
      }),
      service.listSessionReadModel(authority('owner'), {
        purpose: 'sse-snapshot',
        signal: leaving.signal,
      }),
      service.listSessionReadModel(authority('owner'), {
        purpose: 'attention',
      }),
    ];
    await flush();
    leaving.abort(reason);
    await expect(reads[1]).rejects.toBe(reason);
    expect((await reads[0]).map((s) => s.threadId)).toHaveLength(5);
    expect(await reads[2]).toEqual(await reads[0]);
    expect(builds()).toBe(1);
  });

  test('when the caller whose build runs cancels, the build is still recorded once', async () => {
    const { service } = world(7);
    const owner = new AbortController();
    const leaving = service.listSessionReadModel(authority('owner'), {
      purpose: 'session-list',
      signal: owner.signal,
    });
    const staying = service.listSessionReadModel(authority('owner'), {
      purpose: 'attention',
    });
    await flush();
    owner.abort(new Error('owner left'));
    await expect(leaving).rejects.toThrow('owner left');
    expect(await staying).toHaveLength(7);
    const byPurpose = service.sessionReadModelMeasurement().byPurpose;
    expect(byPurpose['session-list']).toMatchObject({
      reads: 1,
      joinedReads: 0,
      threadsConsidered: 0,
    });
    expect(byPurpose.attention).toMatchObject({
      reads: 1,
      joinedReads: 0,
      threadsConsidered: 7,
    });
    expect(byPurpose.attention?.buildMs).toBeGreaterThan(0);
  });

  test('when every caller cancels, the shared read stops and the next caller starts a new build', async () => {
    const { service, builds } = world(3);
    const controllers = [new AbortController(), new AbortController()];
    const reads = controllers.map((controller) =>
      service.listSessionReadModel(authority('owner'), {
        purpose: 'session-list',
        signal: controller.signal,
      }),
    );
    await flush();
    for (const controller of controllers)
      controller.abort(new Error('everyone left'));
    for (const read of reads)
      await expect(read).rejects.toThrow('everyone left');
    const next = await service.listSessionReadModel(authority('owner'), {
      purpose: 'session-list',
    });
    expect(next).toHaveLength(3);
    // The abandoned build and the next caller's own.
    expect(builds()).toBe(2);
  });

  test('a caller changing its options after the call cannot change the shared scope', async () => {
    const { service } = world(4);
    const threadIds = ['owned-0', 'owned-1'];
    const first = service.listSessionReadModel(authority('owner'), {
      purpose: 'session-list',
      threadIds,
    });
    threadIds.push('owned-2', 'owned-3');
    const second = service.listSessionReadModel(authority('owner'), {
      purpose: 'sse-snapshot',
      threadIds: ['owned-1', 'owned-0'],
    });
    expect((await first).map((s) => s.threadId)).toEqual([
      'owned-0',
      'owned-1',
    ]);
    expect((await second).map((s) => s.threadId)).toEqual([
      'owned-0',
      'owned-1',
    ]);
  });
});
