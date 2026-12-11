import { join } from 'node:path';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';

const makeTempDir = trackTempDirs();

test('replays a pre-#6120 Claude import as a task marker followed by the provider reply', () => {
  const database = join(makeTempDir('claude-notice-replay-'), 'events.sqlite');
  const base = {
    provider: 'claude' as const,
    threadId: 'attached-claude-session',
    turnId: 'notice-1',
    createdAt: '2026-07-22T00:00:00.000Z',
  };
  const writer = new EventStore(database);
  try {
    writer.appendEvent({
      ...base,
      eventId:
        'attached:claude:25fb5a6ddd69c1b1fec30157132ddde83079b7f6baf8a16b4256b04dcf501236',
      method: 'turn.started',
      prompt:
        '<task-notification>\n<status>completed</status>\n</task-notification>',
    });
    writer.appendEvent({
      ...base,
      eventId: 'reply-1',
      method: 'content.text-delta',
      delta: 'The links passed.',
    });
    writer.appendEvent({
      ...base,
      eventId: 'done-1',
      method: 'turn.completed',
      finishReason: 'stop',
    });
  } finally {
    writer.close();
  }

  const reader = new EventStore(database);
  try {
    const window = reader.listEventWindowByTurn(base.threadId, {
      turnLimit: 1,
    });
    expect(
      projectRuntimeEventsToMessages(
        window.events.map((event) => event.payload),
      ),
    ).toMatchObject([
      {
        role: 'system',
        parts: [
          { type: 'transcript-marker', text: 'Background task finished' },
        ],
      },
      {
        role: 'assistant',
        metadata: { turnId: base.turnId, sender: { kind: 'provider' } },
        parts: [{ text: 'The links passed.' }],
      },
    ]);
  } finally {
    reader.close();
  }
});
