import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';
import { readTurnTextDeltas } from '../turn-text-events.js';

const makeTempDir = trackTempDirs();

/** #6860: a bounded read of a turn's text, over the real event store. */
test('text taken back after the read bound is still left out', () => {
  const store = new EventStore(
    join(makeTempDir('turn-text-'), 'orchestration.sqlite'),
  );
  try {
    let sequence = 0;
    const append = (method: string, fields: Record<string, unknown>) =>
      store.appendEvent({
        eventId: `event-${sequence++}`,
        provider: 'codex',
        threadId: 'thread',
        turnId: 'turn',
        createdAt: new Date(sequence).toISOString(),
        method,
        ...fields,
      } as never);
    const write = (itemId: string, delta: string) =>
      append('content.text-delta', { itemId, delta });
    write('note', 'Kept.');
    for (let index = 0; index < 10; index += 1) write('reused', 'old');
    append('content.text-discarded', { itemId: 'reused' });
    write('reused', 'New.');
    const text = (limit: number) => {
      const { deltas, more } = readTurnTextDeltas(
        store,
        'thread',
        'turn',
        limit,
      );
      return [deltas.map(({ delta }) => delta).join('|'), more];
    };
    expect(text(5)).toEqual(['Kept.', true]);
    expect(text(100)).toEqual(['Kept.|New.', false]);
  } finally {
    store.close();
  }
});
