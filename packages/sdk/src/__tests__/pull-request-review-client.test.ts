import { beforeEach, expect, test, vi } from 'vitest';

const transport = vi.hoisted(() => ({ getJson: vi.fn(), mutateJson: vi.fn() }));
// Only the transport is replaced: the clients read bodies and build their
// refusals with the real helpers.
vi.mock('../client/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../client/http')>()),
  ...transport,
}));

import {
  getPullRequestCheckDetails,
  getPullRequestGuide,
  getPullRequestGuideStatus,
  getPullRequestReview,
  submitPullRequestReview,
  writePullRequestGuide,
} from '../client/pull-request-review';

const target = {
  provider: 'gitlab',
  host: 'forge.test',
  owner: 'group/nested',
  repository: 'repo',
  ref: '17',
  project: 'my project',
  repositoryRootHint: '/private/worktree',
};
const options = {
  requestScope: { apiBase: 'http://station.test', authorityKey: 'owner' },
};
const sha = 'a'.repeat(40);
const snapshot = {
  pullRequest: {
    provider: target.provider,
    host: target.host,
    repository: { owner: target.owner, name: target.repository },
    ref: target.ref,
  },
  headSha: sha,
  baseSha: 'b'.repeat(40),
  discussion: [],
  diff: { state: 'available', patch: '', completeness: 'provider-output' },
};
const response = (data: unknown) =>
  new Response(JSON.stringify({ success: true, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
test('binds a job log page to the requested authority, job and head', async () => {
  const query = { jobId: '123', headSha: sha, page: 1 };
  const data = {
    ...query,
    log: 'failed',
    failedSteps: ['Build'],
    earlier: false,
  };
  transport.getJson
    .mockResolvedValueOnce(response({ available: true, data }))
    .mockResolvedValueOnce(
      response({ available: true, data: { ...data, jobId: '444' } }),
    );
  expect(
    await getPullRequestCheckDetails(
      'http://station.test',
      target,
      query,
      options,
    ),
  ).toEqual(data);
  expect(transport.getJson).toHaveBeenCalledWith(
    expect.stringContaining(`&part=checks&job=123&head=${sha}&page=1`),
    options,
  );
  await expect(
    getPullRequestCheckDetails('http://station.test', target, query, options),
  ).rejects.toThrow('unavailable');
});
beforeEach(() => vi.resetAllMocks());
test('section reads preserve authority and reject another section while accepting older complete responses', async () => {
  transport.getJson
    .mockResolvedValueOnce(
      response({
        available: true,
        data: { ...snapshot, part: 'conversation' },
      }),
    )
    .mockResolvedValueOnce(response({ available: true, data: snapshot }));
  await expect(
    getPullRequestReview('http://station.test', target, options, 'checks'),
  ).rejects.toThrow('different or incomplete');
  expect(transport.getJson).toHaveBeenCalledWith(
    expect.stringContaining('&part=checks'),
    options,
  );
  expect(
    (
      await getPullRequestReview(
        'http://station.test',
        target,
        options,
        'checks',
      )
    ).data,
  ).toEqual(snapshot);
});

test('encodes every exact identity segment and forwards captured authority', async () => {
  transport.getJson.mockResolvedValue(
    response({ available: true, data: snapshot }),
  );
  await getPullRequestReview('http://station.test', target, options);
  expect(transport.getJson).toHaveBeenCalledWith(
    'http://station.test/api/pull-requests/gitlab/forge.test/group%2Fnested/repo/17/review?project=my+project&workingDirectory=%2Fprivate%2Fworktree',
    options,
  );
});
test.each(['host', 'ref', 'provider'])(
  'refuses a response for a different %s',
  async (field) => {
    transport.getJson.mockResolvedValue(
      response({
        available: true,
        data: {
          ...snapshot,
          pullRequest: { ...snapshot.pullRequest, [field]: 'different' },
        },
      }),
    );
    await expect(
      getPullRequestReview('http://station.test', target, options),
    ).rejects.toThrow('different or incomplete target');
  },
);
test('forwards exact revision and refuses a mismatched approval acknowledgement', async () => {
  transport.mutateJson.mockResolvedValue(
    response({
      available: true,
      data: {
        status: 'confirmed',
        actor: 'operator',
        nativeId: '1',
        headSha: 'c'.repeat(40),
      },
    }),
  );
  const input = { action: 'approve' as const, expectedHeadSha: sha };
  await expect(
    submitPullRequestReview('http://station.test', target, input, options),
  ).rejects.toThrow('acknowledgement');
  expect(transport.mutateJson).toHaveBeenCalledWith(
    expect.stringContaining('/17/review?'),
    'POST',
    options,
    input,
  );
});
test('retains provider uncertainty without retrying a write', async () => {
  const result = {
    available: true,
    data: { status: 'indeterminate', reason: 'Response lost' },
  };
  transport.mutateJson.mockResolvedValue(response(result));
  await expect(
    submitPullRequestReview(
      'http://station.test',
      target,
      { action: 'comment', expectedHeadSha: sha, body: 'Check this' },
      options,
    ),
  ).resolves.toEqual(result);
  expect(transport.mutateJson).toHaveBeenCalledOnce();
});
test('a refusal shows the server reason instead of "refresh"', async () => {
  transport.getJson.mockResolvedValue(
    new Response(
      JSON.stringify({
        success: false,
        error: 'Checkout forge host is ambiguous or unsupported',
      }),
      { status: 404, headers: { 'content-type': 'application/json' } },
    ),
  );
  await expect(
    getPullRequestReview('http://station.test', target, options),
  ).rejects.toThrow(
    'Pull request review unavailable: Checkout forge host is ambiguous or unsupported.',
  );
});
test('owner and repository compare case-insensitively; another repository is still refused', async () => {
  transport.getJson.mockResolvedValue(
    response({
      available: true,
      data: {
        ...snapshot,
        pullRequest: {
          ...snapshot.pullRequest,
          repository: { owner: 'Group/Nested', name: 'REPO' },
        },
      },
    }),
  );
  await expect(
    getPullRequestReview('http://station.test', target, options),
  ).resolves.toMatchObject({ available: true });
  transport.getJson.mockResolvedValue(
    response({
      available: true,
      data: {
        ...snapshot,
        pullRequest: {
          ...snapshot.pullRequest,
          repository: { owner: 'group/nested', name: 'other' },
        },
      },
    }),
  );
  await expect(
    getPullRequestReview('http://station.test', target, options),
  ).rejects.toThrow('different or incomplete target');
});

test('guide client preserves target encoding and request authority for reads and generation', async () => {
  const result = {
    enabled: true,
    guide: null,
    run: null,
    currentHeadSha: sha,
    excerptContents: [],
  };
  transport.getJson.mockResolvedValue(response(result));
  expect(
    await getPullRequestGuide('http://station.test', target, options),
  ).toEqual(result);
  expect(transport.getJson).toHaveBeenCalledWith(
    'http://station.test/api/pull-requests/gitlab/forge.test/group%2Fnested/repo/17/guide?project=my+project&workingDirectory=%2Fprivate%2Fworktree',
    options,
  );
  transport.mutateJson.mockResolvedValue(response(result));
  await writePullRequestGuide('http://station.test', target, options);
  expect(transport.mutateJson).toHaveBeenCalledWith(
    expect.stringContaining('/17/guide?'),
    'POST',
    options,
    {},
  );
});

test('guide clients distinguish cheap status and explicit forced rewrite', async () => {
  transport.getJson.mockResolvedValue(response({ enabled: true, run: null }));
  await getPullRequestGuideStatus('http://station.test', target, options);
  expect(transport.getJson).toHaveBeenCalledWith(
    expect.stringContaining('&status=1'),
    options,
  );
  transport.mutateJson.mockResolvedValue(
    response({
      enabled: true,
      guide: null,
      run: null,
      currentHeadSha: sha,
      excerptContents: [],
    }),
  );
  await writePullRequestGuide('http://station.test', target, options, {
    force: true,
  });
  expect(transport.mutateJson).toHaveBeenCalledWith(
    expect.stringContaining('/17/guide?'),
    'POST',
    options,
    { force: true },
  );
});
