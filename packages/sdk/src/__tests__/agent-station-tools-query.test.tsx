/** @vitest-environment jsdom */
import type { AgentStationToolsView } from '@kontourai/station-contracts/agent';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../client/http';
import { useAgentStationTools } from '../tool-library';

const scope = {
  apiBase: 'http://station.test',
  authorityKey: 'same-station-credential',
};
const client = { apiBase: scope.apiBase, options: { requestScope: scope } };
const clients: QueryClient[] = [];

afterEach(() => {
  cleanup();
  for (const queryClient of clients.splice(0)) queryClient.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

function view(tools: string[]): AgentStationToolsView {
  return {
    serverId: 'station-orchestration',
    label: 'Station tools',
    attachment: 'default',
    applies: true,
    status: { label: 'On', tone: 'positive' },
    tools,
    catalog: [],
    everyTool: false,
  };
}

function mount(respond: (url: URL) => Response) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(queryClient);
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: { ...scope, isCurrent: () => true },
  }));
  const requested: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      requested.push(url);
      return respond(url);
    }),
  );
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { wrapper, requested };
}

test('reads the saved Agent, then the editor’s unsaved choices as their own answer', async () => {
  const { wrapper, requested } = mount((url) =>
    Response.json({
      success: true,
      data: view(
        url.searchParams.has('draft') ? ['get_task'] : ['delegate_task'],
      ),
    }),
  );
  const hook = renderHook(
    ({ draft }: { draft?: { available: string[] } }) =>
      useAgentStationTools(client, 'my agent', draft),
    { wrapper, initialProps: {} },
  );
  await waitFor(() =>
    expect(hook.result.current.data?.tools).toEqual(['delegate_task']),
  );
  expect(requested[0]?.pathname).toBe('/agents/my%20agent/station-tools');
  expect(requested[0]?.search).toBe('');

  const draft = { available: ['station-orchestration_get_task'] };
  hook.rerender({ draft });
  // The saved answer is not shown as the draft's.
  expect(hook.result.current.data).toBeUndefined();
  await waitFor(() =>
    expect(hook.result.current.data?.tools).toEqual(['get_task']),
  );
  expect(JSON.parse(requested[1]?.searchParams.get('draft') ?? '')).toEqual(
    draft,
  );
});

test('a Station that cannot answer reads as null, not as a failure', async () => {
  const { wrapper } = mount(() =>
    Response.json({ success: false, error: 'Not found' }, { status: 404 }),
  );
  const hook = renderHook(() => useAgentStationTools(client, 'claude'), {
    wrapper,
  });
  await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
  expect(hook.result.current.data).toBeNull();
});

test('a refused draft and a failed read are errors the caller can retry', async () => {
  const { wrapper } = mount(() =>
    Response.json(
      {
        success: false,
        error: 'Station tools has no tool named create_agent.',
      },
      { status: 409 },
    ),
  );
  const hook = renderHook(() => useAgentStationTools(client, 'claude'), {
    wrapper,
  });
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  expect(hook.result.current.error?.message).toBe(
    'Station tools has no tool named create_agent.',
  );
  expect(hook.result.current.data).toBeUndefined();
});

test('nothing is read for an Agent with no id yet, or while disabled', async () => {
  const { wrapper, requested } = mount(() => Response.json({ success: true }));
  renderHook(() => useAgentStationTools(client, ''), { wrapper });
  renderHook(() => useAgentStationTools(client, 'claude', undefined, false), {
    wrapper,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(requested).toEqual([]);
});
