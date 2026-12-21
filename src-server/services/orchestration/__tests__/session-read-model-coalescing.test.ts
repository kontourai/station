/**
 * #4992: same-authority, same-scope `listSessionReadModel` calls share one
 * build that started after each of them arrived.
 *
 * Real file-backed EventStore, real read-only SQLite worker and a real
 * OrchestrationService. Physical work is counted at the worker boundary
 * (`SessionInventoryReader.read` for inventories, `.project` for listing
 * facts) and builds through the service's own diagnostics. A test that needs
 * a build in flight holds the worker's first inventory response until the
 * test releases it, so arrival order never depends on how fast SQLite replies.
 */
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import {
  afterEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';
import { SessionInventoryReader } from '../session-inventory-reader.js';
import type { SessionReadModelPurpose } from '../session-read-model-purpose.js';

// Captured before any test spies on it: a held read calls the real worker
// read once, so the spy counts each physical read exactly once.
const workerRead = SessionInventoryReader.prototype.read;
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
  const sum = (field: 'reads' | 'joinedReads' | 'threadsConsidered') =>
    Object.values(service.sessionReadModelMeasurement().byPurpose).reduce(
      (total, entry) => total + (entry?.[field] ?? 0),
      0,
    );
  // Diagnostics: reads that received a build itself rather than a copy.
  // Without cancellation or failure, that is one read per build.
  const builds = () => sum('reads') - sum('joinedReads');
  const project = vi.spyOn(SessionInventoryReader.prototype, 'project');
  const read = vi.spyOn(SessionInventoryReader.prototype, 'read');
  return { path, store, service, sum, builds, project, read };
}

/**
 * Hold the worker's next inventory response after its snapshot is taken.
 * `held` resolves once a build is waiting on it; `release` lets it continue.
 */
