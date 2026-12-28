/** @vitest-environment jsdom */
import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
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

afterEach(cleanup);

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

test('the bell names the project and the agent, and no more, for work on this Station', () => {
  render(<BellContext item={item} />);
  const parts = within(screen.getByRole('list')).getAllByRole('listitem');
  expect(parts.map((part) => part.textContent)).toEqual([
    'Project: Station',
    'Agent: Build reviewer',
  ]);
});

test.each([
  ['work on another Station', true, true],
  ['every row, for a person with several Stations', false, 'with-station'],
] as const)('the bell names the Station for %s', (_name, remote, compact) => {
  render(
    <InboxContextLine
      compact={compact}
      parts={[
        { kind: 'station', label: 'Station', value: 'Workshop', remote },
        { kind: 'project', label: 'Project', value: 'Harbor Booking' },
        { kind: 'chat', label: 'Chat', value: 'Write the ferry page' },
        { kind: 'engine', label: 'Engine', value: 'Codex' },
      ]}
    />,
  );
  const parts = within(screen.getByRole('list')).getAllByRole('listitem');
  expect(parts.map((part) => part.textContent)).toEqual([
    'Station: Workshop',
    'Project: Harbor Booking',
  ]);
});
