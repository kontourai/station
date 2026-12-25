import { describe, expect, test } from 'vitest';
import { projectTranscriptMessages } from '../components/chat/transcriptProjection';
import { conversationPartToContentParts } from '../hooks/orchestration/conversationTranscriptParts';

describe('transcript message projection (station#1238)', () => {
  test('reuses completed row objects and changes only a streaming delta row', () => {
    const initial = [
      {
        role: 'user' as const,
        content: 'question',
        timestamp: 1,
        contentParts: conversationPartToContentParts({
          type: 'text',
          text: 'question',
        }),
      },
      { role: 'assistant' as const, content: 'draft', timestamp: 2 },
      { role: 'assistant' as const, content: 'complete', timestamp: 3 },
    ];
    const first = projectTranscriptMessages('thread-1', initial);
    const next = projectTranscriptMessages(
      'thread-1',
      [
        { ...initial[0] },
        { ...initial[1], content: 'draft plus delta' },
        { ...initial[2] },
      ],
      first,
    );

    expect(next[0]).toBe(first[0]);
    expect(next[1]).not.toBe(first[1]);
    expect(next[2]).toBe(first[2]);
  });

  test('returns the previous array when a replay only rematerializes messages', () => {
    const initial = [
      {
        role: 'user' as const,
        content: 'question',
        timestamp: 1,
        contentParts: conversationPartToContentParts({
          type: 'text',
          text: 'question',
        }),
      },
      {
        role: 'assistant' as const,
        content: 'answer',
        timestamp: 2,
        contentParts: conversationPartToContentParts({
          type: 'text',
          text: 'answer',
        }),
      },
    ];
    const first = projectTranscriptMessages('thread-1', initial);
    expect(
      projectTranscriptMessages(
        'thread-1',
        initial.map((message) => ({
          ...message,
          contentParts: message.contentParts?.map((part) => ({ ...part })),
        })),
        first,
      ),
    ).toBe(first);
  });

  test('does not reuse a row when a part field or message metadata changes', () => {
    const message = {
      id: 'answer',
      role: 'assistant' as const,
      content: 'answer',
      contentParts: conversationPartToContentParts({
        type: 'tool-invocation',
        toolName: 'Search',
        state: 'running',
      }),
    };
    const rows = projectTranscriptMessages('thread', [message]);
    const changed = projectTranscriptMessages(
      'thread',
      [
        {
          ...message,
          contentParts: message.contentParts.map((part) => ({
            ...part,
            state: 'completed',
          })),
        },
      ],
      rows,
    );
    expect(changed[0].message.contentParts?.[0].state).toBe('completed');
    const renamed = projectTranscriptMessages(
      'thread',
      [{ ...message, agentDisplayName: 'New name' }],
      rows,
    );
    expect(renamed[0].message.agentDisplayName).toBe('New name');
  });

  test('a replayed tool result with a new nested field replaces the row', () => {
    const message = (result: object) => ({
      id: 'answer',
      role: 'assistant' as const,
      content: '',
      contentParts: [
        { type: 'tool-invocation' as const, toolName: 'Search', result },
      ],
    });
    const rows = projectTranscriptMessages('chat', [
      message({ hits: [{ path: 'a' }] }),
    ]);
    const replay = projectTranscriptMessages(
      'chat',
      [message({ hits: [{ path: 'a' }] })],
      rows,
    );
    expect(replay).toBe(rows);
    const updated = message({ hits: [{ path: 'a', line: 5 }] });
    expect(
      projectTranscriptMessages('chat', [updated], replay)[0].message,
    ).toBe(updated);
  });

  test('keeps a settled assistant turn as ONE row with its work parts intact, in reading order', () => {
    // The interleave contract (archive#2652 redesign): `contentParts` order
    // is derived from event order on every producing path, so the projection
    // must never strip or hoist work parts out of the message — the renderer
    // interleaves them with prose exactly as they happened.
    const contentParts = [
      { type: 'tool-invocation' as const, toolName: 'Search' },
      { type: 'text' as const, content: 'Found it.' },
      { type: 'tool-invocation' as const, toolName: 'Read' },
      { type: 'text' as const, content: 'Completed' },
    ];
    const messages = [
      {
        role: 'assistant' as const,
        turnId: 'settled-turn',
        content: 'Completed',
        timestamp: 1,
        contentParts,
      },
    ];
    const rows = projectTranscriptMessages('thread-1', messages);
    expect(rows.map((row) => row.kind)).toEqual(['message:assistant']);
    expect(rows[0].message.contentParts).toBe(contentParts);
  });

  test('keeps the deterministic 2,000-turn and one-megabyte fixture within one projection visit per message', () => {
    const messages = Array.from({ length: 2_000 }, (_, index) => ({
      role: 'assistant' as const,
      content: 'x'.repeat(512),
      timestamp: index,
      contentParts: [
        ...Array.from({ length: 50 }, (_, workIndex) => ({
          type: 'tool-invocation' as const,
          toolName: `Tool ${workIndex}`,
        })),
        { type: 'text' as const, content: 'x'.repeat(512) },
      ],
    }));

    const serializedBytes = new TextEncoder().encode(
      JSON.stringify(messages),
    ).byteLength;
    let messageReads = 0;
    const measuredMessages = new Proxy(messages, {
      get(target, property, receiver) {
        if (typeof property === 'string' && /^\d+$/u.test(property)) {
          messageReads += 1;
        }
        return Reflect.get(target, property, receiver);
      },
    });
    const rows = projectTranscriptMessages('long-thread', measuredMessages);
    expect(serializedBytes).toBeGreaterThanOrEqual(1_000_000);
    expect(messageReads).toBeLessThanOrEqual(messages.length);
    expect(rows).toHaveLength(2_000);
  });

  test('a failed turn’s card and the person’s message are two rows, not one key', () => {
    const rows = projectTranscriptMessages('thread-1', [
      { role: 'user', content: 'Do the work', turnId: 't1', timestamp: 1 },
      {
        role: 'user',
        content: '[SYSTEM_EVENT] [CHAT_ERROR] It stopped',
        turnId: 't1',
        timestamp: 2,
      },
    ]);
    expect(new Set(rows.map(({ id }) => id)).size).toBe(2);
  });
});
