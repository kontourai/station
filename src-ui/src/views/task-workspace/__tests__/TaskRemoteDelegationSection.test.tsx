/** @vitest-environment jsdom */
import type {
  TaskRecord,
  TaskRemoteDelegations,
} from '@kontourai/station-contracts/task-graph';
import { render, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { TaskRemoteDelegationSection } from '../TaskRemoteDelegationSection';

const fixture = vi.hoisted(() => ({
  preview: false,
  current: true,
  read: vi.fn(),
}));

vi.mock('@kontourai/station-sdk', () => ({
  useTaskRemoteDelegationsQuery: (...args: unknown[]) => fixture.read(...args),
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () =>
    new Set(fixture.preview ? ['peer-delegation-recovery'] : []),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://coordinator.test',
    authorityKey: 'person',
    isCurrent: () => fixture.current,
  }),
}));

test('the Task shows the original attempt and result only while the preview and Station authority are current', () => {
  const task = {
    id: 'task-1',
    sessionId: 'lead-session',
    createdAt: '2026-12-11T15:30:00Z',
  } as TaskRecord;
  const data: TaskRemoteDelegations = {
    attempts: [
      {
        attemptId: 'unconfirmed-attempt',
        environmentId: 'runner-one',
        runnerName: 'Studio',
        evidence: { state: 'unknown' },
      },
      {
        attemptId: 'confirmed-attempt',
        environmentId: 'runner-one',
        runnerName: 'Studio',
        evidence: {
          state: 'accepted',
          taskId: 'runner-task',
          turnId: 'original-turn',
          workspaceRevision: {
            resourceId: 'git.example/acme/repo',
            scheme: 'git-commit',
            value: 'a'.repeat(40),
            checkedAt: '2026-12-11T15:30:00.000Z',
          },
          result: { outcome: 'completed', text: 'Review is complete.' },
        },
      },
    ],
    more: false,
  };
  fixture.read.mockReturnValue({ data });
  const view = render(<TaskRemoteDelegationSection task={task} />);
  expect(fixture.read).not.toHaveBeenCalled();
  fixture.preview = true;
  view.rerender(<TaskRemoteDelegationSection task={task} />);
  const panel = within(
    screen.getByRole('region', { name: 'Remote delegations' }),
  );
  expect(panel.getByText('Start unconfirmed')).not.toBeNull();
  expect(panel.getByText('Completed')).not.toBeNull();
  expect(panel.getByText('original-turn')).not.toBeNull();
  expect(panel.getByText('Review is complete.')).not.toBeNull();
  expect(panel.getByText('Unverified')).not.toBeNull();
  expect(panel.getByText('a'.repeat(40))).not.toBeNull();
  expect(panel.getByText('Matched when checked')).not.toBeNull();
  expect(panel.queryByRole('button', { name: /continue|start/i })).toBeNull();
  fixture.current = false;
  view.rerender(<TaskRemoteDelegationSection task={task} />);
  expect(screen.queryByText('Review is complete.')).toBeNull();
});
