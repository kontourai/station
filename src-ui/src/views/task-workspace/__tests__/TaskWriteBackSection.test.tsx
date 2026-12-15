/** @vitest-environment jsdom */
import type { TaskWriteBackEntry } from '@kontourai/station-contracts/task-write-back';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  result: {} as any,
  review: vi.fn(),
  query: vi.fn(),
  refetch: vi.fn(),
}));
vi.mock('@kontourai/station-sdk', () => ({
  reviewTrackerWrite: fixture.review,
  useTaskWriteBackQuery: (...args: unknown[]) => {
    fixture.query(...args);
    return fixture.result;
  },
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.test',
    authorityKey: 'task-viewer',
    isCurrent: () => true,
  }),
}));

import { TaskWriteBackSection } from '../TaskWriteBackSection';

const createdAt = '2026-10-01T10:00:00.000Z';
function entry(
  overrides: Partial<TaskWriteBackEntry> = {},
): TaskWriteBackEntry {
  return {
    id: 'first',
    taskId: 'task-1',
    taskCreatedAt: createdAt,
    ordinal: 1,
    target: {
      kind: 'chat',
      system: 'Discord',
      destination: '#release',
      action: 'notify',
    },
    initiatedBy: { kind: 'person', id: 'person-1' },
    attemptedAt: '2026-10-29T12:00:00.000Z',
    retryOf: null,
    state: 'failed',
    failureReason: 'Delivery was refused.',
    settledAt: '2026-10-29T12:00:01.000Z',
    ...overrides,
  };
}

async function openSection() {
  fireEvent.click(screen.getByText('Written to the issue'));
  await waitFor(() =>
    expect(fixture.query).toHaveBeenLastCalledWith(
      'https://station.test',
      'task-1',
      expect.objectContaining({ enabled: true }),
    ),
  );
}