function holdNextInventoryResponse(
  read: MockInstance<SessionInventoryReader['read']>,
) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markHeld!: () => void;
  const held = new Promise<void>((resolve) => {
    markHeld = resolve;
  });
  read.mockImplementationOnce(async function (
    this: SessionInventoryReader,
    signal?: AbortSignal,
  ) {
    const snapshot = await workerRead.call(this, signal);
    markHeld();
    await released;
    return snapshot;
  });
  return { held, release };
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
    const { service, sum, builds, project, read } = world(24);
    const callers = 16;
    const results = await Promise.all(
      Array.from({ length: callers }, (_, index) =>
        service.listSessionReadModel(authority('owner'), {
          purpose: PURPOSES[index % PURPOSES.length]!,
        }),
      ),
    );
    expect(project).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(sum('reads')).toBe(callers);
    expect(sum('joinedReads')).toBe(callers - 1);
    expect(builds()).toBe(1);
    // The build's thread count is recorded once, not once per caller.
    expect(sum('threadsConsidered')).toBe(24);

    for (const result of results) {
      expect(result).toHaveLength(24);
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
    const { service, builds, project } = world(3);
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

  test('N callers over M revision bumps during one held build run two builds, and every later result includes every earlier append', async () => {
    const { store, service, builds, project, read } = world(12);
    const hold = holdNextInventoryResponse(read);
    const first = service.listSessionReadModel(authority('owner'), {
      purpose: 'session-list',
    });
    await hold.held;
    const rounds = 6;
    const perRound = 5;
    const later: Promise<
      Awaited<ReturnType<typeof service.listSessionReadModel>>
    >[] = [];
    for (let round = 0; round < rounds; round += 1) {
      turn(store, 'owned-3', `turn-${round}`);
      for (let index = 0; index < perRound; index += 1)
        later.push(
          service.listSessionReadModel(authority('owner'), {
            purpose: PURPOSES[(round + index) % PURPOSES.length]!,
          }),
        );
      await flush();
    }
    // Thirty callers arrived; none started or joined a build while the
    // first one was in flight.
    expect(read).toHaveBeenCalledTimes(1);
    expect(project).not.toHaveBeenCalled();
    hold.release();
    await first;
    for (const result of await Promise.all(later))
      expect(result.find((s) => s.threadId === 'owned-3')?.eventCount).toBe(
        rounds + 1,
      );
    expect(builds()).toBe(2);
    // The first build rereads at most once for the appends that made its
    // inventory stale; the second build reads once. Neither depends on the
    // caller count.
    expect(read.mock.calls.length).toBeLessThanOrEqual(3);
    expect(project.mock.calls.length).toBeLessThanOrEqual(3);
  });

  test("a caller arriving during a build sees a peer connection's write made before it arrived", async () => {
    const { path, service, builds, read } = world(4);
    const peer = new EventStore(path);
    cleanup.push(() => peer.close());
    const hold = holdNextInventoryResponse(read);
    const before = service.listSessionReadModel(authority('owner'), {
      purpose: 'session-list',
    });
    await hold.held;
    seed(peer, 'peer-created', 'owner', 50);
    turn(peer, 'owned-1', 'peer-turn');
    const after = service.listSessionReadModel(authority('owner'), {
      purpose: 'sse-snapshot',
    });
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    hold.release();
    await before;
    const sessions = await after;
    expect(sessions.map((s) => s.threadId)).toContain('peer-created');
    expect(sessions.find((s) => s.threadId === 'owned-1')?.eventCount).toBe(2);
    expect(builds()).toBe(2);
  });

  test('a caller arriving during a build is held to permissions as they are when it arrived', async () => {
    const { path, service, read } = world(2);
    const peer = new DatabaseSync(path);
    cleanup.push(() => peer.close());
    const hold = holdNextInventoryResponse(read);
    const earlier = service.listSessionReadModel(authority('owner'), {
      purpose: 'session-list',
    });
    await hold.held;
    peer.exec(
      `UPDATE orchestration_events
         SET payload = json_set(payload, '$.metadata.userId', 'other')
       WHERE id = 'owned-1:start'`,
    );
    const owner = service.listSessionReadModel(authority('owner'), {
      purpose: 'attention',
    });
    const other = service.listSessionReadModel(authority('other'), {
      purpose: 'attention',
    });
    hold.release();
    await earlier;
    expect((await owner).map((s) => s.threadId)).toEqual(['owned-0']);
    expect((await other).map((s) => s.threadId).sort()).toEqual([
      'other-0',
      'owned-1',
    ]);
  });

  test('a caller can cancel without failing the callers sharing its build', async () => {
    const { service, read, project } = world(5);
    const hold = holdNextInventoryResponse(read);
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
    await hold.held;
    leaving.abort(reason);
    await expect(reads[1]).rejects.toBe(reason);
    hold.release();
    expect(await reads[0]).toHaveLength(5);
    expect(await reads[2]).toEqual(await reads[0]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(project).toHaveBeenCalledTimes(1);
  });

  test('when the caller whose build runs cancels, the build is still recorded once', async () => {
    const { service, read } = world(7);
    const hold = holdNextInventoryResponse(read);
    const owner = new AbortController();
    const leaving = service.listSessionReadModel(authority('owner'), {
      purpose: 'session-list',
      signal: owner.signal,
    });
    const staying = service.listSessionReadModel(authority('owner'), {
      purpose: 'attention',
    });
    await hold.held;
    owner.abort(new Error('owner left'));
    await expect(leaving).rejects.toThrow('owner left');
    hold.release();
    expect(await staying).toHaveLength(7);
    const byPurpose = service.sessionReadModelMeasurement().byPurpose;
    expect(byPurpose['session-list']).toMatchObject({
      reads: 1,
      joinedReads: 0,
      threadsConsidered: 0,
      buildMs: 0,
    });
    expect(byPurpose.attention).toMatchObject({
      reads: 1,
      joinedReads: 0,
      threadsConsidered: 7,
    });
    expect(byPurpose.attention?.buildMs).toBeGreaterThan(0);
  });

  test('when every caller cancels, the shared build stops and the next caller starts a new one', async () => {
    const { service, read, project } = world(3);
    const hold = holdNextInventoryResponse(read);
    const controllers = [new AbortController(), new AbortController()];
    const reads = controllers.map((controller) =>
      service.listSessionReadModel(authority('owner'), {
        purpose: 'session-list',
        signal: controller.signal,
      }),
    );
    await hold.held;
    for (const controller of controllers)
      controller.abort(new Error('everyone left'));
    for (const pending of reads)
      await expect(pending).rejects.toThrow('everyone left');
    const next = service.listSessionReadModel(authority('owner'), {
      purpose: 'session-list',
    });
    hold.release();
    expect(await next).toHaveLength(3);
    // The abandoned build stopped at its signal before any listing read.
    // The next caller's build read its own inventory and listing facts.
    expect(read).toHaveBeenCalledTimes(2);
    expect(project).toHaveBeenCalledTimes(1);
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
