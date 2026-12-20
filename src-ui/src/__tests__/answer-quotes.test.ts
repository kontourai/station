/** @vitest-environment jsdom */
import { beforeEach, expect, test, vi } from 'vitest';
import type {
  SavedAnswerQuote,
  SavedTerminalQuote,
} from '../utils/answer-quotes';
import {
  citationAnchorIds,
  isCitation,
  parseDraftQuote,
  parseSavedAnswerQuote,
  quoteFromHref,
  quoteHref,
  quoteMatchesSource,
} from '../utils/answer-quotes';
import type { SavedCitation } from '../utils/citation-model';
import { composeQuotedReply } from '../utils/quote-composition';

const quote: SavedAnswerQuote = {
  version: 1,
  origin: 'http://station.test',
  sessionId: 'session-a',
  turnId: 'turn-a',
  messageId: 'answer-a',
  revision: 'a'.repeat(64),
  excerpt: 'Selected **text**\n![bad](https://invalid.test/image)',
};

const citation: SavedCitation = {
  version: 2,
  kind: 'citation',
  id: 'cite01abc',
  origin: 'http://station.test',
  source: 'answer',
  sessionId: 'session-a',
  turnId: 'turn-a',
  messageId: 'answer-a',
  revision: 'a'.repeat(64),
  text: 'Selected text',
  prefix: 'before ',
  suffix: ' after',
  start: 7,
};

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

test('serializes a source link and inert user-selected text without changing typed context', () => {
  const output = composeQuotedReply('Keep my draft', [quote]);
  expect(output.startsWith('Keep my draft\n\n')).toBe(true);
  expect(output).toContain('> Selected \\*\\*text\\*\\*');
  expect(output).not.toContain('> ![bad]');
  expect(quoteFromHref(quoteHref(quote))).toEqual(quote);
  expect(composeQuotedReply('untouched', [])).toBe('untouched');
});

test('rejects executable origins, credentials, oversized excerpts and malformed references', () => {
  for (const origin of [
    'javascript:alert(1)',
    'https://user:password@station.test',
    'https://station.test?token=private',
  ])
    expect(parseSavedAnswerQuote({ ...quote, origin })).toBeNull();
  expect(
    parseSavedAnswerQuote({ ...quote, excerpt: 'x'.repeat(4097) }),
  ).toBeNull();
  expect(quoteFromHref('#station-quote=%invalid')).toBeNull();
});

test('requires the original Session, turn, message and text revision when comparing a source', () => {
  const source = {
    version: 1 as const,
    sessionId: quote.sessionId,
    turnId: quote.turnId,
    messageId: quote.messageId,
    revision: quote.revision,
    text: 'not a trust claim',
  };
  expect(quoteMatchesSource(quote, source)).toBe(true);
  for (const key of ['sessionId', 'turnId', 'messageId', 'revision'])
    expect(quoteMatchesSource(quote, { ...source, [key]: 'different' })).toBe(
      false,
    );
});

test('draft citations survive text edits and reload, and removal does not change words', async () => {
  const { chatDraftsStore: store } = await import(
    '../contexts/chat-drafts-store'
  );
  store.set('reply-a', `existing words @[q:Selected text|${citation.id}] `);
  store.addQuote('reply-a', citation);
  store.set('reply-a', `edited words @[q:Selected text|${citation.id}] `);
  expect(store.getQuotes('reply-a')).toEqual([citation]);
  vi.resetModules();
  const { chatDraftsStore: restored } = await import(
    '../contexts/chat-drafts-store'
  );
  expect(restored.get('reply-a')).toBe(
    `edited words @[q:Selected text|${citation.id}] `,
  );
  expect(restored.getQuotes('reply-a')).toEqual([citation]);
  restored.removeQuote('reply-a', 0);
  expect(restored.get('reply-a')).toBe(
    `edited words @[q:Selected text|${citation.id}] `,
  );
  expect(restored.getQuotes('reply-a')).toEqual([]);
});

test('a v1 answer quote saved before citations reloads as an anchored citation', async () => {
  localStorage.setItem(
    'station:chat-drafts:v1',
    JSON.stringify({
      sessions: {
        'reply-old': { text: 'my words', quotes: [quote], updatedAt: 1 },
      },
      activitySessions: {},
      portable: [],
    }),
  );
  const { chatDraftsStore: store } = await import(
    '../contexts/chat-drafts-store'
  );
  const [migrated] = store.getQuotes('reply-old');
  expect(migrated).toMatchObject({
    kind: 'citation',
    source: 'answer',
    sessionId: quote.sessionId,
    turnId: quote.turnId,
    messageId: quote.messageId,
    revision: quote.revision,
    text: quote.excerpt,
  });
  expect(isCitation(migrated)).toBe(true);
  const text = store.get('reply-old');
  expect(text.startsWith('my words @[q:')).toBe(true);
  expect(citationAnchorIds(text)).toEqual([
    isCitation(migrated) ? migrated.id : '',
  ]);
  // It sends as a citation, not as the old link.
  const sent = composeQuotedReply(text, store.getQuotes('reply-old'));
  expect(sent).toContain('[quote 1](#station-cite=1)');
  expect(sent).not.toContain('#station-quote=');
});

