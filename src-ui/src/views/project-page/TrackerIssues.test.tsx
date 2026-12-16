/** @vitest-environment jsdom */

import type { TrackerCommand } from '@kontourai/station-contracts/work-item-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  trackerLabel,
  trackerUrl,
} from '../work-follow-up/work-follow-up-model';
import { IssueTrackerButton } from './IssueTrackerButton';

const send = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  mutateJson: send,
}));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://host.test',
    authorityKey: 'person',
    isCurrent: () => true,
  }),
}));
afterEach(() => {
  cleanup();
  send.mockReset();
});
const account = {
  actor: 'Ada',
  owner: 'acme',
  board: 'ENG',
  states: [],
  statuses: {},
  comments: false,
  account: 'account-id',
};
const issue = {
  ref: 'linear:acme/ENG-1',
  url: 'https://linear.app/acme/issue/ENG-1',
  title: 'Something to do',
  status: 'Todo',
  body: '## Details\n\n![External](https://example.org/media.png)',
  assignees: ['Ben'],
};
const ok = (data: unknown) => Response.json({ success: true, data });
function view(taskId?: string) {
  const onOpen = vi.fn();
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <IssueTrackerButton
        slug="demo"
        initial={taskId ? 'linear' : undefined}
        taskId={taskId}
        onOpen={onOpen}
      />
    </QueryClientProvider>,
  );
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole('button', { name: taskId ? 'Review issue' : 'Trackers' }),
  );
  return { client, onOpen };
}
test('connects read-only, previews the issue and confirms import into the selected Project', async () => {
  send.mockImplementation(
    async (
      url: string,
      _method: string,
      _scope: unknown,
      command: TrackerCommand,
    ) => {
      expect(url).toBe(
        `https://host.test/api/projects/demo/work-items/tracker${command.op === 'connect' ? '/account' : ''}`,
      );
      switch (command.op) {
        case 'account':
          return ok({});
        case 'connect':
          return ok({ account });
        case 'preview':
          return ok({ account, issue, review: 'version' });
        case 'import':
          return ok({ task: { id: 't1', briefSaved: true } });
        default:
          throw Error('unexpected operation');
      }
    },
  );
  const { client, onOpen } = view();
  fireEvent.click(await screen.findByText('Linear'));
  for (const [label, value] of [
    ['Workspace slug', 'acme'],
    ['Team key', 'ENG'],
    ['Personal API key', 'private-test-key'],
  ]) {
    fireEvent.change(await screen.findByLabelText(label), {
      target: { value },
    });
  }
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  fireEvent.change(await screen.findByLabelText('Issue key, URL or title'), {
    target: { value: issue.url },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Find' }));
  expect(await screen.findByText(/No change will be sent/)).toBeTruthy();
  expect(await screen.findByRole('heading', { name: 'Details' })).toBeTruthy();
  expect(screen.queryByRole('img', { name: 'External' })).toBeNull();
  expect(onOpen).not.toHaveBeenCalled();
  expect(send.mock.calls.map((call) => call[3].op)).toEqual([
    'account',
    'connect',
    'preview',
  ]);
  expect(client.getMutationCache().getAll()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Add Task' }));
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith('t1'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(send.mock.calls.at(-1)?.[3]).toEqual({
    op: 'import',
    provider: 'linear',
    issue: issue.ref,
    review: 'version',
  });
});

test('saves a distinct tracker state for each supported Task status', async () => {
  const states = [
    { id: '1', name: 'Backlog' },
    { id: '2', name: 'Selected' },
    { id: '3', name: 'Peer review' },
    { id: '4', name: 'QA' },
    { id: '5', name: 'Resolved' },
    { id: '6', name: 'Started' },
    { id: '7', name: 'Waiting' },
  ];
  send.mockImplementation(async () => ok({ account: { ...account, states } }));
  view();
  fireEvent.click(await screen.findByText('Linear'));
  fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
  for (const [name, value] of [
    ['To do', '1'],
    ['Ready', '2'],
    ['In review', '3'],
    ['Verification', '4'],
    ['Done', '5'],
    ['In progress', '6'],
    ['Blocked', '7'],
  ] as const) {
    fireEvent.change(screen.getByRole('combobox', { name }), {
      target: { value },
    });
  }
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('button', { name: 'Settings' });
  expect(send.mock.calls.at(-1)?.[3]).toMatchObject({
    op: 'configure',
    provider: 'linear',
    account: account.account,
    statuses: {
      todo: '1',
      ready: '2',
      review: '3',
      verification: '4',
      done: '5',
      in_progress: '6',
      blocked: '7',
    },
  });
});

test('shows a reviewed retry once and prevents an uncertain repeat', async () => {
  let posted = false;
  send.mockImplementation(
    async (
      _url: string,
      _method: string,
      _scope: unknown,
      c: TrackerCommand,
    ) => {
      if (c.op === 'send') {
        posted = true;
        return ok({ message: 'Delivery uncertain.' });
      }
      return ok({
        account: { ...account, comments: true },
        issue,
        review: 'v1',
        actions: [
          {
            id: 'link',
            label: 'Task link',
            text: 'https://host.test/tasks/t',
            state: posted ? 'pending' : 'failed',
          },
        ],
      });
    },
  );
  view('t');
  fireEvent.click(await screen.findByRole('button', { name: /Check issue/ }));
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(posted).toBe(false);
  fireEvent.click(retry);
  expect(await screen.findByText('Check delivery on the issue')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(send.mock.calls[1]?.[3]).toEqual({
    op: 'send',
    provider: 'linear',
    taskId: 't',
    action: 'link',
    review: 'v1',
  });
});
test('work map links use scoped canonical references', () => {
  expect(trackerLabel(issue.ref)).toBe('Linear · ENG-1');
  expect(trackerUrl('jira:acme.atlassian.net/ABC-2')).toBe(
    'https://acme.atlassian.net/browse/ABC-2',
  );
  expect(trackerUrl('jira:acme.example/ABC-2')).toBeUndefined();
});

test('a failed lookup offers recovery without exposing upstream diagnostics', async () => {
  send.mockResolvedValueOnce(
    Response.json(
      { success: false, error: 'sensitive-provider-diagnostic' },
      { status: 422 },
    ),
  );
  view('t');
  fireEvent.click(await screen.findByRole('button', { name: /Check issue/ }));
  expect(await screen.findByText(/Check the issue key and board/)).toBeTruthy();
  expect(screen.queryByText(/sensitive-provider-diagnostic/)).toBeNull();
});
