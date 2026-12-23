/** @vitest-environment jsdom */

/**
 * A Task's pull request rollup counts and names its pull requests the way
 * their forges do (#4834): GitLab merge requests are MRs, `!n`, and a mix of
 * both says so. A GitHub-only Task reads as it always did.
 */

import type { ConversationPullRequestLinkObservation } from '@kontourai/station-contracts/conversation-pull-request-links';
import type { TaskPullRequestFactsEntry } from '@kontourai/station-contracts/task-lane';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

vi.mock('../../../contexts/useOpenInRegion', () => ({
  useOpenPullRequestInRegion: () => () => ({ ok: true, surfaceId: 'pr' }),
}));

import { TaskPullRequestRollup } from '../TaskPullRequestRollup';

afterEach(cleanup);

function link(
  provider: 'github' | 'gitlab',
  ref: string,
): ConversationPullRequestLinkObservation {
  return {
    provider,
    host: `${provider}.com`,
    repository: { owner: 'acme', name: 'app' },
    ref,
    source: 'explicit',
    observedAt: '2026-12-01T00:00:00Z',
    status: {
      state: 'current',
      title: `Change ${ref}`,
      pullRequestState: 'OPEN',
    },
  };
}

const entry = (
  ...links: ConversationPullRequestLinkObservation[]
): TaskPullRequestFactsEntry => ({
  taskCreatedAt: '2026-12-01T00:00:00Z',
  pullRequests: [],
  linkedPullRequests: links,
});

test('GitLab merge requests count as MRs and open from a merge request menu', async () => {
  render(
    <TaskPullRequestRollup
      entry={entry(link('gitlab', '41'), link('gitlab', '42'))}
    />,
  );
  const trigger = screen.getByRole('button', {
    name: /Open a Task merge request/,
  });
  expect(trigger.textContent).toMatch(/^2 MRs/);
  fireEvent.click(trigger);
  const items = await screen.findAllByRole('menuitem');
  expect(items.map((item) => item.textContent)).toEqual([
    '!41 Change 41',
    '!42 Change 42',
  ]);
});

test('one GitLab merge request is “1 MR”', () => {
  render(<TaskPullRequestRollup entry={entry(link('gitlab', '41'))} />);
  expect(screen.getByRole('button').textContent).toMatch(/^1 MR\b/);
});

test('both kinds count as PRs and MRs; GitHub alone is unchanged', () => {
  render(
    <TaskPullRequestRollup
      entry={entry(link('github', '41'), link('gitlab', '42'))}
    />,
  );
  const mixed = screen.getByRole('button', {
    name: /Open a Task pull or merge request/,
  });
  expect(mixed.textContent).toMatch(/^2 PRs and MRs/);
  cleanup();
  render(
    <TaskPullRequestRollup
      entry={entry(link('github', '41'), link('github', '42'))}
    />,
  );
  const github = screen.getByRole('button', {
    name: /Open a Task pull request/,
  });
  expect(github.textContent).toMatch(/^2 PRs/);
});
