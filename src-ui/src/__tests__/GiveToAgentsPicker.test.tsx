// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { setStreamConnectionState } from '../hooks/orchestration/streamConnectionState';
import { setEvidenceSource } from '../lib/confirmed-writes/station-evidence';
import { GiveToAgentsPicker } from '../views/integrations/GiveToAgentsPicker';

const { send, read } = vi.hoisted(() => ({ send: vi.fn(), read: vi.fn() }));
const access = {
  principalId: 'operator',
  station: { operator: true },
  projects: [],
};
const agent = { slug: 'analyst', name: 'Analyst', engineId: 'station' };
const writer = { ...agent, slug: 'writer', name: 'Writer' };
const apiBase = 'https://station.test';
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase }),
  useHostRequestAuthorityScope: () => ({ isCurrent: () => true }),
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<object>()),
  useAgentsQuery: () => ({ data: [agent, writer], refetch: read }),
}));
vi.mock('@kontourai/station-sdk/tool-library', () => ({
  useOwnToolAccess: () => ({
    data: access,
    refetch: async () => ({ data: access }),
  }),
  changeToolLibrary: send,
}));

afterEach(() => {
  cleanup();
  setEvidenceSource(undefined);
  setStreamConnectionState(apiBase, 'unknown');
  read.mockReset();
  send.mockReset();
  vi.useRealTimers();
});

function attached(row: typeof agent, instance = 'current') {
  return {
    ...row,
    toolsConfig: {
      mcpServers: ['reports'],
      mcpServerInstances: { reports: instance },
    },
  };
}
function start(names: string[]) {
  send.mockRejectedValue(new TypeError('Lost reply'));
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  render(
    <QueryClientProvider client={client}>
      <GiveToAgentsPicker
        source={{ id: 'reports', instanceId: 'current', name: 'Reports' }}
        onClose={vi.fn()}
      />
    </QueryClientProvider>,
  );
  for (const name of names)
    fireEvent.click(screen.getByRole('checkbox', { name }));
  fireEvent.click(screen.getByRole('button', { name: 'Add to agents' }));
  return invalidate;
}

test('a lost attachment reply looks once and once per return for the selected installation', async () => {
  vi.useFakeTimers();
  setEvidenceSource({
    apiBase,
    lastBoot: () => undefined,
    readBootId: async () => 'same',
  });
  read.mockResolvedValue({ data: { agents: [attached(agent, 'previous')] } });
  const invalidate = start(['Analyst']);
  await act(() => vi.advanceTimersByTimeAsync(12000));
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
  const reconnect = () =>
    act(async () => {
      setStreamConnectionState(apiBase, 'interrupted');
      setStreamConnectionState(apiBase, 'caught-up');
      await vi.advanceTimersByTimeAsync(5000);
    });
  await reconnect();
  expect(read).toHaveBeenCalledTimes(2);
  read.mockResolvedValue({ data: { agents: [attached(agent)] } });
  await reconnect();
  expect(read).toHaveBeenCalledTimes(3);
  expect(invalidate).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
  expect(send).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    '/attachments',
    {
      expectedActor: 'operator',
      source: { id: 'reports', instanceId: 'current' },
      agents: [{ slug: 'analyst' }],
    },
  );
});

test('a partial attachment after restart never says no agents got it', async () => {
  vi.useFakeTimers();
  setStreamConnectionState(apiBase, 'caught-up');
  setEvidenceSource({
    apiBase,
    lastBoot: () => ({ id: 'before', at: Date.now() }),
    readBootId: async () => 'after',
  });
  read.mockResolvedValue({ data: { agents: [agent, attached(writer)] } });
  start(['Analyst', 'Writer']);
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.getByText('No answer')).toBeTruthy();
  expect(screen.queryByText('Not added')).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  read.mockResolvedValue({
    data: { agents: [attached(agent), attached(writer)] },
  });
  await act(async () => {
    setStreamConnectionState(apiBase, 'interrupted');
    setStreamConnectionState(apiBase, 'caught-up');
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
  expect(send).toHaveBeenCalledTimes(1);
});
