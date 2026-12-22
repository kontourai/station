import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  StationRequestAuthorityError,
  StationRequestTimeoutError,
  setClientCredentialResolver,
} from '../client/http';

vi.mock('../api', () => ({
  _getApiBase: vi.fn().mockResolvedValue('http://example.test'),
}));

import { fetchPeerCredentials } from '../query-domains/peerCredentials';

function mockJsonResponse(payload: unknown, ok = true) {
  vi.mocked(fetch).mockResolvedValue({
    ok,
    status: ok ? 200 : 500,
    json: async () => payload,
  } as Response);
}

describe('Peer credentials SDK domain (station#settings-revamp slice 5)', () => {
  afterEach(() => {
    setClientCredentialResolver(undefined);
    vi.unstubAllGlobals();
  });

  it('refuses a different person at the same Station before reading', async () => {
    const requestScope = {
      apiBase: 'https://station.test',
      authorityKey: 'alice',
    };
    setClientCredentialResolver(() => ({
      origin: requestScope.apiBase,
      requestAuthority: {
        ...requestScope,
        authorityKey: 'bob',
        isCurrent: () => true,
      },
    }));
    await expect(fetchPeerCredentials({ requestScope })).rejects.toBeInstanceOf(
      StationRequestAuthorityError,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', vi.fn());
  });

  it('loads the outbound peer-credential summaries from the protected API', async () => {
    mockJsonResponse({
      success: true,
      data: [
        {
          environmentId: 'box-b',
          apiBase: 'https://box-b.tailnet.ts.net',
          scope: 'orchestration:operate',
          label: 'Box B',
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    });

    await expect(fetchPeerCredentials()).resolves.toEqual([
      {
        environmentId: 'box-b',
        apiBase: 'https://box-b.tailnet.ts.net',
        scope: 'orchestration:operate',
        label: 'Box B',
        createdAt: 1,
        updatedAt: 2,
      },
    ]);
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      'http://example.test/api/environments/peers',
      { headers: { 'X-Station-Client-Protocol': '4' } },
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('surfaces the envelope error message when the server reports success:false', async () => {
    mockJsonResponse({
      success: false,
      error: 'Peer credentials are not available to this caller',
    });

    await expect(fetchPeerCredentials()).rejects.toThrow(
      'Peer credentials are not available to this caller',
    );
  });

  it('rejects an unreadable successful response instead of showing an empty list', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response('Not JSON'));
    await expect(fetchPeerCredentials()).rejects.toMatchObject({
      status: 200,
      message: 'Peer credentials request failed',
    });
  });

  it('preserves a deadline reached while reading the peer list', async () => {
    const deadline = new StationRequestTimeoutError(
      'http://example.test/api/environments/peers',
      1000,
      { method: 'GET' },
    );
    const response = Response.json({ success: true, data: [] });
    vi.spyOn(response, 'json').mockRejectedValue(deadline);
    vi.mocked(fetch).mockResolvedValue(response);
    await expect(fetchPeerCredentials()).rejects.toBe(deadline);
  });

  it.each(['json', 'text'])(
    'keeps the status of a %s access refusal without an envelope message',
    async (format) => {
      const response =
        format === 'json'
          ? Response.json({ success: false }, { status: 403 })
          : new Response('Forbidden', { status: 403 });
      vi.mocked(fetch).mockResolvedValue(response);

      await expect(fetchPeerCredentials()).rejects.toMatchObject({
        name: 'StationHttpError',
        status: 403,
        message: 'Peer credentials request failed',
      });
    },
  );
});
