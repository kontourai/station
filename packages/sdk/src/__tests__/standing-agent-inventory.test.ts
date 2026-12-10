import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../client/http';
import { fetchStandingAgentInventory } from '../standing-agent-inventory';

const scope = { apiBase: 'https://station.test', authorityKey: 'person:1' };

beforeEach(() => {
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: { ...scope, isCurrent: () => true },
  }));
});

afterEach(() => {
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

test('projects only display information from the authorized read', async () => {
  const fetch = vi.fn(async () =>
    Response.json({
      success: true,
      data: {
        peers: [{ id: 'east', name: 'East' }],
        agents: [
          {
            id: 'one',
            name: 'Triage',
            host: { kind: 'peer', stationId: 'east' },
            home: { conversationId: 'private-chat', started: true },
            instructions: 'private',
            memory: [{ id: 'm1', text: 'private' }],
          },
        ],
      },
    }),
  );
  vi.stubGlobal('fetch', fetch);
  await expect(fetchStandingAgentInventory(scope)).resolves.toEqual({
    state: 'ready',
    agents: [
      {
        id: 'one',
        name: 'Triage',
        host: { kind: 'peer', stationId: 'east' },
        homeStarted: true,
      },
    ],
  });
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledWith(
    'https://station.test/api/orchestration/standing-agents',
    expect.objectContaining({ method: 'GET' }),
  );
});

test.each([
  [
    404,
    { code: 'feature_preview_disabled', previewId: 'standing-agents' },
    'preview-off',
  ],
  [404, 'Not found', 'unavailable'],
  [401, { success: false }, 'unauthorized'],
  [403, { success: false }, 'unauthorized'],
  [503, { success: false }, 'unavailable'],
] as const)(
  'keeps HTTP %s (%j) distinct from a successful empty inventory',
  async (status, body, state) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(body, { status })),
    );
    await expect(fetchStandingAgentInventory(scope)).resolves.toEqual({
      state,
    });
  },
);
