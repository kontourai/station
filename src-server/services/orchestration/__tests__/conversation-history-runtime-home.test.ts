// #5092. History has no cwd classification on the wire. It must avoid the
// filesystem walk even when full Session summaries classify the same rows.
import { join } from 'node:path';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { resolveAdmittedRuntimeHome } from '@kontourai/station-shared/runtime-path-resolver';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { resolveHomeDir } from '../../../utils/paths.js';
import { ConversationHistoryReadService } from '../conversation-history-read-service.js';
import { EventStore } from '../event-store.js';
import { buildOrchestrationSessionSummary } from '../orchestration-session-state.js';

vi.mock('@kontourai/station-shared/runtime-path-resolver', async (load) => {
  const actual =
    await load<
      typeof import('@kontourai/station-shared/runtime-path-resolver')
    >();
  return {
    ...actual,
    resolveAdmittedRuntimeHome: vi.fn(actual.resolveAdmittedRuntimeHome),
  };
});

const OWNER = 'owner-alpha';
const makeTempDir = trackTempDirs();
const stores: EventStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function seed(
  store: EventStore,
  threadId: string,
  index: number,
  cwd?: string,
) {
  const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
  store.upsertSession({
    provider: 'claude',
    threadId,
    status: 'ready',
    ...(cwd ? { cwd } : {}),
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
    metadata: { userId: OWNER, agentSlug: 'claude' },
  });
}

/** `count` records alternately in this home's scratch root and in a user folder, plus one without a `cwd`. */
function world(count: number) {
  const dir = makeTempDir('station-history-home-');
  const store = new EventStore(join(dir, 'orchestration.sqlite'));
  stores.push(store);
  const scratchRoot = join(resolveHomeDir(), 'scratch');
  const outside = join(dir, 'user-project');
  const expected = new Map<string, boolean>();
  for (let index = 0; index < count; index += 1) {
    const inScratch = index % 2 === 0;
    const threadId = `${inScratch ? 'scratch' : 'outside'}-${index}`;
    seed(
      store,
      threadId,
      index,
      inScratch ? join(scratchRoot, threadId) : join(outside, threadId),
    );
    expected.set(threadId, inScratch);
  }
  seed(store, 'no-cwd', count);
  const reader = new ConversationHistoryReadService({
    eventStore: store,
    canReadSession: () => true,
    hydratePersistedSession: (threadId) => store.readSessionByThread(threadId),
    loadedSessionForThread: () => undefined,
    observeAnswerability: (_threadId, _provider, observedAt) => ({
      threadAttachment: 'detached',
      providerRegistered: true,
      observedBy: 'test',
      observedAt,
    }),
  });
  return { reader, expected, store };
}

async function listRequest(reader: ConversationHistoryReadService) {
  const admit = vi.mocked(resolveAdmittedRuntimeHome);
  admit.mockClear();
  const page = await reader.list({
    authority: sessionReadAuthorityFromRequest(OWNER, undefined, undefined),
    limit: 100,
  });
  expect(admit).not.toHaveBeenCalled();
  return page;
}

describe('conversation history runtime-home admission (#5092)', () => {
  test('small, large and repeated requests skip runtime-home admission', async () => {
    expect((await listRequest(world(2).reader)).items).toHaveLength(3);
    const { reader } = world(60);
    const first = await listRequest(reader);
    expect(first.items).toHaveLength(61);
    expect((await listRequest(reader)).items).toEqual(first.items);
  });

  test('full summaries still classify scratch and outside folders for the same Sessions', async () => {
    const { reader, expected, store } = world(6);
    const page = await listRequest(reader);
    const managed = new Map(
      page.items.map((item) => {
        const summary = buildOrchestrationSessionSummary({
          persisted: store.readSessionByThread(item.id),
          events: store.listEvents(item.id).map((event) => event.payload),
          answerability: {
            threadAttachment: 'detached',
            providerRegistered: true,
            observedBy: 'test',
            observedAt: item.updatedAt,
          },
        });
        expect(item).not.toHaveProperty('cwd');
        expect(item).not.toHaveProperty('cwdManagedWorkspace');
        expect(item.lifecycleState).toBe(summary.lifecycleState);
        return [summary.threadId, summary.cwdManagedWorkspace === true];
      }),
    );
    expect(managed).toEqual(new Map([...expected, ['no-cwd', false]]));
    expect([...expected.values()]).toContain(true);
    expect([...expected.values()]).toContain(false);
  });
});
