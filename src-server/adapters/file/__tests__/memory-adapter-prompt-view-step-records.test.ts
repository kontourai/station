/**
 * #6883: a turn's response is stored once per step under one message id, and
 * the file store appends every write. The prompt view reads each message once,
 * as its last stored version, and its history limit counts messages.
 */
import type { UIMessage } from 'ai';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../memory-adapter.js';
import {
  createPromptOnlyMemoryView,
  latestMessageVersions,
} from '../memory-adapter-prompt-view.js';

const makeTempDir = trackTempDirs();
const text = (
  id: string,
  role: UIMessage['role'],
  value: string,
): UIMessage => ({ id, role, parts: [{ type: 'text', text: value }] });

describe('latestMessageVersions', () => {
  test('keeps the last version of each id at that version’s position', () => {
    const merged = latestMessageVersions([
      text('question', 'user', 'Q'),
      text('answer', 'assistant', 'step 1'),
      text('steer', 'user', 'S'),
      text('answer', 'assistant', 'final'),
    ]);
    // The steer stays ahead of the response that answered it.
    expect(merged).toEqual([
      text('question', 'user', 'Q'),
      text('steer', 'user', 'S'),
      text('answer', 'assistant', 'final'),
    ]);
  });

  test('never merges records with no id or an empty id', () => {
    const anonymous = { role: 'user', parts: [] } as unknown as UIMessage;
    const records = [
      anonymous,
      anonymous,
      text('', 'user', 'one'),
      text('', 'user', 'two'),
    ];
    expect(latestMessageVersions(records)).toEqual(records);
  });
});

describe('the prompt-only view', () => {
  async function storeLongToolTurn(calls: number) {
    const adapter = new FileMemoryAdapter({
      projectHomeDir: makeTempDir('station-step-records-'),
    });
    await adapter.addMessage(
      text('question', 'user', 'THE_QUESTION'),
      'owner',
      'conversation',
    );
    // One record per step, each the whole response so far.
    for (let step = 1; step <= calls; step++)
      await adapter.addMessage(
        {
          id: 'answer',
          role: 'assistant',
          parts: Array.from({ length: step }, (_, index) => ({
            type: 'tool-probe' as const,
            toolCallId: `call-${index}`,
            state: 'output-available' as const,
            input: {},
            output: { type: 'json', value: index },
          })),
        },
        'owner',
        'conversation',
      );
    return adapter;
  }

  test('reads a 12-step turn as one message and keeps the question inside a 10-message window', async () => {
    const adapter = await storeLongToolTurn(12);
    expect(await adapter.getMessages('owner', 'conversation')).toHaveLength(13);
    const view = createPromptOnlyMemoryView(adapter, 'assistant');
    const read = await view.getMessages('owner', 'conversation', {
      limit: 10,
    });
    expect(read.map((message) => message.id)).toEqual(['question', 'answer']);
    expect(read[1]?.parts).toHaveLength(12);
  });

  test('the limit counts messages after records are merged', async () => {
    const adapter = await storeLongToolTurn(3);
    await adapter.addMessage(
      text('next', 'user', 'NEXT'),
      'owner',
      'conversation',
    );
    const view = createPromptOnlyMemoryView(adapter, 'assistant');
    // Unmerged, the last three records are all one message's steps or the
    // next turn: ['answer', 'answer', 'next'], with the question gone.
    const read = await view.getMessages('owner', 'conversation', { limit: 3 });
    expect(read.map((message) => message.id)).toEqual([
      'question',
      'answer',
      'next',
    ]);
  });

  test('stored files are not rewritten', async () => {
    const adapter = await storeLongToolTurn(3);
    const view = createPromptOnlyMemoryView(adapter, 'assistant');
    await view.getMessages('owner', 'conversation');
    expect(await adapter.getMessages('owner', 'conversation')).toHaveLength(4);
  });
});