test('saving another chat leaves a full length legacy draft and its citation anchored on reload', async () => {
  const key = 'station:chat-drafts:v1';
  const original = { text: 'x'.repeat(20_000), quotes: [quote], updatedAt: 1 };
  localStorage.setItem(key, JSON.stringify({ sessions: { old: original } }));
  const { chatDraftsStore: store } = await import(
    '../contexts/chat-drafts-store'
  );
  const ids = citationAnchorIds(store.get('old'));
  expect(ids).toHaveLength(1);
  store.set('new', 'Edit in another chat');
  vi.resetModules();
  const { chatDraftsStore: reloaded } = await import(
    '../contexts/chat-drafts-store'
  );
  const [restored] = reloaded.getQuotes('old');
  expect(citationAnchorIds(reloaded.get('old'))).toEqual([
    isCitation(restored) ? restored.id : 'missing',
  ]);
  expect(JSON.parse(localStorage.getItem(key)!).sessions.old).toEqual(original);
});

test('consuming a sent quote preserves a new quote added while delivery was pending', async () => {
  const { chatDraftsStore: store } = await import(
    '../contexts/chat-drafts-store'
  );
  store.addQuote('reply-a', quote);
  const submitted = store.getQuotes('reply-a');
  const newer = { ...quote, excerpt: 'new user context' };
  store.addQuote('reply-a', newer);
  store.consumeQuotes('reply-a', submitted);
  expect(store.getQuotes('reply-a')).toEqual([newer]);
  expect(store.hasDraft('reply-a')).toBe(true);
  store.clear('reply-a');
  expect(store.getQuotes('reply-a')).toEqual([]);
});

test('terminal output keeps its three-per-draft budget while citations count apart', async () => {
  const { chatDraftsStore: store } = await import(
    '../contexts/chat-drafts-store'
  );
  store.addQuote('first', terminalQuote);
  store.addQuote('first', terminalQuote);
  store.addQuote('first', terminalQuote);
  expect(() => store.addQuote('first', terminalQuote)).toThrow('three');
  for (let n = 0; n < 5; n++)
    store.addQuote('first', { ...citation, id: `cite${n}abc` });
  expect(store.getQuotes('first').filter(isCitation)).toHaveLength(5);
  for (let n = 0; n < 30; n++) store.addQuote(`reply-${n}`, terminalQuote);
  expect(Object.keys(store.getSnapshot()).length).toBeLessThanOrEqual(20);
});

test('portable drafts retain citations beside full-length words, anchors never cut off', async () => {
  const { portableDraftsStore: store } = await import(
    '../contexts/portable-drafts-store'
  );
  const words = 'x'.repeat(20_000);
  const saved = await store.stash('With source', words, [], undefined, [quote]);
  await store.stash('Another prompt', 'Unrelated words', []);
  vi.resetModules();
  const { portableDraftsStore: reloaded } = await import(
    '../contexts/portable-drafts-store'
  );
  const draft = reloaded.getSnapshot().find((item) => item.id === saved.id)!;
  expect(draft.text.startsWith(words)).toBe(true);
  const [migrated] = draft.quotes ?? [];
  expect(migrated && isCitation(migrated)).toBe(true);
  expect(citationAnchorIds(draft.text)).toEqual([
    migrated && isCitation(migrated) ? migrated.id : 'missing',
  ]);
});

const terminalQuote: SavedTerminalQuote = {
  version: 1,
  kind: 'terminal',
  origin: 'http://station.test',
  cwd: '/work/alpha',
  excerpt: 'FAIL ```nested``` ![x](https://invalid.test/i)',
};

test('terminal output is sent as a literal block naming its directory', () => {
  expect(composeQuotedReply('Why?', [terminalQuote])).toBe(
    [
      'Why?',
      '',
      'Terminal output (working directory: "/work/alpha"):',
      '````',
      terminalQuote.excerpt,
      '````',
    ].join('\n'),
  );
  expect(
    parseDraftQuote({ ...terminalQuote, excerpt: 'x'.repeat(32 * 1024 + 1) }),
  ).toBeNull();
  expect(parseDraftQuote({ ...terminalQuote, cwd: '' })).toBeNull();
  expect(parseDraftQuote(quote)).toEqual(quote);
});

test('a terminal chip survives reload beside a citation', async () => {
  const { chatDraftsStore: store } = await import(
    '../contexts/chat-drafts-store'
  );
  store.set('reply-t', `see @[q:Selected text|${citation.id}] `);
  store.addQuote('reply-t', citation);
  store.addQuote('reply-t', terminalQuote);
  vi.resetModules();
  const { chatDraftsStore: restored } = await import(
    '../contexts/chat-drafts-store'
  );
  expect(restored.getQuotes('reply-t')).toEqual([citation, terminalQuote]);
});

test('removed citations give way before one the draft still anchors', async () => {
  const { chatDraftsStore: store } = await import(
    '../contexts/chat-drafts-store'
  );
  store.set('reply-e', `keep @[q:Selected text|${citation.id}] `);
  store.addQuote('reply-e', citation);
  // Forty more cites whose chips were removed again.
  for (let n = 0; n < 40; n++)
    store.addQuote('reply-e', {
      ...citation,
      id: `gone${String(n).padStart(2, '0')}x`,
    });
  const kept = store.getQuotes('reply-e').filter(isCitation);
  expect(kept).toHaveLength(32);
  expect(kept.some((saved) => saved.id === citation.id)).toBe(true);
  expect(() =>
    composeQuotedReply(store.get('reply-e'), store.getQuotes('reply-e')),
  ).not.toThrow();
});

test('the saved draft leaves out an anchor the length cap would cut, never half of one', async () => {
  const { chatDraftsStore: store } = await import(
    '../contexts/chat-drafts-store'
  );
  const words = 'x'.repeat(19_990);
  store.set('reply-c', `${words} @[q:Selected text|${citation.id}] tail`);
  expect(store.get('reply-c')).toBe(`${words} `);
});
