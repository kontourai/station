/** @vitest-environment jsdom */

/**
 * The follow-up timeline names each pull request the way its forge numbers
 * it (#4834): a GitLab merge request is `!n`, a GitHub pull request `#n`.
 */

import type { WorkItem } from '@kontourai/station-contracts/work-follow-up';
import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { WorkTimeline } from '../WorkTimeline';

const pull = (
  provider: 'github' | 'gitlab',
  ref: string,
  linkedAt: string,
) => ({
  provider,
  host: `${provider}.com`,
  repository: { owner: 'team', name: 'app' },
  ref,
  linkedAt,
  origin: 'explicit' as const,
  waits: [],
});

test('a linked GitLab merge request reads !n beside a GitHub pull request’s #n', () => {
  const item: WorkItem = {
    key: 'feature',
    pulls: [
      pull('gitlab', '42', '2026-12-02T00:00:00.000Z'),
      pull('github', '41', '2026-12-01T00:00:00.000Z'),
    ],
    chats: [],
    commitments: [],
  };
  render(<WorkTimeline item={item} />);
  const events = screen
    .getAllByRole('listitem')
    .map((row) => row.lastChild?.textContent);
  expect(events).toEqual(['Linked team/app !42', 'Linked team/app #41']);
});
