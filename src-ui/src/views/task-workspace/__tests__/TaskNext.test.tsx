/** @vitest-environment jsdom */
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type { TaskBoardDerivation } from '@kontourai/station-contracts/task-lane';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { sessionSummary } from '../../../__tests__/helpers/session-summary';
import { openChatsStore } from '../../../contexts/open-chats-store';
import { TaskNext } from '../TaskNext';

vi.mock('@kontourai/station-sdk', async (load) => ({
  ...(await load<typeof import('@kontourai/station-sdk')>()),
  useOrchestrationSessionActivityQuery: () => ({ data: undefined }),
}));
vi.mock('../../../components/TaskPlanProgress', () => ({
  TaskPlanProgressLine: () => null,
  useTaskPlanProgress: () => undefined,
}));

afterEach(() => vi.restoreAllMocks());

test('a chat that does not open says so at its button, and can be put away', async () => {
  const run = sessionSummary({ threadId: 'run', hasActiveTurn: true });
  const open = vi
    .spyOn(openChatsStore, 'openConversation')
    .mockResolvedValue(false);
  render(
    <TaskNext
      task={{ id: 'task', status: 'in_progress' } as TaskRecord}
      derivation={
        {
          rung: 'working',
          now: { kind: 'working', run, count: 1 },
        } as unknown as TaskBoardDerivation
      }
      sessions={new Map([['run', run]])}
      agents={[]}
      results={null}
      everyChatRead
      settled
      onAsk={() => {}}
    />,
  );
  const button = screen.getByRole('button', { name: 'Open chat' });
  fireEvent.click(button);
  const said = await screen.findByText('The chat could not be opened.');
  expect(button.parentElement?.contains(said)).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByText('The chat could not be opened.')).toBeNull();
  open.mockResolvedValue(true);
  fireEvent.click(button);
  await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
  expect(screen.queryByText('The chat could not be opened.')).toBeNull();
});
