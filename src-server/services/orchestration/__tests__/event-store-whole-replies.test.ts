import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { EventStore } from '../event-store.js';
import {
  messageSearchExcerpt,
  queryTranscriptMessagePage,
  queryTranscriptMessages,
} from '../transcript-search-queries.js';

const AT = '2026-12-01T10:00:00.000Z';
const FIRST = 'I worked out the climb from the map.';
const LAST = 'Distances are rounded to one decimal place.';

let dir: string;
let path: string;
let store: EventStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'station-whole-replies-'));
  path = join(dir, 'events.sqlite');
  store = new EventStore(path);
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

type Provider = CanonicalRuntimeEvent['provider'];

/** One turn: text, a tool, text again, and the engine's own closing text. */
function answer(
  threadId: string,
  {
    provider = 'claude' as Provider,
    pieces = [FIRST, LAST],
    outputText = LAST as string | undefined,
  } = {},
) {
  const base = { provider, threadId, createdAt: AT };
  const turnId = `${threadId}-turn`;
  store.appendEvent({
    ...base,
    eventId: `${threadId}-session`,
    method: 'session.started',
    sessionId: threadId,
    metadata: { userId: 'sam', agentSlug: 'agent' },
  });
  store.appendEvent({
    ...base,
    eventId: `${threadId}-asked`,
    turnId,
    method: 'turn.started',
    prompt: 'How are they counted?',
  });
  pieces.forEach((piece, item) => {
    // Engines send a text in pieces that end anywhere, also inside a word.
    for (const [part, delta] of (
      piece.match(/^.{7}|[\s\S]{1,40000}/g) ?? []
    ).entries())
      store.appendEvent({
        ...base,
        eventId: `${threadId}-${item}-${part}`,
        turnId,
        itemId: `${threadId}-item-${item}`,
        method: 'content.text-delta',
        delta,
      });
  });
  store.appendEvent({
    ...base,
    eventId: `${threadId}-answer`,
    turnId,
    method: 'turn.completed',
    finishReason: 'stop',
    ...(outputText === undefined ? {} : { outputText }),
  });
}

const found = (query: string) =>
  store
    .searchConversationMessages({ query, ownerUserId: 'sam', limit: 20 })
    .map(({ eventId }) => eventId);

/** As a store is that only knew the closing text of its answers. */
function indexedByAnOlderVersion() {
  store.close();
  const database = new DatabaseSync(path);
  for (const table of [
    'orchestration_message_search_v2',
    'orchestration_message_search_v3',
  ])
    database
      .prepare(`UPDATE ${table} SET content = ? WHERE role = 'assistant'`)
      .run(LAST);
  database.exec('DROP TABLE orchestration_message_search_reply_backfill');
  database.close();
}

describe('the message search finds everything an agent wrote', () => {
  test.each([
    // What each engine reports as the text of its finished turn.
    ['claude', LAST],
    ['codex', `${FIRST}${LAST}`],
    ['opencode', `${FIRST}${LAST}`],
    ['station-agent', `${FIRST}\n\n${LAST}`],
    ['acp', undefined],
    ['gemini', LAST],
  ] as const)('%s: also what came before its first tool', (provider, text) => {
    answer('chat', { provider: provider as Provider, outputText: text });
    expect(found('worked out')).toEqual(['chat-answer']);
    expect(found('one decimal place')).toEqual(['chat-answer']);
    // Two texts are two paragraphs, not one run-on word.
    expect(found('map distances')).toEqual(['chat-answer']);
  });

  test('a closing text the engine never streamed is found, too', () => {
    answer('chat', { pieces: [FIRST] });
    expect(found('worked out')).toEqual(['chat-answer']);
    expect(found('one decimal place')).toEqual(['chat-answer']);
  });

  test('the opened message reads as the search found it', () => {
    answer('chat');
    store.close();
    const database = new DatabaseSync(path);
    try {
      expect(
        queryTranscriptMessagePage(database, {
          threadId: 'chat',
          matchedEventId: 'chat-answer',
          ownerUserId: 'sam',
        })?.text,
      ).toBe(`${FIRST}\n\n${LAST}`);
    } finally {
      database.close();
      store = new EventStore(path);
    }
  });

  test('one very long message does not stop the search', () => {
    answer('long', { pieces: [`${FIRST} ${'x'.repeat(200_000)}`, LAST] });
    answer('short');
    expect(found('worked out').sort()).toEqual(['long-answer', 'short-answer']);
  });
});

describe('the excerpt shows what was found', () => {
  test('in a very long message, also with punctuation between the words', () => {
    const filler = 'x'.repeat(150_000);
    answer('long', { pieces: [`${filler} cobalt, albatross and more`] });
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      for (const query of ['albatross and', 'cobalt albatross']) {
        const [match] = queryTranscriptMessages(
          database,
          { query, ownerUserId: 'sam', limit: 5 },
          true,
        );
        expect(messageSearchExcerpt(match.content, query)).toContain(
          'albatross',
        );
      }
    } finally {
      database.close();
    }
  });
});

describe('answers from before', () => {
  test('get their missing part in the background, once', async () => {
    answer('old');
    // Many events, so that it takes more than one step.
    answer('other', {
      pieces: Array.from({ length: 1_500 }, (_, i) => `Note number ${i}.`),
    });
    answer('last');
    indexedByAnOlderVersion();
    store = new EventStore(path);
    expect(store.olderRepliesPending()).toBe(true);
    // What it knew is found meanwhile.
    expect(found('one decimal place')).toContain('last-answer');
    await vi.waitFor(() => expect(store.olderRepliesPending()).toBe(false));
    expect(found('worked out').sort()).toEqual(['last-answer', 'old-answer']);
    // The answer is one result, also for words from both of its parts.
    expect(found('the').filter((id) => id === 'old-answer')).toHaveLength(1);

    const entries = () => {
      const database = new DatabaseSync(path, { readOnly: true });
      try {
        return database
          .prepare(
            `SELECT count(*) AS n FROM orchestration_message_search_v3 WHERE role = 'assistant'`,
          )
          .get();
      } finally {
        database.close();
      }
    };
    const before = entries();
    store.close();
    store = new EventStore(path);
    expect(store.olderRepliesPending()).toBe(false);
    expect(entries()).toEqual(before);
  });

  test('a new store has none to add', () => {
    expect(store.olderRepliesPending()).toBe(false);
    answer('new');
    expect(store.olderRepliesPending()).toBe(false);
  });

  test('a deleted chat leaves nothing behind', async () => {
    answer('old');
    indexedByAnOlderVersion();
    store = new EventStore(path);
    await vi.waitFor(() => expect(store.olderRepliesPending()).toBe(false));
    expect(found('worked out')).toEqual(['old-answer']);
    store.deleteThread('old');
    expect(found('worked out')).toEqual([]);
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      expect(
        database
          .prepare(
            'SELECT event_id FROM orchestration_message_search_projection_v3',
          )
          .all(),
      ).toEqual([]);
    } finally {
      database.close();
    }
  });
});
