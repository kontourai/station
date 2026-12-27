import type { KeepAwakeStatus } from '@kontourai/station-sdk';
import { expect, test } from 'vitest';
import { keepAwakeSentence } from '../KeepAwakeNow';

const status = (over: Partial<KeepAwakeStatus>): KeepAwakeStatus => ({
  state: 'awake',
  work: { chats: 0, automations: 0, jobs: 0 },
  batteryFloorPercent: 20,
  platform: 'darwin',
  ...over,
});

test('says what keeps the computer awake, in one sentence', () => {
  const say = (chats: number, automations: number, jobs: number) =>
    keepAwakeSentence(status({ work: { chats, automations, jobs } }));
  expect(say(2, 0, 0)).toBe('Awake now: 2 chats are working.');
  expect(say(1, 0, 0)).toBe('Awake now: 1 chat is working.');
  expect(say(1, 1, 0)).toBe('Awake now: 1 chat and 1 automation are working.');
  expect(say(2, 1, 3)).toBe(
    'Awake now: 2 chats, 1 automation and 3 jobs are working.',
  );
  expect(say(0, 0, 0)).toBe('Awake now: work has just finished.');
});

test('says plainly when and why it is not', () => {
  expect(
    keepAwakeSentence(
      status({ state: 'battery', battery: { discharging: true, percent: 18 } }),
    ),
  ).toBe('Not kept awake: the battery is at 18%.');
  expect(
    keepAwakeSentence(status({ state: 'unavailable', platform: 'freebsd' })),
  ).toBe(
    'Can’t keep this computer awake. Station doesn’t know how to on this system.',
  );
  expect(keepAwakeSentence(status({ platform: 'linux' }))).toContain(
    'Your desktop’s own sleep timer may still apply.',
  );
});
