import { describe, expect, test, vi } from 'vitest';
import type { FeaturePreviewSelector } from '../../../services/feature-previews/feature-preview-registry.js';
import {
  PULL_REQUEST_REFERENCE_RECENT_LIMIT,
  PULL_REQUEST_REFERENCE_SEARCH_LIMIT,
  PULL_REQUEST_REFERENCE_TTL_MS,
  PullRequestReferenceReads,
} from '../../../services/pull-requests/pull-request-reference-reads.js';
import { createPullRequestRoutes } from '../pull-request-routes.js';

const caps = {
  list: true,
  detail: true,
  open: true,
  comment: true,
  approve: true,
  merge: true,
  autoMerge: true,
};
const availability = {
  available: true,
  effectiveCapabilities: caps,
  effectiveMergeMethods: ['merge'] as const,
  mergeMethodsSource: 'provider-default' as const,
};
const checkout = {
  repository: {
    owner: 'kontourai',
    name: 'station',
    remote: 'https://github.com/kontourai/station.git',
  },
  workingDirectory: '/checkout',
};
const pullRequest = (ref: string, title: string, extra = {}) => ({
  provider: 'github',
  host: 'github.com',
  ref,
  url: `https://github.com/kontourai/station/pull/${ref}`,
  repository: { owner: 'kontourai', name: 'station' },
  title,
  body: 'private body',
  state: 'OPEN',
  author: { login: 'casey' },
  sourceBranch: 'feature',
  targetBranch: 'main',
  commits: 3,
  reviewStatus: 'NONE',
  comments: 0,
  nativeId: `n${ref}`,
  mergeability: 'unknown' as const,
  ...extra,
});

function harness(
  options: {
    enabled?: boolean;
    current?: () => boolean;
    resolution?: unknown;
    search?: boolean;
    providers?: 'none';
  } = {},
) {
  let now = 1_000;
  let enabled = options.enabled ?? true;
  const preview: FeaturePreviewSelector = {
    select: (branches) => (enabled ? branches.enabled() : branches.disabled()),
  };
  const provider: any = {
    id: 'github',
    displayName: 'GitHub',
    canServeHost: (host: string) => host.toLowerCase() === 'github.com',
    getHost: () => 'GitHub.com',
    offeredCapabilities: caps,
    offeredMergeMethods: ['merge'],
    listPullRequests: vi.fn(async () => ({
      ...availability,
      data: [pullRequest('9', 'Fallback')],
    })),
    getPullRequest: vi.fn(async (_context: unknown, ref: string) =>
      ref === '404'
        ? {
            ...availability,
            available: false,
            reason: 'GitHub CLI request failed',
          }
        : { ...availability, data: pullRequest(ref, `Exact ${ref}`) },
    ),
    ...(options.search === false
      ? {}
      : {
          listPullRequestReferences: vi.fn(
            async (_context: unknown, query: { search?: string }) => ({
              ...availability,
              data: query.search
                ? [pullRequest('3', `Found ${query.search}`)]
                : [
                    pullRequest('12', 'Recent', { draft: true }),
                    pullRequest('11', 'Older'),
                    { ...pullRequest('0', 'Bad ref') },
                    { ...pullRequest('8', 'Bad url'), url: 'javascript:x' },
                  ],
            }),
          ),
        }),
  };
  const context = vi.fn(
    async () =>
      options.resolution ?? {
        available: true,
        context: checkout,
      },
  );
  const reads = new PullRequestReferenceReads({ now: () => now });
  const app = createPullRequestRoutes(
    () => (options.providers === 'none' ? [] : [provider]),
    context,
    {
      operatorIdentityForRequest: () => 'operator',
      isRequestPrincipalCurrent: () => options.current?.() ?? true,
      references: { preview, reads },
    },
  );
  const get = async (query = '') => {
    const response = await app.request(
      `/references?project=station&thread=s1${query}`,
    );
    return { status: response.status, body: (await response.json()) as any };
  };
  return {
    get,
    provider,
    context,
    advance: (ms: number) => {
      now += ms;
    },
    setEnabled: (value: boolean) => {
      enabled = value;
    },
  };
}

