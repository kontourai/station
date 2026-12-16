import type { AutomationRule } from '@kontourai/station-contracts/automation';
import issues from './github-issues.json';
import pulls from './github-pulls.json';
import { QUALIFICATION_RULE } from './workflow-run-fixture.js';

export const GITHUB_ITEM_REPOSITORY = issues.repository;
const REST_REPOSITORY = `https://api.github.com/repos/${issues.repository.full_name}`;
const [issue, listedPullRequest] = issues.items;

export const ISSUE_RULE: AutomationRule = {
  ...QUALIFICATION_RULE,
  id: 'rule-issues',
  name: 'Triage new issues',
  match: {
    type: 'github.issue.opened',
    where: { 'issue.author_association': ['MEMBER', 'CONTRIBUTOR'] },
  },
  episode: undefined,
};

export function githubIssue(number: number, createdAt: string) {
  return {
    ...issue,
    id: 910000 + number,
    number,
    html_url: `https://github.com/${issues.repository.full_name}/issues/${number}`,
    created_at: createdAt,
  };
}

export function githubPullRequest(createdAt: string) {
  return {
    listed: { ...listedPullRequest, created_at: createdAt },
    full: { ...pulls[0], created_at: createdAt },
  };
}

type IssueRow = { number: number; created_at: string };
type PullRow = (typeof pulls)[number];

export function githubItemsFetcher({
  items,
  pullRequests = () => [],
  repository = () => issues.repository,
}: {
  items: () => readonly IssueRow[];
  pullRequests?: () => readonly PullRow[];
  repository?: () => typeof issues.repository;
}) {
  return async (url: string): Promise<Response> => {
    const request = new URL(url);
    const base = new URL(REST_REPOSITORY);
    if (request.origin !== base.origin)
      throw new Error(`Unexpected fixture request ${url}`);
    if (request.pathname === base.pathname && !request.search)
      return Response.json(repository());
    const path = request.pathname.slice(base.pathname.length);
    if (request.pathname === `${base.pathname}${path}`) {
      if (
        path === '/issues' &&
        request.search ===
          '?state=all&sort=created&direction=desc&per_page=100&page=1'
      )
        return Response.json(items());
      if (
        path === '/pulls' &&
        request.search ===
          '?state=all&sort=created&direction=desc&per_page=100&page=1'
      )
        return Response.json(pullRequests());
      const single = /^\/(issues|pulls)\/([1-9][0-9]*)$/.exec(path);
      if (single && !request.search) {
        const rows = single[1] === 'issues' ? items() : pullRequests();
        const row = rows.find(({ number }) => number === Number(single[2]));
        return row ? Response.json(row) : new Response(null, { status: 404 });
      }
    }
    throw new Error(`Unexpected fixture request ${url}`);
  };
}
