/** @vitest-environment jsdom */
import type { ProjectAgentStewardship } from '@kontourai/station-contracts/agent-stewardship';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  preview: false,
  steward: {} as Record<string, unknown>,
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () =>
    new Set(mocks.preview ? ['task-collaboration'] : []),
}));
vi.mock('../useAgentStewardship', () => ({
  useAgentStewardship: () => mocks.steward,
}));
vi.mock('../RoomAgentProfile', () => ({
  RoomAgentProfile: ({ name }: { name: string }) => (
    <button type="button">View profile for {name}</button>
  ),
}));

import ProjectAgentRoster from '../ProjectAgentRoster';

const scope = { apiBase: 'https://station.test', authorityKey: 'reader' };
const ada = { principalId: 'ada', display: 'Ada Morris' };
const at = '2026-12-20T09:30:00.000Z';
function agent(
  name: string,
  stewardship: Partial<ProjectAgentStewardship['stewardship']> = {},
): ProjectAgentStewardship {
  return {
    name,
    stewardship: {
      agentId: name.toLowerCase(),
      revision: 0,
      history: [],
      may: [],
      canMessage: false,
      ...stewardship,
    },
  };
}
function answer(data?: ProjectAgentStewardship[], over = {}) {
  mocks.steward = {
    supported: true,
    unread: false,
    pending: false,
    query: { data, isError: false },
    refresh: vi.fn(),
    ...over,
  };
}
const show = (requested = false) =>
  render(
    <ProjectAgentRoster
      scope={scope}
      projectSlug="client-app"
      requested={requested}
    />,
  );

beforeEach(() => {
  mocks.preview = false;
});
afterEach(cleanup);

test('names the maintainer and marks what needs someone', () => {
  mocks.preview = true;
  answer([
    agent('Reviewer', { maintainer: ada, revision: 1 }),
    agent('Builder'),
    agent('Triager', { maintainer: ada, maintainerLeftAt: at, revision: 2 }),
    agent('Writer', { suspended: { by: ada, at }, revision: 1 }),
    agent('Tester', { may: ['accept', 'decline'], revision: 1 }),
  ]);
  show();
  const rows = screen.getAllByRole('listitem').map((row) => row.textContent);
  expect(rows[0]).toContain('Maintained by Ada Morris');
  expect(rows[1]).toContain('No maintainer');
  // Someone who left is not shown as looking after it.
  expect(rows[2]).not.toContain('Ada Morris');
  expect(rows[2]).toContain('Needs a maintainer');
  expect(rows[3]).toContain('Suspended');
  expect(rows[4]).toContain('Needs your answer');
});

test('with the preview off, only an Agent someone already changed is listed', () => {
  answer([
    agent('Builder'),
    agent('Writer', { suspended: { by: ada, at }, revision: 1 }),
  ]);
  show();
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  screen.getByRole('button', { name: 'View profile for Writer' });
  cleanup();
  answer([agent('Builder')]);
  expect(show().container.textContent).toBe('');
});

test('a list someone asked for always answers: empty, too old, or failed with a retry', () => {
  answer([]);
  show(true);
  screen.getByText('There are no visible agents in this Project.');
  cleanup();
  answer(undefined, { supported: false });
  show(true);
  screen.getByText('Update this Station to see its Project agents.');
  cleanup();
  answer(undefined, { supported: undefined, unread: true });
  show(true);
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(mocks.steward.refresh).toHaveBeenCalledOnce();
});
