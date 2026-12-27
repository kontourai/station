import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({
  _getApiBase: vi.fn().mockResolvedValue('http://example.test'),
}));

import {
  acknowledgeAttentionItem,
  fetchAttention,
} from '../query-domains/attention';

describe('attention SDK domain', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', vi.fn());
  });

  it('loads the cross-session attention projection', async () => {
    const projection = {
      pendingCount: 1,
      items: [
        {
          id: 'needs_input:thread-1',
          kind: 'needs_input' as const,
          title: 'Input needed',
          createdAt: '2026-07-23T12:00:00.000Z',
          updatedAt: '2026-07-23T12:00:00.000Z',
          openHref: '/sessions?session=thread-1',
          source: { threadId: 'thread-1' },
        },
      ],
    };
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, data: projection }),
    } as Response);

    await expect(fetchAttention()).resolves.toEqual(projection);
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      'http://example.test/api/attention',
      { headers: { 'X-Station-Client-Protocol': '4' } },
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no list', { pendingCount: 0 }],
    ['a list that is none', { pendingCount: 0, items: {} }],
    ['an item that is none', { pendingCount: 1, items: [null] }],
    ['an item of no kind', { pendingCount: 1, items: [{ id: 'a' }] }],
    [
      'a count that is none',
      { pendingCount: 0, items: [], needsYouCount: 'x' },
    ],
    ['no answer', undefined],
  ])(
    'does not read an answer with %s as an empty Inbox',
    async (_case, data) => {
      vi.mocked(fetch).mockResolvedValue({
        ok: true,
        json: async () => ({ success: true, data }),
      } as Response);

      await expect(fetchAttention()).rejects.toThrow('could not be read');
    },
  );

  it('reads an item it can tell apart, whatever else is missing', async () => {
    const data = { pendingCount: 1, items: [{ kind: 'approval' }] };
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, data }),
    } as Response);

    await expect(fetchAttention()).resolves.toEqual(data);
  });

  it('keeps an entry of a kind it does not know, as a notice among the others', async () => {
    const known = {
      id: 'needs_input:thread-1',
      kind: 'needs_input',
      title: 'Input needed',
      createdAt: '2026-12-23T12:00:00.000Z',
      updatedAt: '2026-12-23T12:00:00.000Z',
      openHref: '/',
      source: { threadId: 'thread-1' },
    };
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          pendingCount: 2,
          needsYouCount: 2,
          items: [
            { ...known, id: 'later:1', kind: 'later', title: 'Newer' },
            known,
          ],
        },
      }),
    } as Response);
    const { items, needsYouCount } = await fetchAttention();
    expect(items.map(({ kind, title }) => [kind, title])).toEqual([
      ['notice', 'Newer'],
      ['needs_input', 'Input needed'],
    ]);
    expect(needsYouCount).toBe(2);
  });

  it('surfaces a safe API error instead of returning a malformed projection', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({
        success: false,
        error: 'Attention is temporarily unavailable',
      }),
    } as Response);

    await expect(fetchAttention()).rejects.toThrow(
      'Attention is temporarily unavailable',
    );
  });

  it('keeps the HTTP status when a failure body is not JSON', async () => {
    vi.mocked(fetch).mockImplementation(
      async () => new Response('<html>Bad Gateway</html>', { status: 502 }),
    );

    await expect(fetchAttention()).rejects.toMatchObject({
      name: 'StationHttpError',
      status: 502,
    });
    await expect(
      acknowledgeAttentionItem('session-failed:thread-1'),
    ).rejects.toMatchObject({ name: 'StationHttpError', status: 502 });
  });

  /**
   * #890 review. These two pin the discrimination `acknowledgeAttentionItem`
   * makes between the two ways an acknowledgement can come back non-2xx. Both
   * must hold together: the first alone would be satisfied by swallowing every
   * failure (the pre-#890 defect), the second alone by swallowing none (the
   * regression this pair exists to prevent).
   */
  it('treats the stale-item 404 as a no-op rather than a failure', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({
        success: false,
        error: 'Attention item is not acknowledgeable',
      }),
    } as Response);

    await expect(
      acknowledgeAttentionItem('session-failed:thread-1'),
    ).resolves.toBeUndefined();
  });

  it('still surfaces an acknowledgement that genuinely failed', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({
        success: false,
        error: 'Could not record dismissal',
      }),
    } as Response);

    await expect(
      acknowledgeAttentionItem('session-failed:thread-1'),
    ).rejects.toThrow('Could not record dismissal');
  });

  /**
   * The no-op is keyed to the server's message, not to the bare status, so a
   * 404 introduced later for a different reason is not silently absorbed.
   */
  it('propagates a 404 that is not the stale-item case', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({
        success: false,
        error: 'Attention projection is not mounted',
      }),
    } as Response);

    await expect(
      acknowledgeAttentionItem('session-failed:thread-1'),
    ).rejects.toThrow('Attention projection is not mounted');
  });
});
