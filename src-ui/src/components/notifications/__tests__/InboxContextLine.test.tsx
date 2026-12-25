/** @vitest-environment jsdom */
import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { render, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { InboxContextLine, useInboxContext } from '../inboxContext';

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useDevicePresentation: () => ({
    hostName: 'fixture-3',
    stationName: 'Fixture Station',
  }),
  useOrchestrationSessionsQuery: () => ({
    data: [
      {
        threadId: 'qualification',
        provider: 'codex',
        assignedAgentSlug: 'reviewer',
        projectSlug: 'station',
      },
    ],
  }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => {
  const apiBase = 'http://station.test';
  const authority = {
    apiBase,
    authorityKey: 'fixture-authority',
    isCurrent: () => true,
  };
  return {
    useApiBase: () => ({ apiBase }),
    useHostRequestAuthorityScope: () => authority,
  };
});
vi.mock('../../../contexts/AgentsContext', () => ({
  useAgents: () => [{ slug: 'reviewer', name: 'Build reviewer' }],
}));
vi.mock('../../../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [{ slug: 'station', name: 'Station' }] }),
}));

const item = {
  id: 'session-failed:qualification',
  kind: 'session-failed',
  title: 'Check pairing',
  openHref: '/chat/qualification',
  source: { threadId: 'qualification' },
  createdAt: '2026-12-09T13:00:00Z',
  updatedAt: '2026-12-09T13:00:00Z',
} satisfies AttentionItem;

function BellContext({ item }: { item: AttentionItem }) {
  const { forAttention } = useInboxContext();
  return <InboxContextLine parts={forAttention(item)} compact />;
}

test('bell puts the project, local machine and agent on the context line', () => {
  render(<BellContext item={item} />);
  const parts = within(screen.getByRole('list')).getAllByRole('listitem');
  expect(parts.map((part) => part.textContent)).toEqual([
    'Project: Station',
    'Station: Fixture Station',
    'Agent: Build reviewer',
    'Engine: Codex',
  ]);
});
