/**
 * The private-memory brief rides one turn and is settled by what happens to it:
 * `delivered` the moment the agent is invoked with it, `abandoned` whenever the
 * turn ends without reaching the agent. Exercised through the real
 * `streamPrimaryAgentChat` and a real dedup store, because a replay, a refusal and
 * a first turn are only told apart there.
 */
import { join } from 'node:path';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type Mock,
  test,
  vi,
} from 'vitest';
import {
  buildChatHarnessApp,
  type ChatHarnessAgent,
  createHarnessConversationStore,
  emptyAgentResult,
} from '../../../__test-utils__/chat-primary-stream-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  claim,
  OWNER,
  seedConfirmedMemory,
} from '../../../knowledge-store/__tests__/memory-claim-fixtures.js';
import { createMemoryBriefProvider } from '../../../knowledge-store/memory-brief-provider.js';
import { createNativeForegroundRelay } from '../../../runtime/conversation/native-foreground-invocation.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { ChatTurnDedupStore } from '../chat-turn-dedup.js';

const makeTempDir = trackTempDirs();

describe('streamPrimaryAgentChat memory brief settlement', () => {
  let eventStore: EventStore;
  let dedupStore: ChatTurnDedupStore;
  beforeEach(() => {
    const dir = makeTempDir('chat-primary-stream-brief-');
    eventStore = new EventStore(join(dir, 'chat-turn-dedup.sqlite'));
    dedupStore = new ChatTurnDedupStore(eventStore);
  });
  afterEach(() => {
    // Release SQLite before trackTempDirs removes the directory on Windows.
    eventStore.close();
  });

  const brief = () => ({
    text: 'Private release note',
    entries: 1,
    isCurrent: () => true,
    recheck: async () => true,
    delivered: vi.fn(),
    abandoned: vi.fn(),
  });
  const agentFor = (
    streamText: Mock<ChatHarnessAgent['streamText']>,
  ): ChatHarnessAgent => ({
    getMemory: () => null as null,
    model: { modelId: 'test-model' },
    streamText,
  });
  const run = async (
    app: ReturnType<typeof buildChatHarnessApp>,
    query: string,
  ) => {
    const response = await app.request(`/chat${query}`, { method: 'POST' });
    await response.text();
    return response;
  };

  test('Station composes confirmed memory only once, withholding a revoked brief from both model and receipt', async ({
    onTestFinished,
  }) => {
    const home = makeTempDir('station-chat-memory-');
    vi.stubEnv('STATION_HOME', home);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const text = 'Use the owner-specific checklist.';
    const { authority, review, manager } = await seedConfirmedMemory(home, [
      claim({
        subject: 'Export',
        property: 'process',
        value: text,
        excerpt: text,
      }),
    ]);
    let enabled = true;
    let allowed = true;
    let allowChat = true;
    const provider = createMemoryBriefProvider({
      manager,
      review,
      enabled: () => enabled,
      authority: () => authority,
      isRequestCurrent: () => true,
      sessionAllowsRead: () => allowChat,
      mayReadRoot: async () => true,
      guardReadResponse: async (_req, _roots, response) =>
        allowed ? response : new Response(null, { status: 403 }),
    });
    const model: string[] = [];
    const streamText = vi.fn<ChatHarnessAgent['streamText']>(
      async (input, options) => {
        const { composeModelInput } = options as {
          composeModelInput(value: string): string;
        };
        model.push(composeModelInput(input));
        return emptyAgentResult();
      },
    );
    const conversations = createHarnessConversationStore();
    const send = async (conversationId: string, revoke = false) => {
      const reservation = await provider(
        new Request('http://station.test/chat'),
        { conversationId, relayOwner: OWNER },
      );
      if (revoke || conversationId === 'paused')
        expect(reservation?.text).toContain(text);
      if (revoke) {
        allowed = false;
      }
      const nativeForeground = createNativeForegroundRelay(
        {
          agentId: agentId('assistant'),
          agentSpec: { name: 'Assistant', prompt: 'Answer the user.' },
          project: {
            id: 'project',
            slug: 'project',
            name: 'Project',
            createdAt: '2026-10-25T00:00:00.000Z',
            updatedAt: '2026-10-25T00:00:00.000Z',
          },
          workspaceIsolationMode: 'shared',
          message: 'hello',
          invoke: async (_phase, _actual, effect) => {
            if (conversationId === 'paused') allowChat = false;
            return effect();
          },
        },
        { threadId: conversationId, userId: OWNER },
      );
      const app = buildChatHarnessApp({
        nativeForeground,
        agent: agentFor(streamText),
        conversations,
        dedupStore,
        memoryBrief: reservation ?? undefined,
      });
      const response = await app.request(
        `/chat?clientTurnId=key-${model.length}`,
        { method: 'POST' },
      );
      const body = await response.text();
      expect(response.status, body).toBe(200);
      expect(streamText.mock.calls.at(-1)?.[0]).toBe('hello');
      expect(body).not.toContain(text);
      return body;
    };
    expect(await send('first')).toContain('"memoryBrief"');
    expect(model[0]).toContain(text);
    expect(await send('first')).not.toContain('"memoryBrief"');
    enabled = false;
    expect(await send('disabled')).not.toContain('"memoryBrief"');
    enabled = true;
    expect(await send('paused')).not.toContain('"memoryBrief"');
    allowChat = true;
    expect(await send('revoked', true)).not.toContain('"memoryBrief"');
    expect(model.slice(1)).toEqual(['hello', 'hello', 'hello', 'hello']);
  });

  test('a turn that reaches the agent delivers its brief and does not abandon it', async () => {
    const turn = brief();
    const streamText = vi.fn<ChatHarnessAgent['streamText']>(async () =>
      emptyAgentResult(),
    );
    const app = buildChatHarnessApp({
      agent: agentFor(streamText),
      conversations: createHarnessConversationStore(),
      dedupStore,
      memoryBrief: turn,
    });
    await run(app, '?clientTurnId=k1');
    expect(streamText).toHaveBeenCalledTimes(1);
    expect(turn.delivered).toHaveBeenCalledTimes(1);
    expect(turn.abandoned).not.toHaveBeenCalled();
  });

  test('a replayed turn never reaches the agent, so its brief is abandoned, not delivered', async () => {
    const streamText = vi.fn<ChatHarnessAgent['streamText']>(async () =>
      emptyAgentResult(),
    );
    const first = brief();
    await run(
      buildChatHarnessApp({
        agent: agentFor(streamText),
        conversations: createHarnessConversationStore(),
        dedupStore,
        memoryBrief: first,
      }),
      '?clientTurnId=k2',
    );
    const replay = brief();
    await run(
      buildChatHarnessApp({
        agent: agentFor(streamText),
        conversations: createHarnessConversationStore(),
        dedupStore,
        memoryBrief: replay,
      }),
      '?clientTurnId=k2',
    );
    expect(streamText).toHaveBeenCalledTimes(1);
    expect(first.delivered).toHaveBeenCalledTimes(1);
    expect(replay.delivered).not.toHaveBeenCalled();
    expect(replay.abandoned).toHaveBeenCalled();
  });

  test('a turn refused before the stream starts abandons its brief', async () => {
    const streamText = vi.fn<ChatHarnessAgent['streamText']>(async () =>
      emptyAgentResult(),
    );
    await run(
      buildChatHarnessApp({
        agent: agentFor(streamText),
        conversations: createHarnessConversationStore(),
        dedupStore,
        input: 'first',
      }),
      '?clientTurnId=k3',
    );
    // The same key with different input is refused with a 409 before any stream.
    const refused = brief();
    const response = await run(
      buildChatHarnessApp({
        agent: agentFor(streamText),
        conversations: createHarnessConversationStore(),
        dedupStore,
        memoryBrief: refused,
        input: 'second',
      }),
      '?clientTurnId=k3',
    );
    expect(response.status).toBe(409);
    expect(streamText).toHaveBeenCalledTimes(1);
    expect(refused.delivered).not.toHaveBeenCalled();
    expect(refused.abandoned).toHaveBeenCalledTimes(1);
  });

  test('an agent that fails after it was invoked still counts as delivered', async () => {
    const turn = brief();
    const streamText = vi.fn<ChatHarnessAgent['streamText']>(async () => {
      throw new Error('provider unavailable');
    });
    const app = buildChatHarnessApp({
      agent: agentFor(streamText),
      conversations: createHarnessConversationStore(),
      dedupStore,
      memoryBrief: turn,
    });
    await run(app, '?clientTurnId=k4');
    expect(turn.delivered).toHaveBeenCalledTimes(1);
    expect(turn.abandoned).not.toHaveBeenCalled();
  });
});
