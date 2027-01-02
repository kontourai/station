import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileConversationAcknowledgementStore } from '../../orchestration/conversation-acknowledgement-store.js';
import { FileReadMarkerStore } from '../../read-markers/read-marker-store.js';
import { withoutNamed } from '../named-records.js';

const makeTempDir = trackTempDirs();
const CHAT = 'claude:1788628457157';
const PART = `${CHAT}:session:3329a9d6`;
const OTHER = 'claude:1788628457999';
const GOING = [PART, CHAT];

/** Every file of the folder that still names the deleted chat. */
const naming = (home: string, word: string) =>
  readdirSync(home).filter((name) =>
    readFileSync(join(home, name), 'utf8').includes(word),
  );

test('takes out a chat by its id and by the kinds before it, for everybody', () => {
  expect(
    withoutNamed(
      {
        ana: { [CHAT]: 1, [`session-failed:${PART}`]: 2, [OTHER]: 3 },
        ben: { [`agent-conversation:${CHAT}`]: 4 },
      },
      GOING,
    ),
  ).toEqual({ ana: { [OTHER]: 3 }, ben: {} });
});

test('an id that only contains or ends like a deleted one stays', () => {
  const kept = {
    ana: {
      [`${CHAT}0`]: 1,
      [`${CHAT}:session:other`]: 2,
      [`peer:studio:${CHAT}`]: 3,
    },
  };
  expect(withoutNamed(kept, GOING)).toBeUndefined();
});

describe('what a person has opened or marked done', () => {
  test('goes with the chat, from the file and from its earlier version', () => {
    const home = makeTempDir('acknowledgements-');
    const store = new FileConversationAcknowledgementStore(home);
    const at = '2026-12-23T10:00:00.000Z';
    for (const [userId, conversationId] of [
      ['ana', CHAT],
      ['ana', `session-failed:${PART}`],
      ['ben', CHAT],
      ['ben', OTHER],
    ] as const)
      store.acknowledge({ userId, conversationId, updatedAt: at });
    expect(naming(home, CHAT).length).toBeGreaterThan(1);
    store.forget(GOING);
    expect(naming(home, CHAT)).toEqual([]);
    expect(store.getMany('ben', [CHAT, OTHER])).toEqual(new Map([[OTHER, at]]));
    // Asked again after a stop, there is nothing left to do.
    store.forget(GOING);
    expect(store.getMany('ben', [OTHER]).get(OTHER)).toBe(at);
  });

  test('an earlier version left by a stop goes on the next try', () => {
    const home = makeTempDir('acknowledgements-');
    const store = new FileConversationAcknowledgementStore(home);
    const at = '2026-12-23T10:00:00.000Z';
    store.acknowledge({ userId: 'ana', conversationId: OTHER, updatedAt: at });
    store.acknowledge({ userId: 'ana', conversationId: CHAT, updatedAt: at });
    const forgetPrevious = Reflect.get(store, 'store').forgetPrevious;
    // The write went through, and Station stopped before the rest.
    Reflect.get(store, 'store').forgetPrevious = () => {
      throw new Error('stopped');
    };
    expect(() => store.forget(GOING)).toThrow('stopped');
    expect(naming(home, CHAT)).toHaveLength(1);
    Reflect.get(store, 'store').forgetPrevious = forgetPrevious;
    store.forget(GOING);
    expect(naming(home, CHAT)).toEqual([]);
  });
});

test('read marks go with the chat, and every other mark stays', () => {
  const home = makeTempDir('read-markers-');
  const store = new FileReadMarkerStore(home);
  // Before its upgrade there is nothing to take out, and nothing is written.
  store.forget(GOING);
  expect(readdirSync(home)).toEqual([]);
  store.completeUpgrade({ baselineSequence: 0, baselineTime: 0 });
  const now = new Date('2026-12-23T10:00:00.000Z');
  for (const [principalId, id] of [
    ['ana', CHAT],
    ['ben', CHAT],
    ['ben', OTHER],
  ] as const)
    store.advance({
      principalId,
      key: `agent-conversation:${id}`,
      version: 7,
      now,
    });
  store.forget(GOING);
  expect(naming(home, CHAT)).toEqual([]);
  expect(store.getMany('ben', [`agent-conversation:${OTHER}`]).size).toBe(1);
  expect(store.baselineFor('ana')).toEqual({ sequence: 0, time: 0 });
});
