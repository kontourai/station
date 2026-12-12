// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../client/http';
import { OrchestrationSessionsContext } from '../orchestrationSessionsContext';
import {
  fetchStandingAgentInventory,
  useStandingAgentInventory,
} from '../standing-agent-inventory';

const scope = { apiBase: 'https://station.test', authorityKey: 'person:1' };

beforeEach(() => {
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: { ...scope, isCurrent: () => true },
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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

function mountInventory(client = new QueryClient()) {
  return {
    client,
    ...renderHook(useStandingAgentInventory, {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(
          QueryClientProvider,
          { client },
          createElement(
            OrchestrationSessionsContext.Provider,
            { value: { scope, streamLive: false } },
            children,
          ),
        ),
    }),
  };
}

const agents = [
  {
    id: 'triage',
    name: 'Triage',
    host: { kind: 'local' },
    home: { started: true },
  },
];

function successfulRead() {
  return Response.json({ success: true, data: { agents, peers: [] } });
}

function preview(enabled: boolean) {
  return {
    id: 'standing-agents',
    label: 'Standing Agents',
    description: '',
    enabled,
  };
}

function serveInventory(
  readInventory: () => Promise<Response>,
  previewEnabled = true,
) {
  vi.stubGlobal('fetch', async (input: string) => {
    switch (new URL(input).pathname) {
      case '/api/feature-previews':
        return Response.json({
          success: true,
          data: [preview(previewEnabled)],
        });
      case '/api/orchestration/standing-agents':
        return readInventory();
      default:
        throw new Error(`Unexpected inventory request: ${input}`);
    }
  });
}

test('keeps a warm inventory visible while refreshing on remount', async () => {
  const readInventory = vi.fn(async () => successfulRead());
  serveInventory(readInventory);
  const first = mountInventory();
  await waitFor(() => expect(first.result.current.state).toBe('ready'));
  const cached = first.result.current;
  first.unmount();

  readInventory.mockImplementationOnce(() => new Promise(() => {}));
  const remount = mountInventory(first.client);
  expect(remount.result.current).toEqual(cached);
  await waitFor(() => expect(readInventory).toHaveBeenCalledTimes(2));
});

test('reads inventory when the preview becomes enabled while still mounted', async () => {
  let enabled = false;
  const readInventory = vi.fn(async () =>
    enabled
      ? successfulRead()
      : Response.json(
          { code: 'feature_preview_disabled', previewId: 'standing-agents' },
          { status: 404 },
        ),
  );
  serveInventory(readInventory, false);
  const { client, result } = mountInventory();
  await waitFor(() => expect(result.current).toEqual({ state: 'preview-off' }));

  enabled = true;
  act(() => {
    client.setQueryData(
      ['feature-previews', scope.apiBase, scope.authorityKey],
      [preview(true)],
    );
  });
  await waitFor(() => expect(result.current.state).toBe('ready'));
  expect(readInventory).toHaveBeenCalledOnce();
});

test('keeps the last authorized Standing Agent observation during an outage', async () => {
  const fetch = vi
    .fn(async () => successfulRead())
    .mockResolvedValueOnce(successfulRead())
    .mockResolvedValueOnce(Response.json({ success: false }, { status: 503 }));
  serveInventory(fetch);
  const { client, result } = mountInventory();
  await waitFor(() => expect(result.current.state).toBe('ready'));
  const key = ['standing-agent-inventory', scope.apiBase, scope.authorityKey];
  const observedAt = client.getQueryState(key)?.dataUpdatedAt;
  expect(observedAt).toBeGreaterThan(0);
  await act(() => client.invalidateQueries({ queryKey: key }));
  await waitFor(() =>
    expect(result.current).toEqual({
      state: 'last-known',
      observedAt,
      agents: [
        {
          id: 'triage',
          name: 'Triage',
          host: { kind: 'local' },
          homeStarted: true,
        },
      ],
    }),
  );
});

test.each([
  [403, { success: false }, 'unauthorized'],
  [
    404,
    { code: 'feature_preview_disabled', previewId: 'standing-agents' },
    'preview-off',
  ],
] as const)(
  'stops polling and clears the cached list after HTTP %s',
  async (status, body, state) => {
    vi.useFakeTimers();
    const fetch = vi
      .fn(async () => Response.json(body, { status }))
      .mockResolvedValueOnce(successfulRead());
    serveInventory(fetch);
    const { result } = mountInventory();
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(result.current.state).toBe('ready');
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(result.current).toEqual({ state });
    expect(fetch).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);
