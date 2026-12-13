import {
  canonicalGitHubWorkItemRef,
  type WorkItemsListResponse,
  workItemRefFromGitHubIssueUrl,
} from '@kontourai/station-contracts/work-item-provider';
import type { Context } from 'hono';
import type { GitHubWorkItemObserver } from '../../services/work-item-providers/github-work-item-observer.js';

export interface GitHubIssueImport {
  firstPrompt?: (sessionId: string) => string | undefined;
  enabled: () => boolean;
  operator: (request: Request) => boolean;
  repository: (
    projectId: string,
  ) => Promise<{ owner: string; name: string } | undefined>;
  reader: Pick<GitHubWorkItemObserver, 'observeWorkItem' | 'searchOpenIssues'>;
}

// Import opens a new chat. Read the person's saved opening line, independently
// of later replies, transcript pagination or the agent's choice of source.
export function shapingIssueRef(
  source: GitHubIssueImport | undefined,
  request: Request,
  sessionId: string,
) {
  if (!source?.enabled() || !source.operator(request)) return;
  const prompt = source.firstPrompt?.(sessionId);
  const url = prompt?.match(
    /^Help me turn (\S+) into a Station backlog Task\.(?:\r?\n|$)/,
  )?.[1];
  return url ? (workItemRefFromGitHubIssueUrl(url) ?? undefined) : undefined;
}

/** Both browsing and accepting use the current host-side Project binding.
 * A search result, chat proposal or pasted URL cannot grant tracker access. */
export async function readProjectIssues(
  c: Context,
  source: GitHubIssueImport | undefined,
  projectId: string,
  query: string,
  page = 1,
): Promise<NonNullable<WorkItemsListResponse['githubIssues']> | Response> {
  const denied = () =>
    c.json(
      { success: false, error: 'Only the Station operator can import issues.' },
      403,
    );
  const disabled = () =>
    c.json(
      {
        success: false,
        code: 'feature_preview_disabled',
        previewId: 'github-issue-import',
        settingsPath:
          '/settings?view=feature-previews&highlight=feature-previews',
        error:
          'Enable GitHub issue import in Settings → Advanced → Feature previews.',
      },
      404,
    );
  if (!source?.enabled()) return disabled();
  if (!source.operator(c.req.raw)) return denied();
  if (query.length > 160 || !Number.isInteger(page) || page < 1 || page > 50)
    return c.json(
      { success: false, error: 'Use a shorter search or a page from 1 to 50.' },
      400,
    );
  const origin = await source.repository(projectId);
  if (!origin)
    return c.json(
      {
        success: false,
        error: 'Choose a local Project with a github.com origin.',
      },
      422,
    );
  const repository = `${origin.owner}/${origin.name}`.toLowerCase();
  const ref = /^#?[0-9]+$/.test(query)
    ? canonicalGitHubWorkItemRef(
        `github:${repository}#${query.replace(/^#/, '')}`,
      )
    : (workItemRefFromGitHubIssueUrl(query) ??
      canonicalGitHubWorkItemRef(query));
  if (
    ref
      ? !ref.startsWith(`github:${repository}#`)
      : /^(?:#|[0-9]+$)|[\r\n]|(?:^|\s)(?!label:|assignee:)[^\s:]*:/i.test(
          query,
        )
  )
    return c.json(
      {
        success: false,
        error: `Enter an issue from ${repository}, words, label: or assignee:.`,
      },
      422,
    );
  if (!source.enabled()) return disabled();
  if (!source.operator(c.req.raw)) return denied();
  const signal = c.req.raw.signal;
  try {
    if (!ref) {
      const result = await source.reader.searchOpenIssues(
        repository,
        query,
        page,
        signal,
      );
      if (!source.enabled()) return disabled();
      return source.operator(c.req.raw) ? result : denied();
    }
    const read = await source.reader.observeWorkItem(ref, { signal });
    if (!source.enabled()) return disabled();
    if (!source.operator(c.req.raw)) return denied();
    if (read.status !== 'observed')
      return c.json(
        { success: false, error: read.reason },
        read.status === 'unavailable' ? 503 : 422,
      );
    const item = read.observation;
    if (
      item.state !== 'open' ||
      item.workItemRef !== ref ||
      workItemRefFromGitHubIssueUrl(item.url) !== ref
    )
      return c.json(
        { success: false, error: `Choose an open issue in ${repository}.` },
        422,
      );
    return { repository, items: [item], hasMore: false, partial: false };
  } catch {
    return c.json(
      {
        success: false,
        error:
          'GitHub search failed. Check the Station host’s GitHub CLI login and retry.',
      },
      503,
    );
  }
}
