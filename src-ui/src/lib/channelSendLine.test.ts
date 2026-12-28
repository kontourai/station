import { onlineManager } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  _forgetChannelLines,
  channelTurn,
  leaveChannelLine,
  takeChannelTurn,
} from './channelSendLine';

let sent: string[];
/** By message, what its tries meet; then Station answers. */
let meets: Record<string, ('broken' | 'refused' | 'nothing')[]>;
let gone: Set<string>;

const send = (id: string, channel = 'general') => {
  const ended = { how: 'open' };
  takeChannelTurn(channel, {
    id,
    deliver: async () => {
      sent.push(id);
      const met = meets[id]?.shift();
      if (met === 'broken') throw new TypeError('Failed to fetch');
      if (met === 'refused') throw new Error('Too large');
      if (met === 'nothing') await new Promise(() => {});
    },
    isGone: async () => gone.has(id),
    onWait: () => {},
  }).then(
    () => {
      ended.how = 'left';
    },
    (error: Error) => {
      ended.how = error.message;
    },
  );
  return ended;
};
const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  meets = {};
  gone = new Set();
});
afterEach(() => {
  _forgetChannelLines();
  onlineManager.setOnline(true);
  vi.useRealTimers();
});

test('a broken connection is tried again by itself, ever later, and nobody overtakes', async () => {
  meets = { one: ['broken', 'broken', 'broken'] };
  const one = send('one');
  const two = send('two');
  await after(0);
  expect([channelTurn('one'), channelTurn('two')]).toEqual([
    'waiting',
    'waiting',
  ]);
  await after(999);
  expect(sent).toEqual(['one']);
  await after(1);
  expect(sent).toEqual(['one', 'one']);
  await after(2_000 + 4_000);
  expect(sent).toEqual(['one', 'one', 'one', 'one', 'two']);
  expect([one.how, two.how]).toEqual(['left', 'left']);
});

test('it is tried at once when the browser is online again', async () => {
  onlineManager.setOnline(false);
  send('one');
  await after(60_000);
  expect(sent).toEqual([]);
  expect(channelTurn('one')).toBe('waiting');
  onlineManager.setOnline(true);
  await after(0);
  expect(sent).toEqual(['one']);
});

test('one that Station turns down leaves the line, and the others go on', async () => {
  meets = { one: ['refused'] };
  const one = send('one');
  const two = send('two');
  await after(0);
  expect(sent).toEqual(['one', 'two']);
  expect([one.how, two.how]).toEqual(['Too large', 'left']);
});

test('one without an answer for 30 seconds leaves the line, and can be sent again', async () => {
  meets = { one: ['nothing'] };
  const one = send('one');
  send('two');
  await after(29_999);
  expect([one.how, channelTurn('two')]).toEqual(['open', 'sending']);
  await after(1);
  expect(one.how).toBe('Station did not answer');
  expect(sent).toEqual(['one', 'two']);
  const again = send('one');
  await after(0);
  expect(again.how).toBe('left');
});

test('one that was discarded, here or in another window, is not tried again', async () => {
  meets = { one: ['broken'], two: [] };
  const one = send('one');
  const two = send('two');
  send('three');
  await after(0);
  leaveChannelLine('one');
  gone.add('two');
  await after(1_000);
  expect(sent).toEqual(['one', 'three']);
  expect([one.how, two.how]).toEqual(['left', 'left']);
});

test('sending one that is in the line again joins its turn, and channels do not wait for each other', async () => {
  meets = { one: ['broken'] };
  const [first, again] = [send('one'), send('one')];
  send('elsewhere', 'tides');
  await after(0);
  expect(sent).toEqual(['one', 'elsewhere']);
  await after(1_000);
  expect(sent).toEqual(['one', 'elsewhere', 'one']);
  expect([first.how, again.how]).toEqual(['left', 'left']);
});
