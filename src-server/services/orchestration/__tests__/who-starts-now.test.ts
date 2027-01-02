import {
  CLIENT_ORIGIN_VERSION,
  type ClientOrigin,
} from '@kontourai/station-contracts/client-origin';
import { expect, test } from 'vitest';
import { whoStartsNow } from '../who-starts-now.js';

const from = (actor: ClientOrigin['actor']) => ({
  clientOrigin: {
    version: CLIENT_ORIGIN_VERSION,
    actor,
    reported: { surface: 'web' },
  } as ClientOrigin,
});

test.each([
  ['Station itself', from({ kind: 'internal' }), 'station', 'station'],
  // Even if something calls it a person's chat.
  ['nobody knows who', from({ kind: 'unknown' }), 'station', 'station'],
  ['the owner', from({ kind: 'operator' }), 'person', 'unsure'],
  ['a device', from({ kind: 'device', deviceId: 'd' }), 'person', 'unsure'],
  ['a caller that names no origin', undefined, 'person', 'unsure'],
] as const)('%s', (_, context, inTheChat, byAnotherWay) => {
  expect(whoStartsNow(context, { personChatStart: true })).toBe(inTheChat);
  expect(whoStartsNow(context)).toBe(byAnotherWay);
  expect(whoStartsNow(context, { personChatStart: false })).toBe(byAnotherWay);
});
