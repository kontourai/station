import { expect, test } from 'vitest';
import { testUsesOwnerIds } from '../../../__test-utils__/station-owner.js';
import type { ChatsOfNumber } from '../../../domain/conversation-memory-storage.js';
import { type ChatOfNumberAnswer, mayGoByNumber } from '../chat-of-number.js';
import { registerOperatorOwnerSource } from '../operator-owner.js';

const OWNER = 'human:local:operator';
const OWNERS_LOGIN = 'human:tailscale-serve:owner@example.test';
const MAYA = 'human:tailscale-serve:maya@example.test';
const BOB = 'human:tailscale-serve:bob@example.test';
const STATION = 'station:connected-1';
testUsesOwnerIds(OWNERS_LOGIN);

const ask = (
  owners: readonly string[],
  damaged: boolean,
  personId: string,
  number = 'a-number',
): Promise<ChatOfNumberAnswer> =>
  mayGoByNumber(
    { chatsOfNumber: async () => ({ owners, damaged, files: ['its-file'] }) },
    number,
    personId,
  );

test('a number nothing goes by is anybody’s', async () => {
  for (const person of [OWNER, MAYA, STATION, 'service:station'])
    expect(await ask([], false, person), person).toBe('yes');
});

test('a whole chat is its person’s alone', async () => {
  expect(await ask([MAYA], false, MAYA)).toBe('yes');
  for (const person of [BOB, OWNER, STATION, 'service:station'])
    expect(await ask([MAYA], false, person), person).toBe('no');
  // Under every ID that is the owner's.
  expect(await ask([OWNERS_LOGIN], false, OWNER)).toBe('yes');
  // The same number under two Agents, one of them somebody else's.
  expect(await ask([BOB, MAYA], false, BOB)).toBe('no');
  expect(await ask([MAYA, BOB], false, BOB)).toBe('no');
});

test('chats from before there were people are the Station owner’s, and nobody inherits them', async () => {
  for (const earlier of ['host-account', 'agent:writer:user:x', ''])
    for (const [person, answer] of [
      [OWNER, 'yes'],
      [MAYA, 'no'],
      [STATION, 'no'],
      ['service:station', 'no'],
    ] as const)
      expect(await ask([earlier], false, person), `${earlier} ${person}`).toBe(
        answer,
      );
});

test('whoever asks under a bare name is not taken for the Station’s owner', async () => {
  const foreign = 'somebody';
  for (const recorded of [
    OWNER,
    OWNERS_LOGIN,
    'host-account',
    'agent:writer',
    '',
  ])
    expect(await ask([recorded], false, foreign), recorded).toBe('no');
  expect(await ask([], true, foreign)).toBe('no');
  expect(await ask([MAYA], true, foreign)).toBe('no');
  // Under the very name of the record it is the same one.
  expect(await ask([foreign], false, foreign)).toBe('yes');
});

test('nobody begins a chat under a number that names somebody else', async () => {
  const number = `${MAYA}:1798435142847:k3j9x2abc`;
  expect(await ask([], false, MAYA, number)).toBe('yes');
  for (const person of [BOB, OWNER, STATION])
    expect(await ask([], false, person, number), person).toBe('no');
  // So Bob's own name in a number never opens what is Maya's.
  const bobs = `${BOB}:1798435142847:k3j9x2abc`;
  expect(await ask([MAYA], false, BOB, bobs)).toBe('no');
  expect(await ask([MAYA], true, BOB, bobs)).toBe('no');
  // The owner's own, also from before there were people.
  for (const own of [OWNER, 'host-account'])
    expect(
      await ask([], false, OWNER, `${own}:1798435142847:k3j9x2abc`),
      own,
    ).toBe('yes');
});

