import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ useApiQuery: vi.fn() }));

vi.mock('../query-core', () => ({
  useApiMutation: vi.fn(),
  useApiQuery: mocks.useApiQuery,
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ getQueryState: () => undefined }),
}));

vi.mock('../api', () => ({ _getApiBase: async () => 'https://station.test' }));
vi.mock('../client/http', () => ({ authenticatedFetch: vi.fn() }));

import { authenticatedFetch } from '../client/http';
import { useApiMutation } from '../query-core';
import {
  useApprovePullRequestMutation,
  useMergePullRequestMutation,
  useOpenPullRequestMutation,
  usePullRequestContextQuery,
  usePullRequestQuery,
} from '../query-domains/pullRequests';

describe('usePullRequestQuery', () => {
  beforeEach(() => {
    mocks.useApiQuery.mockReset();
  });

  test.each([
    ['', 'ghe.example.com', 'owner', 'repo', '12'],
    ['github', '', 'owner', 'repo', '12'],
    ['github', 'ghe.example.com', '', 'repo', '12'],
    ['github', 'ghe.example.com', 'owner', '', '12'],
    ['github', 'ghe.example.com', 'owner', 'repo', ''],
  ])(
    'stays disabled with an incomplete repository identity',
    (provider, host, owner, repo, ref) => {
      usePullRequestQuery(provider, host, owner, repo, ref, {
        project: 'project',
      });

      expect(mocks.useApiQuery.mock.calls[0]?.[2]).toMatchObject({
        enabled: false,
      });
    },
  );

  test('enables with a complete repository identity and project', () => {
    usePullRequestQuery('github', 'ghe.example.com', 'owner', 'repo', '12', {
      project: 'project',
    });

    expect(mocks.useApiQuery.mock.calls[0]?.[2]).toMatchObject({
      enabled: true,
    });
  });

  test('keys context resolution by the requested working directory', () => {
    usePullRequestContextQuery({
      project: 'project',
      workingDirectory: '/repos/a',
    });
    usePullRequestContextQuery({
      project: 'project',
      workingDirectory: '/repos/b',
    });

    expect(mocks.useApiQuery.mock.calls[0]?.[0]).toEqual([
      'pull-request-context',
      'project',
      '',
      '/repos/a',
    ]);
    expect(mocks.useApiQuery.mock.calls[1]?.[0]).toEqual([
      'pull-request-context',
      'project',
      '',
      '/repos/b',
    ]);
  });
});

test('opens a subgroup PR in its chat and refreshes linked rows', async () => {
  vi.mocked(useApiMutation).mockClear();
  vi.mocked(authenticatedFetch).mockResolvedValueOnce(
    Response.json({
      success: true,
      data: { available: true, linkStatus: 'linked' },
    }),
  );
  useOpenPullRequestMutation('gitlab', 'forge.test', 'team/subgroup', 'app', {
    project: 'p',
    thread: 's',
  });
  const [mutate, options] = vi.mocked(useApiMutation).mock.calls[0]!;
  await expect(mutate({ title: 'New PR' })).resolves.toMatchObject({
    linkStatus: 'linked',
  });
  expect(authenticatedFetch).toHaveBeenCalledWith(
    'https://station.test/api/pull-requests/gitlab/forge.test/team%2Fsubgroup/app/open?project=p&thread=s',
    expect.objectContaining({ method: 'POST' }),
  );
  expect(options?.invalidateKeys).toContainEqual([
    'conversation-pull-request-links',
  ]);
});

test('a merge invalidates every Task board’s pull request facts', () => {
  vi.mocked(useApiMutation).mockReset();
  useMergePullRequestMutation('github', 'github.com', 'acme', 'app', '7', {
    project: 'demo',
  });
  const keys = vi.mocked(useApiMutation).mock.calls[0]?.[1]?.invalidateKeys;
  // The prefix of `taskQueries.pullRequestFacts(projectId)`, so it matches
  // every Project's facts query.
  expect(keys).toContainEqual(['task-pull-request-facts']);
});

test.each([
  [
    'open',
    () =>
      useOpenPullRequestMutation('github', 'github.com', 'acme', 'app', {
        project: 'demo',
      }),
  ],
  [
    'approve',
    () =>
      useApprovePullRequestMutation(
        'github',
        'github.com',
        'acme',
        'app',
        '7',
        { project: 'demo' },
      ),
  ],
  [
    'merge',
    () =>
      useMergePullRequestMutation('github', 'github.com', 'acme', 'app', '7', {
        project: 'demo',
      }),
  ],
])('%s invalidates both checkout list caches', (_action, mutation) => {
  vi.mocked(useApiMutation).mockClear();
  mutation();
  expect(vi.mocked(useApiMutation).mock.calls[0]?.[1]?.invalidateKeys).toEqual(
    expect.arrayContaining([
      ['checkout-pull-requests'],
      ['checkout-pull-request-page', 'demo'],
    ]),
  );
});
