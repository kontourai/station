/** @vitest-environment jsdom */

import {
  createWorkspacePlanPaneInstance,
  WORKSPACE_PLAN_PANE_DESCRIPTOR,
} from '@kontourai/station-contracts/workspace-evidence-panels';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { handleTextDeltaEvent } from '../../hooks/orchestration/streamHandlers';
import { deviceSettingsStore } from '../../lib/device-settings-store';

const AGENTS = vi.hoisted(() => [{ slug: 'agent-one', name: 'Agent One' }]);
vi.mock('../useWorkspacePaneBoundIdentity', () => ({
  useWorkspacePaneBoundIdentity: () => ({
    state: 'resolved',
    project: { id: 'project-id', slug: 'project-one' },
  }),
}));
vi.mock('../../contexts/AgentsContext', () => ({ useAgents: () => AGENTS }));
vi.mock('../../contexts/NavigationContext', () => ({
  useNavigation: () => null,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useFlowDefinitionsQuery: () => ({ data: undefined }),
}));

import { getBuiltinWorkspacePaneRenderer } from '../builtinWorkspacePaneRegistry';

const previewSettings = [
  'developerToolsEnabled',
  'experimentalFlowEnabled',
] as const;

beforeEach(() => {
  for (const key of previewSettings) deviceSettingsStore.set(key, true);
});
afterEach(() => {
  deviceSettingsStore.resetMany(previewSettings);
  activeChatsStore.removeChat('planning');
});

test('the Plan pane follows a plan while its chat is still streaming it', async () => {
  activeChatsStore.initChat('planning', {
    agentSlug: 'agent-one',
    agentName: 'Dev Agent',
    projectSlug: 'project-one',
    title: 'Planning',
  });
  activeChatsStore.updateChat('planning', { orchestrationTurnOpen: true });
  const Pane = getBuiltinWorkspacePaneRenderer(WORKSPACE_PLAN_PANE_DESCRIPTOR)!;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Pane
        descriptor={WORKSPACE_PLAN_PANE_DESCRIPTOR}
        instance={createWorkspacePlanPaneInstance('project-id')!}
      />
    </QueryClientProvider>,
  );
  const stream = (delta: string) =>
    act(() =>
      handleTextDeltaEvent({
        eventId: delta,
        itemId: 'plan-text',
        provider: 'station-agent',
        method: 'content.text-delta',
        threadId: 'planning',
        delta,
        createdAt: '2026-12-22T00:00:00.000Z',
      }),
    );
  stream('- [x] Read the code\n- [ ] Write the test\n');
  expect(await screen.findByText('Write the test')).toBeTruthy();
  stream('- [ ] Ship the change\n');
  expect(await screen.findByText('Ship the change')).toBeTruthy();
});
