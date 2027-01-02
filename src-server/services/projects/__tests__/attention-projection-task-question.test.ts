/** A question an agent left on a Task, in Needs you until it is answered. */
import {
  isAcknowledgeableAttentionKind,
  needsYou,
} from '@kontourai/station-contracts/attention';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { wireConversationResolutionReopen } from '../../orchestration/conversation-resolution-reopen.js';
import { ConversationWorkStateStore } from '../../orchestration/conversation-work-state-store.js';
import { EventBus } from '../../orchestration/event-bus.js';
import {
  AttentionProjectionService,
  type OpenTaskQuestion,
} from '../attention-projection.js';
import { PersonalSnoozes } from '../personal-snoozes.js';

const service = () =>
  new AttentionProjectionService(
    { list: async () => [] },
    { listSessionReadModel: async () => [] } as never,
    {} as never,
  );
const asked = (
  key: string,
  version: number,
  sessionId?: string,
): OpenTaskQuestion => ({
  task: {
    id: 'ferry',
    title: 'Ferry times',
    createdAt: '2026-12-20T08:00:00.000Z',
    ...(sessionId ? { sessionId } : {}),
  },
  projectSlug: 'harbour',
  record: {
    key,
    version,
    text: 'Which pier should the page name?',
    createdAt: '2026-12-26T09:00:00.000Z',
  },
});
const list = (taskQuestions: () => Promise<OpenTaskQuestion[]>) =>
  service().list(undefined, {
    mayDecidePairingRequests: false,
    taskQuestions,
  });

test('shows the Task, the whole question, when it was asked, and a link to it', async () => {
  const projection = await list(async () => [asked('pier', 1, 'run')]);

  expect(projection).toMatchObject({
    needsYouCount: 1,
    needsYouCountByProject: { harbour: 1 },
    items: [
      {
        kind: 'task-question',
        title: 'Ferry times',
        body: 'Which pier should the page name?',
        updatedAt: '2026-12-26T09:00:00.000Z',
        projectSlug: 'harbour',
        sessionId: 'run',
      },
    ],
  });
  const link = new URL(projection.items[0]!.openHref!, 'http://station');
  expect(link.pathname).toBe('/tasks/ferry');
  expect(link.searchParams.get('taskView')).toBe('plan');
  expect(JSON.parse(link.searchParams.get('taskQuestion')!)).toEqual([
    '2026-12-20T08:00:00.000Z',
    'pier',
    1,
  ]);
  expect(needsYou(projection).requestsOf(['ferry'])).toBe(1);
  // Only an answer takes it away, never "Mark done".
  expect(isAcknowledgeableAttentionKind('task-question')).toBe(false);
});

test('the same question asked again is another item', async () => {
  const ids = async (version: number) =>
    (await list(async () => [asked('pier', version)])).items.map(
      ({ id }) => id,
    );
  expect(await ids(3)).not.toEqual(await ids(1));
});

test('while Task memory cannot be read the list still answers', async () => {
  await expect(
    list(async () => {
      throw new Error('task memory unavailable');
    }),
  ).resolves.toMatchObject({ items: [], needsYouCount: 0 });
});

const makeTempDir = trackTempDirs();

/** The projection over the one snooze record, with a chat that asks. */
function withSnoozes(sessions: unknown[] = []) {
  const store = new ConversationWorkStateStore(makeTempDir('task-question-'));
  let clock = Date.parse('2026-12-26T09:30:00.000Z');
  const projection = new AttentionProjectionService(
    { list: async () => [] },
    {
      listSessionReadModel: async () => sessions,
      listOpenRequests: async () => new Map(),
      readSession: async () => null,
      readSessionFlowRun: async () => undefined,
    } as never,
    {} as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      store: new PersonalSnoozes(store),
      preview: { select: ({ enabled }: never) => (enabled as () => true)() },
      now: () => clock,
    } as never,
  );
  return {
    store,
    projection,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}
const UNTIL = '2026-12-27T09:00:00.000Z';

test.each([
  ['with a chat', 'run', 'chat'],
  ['without a chat', undefined, 'task:ferry'],
])(
  'a question of a Task %s is put off, and a new one ends that',
  async (_, sessionId, key) => {
    const { store, projection } = withSnoozes([
      {
        threadId: 'run',
        conversationId: 'chat',
        lifecycleState: 'completed',
        // The answer finished after the question and after the snooze.
        lifecycleChangedAt: '2026-12-26T10:00:00.000Z',
        createdAt: '2026-12-26T08:00:00.000Z',
        updatedAt: '2026-12-26T10:00:00.000Z',
      },
    ]);
    let questions = [asked('pier', 1, sessionId)];
    const viewer = {
      mayDecidePairingRequests: false,
      taskQuestions: async () => questions,
    };
    const read = () => projection.list(undefined, viewer);
    const [question] = (await read()).items;
    expect(
      await projection.snooze(question!.id, UNTIL, undefined, viewer),
    ).toBe(UNTIL);
    expect((await read()).needsYouCount).toBe(0);
    expect(Object.keys(store.readSnoozes('personal:owner'))).toEqual([key]);

    const next = asked('tide', 1, sessionId);
    questions = [
      ...questions,
      {
        ...next,
        record: { ...next.record, createdAt: '2026-12-26T09:45:00.000Z' },
      },
    ];
    // Both are open again. They stand under one Task, so it counts once.
    const again = await read();
    expect(again.items.filter((item) => !item.snoozedUntil)).toHaveLength(2);
    expect(again.needsYouCount).toBe(1);
  },
);

test('a second question ends the snooze while the first is still open', async () => {
  const { store, projection } = withSnoozes([
    {
      threadId: 'run',
      conversationId: 'chat',
      provider: 'claude',
      controlMode: 'station-owned',
      answerability: { answerable: true },
      lifecycleState: 'needs_input',
      // It has asked since before the snooze, and that does not change.
      lifecycleChangedAt: '2026-12-26T09:00:00.000Z',
      createdAt: '2026-12-26T08:00:00.000Z',
      updatedAt: '2026-12-26T09:00:00.000Z',
    },
  ]);
  const bus = new EventBus();
  wireConversationResolutionReopen(bus, {
    store,
    conversationIdOf: () => 'chat',
    logger: { warn: vi.fn() },
  });
  const [first] = (await projection.list()).items;
  expect(first?.kind).toBe('needs_input');
  await projection.snooze(first!.id, UNTIL);
  expect((await projection.list()).needsYouCount).toBe(0);

  bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
    event: {
      method: 'request.opened',
      threadId: 'run',
      requestId: 'second',
      requestType: 'input',
    } as unknown as CanonicalRuntimeEvent,
  });
  expect((await projection.list()).needsYouCount).toBe(1);
});
