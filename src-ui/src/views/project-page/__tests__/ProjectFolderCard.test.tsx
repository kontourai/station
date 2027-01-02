/** @vitest-environment jsdom */
import {
  _setApiBase,
  setClientCredentialResolver,
} from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useGitStatus } from '../../../hooks/useGitStatus';
import { ProjectFolderCard } from '../ProjectFolderCard';

vi.mock('../../../contexts/ConfigContext', () => ({ useConfig: () => ({}) }));
const project = {
  id: 'docs',
  slug: 'docs',
  name: 'Docs Site',
  workingDirectory: '/fixture/docs',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

afterEach(() => {
  _setApiBase('');
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
  cleanup();
});

function ReadFolder() {
  const read = useGitStatus(project.slug, project.workingDirectory);
  return (
    <ProjectFolderCard
      project={project}
      status={read.isError ? undefined : read.data}
      statusPending={read.isLoading}
      onChange={() => {}}
    />
  );
}

function mount(status: number, body: object, gate?: Promise<void>) {
  _setApiBase('https://station.example.test');
  const request = vi.fn(async (input: RequestInfo | URL) => {
    await gate;
    const url = new URL(
      input instanceof Request ? input.url : input.toString(),
    );
    expect(url.pathname).toBe('/api/coding/git/status');
    expect(url.searchParams.get('projectSlug')).toBe('docs');
    return Response.json(body, { status });
  });
  setClientCredentialResolver(() => ({
    origin: 'https://station.example.test',
    transport: request,
  }));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <ReadFolder />
    </QueryClientProvider>,
  );
  return { client, request };
}

test('the Folder card offers Change without a folder and shows the chosen path while Git loads', () => {
  const onChange = vi.fn();
  const { rerender } = render(
    <ProjectFolderCard
      project={{ ...project, workingDirectory: '' }}
      status={undefined}
      onChange={onChange}
    />,
  );
  expect(screen.getByText('Choose a folder')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Change' }));
  expect(onChange).toHaveBeenCalledTimes(1);

  rerender(
    <ProjectFolderCard
      project={project}
      status={undefined}
      statusPending
      onChange={onChange}
    />,
  );
  expect(screen.getByText(project.workingDirectory)).toBeTruthy();
  expect(screen.queryByText('Choose a folder')).toBeNull();
  expect(screen.queryByText('No changes')).toBeNull();
});

test('the operator Folder card shows the branch, Changes and workspace mode after a successful read', async () => {
  mount(200, {
    success: true,
    data: { isRepo: true, branch: 'main', changes: ['a', 'b'] },
  });
  expect(await screen.findByText('2 files changed')).toBeTruthy();
  expect(screen.getByText('main')).toBeTruthy();
  expect(screen.getByText('the folder')).toBeTruthy();
});

test.each([403, 409])(
  'a git status refusal with HTTP %s shows no Changes or zero count',
  async (status) => {
    const { client, request } = mount(status, {
      success: false,
      error: 'This Project has no working directory',
      code: 'no-working-directory',
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.getByText('/fixture/docs')).toBeTruthy();
    expect(screen.queryByText('Changes', { exact: true })).toBeNull();
    expect(screen.queryByText('No changes')).toBeNull();
    expect(screen.queryByText('0 files changed')).toBeNull();
  },
);

test('while git status is read, Branch and Changes hold their lines and then show what it answered', async () => {
  let answer = () => {};
  const gate = new Promise<void>((resolve) => {
    answer = resolve;
  });
  mount(
    200,
    { success: true, data: { isRepo: true, branch: 'main', changes: ['a'] } },
    gate,
  );
  // The rows the answer fills are already there, so Chats use and the cards
  // below it do not move when it lands.
  expect(screen.getByText('Branch', { exact: true })).toBeTruthy();
  expect(screen.getByText('Changes', { exact: true })).toBeTruthy();
  expect(screen.getAllByText('Checking')).toHaveLength(2);
  answer();
  expect(await screen.findByText('1 file changed')).toBeTruthy();
  expect(screen.getByText('main')).toBeTruthy();
  expect(screen.queryByText('Checking')).toBeNull();
});

test('a repository that uses jj is called one, not a branch of that name', async () => {
  mount(200, {
    success: true,
    data: {
      isRepo: true,
      branch: 'HEAD',
      versionControl: 'jj',
      changes: ['a'],
    },
  });
  const heading = await screen.findByText('Repository');
  expect(heading.nextElementSibling?.textContent).toBe('jj');
  expect(screen.queryByText('Branch')).toBeNull();
  expect(screen.queryByText('HEAD')).toBeNull();
});