describe('GET /api/pull-requests/references', () => {
  test('refuses with the typed preview refusal while off, before any read', async () => {
    const h = harness({ enabled: false });
    const response = await h.get();
    expect(response).toEqual({
      status: 404,
      body: {
        success: false,
        error:
          'Enable Pull request references in Settings → Advanced → Feature previews.',
        code: 'feature_preview_disabled',
        previewId: 'pull-request-references',
        settingsPath:
          '/settings?view=feature-previews&highlight=feature-previews',
      },
    });
    expect(h.context).not.toHaveBeenCalled();
    expect(h.provider.listPullRequestReferences).not.toHaveBeenCalled();

    // A choice change after composition takes effect on the next request.
    h.setEnabled(true);
    expect((await h.get()).status).toBe(200);
  });

  test('refuses a caller whose access is no longer current', async () => {
    const h = harness({ current: () => false });
    expect(await h.get()).toEqual({
      status: 403,
      body: { success: false, error: 'Station access changed' },
    });
    expect(h.context).not.toHaveBeenCalled();
  });

  test('refuses access that changes while the forge answers', async () => {
    let current = true;
    const h = harness({ current: () => current });
    h.provider.listPullRequestReferences.mockImplementationOnce(async () => {
      current = false;
      return { ...availability, data: [pullRequest('1', 'Secret')] };
    });
    const response = await h.get();
    expect(response.status).toBe(403);
    expect(JSON.stringify(response.body)).not.toContain('Secret');
  });

  test('passes the context refusal through (unreadable Session, no repository)', async () => {
    const refused = harness({
      resolution: { available: false, reason: 'Session is unavailable' },
    });
    expect((await refused.get()).body).toEqual({
      success: true,
      data: { available: false, reason: 'Session is unavailable' },
    });
    expect(refused.provider.listPullRequestReferences).not.toHaveBeenCalled();
    const local = harness({
      resolution: {
        available: false,
        reason: 'No remote',
        cause: 'no-remote',
      },
    });
    expect((await local.get()).body.data).toEqual({
      available: false,
      reason: 'No remote',
      cause: 'no-remote',
    });
    expect(refused.context).toHaveBeenCalledWith(expect.anything(), {
      requireBranchState: false,
    });
  });

  test('says when no provider serves the repository', async () => {
    const h = harness({ providers: 'none' });
    expect((await h.get()).body.data).toEqual({
      available: false,
      reason: 'No pull request provider serves this repository',
      cause: 'no-provider',
    });
  });

  test.each([
    ['&ref=0', 'Invalid pull request number'],
    ['&ref=12a', 'Invalid pull request number'],
    ['&ref=12345678901', 'Invalid pull request number'],
    ['&q=', 'Invalid search'],
    [`&q=${'x'.repeat(101)}`, 'Invalid search'],
    ['&q=abc&ref=1', 'Search by number or by text, not both'],
  ])('rejects %s', async (query, error) => {
    const h = harness();
    expect(await h.get(query)).toEqual({
      status: 400,
      body: { success: false, error },
    });
    expect(h.context).not.toHaveBeenCalled();
  });

  test('lists a bounded recent page projected to identity, reused briefly', async () => {
    const h = harness();
    const first = await h.get();
    expect(first.body.data).toEqual({
      available: true,
      provider: 'github',
      providerLabel: 'GitHub',
      host: 'github.com',
      repository: { owner: 'kontourai', name: 'station' },
      pullRequests: [
        {
          provider: 'github',
          host: 'github.com',
          repository: { owner: 'kontourai', name: 'station' },
          ref: '12',
          title: 'Recent',
          state: 'OPEN',
          url: 'https://github.com/kontourai/station/pull/12',
          draft: true,
          author: 'casey',
        },
        {
          provider: 'github',
          host: 'github.com',
          repository: { owner: 'kontourai', name: 'station' },
          ref: '11',
          title: 'Older',
          state: 'OPEN',
          url: 'https://github.com/kontourai/station/pull/11',
          author: 'casey',
        },
      ],
    });
    expect(JSON.stringify(first.body)).not.toContain('private body');
    expect(h.provider.listPullRequestReferences).toHaveBeenCalledWith(
      checkout,
      { limit: PULL_REQUEST_REFERENCE_RECENT_LIMIT },
    );

    await Promise.all([h.get(), h.get()]);
    expect(h.provider.listPullRequestReferences).toHaveBeenCalledTimes(1);
    // Every request is still admitted on its own.
    expect(h.context).toHaveBeenCalledTimes(3);

    h.advance(PULL_REQUEST_REFERENCE_TTL_MS);
    await h.get();
    expect(h.provider.listPullRequestReferences).toHaveBeenCalledTimes(2);
  });

  test('never remembers a failed or unavailable forge read', async () => {
    const h = harness();
    h.provider.listPullRequestReferences
      .mockRejectedValueOnce(new Error('gh exploded'))
      .mockResolvedValueOnce({
        ...availability,
        available: false,
        reason: 'GitHub CLI is not signed in',
      });
    expect((await h.get()).body.data).toEqual({
      available: false,
      reason: 'The forge read failed.',
    });
    expect((await h.get()).body.data).toEqual({
      available: false,
      reason: 'GitHub CLI is not signed in',
    });
    expect((await h.get()).body.data.pullRequests).toHaveLength(2);
    expect(h.provider.listPullRequestReferences).toHaveBeenCalledTimes(3);
  });

  test('searches through the provider with a bounded limit', async () => {
    const h = harness();
    const response = await h.get('&q=%20login%20');
    expect(response.body.data.pullRequests.map((p: any) => p.title)).toEqual([
      'Found login',
    ]);
    expect(h.provider.listPullRequestReferences).toHaveBeenCalledWith(
      checkout,
      { search: 'login', limit: PULL_REQUEST_REFERENCE_SEARCH_LIMIT },
    );
    await h.get('&q=LOGIN');
    expect(h.provider.listPullRequestReferences).toHaveBeenCalledTimes(1);
  });

  test('a provider without a reference read falls back to its list and says search is unsupported', async () => {
    const h = harness({ search: false });
    const response = await h.get('&q=login');
    expect(response.body.data).toMatchObject({
      searchUnsupported: true,
      pullRequests: [{ ref: '9', title: 'Fallback' }],
    });
    expect(h.provider.listPullRequests).toHaveBeenCalledWith(checkout, {
      state: 'ALL',
      limit: PULL_REQUEST_REFERENCE_RECENT_LIMIT,
    });
  });

  test('an exact number comes from the remembered list, else one detail read', async () => {
    const h = harness();
    await h.get();
    expect((await h.get('&ref=11')).body.data.pullRequests).toMatchObject([
      { ref: '11', title: 'Older' },
    ]);
    expect(h.provider.getPullRequest).not.toHaveBeenCalled();

    expect((await h.get('&ref=4242')).body.data.pullRequests).toMatchObject([
      { ref: '4242', title: 'Exact 4242' },
    ]);
    expect(h.provider.getPullRequest).toHaveBeenCalledWith(checkout, '4242');

    expect((await h.get('&ref=404')).body.data).toMatchObject({
      available: true,
      pullRequests: [],
    });
    await h.get('&ref=404');
    // An unknown number is not remembered.
    expect(
      h.provider.getPullRequest.mock.calls.filter(
        ([, ref]: [unknown, string]) => ref === '404',
      ),
    ).toHaveLength(2);
  });
});

describe('PullRequestReferenceReads bounds', () => {
  test('forgets the oldest read beyond its entry limit', async () => {
    const reads = new PullRequestReferenceReads({ maxEntries: 2 });
    const provider: any = {
      id: 'github',
      getHost: () => 'github.com',
      listPullRequestReferences: vi.fn(async () => ({
        ...availability,
        data: [],
      })),
    };
    for (const search of ['a', 'b', 'c'])
      await reads.search(provider, checkout, search);
    await reads.search(provider, checkout, 'c');
    expect(provider.listPullRequestReferences).toHaveBeenCalledTimes(3);
    await reads.search(provider, checkout, 'a');
    expect(provider.listPullRequestReferences).toHaveBeenCalledTimes(4);
  });
});