test('what is left of a damaged chat is its person’s, if anything says who that is, else the owner’s', async () => {
  expect(await ask([], true, OWNER)).toBe('yes');
  for (const person of [MAYA, STATION, 'service:station'])
    expect(await ask([], true, person), person).toBe('no');
  // The broken record still names Maya.
  expect(await ask([MAYA], true, MAYA)).toBe('yes');
  expect(await ask([MAYA], true, BOB)).toBe('no');
  expect(await ask([MAYA], true, OWNER)).toEqual({ unclear: ['its-file'] });
  // So does the number, as Station made it.
  const number = `${MAYA}:1798435142847:k3j9x2abc`;
  expect(await ask([], true, MAYA, number)).toBe('yes');
  expect(await ask([], true, BOB, number)).toBe('no');
  expect(await ask([], true, OWNER, number)).toEqual({ unclear: ['its-file'] });
  // A whole chat goes by its record, whatever its number looks like.
  expect(await ask([BOB], false, BOB, number)).toBe('yes');
});

const askOf = (found: Partial<ChatsOfNumber>, personId: string) =>
  mayGoByNumber(
    {
      chatsOfNumber: async () => ({
        owners: [],
        damaged: false,
        files: [],
        ...found,
      }),
    },
    'a-number',
    personId,
  );

test('a folder nobody can look into holds up only people who aren’t the owner', async () => {
  const closed = { closed: true } as const;
  for (const person of [OWNER, OWNERS_LOGIN, 'service:station'])
    expect(await askOf(closed, person), person).toBe('yes');
  for (const person of [MAYA, STATION])
    expect(await askOf(closed, person), person).toBe('no');
  // What can be read still counts, for everybody.
  expect(await askOf({ ...closed, owners: [MAYA] }, MAYA)).toBe('yes');
  for (const person of [BOB, OWNER, 'service:station'])
    expect(await askOf({ ...closed, owners: [MAYA] }, person)).toBe('no');
});

test('a record that is there but can’t be opened is nobody’s to go on from; only the owner is told', async () => {
  const unopened = { unopened: ['its-file'] };
  expect(await askOf(unopened, OWNER)).toEqual({ unclear: ['its-file'] });
  for (const person of [MAYA, STATION, 'service:station'])
    expect(await askOf(unopened, person), person).toBe('no');
});

test('while nobody has said whose a phone is, the owner is asked first', async () => {
  const PHONE = 'human:device:a-phone';
  const answered = (answer: 'open' | 'mine' | 'anothers') =>
    registerOperatorOwnerSource({
      isOperatorOwned: (id) => answer === 'mine' && id === PHONE,
      isOpen: (id) => answer === 'open' && id === PHONE,
      isAnothers: (id) => answer === 'anothers' && id === PHONE,
      operatorOwnedIds: () => [OWNER],
    });
  answered('open');
  expect(await askOf({ owners: [PHONE] }, OWNER)).toBe('asked');
  expect(await askOf({ owners: [PHONE] }, PHONE)).toBe('yes');
  expect(await askOf({ owners: [PHONE] }, BOB)).toBe('no');
  answered('anothers');
  expect(await askOf({ owners: [PHONE] }, OWNER)).toBe('no');
  answered('mine');
  expect(await askOf({ owners: [PHONE] }, OWNER)).toBe('yes');
});

test('a connected Station goes on in its own chats, also from before it had an ID of its own', async () => {
  registerOperatorOwnerSource({
    isOperatorOwned: () => false,
    operatorOwnedIds: () => [OWNER],
    isStationConnection: (deviceId) => deviceId === 'connected-1',
  });
  for (const recorded of [STATION, 'human:device:connected-1'])
    expect(await ask([recorded], false, STATION), recorded).toBe('yes');
  for (const recorded of [
    'station:other',
    'human:device:other',
    'human:device:a-phone',
    OWNER,
    MAYA,
  ])
    expect(await ask([recorded], false, STATION), recorded).toBe('no');
  // Revoked, it is no connection any more, and the older ID says nothing.
  registerOperatorOwnerSource({
    isOperatorOwned: () => false,
    operatorOwnedIds: () => [OWNER],
    isStationConnection: () => false,
  });
  expect(await ask(['human:device:connected-1'], false, STATION)).toBe('no');
});
