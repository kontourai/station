import { expect, test } from 'vitest';
import { startRefusedBeforeAnyTurn } from '../conversation-lineage.js';

const started = { method: 'session.started' };
const refused = { method: 'session.exited', reason: 'start-refused' };
const stopped = { method: 'session.exited', reason: 'stopped' };
const turn = { method: 'turn.started' };

test.each([
  ['refused before any turn', [started, refused], true],
  [
    'refused again on a second start',
    [started, refused, started, refused],
    true,
  ],
  ['started again since the refusal', [started, refused, started], false],
  ['ended for another reason', [started, stopped], false],
  ['ran a turn', [started, turn, refused], false],
  ['still open', [started], false],
  ['no events', [], false],
])('a Session that %s', (_label, events, expected) => {
  expect(startRefusedBeforeAnyTurn(events as never)).toBe(expected);
});
