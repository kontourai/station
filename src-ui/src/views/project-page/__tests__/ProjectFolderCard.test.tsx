/** @vitest-environment jsdom */
import {
  _setApiBase,
  setClientCredentialResolver,
} from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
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
      onChange={() => {}}
    />
  );
}

function mount(status: number, body: object) {
  _setApiBase('https://station.example.test');
  const request = vi.fn(async (input: RequestInfo | URL) => {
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

test('the operator Folder card shows the branch, Changes and workspace mode after a successful read', async () => {
  mount(200, {
    success: true,
    data: { isRepo: true, branch: 'main', changes: ['a', 'b'] },
  });
  expect(await screen.findByText('2 files changed')).toBeTruthy();
  expect(screen.getByText('main')).toBeTruthy();
  expect(screen.getByText('The current checkout')).toBeTruthy();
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
