import { afterEach, expect, test, vi } from 'vitest';
import {
  listConversationDiscovery,
  listConversationReviewPage,
} from '../client/conversations';

const base = 'https://station.test';
const chat = { id: 'c1', title: 'Report', updatedAt: '2026-12-29T01:23:00Z' };
const page = { items: [chat], hasMore: false };

afterEach(() => {
  vi.unstubAllGlobals();
});

function answer(data: unknown) {
  const fetch = vi.fn(async () => Response.json({ success: true, data }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

test('an older host answering both views with an unfiltered page cannot supply permissions or review candidates', async () => {
  answer(page);
  await expect(listConversationDiscovery(base)).rejects.toThrow(
    'Chat discovery unavailable',
  );
  await expect(listConversationReviewPage(base)).rejects.toThrow(
    'Chat review unavailable',
  );
});

test('personal review returns only the summary and requires a cursor for a partial page', async () => {
  const review = {
    ...page,
    view: 'review',
    items: [{ ...chat, transcript: 'private' }],
    hasMore: true,
  };
  answer(review);
  await expect(listConversationReviewPage(base)).rejects.toThrow(
    'Chat review unavailable',
  );
  answer({ ...review, nextCursor: 'older' });
  const result = await listConversationReviewPage(base);
  expect(result.items).toEqual([chat]);
  expect(result.nextCursor).toBe('older');
});

test('discovery keeps independent permissions and rejects an incomplete claim of full coverage', async () => {
  const item = {
    ...chat,
    agentSlug: 'helper',
    projectSlug: null,
    source: 'runtime',
    canRead: true,
    canSettle: false,
  };
  const data = {
    ...page,
    items: [item],
    currentChat: null,
    coverage: 'complete',
    sources: ['runtime'],
  };
  answer(data);
  await expect(listConversationDiscovery(base)).resolves.toEqual(data);
  answer({ ...data, hasMore: true, nextCursor: 'older' });
  await expect(listConversationDiscovery(base)).rejects.toThrow(
    'Chat discovery unavailable',
  );
});
