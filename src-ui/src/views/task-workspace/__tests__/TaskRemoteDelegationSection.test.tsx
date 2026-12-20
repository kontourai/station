/** @vitest-environment jsdom */
import type {
  TaskRecord,
  TaskRemoteDelegations,
} from '@kontourai/station-contracts/task-graph';
import { fireEvent, render, screen, within } from '@testing-library/react';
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
        environmentId: 'runner-four',
        runnerName: 'Unconfirmed',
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
      {
        attemptId: 'other-attempt',
        environmentId: 'runner-two',
        runnerName: 'Laptop',
        evidence: {
          state: 'accepted',
          taskId: 'second-task',
          turnId: 'second-turn',
          workspaceRevision: {
            resourceId: 'git.example/acme/client',
            scheme: 'git-commit',
            value: 'b'.repeat(64),
            checkedAt: '2026-12-12T18:15:00.000Z',
          },
        },
      },
      {
        attemptId: 'partial-attempt',
        environmentId: 'runner-three',
        runnerName: 'Office',
        evidence: {
          state: 'accepted',
          taskId: 'partial-task',
          turnId: 'partial-turn',
          workspaceRevision: {
            resourceId: '',
            scheme: 'git-commit',
            value: 'c'.repeat(40),
            checkedAt: '2026-12-12T18:15:00.000Z',
          },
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
  function openAttempt(name: string) {
    const toggle = panel.getByText(name, { selector: 'summary' });
    fireEvent.click(toggle);
    return within(toggle.closest('details')!);
  }
  const completed = openAttempt('Studio');
  expect(completed.getByText('Completed')).not.toBeNull();
  fireEvent.click(completed.getByText('Run IDs'));
  expect(completed.getByText('original-turn')).not.toBeNull();
  expect(completed.getByText('Review is complete.')).not.toBeNull();
  expect(completed.getByText('git.example/acme/repo')).not.toBeNull();
  expect(completed.getByText('a'.repeat(40))).not.toBeNull();
  expect(completed.getByText('Matched')).not.toBeNull();
  expect(completed.getByRole('time').getAttribute('datetime')).toBe(
    '2026-12-11T15:30:00.000Z',
  );
  const second = openAttempt('Laptop');
  expect(second.getByText('git.example/acme/client')).not.toBeNull();
  expect(second.getByText('b'.repeat(64))).not.toBeNull();
  expect(second.getByRole('time').getAttribute('datetime')).toBe(
    '2026-12-12T18:15:00.000Z',
  );
  expect(second.queryByText('Review is complete.')).toBeNull();
  const partial = openAttempt('Office');
  expect(partial.getByText('Unverified')).not.toBeNull();
  expect(partial.queryByText('c'.repeat(40))).toBeNull();
  expect(partial.queryByRole('time')).toBeNull();
  const unknown = openAttempt('Unconfirmed');
  expect(unknown.getByText('Start unconfirmed')).not.toBeNull();
  expect(unknown.getByText('Unverified')).not.toBeNull();
  expect(unknown.queryByRole('time')).toBeNull();
  expect(panel.queryByRole('button', { name: /continue|start/i })).toBeNull();
  fixture.current = false;
  view.rerender(<TaskRemoteDelegationSection task={task} />);
  expect(screen.queryByText('Review is complete.')).toBeNull();
  expect(screen.queryByText('git.example/acme/repo')).toBeNull();
});
