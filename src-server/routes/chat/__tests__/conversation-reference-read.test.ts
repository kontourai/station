/**
 * #3159: the page bounds of `read_conversation`. The reference parse is
 * covered beside its owner, `@kontourai/station-contracts/surface-deep-link`.
 * The route's admission is proven through the real MCP boundary in
 * `runtime-routes-station-control-conversation-read.test.ts`.
 */
import type { ConversationMessage } from '@kontourai/station-shared/conversation-message';
import { describe, expect, test } from 'vitest';
import { readConversationPage } from '../conversation-reference-read.js';
import {
  READ_CONVERSATION_MAX_LIMIT,
  READ_CONVERSATION_MESSAGE_TEXT_MAX_BYTES,
  READ_CONVERSATION_PAGE_MAX_BYTES,
} from '../conversation-reference-read-limits.js';

const message = (index: number, text: string): ConversationMessage => ({
  id: `m${index}`,
  role: index % 2 === 0 ? 'user' : 'assistant',
  parts: [{ type: 'text', text }],
});

describe('read_conversation bounds', () => {
  test('the bounds are the literals the issue names', () => {
    expect(READ_CONVERSATION_MAX_LIMIT).toBe(50);
    expect(READ_CONVERSATION_PAGE_MAX_BYTES).toBe(65_536);
  });

  test('a page never exceeds the byte cap, and paging still covers every message once', () => {
    // 15 KB each: four fit a page, so a limit of 50 is cut by bytes.
    const messages = Array.from({ length: 11 }, (_, index) =>
      message(index, `${index}:`.padEnd(15 * 1024, 'x')),
    );
    const seen: number[] = [];
    let offset: number | undefined = 0;
    let pages = 0;
    while (offset !== undefined) {
      const page = readConversationPage(messages, offset, 50);
      expect(
        Buffer.byteLength(JSON.stringify(page.messages), 'utf8'),
      ).toBeLessThanOrEqual(READ_CONVERSATION_PAGE_MAX_BYTES);
      expect(page.messages.length).toBeGreaterThan(0);
      seen.push(...page.messages.map((entry) => entry.index));
      offset = page.nextOffset;
      pages += 1;
    }
    expect(pages).toBeGreaterThan(1);
    expect(seen).toEqual(messages.map((_, index) => index));
  });

  test('one oversized message is clipped and says so, so a page always advances', () => {
    const huge = 'é'.repeat(100_000);
    const page = readConversationPage([message(0, huge)], 0, 1);
    const [only] = page.messages;
    expect(only!.textTruncated).toEqual({
      originalBytes: Buffer.byteLength(huge, 'utf8'),
    });
    expect(Buffer.byteLength(only!.text, 'utf8')).toBeLessThanOrEqual(
      READ_CONVERSATION_MESSAGE_TEXT_MAX_BYTES,
    );
    expect(only!.text).not.toContain('�');
    expect(page.nextOffset).toBeUndefined();
  });
});

describe('read_conversation bounds hold on the serialized bytes', () => {
  test('control characters (six bytes each once escaped) cannot push a page over the cap', () => {
    // 20,000 ESC characters: 20 KB raw, about 120 KB once JSON-escaped.
    const escapes = '\u001b'.repeat(20_000);
    const messages = Array.from({ length: 6 }, (_, index) =>
      message(index, escapes),
    );
    const seen: number[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const page = readConversationPage(messages, offset, 50);
      expect(
        Buffer.byteLength(JSON.stringify(page.messages), 'utf8'),
      ).toBeLessThanOrEqual(READ_CONVERSATION_PAGE_MAX_BYTES);
      for (const entry of page.messages) {
        expect(
          Buffer.byteLength(JSON.stringify(entry.text), 'utf8'),
        ).toBeLessThanOrEqual(READ_CONVERSATION_MESSAGE_TEXT_MAX_BYTES);
        expect(entry.textTruncated).toEqual({ originalBytes: 20_000 });
      }
      seen.push(...page.messages.map((entry) => entry.index));
      offset = page.nextOffset;
    }
    expect(seen).toEqual([0, 1, 2, 3, 4, 5]);
  });

  test('keeps the longest whole prefix across escapes, lone surrogates and pairs', () => {
    const ending = '"\\\n\u001b\ud800界\udc00';
    const padding =
      READ_CONVERSATION_MESSAGE_TEXT_MAX_BYTES -
      Buffer.byteLength(JSON.stringify(`${ending}🙂`));
    const prefix = 'x'.repeat(padding) + ending;
    const exact = `${prefix}🙂`;
    const page = readConversationPage(
      [message(0, exact), message(1, `${exact}!`), message(2, `${prefix}a🙂`)],
      0,
      3,
    );
    expect(page.messages.map((entry) => entry.text)).toEqual([
      exact,
      exact,
      `${prefix}a`,
    ]);
    expect(page.messages[0]!.textTruncated).toBeUndefined();
  });

  test('tool names are bounded serialized too', () => {
    const page = readConversationPage(
      [
        {
          id: 'm0',
          role: 'assistant',
          parts: Array.from({ length: 40 }, (_, index) => ({
            type: 'tool-call',
            toolName: `${index}${'\u0001'.repeat(5_000)}`,
          })),
        },
      ],
      0,
      1,
    );
    expect(
      Buffer.byteLength(JSON.stringify(page.messages), 'utf8'),
    ).toBeLessThanOrEqual(READ_CONVERSATION_PAGE_MAX_BYTES);
  });

  test("says when a row is another Station's record, not this conversation's own", () => {
    const page = readConversationPage(
      [
        {
          id: 'imported',
          role: 'user',
          parts: [{ type: 'text', text: 'From the laptop.' }],
          metadata: { importedFrom: 'Laptop' },
        },
        {
          id: 'own',
          role: 'assistant',
          parts: [{ type: 'text', text: 'Mine.' }],
        },
      ],
      0,
      10,
    );
    expect(page.messages.map((message) => message.importedFrom)).toEqual([
      'Laptop',
      undefined,
    ]);
  });

  test('bounds a long origin by keeping its last, verified hop', () => {
    const page = readConversationPage(
      [
        {
          id: 'chained',
          role: 'user',
          parts: [{ type: 'text', text: 'hi' }],
          metadata: { importedFrom: `${'B'.repeat(400)}, via Studio Mac` },
        },
      ],
      0,
      1,
    );
    const origin = page.messages[0]!.importedFrom!;
    expect(origin.endsWith(', via Studio Mac')).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(origin))).toBeLessThanOrEqual(256);
  });
});
