/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ProjectForm } from '../types';

const state = vi.hoisted(() => ({
  agents: [] as unknown[],
  resolved: {} as Record<string, unknown>,
}));
vi.mock('../../../contexts/AgentsContext', () => ({
  useAgents: () => state.agents,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => null,
}));
vi.mock('../../../contexts/ConfigContext', () => ({
  useConfig: () => ({ newChatDefault: { agent: 'muse', reason: 'chosen' } }),
}));
vi.mock('../../../hooks/useResolvedProjectChatDefault', () => ({
  useResolvedProjectChatDefault: () => state.resolved,
}));
vi.mock('../../project-page/ProjectDefaultsCard', () => ({
  ProjectEngineAccount: () => null,
}));

import ChatDefaultsSection from '../ChatDefaultsSection';

const CLAUDE = { slug: 'claude', name: 'Claude Code', available: true };
const MUSE = { slug: 'muse', name: 'Muse Code', available: true };
const resolved = (settledGone: boolean) => ({
  selection: {
    modelConnections: [],
    agentConnections: [],
    settledAgent: { slug: 'muse', by: 'default' },
    defaultSelection: { settledGone },
  },
  engineLabel: settledGone ? undefined : 'Muse Code',
  externalEngine: false,
});
const show = (form: Partial<ProjectForm> = {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatDefaultsSection
        slug="alpha"
        form={
          {
            name: 'Alpha',
            defaultModelSelection: 'fixed',
            defaultApprovalMode: 'inherit',
            taskEffort: 'inherit',
            coordinatorEffort: 'inherit',
            ...form,
          } as ProjectForm
        }
        setField={vi.fn()}
        coordinationOn={false}
      />
    </QueryClientProvider>,
  );

beforeEach(() => {
  state.agents = [CLAUDE, MUSE];
  state.resolved = resolved(false);
});
afterEach(() => cleanup());

test('the Station default that is there is named with the engine it runs on', () => {
  show();
  expect(
    screen.getByRole('option', { name: 'Station default (Muse Code)' }),
  ).toBeTruthy();
  expect(screen.getByText('Runs on Muse Code.')).toBeTruthy();
});

test('a Station default this Station has no more is said to be gone, by its name', () => {
  state.agents = [CLAUDE];
  state.resolved = resolved(true);
  show();
  expect(
    screen.getByRole('option', { name: 'Station default (Muse Code)' }),
  ).toBeTruthy();
  expect(
    screen.getByText("Muse Code isn't available any more. Choose one here."),
  ).toBeTruthy();
  cleanup();

  // One chosen here is what counts, so nothing is missing.
  show({ defaultAgent: 'claude' as ProjectForm['defaultAgent'] });
  expect(screen.queryByText(/isn't available any more/)).toBeNull();
});
