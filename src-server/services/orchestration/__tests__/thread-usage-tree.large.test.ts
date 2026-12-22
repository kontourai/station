/**
 * The conversation usage tree's default usage-observation bound, proven at
 * full scale through the service with a real event store (#4492).
 *
 * The bound's arithmetic is proven at a small injected cap in
 * thread-usage-tree.test.ts. This file keeps the one case that seeds and
 * reads 5,001 observations, so that SQLite work runs in the exclusive
 * resource group (scripts/vitest-resource-manifest.mjs) under its own
 * timeout rather than inside the ordinary unit lane's 30-second budget.
 */
import { join } from 'node:path';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';
import { THREAD_USAGE_TREE_MAX_USAGE_EVENTS } from '../thread-usage-tree-read.js';

const makeTempDir = trackTempDirs();
const OWNER = 'usage-owner';
const as = (userId: string) =>
  sessionReadAuthorityFromRequest(userId, undefined, undefined);

/**
 * The case ran 60 s on a loaded hosted runner (run 41638939744) and about
 * 5 s on a dev host at 82% CPU. Twice the worst observation.
 */
const FULL_SCALE_TIMEOUT_MS = 120_000;

function start(
  store: EventStore,
  threadId: string,
  metadata: Record<string, unknown> = {},
) {
  store.upsertSession({
    provider: 'codex' as never,
    threadId,
    status: 'closed',
    createdAt: '2026-09-23T00:00:00.000Z',
    updatedAt: '2026-09-23T00:00:01.000Z',
  });
  store.appendEvent({
    eventId: `${threadId}:start`,
    threadId,
    sessionId: threadId,
    provider: 'codex',
    method: 'session.started',
    createdAt: '2026-09-23T00:00:00.000Z',
    metadata: { userId: OWNER, ...metadata },
  } as CanonicalRuntimeEvent);
}

/** Per-call usage events as the Muse serve adapter writes them. */
function usage(store: EventStore, threadId: string, count: number, from = 0) {
  for (let index = from; index < from + count; index += 1)
    store.appendEvent({
      eventId: `${threadId}:usage:${index}`,
      threadId,
      turnId: `${threadId}:turn:${index}`,
      provider: 'muse',
      method: 'token-usage.updated',
      createdAt: '2026-09-23T00:00:03.000Z',
      promptTokens: 10,
      completionTokens: 1,
    } as CanonicalRuntimeEvent);
}

function service(store: EventStore) {
  const created = new OrchestrationService({
    eventStore: store,
    eventBus: new EventBus(),
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    logger: { debug() {}, warn() {}, info() {}, error() {} },
  } as never);
  created.initialize();
  return created;
}

describe('conversation usage tree at full scale', () => {
  test(
    '5,000 usage observations across the tree are read; one more is refused',
    () => {
      expect(THREAD_USAGE_TREE_MAX_USAGE_EVENTS).toBe(5_000);
      const store = new EventStore(
        join(makeTempDir('thread-usage-tree-large-'), 'orchestration.sqlite'),
      );
      start(store, 'e0');
      start(store, 'e1', {
        taskId: 'e1',
        parentTaskId: 'e0',
        delegationTitle: 'Delegated e1',
      });
      usage(store, 'e0', 3_000);
      usage(store, 'e1', 2_000);
      const atBound = service(store).readThreadUsageTree('e0', as(OWNER));
      expect(
        atBound.status === 'found' && atBound.tree.total.tokens.totalTokens,
      ).toBe(55_000);
      usage(store, 'e1', 1, 9_000);
      expect(service(store).readThreadUsageTree('e0', as(OWNER))).toEqual({
        status: 'too-large',
        limit: 'usage-events',
        max: 5_000,
      });
      store.close();
    },
    FULL_SCALE_TIMEOUT_MS,
  );
});
