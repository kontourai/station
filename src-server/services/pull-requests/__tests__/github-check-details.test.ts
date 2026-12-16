import { expect, test, vi } from 'vitest';
import { GitHubPullRequestProvider } from '../github-pull-request-provider.js';
import recorded from './fixtures/github-feedback-observation.json' with {
  type: 'json',
};

const context = {
  repository: {
    owner: 'acme',
    name: 'widgets',
    remote: 'https://github.com/acme/widgets.git',
  },
  workingDirectory: '/checkout',
  branch: 'feature',
  baseRef: 'main',
};
const headSha = recorded.data.repository.pullRequest.headRefOid;
const query = { headSha, jobId: '2001', page: 0 };
function fixture(scenario = '') {
  const answer = structuredClone(recorded);
  const first =
    answer.data.repository.pullRequest.commits.nodes[0].commit.statusCheckRollup
      .contexts.nodes[0];
  Object.assign(first.checkSuite!.workflowRun, { databaseId: '1001' });
  if (scenario === 'offsite')
    first.detailsUrl =
      'https://elsewhere.test/acme/widgets/actions/runs/1001/job/2001';
  const transport = vi.fn(async (args: string[]) => {
    if (args[0] !== 'api') return { stdout: '' };
    if (args[1] === 'graphql') return { stdout: JSON.stringify(answer) };
    const path = args.at(-1)!;
    const json = (value: unknown) => ({ stdout: JSON.stringify(value) });
    if (path === 'repos/acme/widgets/actions/jobs/2001')
      return json({
        id: 2001,
        status: 'completed',
        run_id: scenario === 'other run' ? 1002 : 1001,
        html_url: first.detailsUrl,
        head_sha: scenario === 'old' ? 'b'.repeat(40) : headSha,
        name: 'unit-tests',
        steps: [{ name: 'Test', conclusion: 'failure' }],
      });
    if (path === 'repos/acme/widgets/actions/jobs/2001/logs') {
      if (scenario === 'log failed') throw Error('private stderr');
      return {
        stdout: `start${'x'.repeat(12000)}\u001b[31merror\u001b[0m`,
      };
    }
    if (path === 'repos/acme/widgets/actions/runs/1001')
      return json({
        id: 1001,
        head_sha: headSha,
        head_repository: { full_name: 'acme/widgets' },
        event: scenario === 'merge ref' ? 'pull_request' : 'push',
        path: '.github/workflows/ci.yml',
      });
    if (
      path ===
      `repos/acme/widgets/contents/.github/workflows/ci.yml?ref=${headSha}`
    )
      return json({
        encoding: 'base64',
        content: Buffer.from(
          'jobs:\n  build: {}\n  unit-tests: {needs: build}' +
            (scenario === 'ambiguous' ? '\n  other: {name: unit-tests}' : ''),
        ).toString('base64'),
      });
    throw Error(`Unexpected call ${path}`);
  });
  return { provider: new GitHubPullRequestProvider(transport), transport };
}
test('verifies the PR job and returns steps, direct dependencies and bounded pages only on request', async () => {
  const { provider, transport } = fixture();
  const summary = await provider.getReviewSnapshot(context, '42', 'checks');
  expect(summary).toMatchObject({
    data: {
      checks: {
        checks: expect.arrayContaining([
          expect.objectContaining({ jobId: '2001' }),
        ]),
      },
    },
  });
  expect(JSON.stringify(transport.mock.calls)).not.toContain('/logs');
  const details = await provider.getCheckDetails(context, '42', query);
  expect(details).toMatchObject({
    data: {
      ...query,
      failedSteps: ['Test'],
      needs: ['build'],
      log: `${'x'.repeat(11995)}error`,
      earlier: true,
    },
  });
  expect(
    await provider.getCheckDetails(context, '42', { ...query, page: 1 }),
  ).toMatchObject({ data: { page: 1, earlier: false, log: 'startxxxxx' } });
  expect(
    transport.mock.calls.filter(([args]) => args.at(-1)?.endsWith('/logs')),
  ).toHaveLength(1);
  expect(
    transport.mock.calls.filter(([args]) =>
      args.at(-1)?.endsWith('/jobs/2001'),
    ),
  ).toHaveLength(2);
});
test.each(['offsite', 'other run', 'old', 'wrong head', 'missing job'])(
  'refuses %s before the log read',
  async (scenario) => {
    const { provider, transport } = fixture(scenario);
    const result = await provider.getCheckDetails(context, '42', {
      ...query,
      ...(scenario === 'wrong head'
        ? { headSha: 'c'.repeat(40) }
        : scenario === 'missing job'
          ? { jobId: '999' }
          : {}),
    });
    expect(result.available).toBe(false);
    expect(JSON.stringify(transport.mock.calls)).not.toContain('/logs');
  },
);
test.each(['ambiguous', 'merge ref', 'log failed'])(
  'keeps verified facts when details are incomplete: %s',
  async (scenario) => {
    const { provider } = fixture(scenario);
    const result = await provider.getCheckDetails(context, '42', query);
    expect(result).toMatchObject({ data: { failedSteps: ['Test'] } });
    expect(result).not.toHaveProperty(
      scenario === 'log failed' ? 'data.log' : 'data.needs',
      expect.anything(),
    );
    expect(JSON.stringify(result)).not.toContain('private stderr');
  },
);
