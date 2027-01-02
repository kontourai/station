/** Messages a person wrote that Station could not send, in Needs you. */
import {
  isAcknowledgeableAttentionKind,
  needsYou,
} from '@kontourai/station-contracts/attention';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConversationWorkStateStore } from '../../orchestration/conversation-work-state-store.js';
import type { NotSentMessages } from '../../orchestration/thread-inbox.js';
import { AttentionProjectionService } from '../attention-projection.js';
import { PersonalSnoozes } from '../personal-snoozes.js';

const makeTempDir = trackTempDirs();
const session = {
  threadId: 'run-2',
  conversationId: 'chat',
  currentSessionId: 'run-2',
  displayTitle: 'Ferry times',
  projectSlug: 'harbour',
  provider: 'claude',
  controlMode: 'station-owned',
  answerability: { answerable: true },
  lifecycleState: 'idle',
  createdAt: '2026-12-26T08:00:00.000Z',
  updatedAt: '2026-12-26T08:30:00.000Z',
};
const messages = (
  lastAt = '2026-12-26T09:00:00.000Z',
  ...clientTurnIds: string[]
): NotSentMessages => ({
  conversationId: 'chat',
  clientTurnIds,
  firstAt: '2026-12-26T09:00:00.000Z',
  lastAt,
});

function projectionOver(sessions: unknown[]) {
  const store = new ConversationWorkStateStore(
    makeTempDir('message-delivery-'),
  );
  return new AttentionProjectionService(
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
      now: () => Date.parse('2026-12-26T09:30:00.000Z'),
    } as never,
  );
}
const list = (
  notSentMessages: () => readonly NotSentMessages[],
  sessions: unknown[] = [
    { ...session, threadId: 'run-1', displayTitle: 'An earlier run' },
    session,
  ],
) =>
  projectionOver(sessions).list(undefined, {
    mayDecidePairingRequests: false,
    notSentMessages,
  });

test('is one entry for the chat, by its name, however many messages there are', async () => {
  const projection = await list(() => [
    messages('2026-12-26T09:10:00.000Z', 'one', 'two'),
  ]);

  expect(projection).toMatchObject({
    needsYouCount: 1,
    needsYouCountByProject: { harbour: 1 },
    items: [
      {
        id: 'message-delivery:chat',
        kind: 'message-delivery',
        title: 'Ferry times',
        count: 2,
        notSent: 2,
        createdAt: '2026-12-26T09:00:00.000Z',
        updatedAt: '2026-12-26T09:10:00.000Z',
        sessionId: 'run-2',
        conversationId: 'chat',
        source: { threadId: 'run-2', clientTurnIds: ['one', 'two'] },
      },
    ],
  });
  expect(needsYou(projection).notSentOf(['chat'])).toBe(2);
  // It goes with the message, never through "Mark done".
  expect(isAcknowledgeableAttentionKind('message-delivery')).toBe(false);
});

test('a chat the reader has no Session of is not named', async () => {
  expect((await list(() => [messages(undefined, 'one')], [])).items).toEqual(
    [],
  );
});

test('a store that cannot be read is no reason to fail the list', async () => {
  await expect(
    list(() => {
      throw new Error('inbox unavailable');
    }),
  ).resolves.toMatchObject({ items: [], needsYouCount: 0 });
});

test('is put off with its chat, and only a message that fails later ends that', async () => {
  const projection = projectionOver([session]);
  let held = [messages(undefined, 'one')];
  const viewer = {
    mayDecidePairingRequests: false,
    notSentMessages: () => held,
  };
  const count = async () =>
    (await projection.list(undefined, viewer)).needsYouCount;
  expect(await count()).toBe(1);
  await projection.snooze(
    'message-delivery:chat',
    '2026-12-27T09:00:00.000Z',
    undefined,
    viewer,
  );
  expect(await count()).toBe(0);
  held = [messages('2026-12-26T09:45:00.000Z', 'one', 'two')];
  expect(await count()).toBe(1);
});
