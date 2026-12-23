/** @vitest-environment jsdom */
import type { UsageStats } from '@kontourai/station-contracts/usage-stats';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  current: true,
  data: undefined as { stationId: string; stats: UsageStats } | undefined,
  error: null as Error | null,
}));
vi.mock('@kontourai/station-sdk/station-usage-query', () => ({
  useStationUsageQuery: () => ({
    data: state.data,
    error: state.error,
    isLoading: false,
    refetch: vi.fn(),
  }),
}));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'local',
    isCurrent: () => state.current,
  }),
}));

import { StationHttpError } from '@kontourai/station-sdk';
import { StationUsagePanel } from './StationUsagePanel';

test('operator breakdown preserves measured zero, unknown attribution, and hides cached usage on lost authority', () => {
  state.current = true;
  state.error = null;
  state.data = {
    stationId: 'local',
    stats: {
      lifetime: {
        totalMessages: 2,
        totalConversations: 1,
        totalInputTokens: 10,
        totalOutputTokens: 0,
        totalCost: 0,
        uniqueAgents: [],
      },
      byAgent: {},
      byDate: {},
      byModel: {},
      byProvider: {
        codex: {
          messages: 1,
          inputTokens: 10,
          outputTokens: 0,
          cacheReadTokens: 25,
          cost: 0,
          tokenReports: { input: 1, output: 1, cacheRead: 1, cacheWrite: 0 },
        },
      },
      byPrincipal: {},
      unallocated: {
        date: { messages: 1, inputTokens: 0, outputTokens: 0, cost: 0 },
        model: { messages: 1, inputTokens: 0, outputTokens: 0, cost: 0 },
        principal: { messages: 1, inputTokens: 0, outputTokens: 0, cost: 0 },
        provider: { messages: 1, inputTokens: 0, outputTokens: 0, cost: 0 },
      },
    },
  };
  const view = render(<StationUsagePanel explorer />);
  fireEvent.click(screen.getByRole('button', { name: 'View station usage' }));
  fireEvent.click(screen.getByText('Tokens & costs'));
  expect(screen.getByText(/Check your provider account/)).toBeTruthy();
  expect(screen.getByText(/No engine reported cost/)).toBeTruthy();
  expect(
    screen.queryByRole('columnheader', { name: 'Cache write' }),
  ).toBeNull();
  const provider = screen.getByRole('row', { name: /^Codex/ });
  expect(
    within(provider)
      .getAllByRole('cell')
      .map((cell) => cell.textContent),
  ).toEqual(['1', '10', '0', '25']);
  expect(
    screen.getByRole('row', { name: /^Unknown \/ unallocated/ }).textContent,
  ).toContain('No tokens or costs reported');
  expect(screen.queryByText('Reported cost')).toBeNull();
  expect(screen.queryByText('Estimate')).toBeNull();
  const codex = screen.getByRole('button', { name: 'Codex 1' });
  expect(codex.querySelector('[data-series="codex"]')).toBeTruthy();
  fireEvent.click(codex);
  expect(screen.getByRole('tooltip').textContent).toContain(
    'Input 10 · Output 0',
  );
  fireEvent.change(screen.getByRole('searchbox', { name: 'Filter rows' }), {
    target: { value: 'not in this list' },
  });
  expect(screen.getByText('No matching rows')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Tokens & costs' })).toBeNull();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Filter rows' }), {
    target: { value: 'CodEX' },
  });
  expect(screen.queryByRole('row', { name: /^Unknown/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Tokens & costs' }));
  expect(screen.getByRole('row', { name: /^Codex/ })).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', { name: 'Breakdown, Provider / engine' }),
  );
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Person' }));
  expect(
    within(
      screen.getByRole('list', { name: 'Recorded activity breakdown' }),
    ).getByText('Unknown / unallocated'),
  ).toBeTruthy();
  state.error = new StationHttpError(403, 'denied');
  view.rerender(<StationUsagePanel />);
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.queryByText('Conversations')).toBeNull();
  expect(
    screen.queryByRole('list', { name: 'Recorded activity breakdown' }),
  ).toBeNull();
  expect(screen.getByText(/Local operator access is required/)).toBeTruthy();
  state.error = null;
  state.current = false;
  view.rerender(<StationUsagePanel />);
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.queryByText('Conversations')).toBeNull();
  expect(
    screen.queryByRole('list', { name: 'Recorded activity breakdown' }),
  ).toBeNull();
  view.unmount();
  state.current = true;
  state.data = undefined;
});
