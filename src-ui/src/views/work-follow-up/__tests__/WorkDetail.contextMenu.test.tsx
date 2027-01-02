/** @vitest-environment jsdom */

/** A follow-up's right-click menu, on the real row with a made-up follow-up. */
import type { WorkItem } from '@kontourai/station-contracts/work-follow-up';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { rightClickItems } from '../../../__tests__/helpers/overflow-menu';

const save = vi.hoisted(() => vi.fn());
vi.mock('../useWorkFollowUp', () => ({
  useSaveWork: () => ({ mutate: save, isPending: false, error: null }),
}));
vi.mock('../WorkTimeline', () => ({ WorkTimeline: () => null }));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../../../contexts/useOpenInRegion', () => ({
  useOpenPullRequestInRegion: () => undefined,
}));

import { WorkDetail } from '../WorkDetail';
import type { WorkRow } from '../work-follow-up-model';

afterEach(cleanup);

const at = '2026-12-01T09:00:00.000Z';
const item: WorkItem = {
  key: 'tides',
  task: {
    title: 'Tide tables',
    taskId: 'tides',
    taskCreatedAt: at,
    updatedAt: at,
    status: 'in_progress',
    references: [],
  },
  pulls: [],
  chats: [],
  commitments: [
    {
      id: 'follow-up-1',
      source: { sessionId: 'session-1' },
      history: [
        {
          next: 'Ask the harbour office for the January table',
          owner: 'Me',
          resume: 'when they reply',
          at,
          complete: false,
        },
      ],
    },
  ],
};

test('a right-click on a follow-up starts with completing it', async () => {
  const now = Date.parse(at);
  const row: WorkRow = {
    key: item.key,
    item,
    title: 'Tide tables',
    signal: { reason: 'Waiting on a reply' } as WorkRow['signal'],
  };
  render(
    <WorkDetail
      graph={false}
      row={row}
      items={[item]}
      pivot={vi.fn()}
      select={vi.fn()}
      now={now}
    />,
  );
  const followUp = screen.getByText(
    'Ask the harbour office for the January table',
  );
  expect((await rightClickItems(followUp)).map(({ name }) => name)).toEqual([
    'Complete',
    'Edit',
    'View source',
  ]);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Complete' }));
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'follow-up-1', complete: true }),
  );
});