describe('TaskWriteBackSection', () => {
  beforeEach(() => {
    fixture.review.mockReset();
    fixture.query.mockReset();
    fixture.refetch.mockReset();
    fixture.result = {
      data: { entries: [] },
      isError: false,
      isFetching: false,
      refetch: fixture.refetch,
    };
  });

  test('requires a separate confirmation and sends the reviewed revision to the same authority', async () => {
    const preview = {
      actor: '@sam',
      destination: 'github:demo/app#4',
      content: 'todo → ready',
      revision: 'a'.repeat(64),
      action: 'Move to ready',
    };
    fixture.review.mockResolvedValue(preview);
    render(
      <TaskWriteBackSection
        taskId="task-1"
        taskCreatedAt={createdAt}
        canSend
      />,
    );
    await openSection();
    expect(fixture.review).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Review GitHub update'));
    expect(await screen.findByText('todo → ready')).toBeTruthy();
    expect(screen.getByText('Move to ready as @sam')).toBeTruthy();
    expect(fixture.review).toHaveBeenCalledTimes(1);
    expect(fixture.review.mock.calls[0][2].revision).toBeUndefined();
    fireEvent.click(screen.getByText('Send to GitHub'));
    await screen.findByText('Update confirmed.');
    expect(fixture.review).toHaveBeenLastCalledWith(
      expect.objectContaining({ authorityKey: 'task-viewer' }),
      'task-1',
      expect.objectContaining({
        taskCreatedAt: createdAt,
        revision: preview.revision,
      }),
    );
    expect(fixture.refetch).toHaveBeenCalledTimes(1);
  });
  test('reviews a formatted comment and exposes the exact Markdown before sending', async () => {
    const content = 'Check **progress**.\n\n<!-- internal detail -->';
    fixture.review.mockResolvedValue({
      actor: '@sam',
      destination: 'github:demo/app#4',
      content,
      revision: 'a'.repeat(64),
      action: 'Post comment',
    });
    render(
      <TaskWriteBackSection
        taskId="task-1"
        taskCreatedAt={createdAt}
        canSend
      />,
    );
    await openSection();
    fireEvent.change(screen.getByLabelText('GitHub update'), {
      target: { value: 'comment' },
    });
    fireEvent.change(screen.getByLabelText('Issue comment'), {
      target: { value: content },
    });
    fireEvent.click(screen.getByText('Review GitHub update'));
    expect((await screen.findByText('progress')).tagName).toBe('STRONG');
    const source = screen.getByText('View source');
    fireEvent.click(source);
    expect(source.closest('details')?.querySelector('pre')?.textContent).toBe(
      content,
    );
    expect(fixture.review).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('Send to GitHub'));
    await screen.findByText('Update confirmed.');
    expect(fixture.review.mock.calls[1][2].comment).toBe(content);
  });

  test('offers only a local record for an unmapped status and keeps failed sends out of the success state', async () => {
    const blocked = {
      actor: '@sam',
      destination: 'github:demo/app#4',
      content: 'Unmapped → ready',
      action: 'Move to ready',
      revision: 'a'.repeat(64),
      blocked: 'No matching status label.',
    };
    fixture.review
      .mockResolvedValueOnce(blocked)
      .mockRejectedValueOnce(new Error('Task changed.'));
    render(
      <TaskWriteBackSection
        taskId="task-1"
        taskCreatedAt={createdAt}
        canSend
      />,
    );
    await openSection();
    fireEvent.click(screen.getByText('Review GitHub update'));
    await screen.findByText(/No matching status label/);
    expect(screen.queryByText('Send to GitHub')).toBeNull();
    fireEvent.click(screen.getByText('Record skipped update'));
    await screen.findByText('Update unavailable');
    expect(screen.queryByText('Recorded without sending.')).toBeNull();
    expect(fixture.refetch).toHaveBeenCalledOnce();
  });

  test('shows the vendor once and keeps skip metadata out of the history description', async () => {
    fixture.result.data.entries = [
      entry({
        target: {
          kind: 'tracker',
          system: 'github',
          destination: 'github:demo/app#4',
          action: `Skipped · Move to ready as @sam · ${'a'.repeat(64)}`,
        },
        failureReason: 'No matching status label.',
      }),
    ];
    render(<TaskWriteBackSection taskId="task-1" taskCreatedAt={createdAt} />);
    await openSection();
    const item = screen.getByRole('listitem');
    expect(within(item).getByText('Skipped')).toBeTruthy();
    expect(within(item).getByText('GitHub').closest('p')?.textContent).toBe(
      'GitHub demo/app#4 · Move to ready as @sam',
    );
    expect(
      within(item)
        .getByRole('link', { name: 'demo/app#4' })
        .getAttribute('href'),
    ).toBe('https://github.com/demo/app/issues/4');
    expect(within(item).getByText('No matching status label.')).toBeTruthy();
  });

  test.each([
    ['Linear', 'https://linear.app/demo/issue/APP-7'],
    ['Jira', 'https://demo.atlassian.net/browse/APP-7'],
  ])(
    'links the %s issue without exposing the attempt key',
    async (name, destination) => {
      fixture.result.data.entries = [
        entry({
          target: {
            kind: 'tracker',
            system: name.toLowerCase(),
            destination,
            action: 'Task link · 1234567890abcdef',
          },
          state: 'succeeded',
          failureReason: null,
        }),
      ];
      render(
        <TaskWriteBackSection taskId="task-1" taskCreatedAt={createdAt} />,
      );
      await openSection();
      const row = screen.getByRole('listitem');
      expect(within(row).getByText(name)).toBeTruthy();
      expect(
        within(row).getByRole('link', { name: /APP-7/ }).getAttribute('href'),
      ).toBe(destination);
      expect(row.textContent).toContain('Task link');
      expect(within(row).queryByText(/Attempt \d/)).toBeNull();
      expect(within(row).getByText('Succeeded')).toBeTruthy();
      expect(row.textContent).not.toContain('1234567890abcdef');
    },
  );

  test('keeps an unverified tracker URL as plain text', async () => {
    fixture.result.data.entries = [
      entry({
        target: {
          kind: 'tracker',
          system: 'linear',
          destination: 'https://linear.app.example.org/demo/issue/APP-7',
          action: 'Task link',
        },
      }),
    ];
    render(<TaskWriteBackSection taskId="task-1" taskCreatedAt={createdAt} />);
    await openSection();
    expect(screen.getByRole('listitem').textContent).toContain(
      'linear.app.example.org',
    );
    expect(screen.queryByRole('link')).toBeNull();
  });

  test('loads only on expansion and links the failed attempt to its retry', async () => {
    fixture.result.data.entries = [
      entry(),
      entry({
        id: 'second',
        ordinal: 2,
        retryOf: 'first',
        attemptedAt: '2026-10-29T12:05:00.000Z',
        state: 'pending',
        failureReason: null,
        settledAt: null,
      }),
    ];
    render(<TaskWriteBackSection taskId="task-1" taskCreatedAt={createdAt} />);
    expect(fixture.query).toHaveBeenLastCalledWith(
      'https://station.test',
      'task-1',
      expect.objectContaining({ enabled: false }),
    );
    expect(screen.queryByText('Delivery was refused.')).toBeNull();
    await openSection();
    expect(screen.queryByText('Review GitHub update')).toBeNull();
    const first = screen.getByText('Attempt 1').closest('li')!;
    const second = screen.getByText('Attempt 2').closest('li')!;
    expect(within(first).getByText('Failed')).toBeTruthy();
    expect(within(first).getByText('Discord · notify · #release')).toBeTruthy();
    expect(within(first).getByText('Delivery was refused.')).toBeTruthy();
    expect(first.querySelector('time')?.getAttribute('datetime')).toBe(
      '2026-10-29T12:00:00.000Z',
    );
    expect(
      within(first)
        .getByRole('link', { name: 'attempt 2' })
        .getAttribute('href'),
    ).toBe('#task-write-back-attempt-2');
    expect(within(second).getByText('Pending')).toBeTruthy();
    expect(
      within(second)
        .getByRole('link', { name: 'attempt 1' })
        .getAttribute('href'),
    ).toBe('#task-write-back-attempt-1');
  });

  test('shows empty, loading, succeeded, and recoverable error states', async () => {
    const view = render(
      <TaskWriteBackSection taskId="task-1" taskCreatedAt={createdAt} />,
    );
    await openSection();
    expect(screen.getByText('Nothing recorded yet')).toBeTruthy();
    fixture.result = {
      isFetching: true,
      isError: false,
      refetch: fixture.refetch,
    };
    view.rerender(
      <TaskWriteBackSection taskId="task-1" taskCreatedAt={createdAt} />,
    );
    expect(
      screen.getByRole('status', { name: 'Loading write-back history' }),
    ).toBeTruthy();
    fixture.result = {
      data: { entries: [entry({ state: 'succeeded', failureReason: null })] },
      isFetching: false,
      isError: false,
      refetch: fixture.refetch,
    };
    view.rerender(
      <TaskWriteBackSection taskId="task-1" taskCreatedAt={createdAt} />,
    );
    expect(screen.getByText('Succeeded')).toBeTruthy();
    fixture.result = { isError: true, refetch: fixture.refetch };
    view.rerender(
      <TaskWriteBackSection taskId="task-1" taskCreatedAt={createdAt} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(fixture.refetch).toHaveBeenCalledOnce();
  });

  test('does not render a prior Task incarnation as current history', async () => {
    fixture.result.data.entries = [entry({ taskCreatedAt: 'older-task' })];
    render(<TaskWriteBackSection taskId="task-1" taskCreatedAt={createdAt} />);
    await openSection();
    expect(screen.getByText('Write-back history unavailable')).toBeTruthy();
    expect(screen.queryByText('Delivery was refused.')).toBeNull();
  });
});
