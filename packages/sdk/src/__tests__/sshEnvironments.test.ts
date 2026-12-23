import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({
  _getApiBase: vi.fn().mockResolvedValue('http://example.test'),
}));

import {
  fetchOpenSshHosts,
  fetchRemoteSessions,
  fetchSshEnvironments,
} from '../query-domains/sshEnvironments';

function mockJsonResponse(payload: unknown, ok = true) {
  vi.mocked(fetch).mockResolvedValue({
    ok,
    status: ok ? 200 : 500,
    json: async () => payload,
  } as Response);
}

describe('SSH environments SDK domain', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', vi.fn());
  });

  it('loads environments and discovered host aliases from the protected API', async () => {
    mockJsonResponse({
      success: true,
      data: [{ profile: { id: 'remote-1' } }],
    });
    await expect(fetchSshEnvironments()).resolves.toEqual([
      { profile: { id: 'remote-1' } },
    ]);
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      'http://example.test/api/environments/ssh',
      { headers: { 'X-Station-Client-Protocol': '4' } },
    );
    expect(fetch).toHaveBeenCalledTimes(1);

    mockJsonResponse({
      success: true,
      data: { hosts: [{ alias: 'home-media' }], unavailableAliases: [] },
    });
    await expect(fetchOpenSshHosts()).resolves.toEqual({
      hosts: [{ alias: 'home-media' }],
      unavailableAliases: [],
    });
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      'http://example.test/api/environments/ssh/hosts',
      { headers: { 'X-Station-Client-Protocol': '4' } },
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps refusal status and code without accepting an empty success as inventory', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json(
        { success: false, error: 'Access denied', code: 'forbidden' },
        { status: 403 },
      ),
    );
    await expect(fetchSshEnvironments()).rejects.toMatchObject({
      name: 'StationHttpError',
      status: 403,
      code: 'forbidden',
    });
    mockJsonResponse({ success: true });
    await expect(fetchSshEnvironments()).rejects.toThrow(
      'SSH environment request failed',
    );
  });

  it('surfaces safe API errors instead of returning malformed envelopes', async () => {
    mockJsonResponse({ success: false, error: 'SSH is unavailable' }, false);

    await expect(fetchOpenSshHosts()).rejects.toThrow('SSH is unavailable');
  });

  it('reads the server-side remote-session aggregate (station#1097 R1)', async () => {
    mockJsonResponse({
      success: true,
      data: {
        environments: [
          {
            environmentId: 'env-1',
            environmentName: 'Home media',
            sessions: [{ threadId: 'thread-1' }],
          },
        ],
        unavailable: [
          { environmentId: 'env-2', environmentName: 'Offline box' },
        ],
        authenticationRequired: [
          {
            environmentId: 'env-3',
            environmentName: 'Needs pairing',
            action: 'provision_peer_credential',
          },
        ],
      },
    });

    // station#1778: this path crosses two version boundaries (client → its
    // server → a remote Station), so the undecorated fixture above models the
    // most exposed skew and is normalized at the boundary.
    await expect(fetchRemoteSessions()).resolves.toEqual({
      environments: [
        {
          environmentId: 'env-1',
          environmentName: 'Home media',
          sessions: [
            { threadId: 'thread-1', answerability: { answerable: true } },
          ],
        },
      ],
      unavailable: [{ environmentId: 'env-2', environmentName: 'Offline box' }],
      authenticationRequired: [
        {
          environmentId: 'env-3',
          environmentName: 'Needs pairing',
          action: 'provision_peer_credential',
        },
      ],
    });
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      'http://example.test/api/environments/ssh/sessions',
      { headers: { 'X-Station-Client-Protocol': '4' } },
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('preserves a remote inventory refusal and accepts a confirmed empty inventory', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({ error: { code: 'insufficient_scope' } }, { status: 403 }),
    );
    await expect(fetchRemoteSessions()).rejects.toMatchObject({
      name: 'StationHttpError',
      status: 403,
      code: 'insufficient_scope',
    });
    mockJsonResponse({
      success: true,
      data: { environments: [], unavailable: [] },
    });
    await expect(fetchRemoteSessions()).resolves.toEqual({
      environments: [],
      unavailable: [],
      authenticationRequired: [],
    });
  });

  it('addresses the collection without a trailing slash (#799)', async () => {
    // The server registers `/api/environments/ssh` exactly and 404s on
    // `.../ssh/`. Both the list and the create mutation asked for `'/'`, so
    // adding an SSH environment failed outright and the Connections overview
    // showed a permanent "Environments could not be loaded" card on a
    // completely healthy instance.
    mockJsonResponse({ success: true, data: [] });
    await fetchSshEnvironments();

    const [url] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(url).toBe('http://example.test/api/environments/ssh');
    expect(String(url)).not.toMatch(/\/ssh\/$/);
  });
});
