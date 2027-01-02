// @vitest-environment jsdom
import type { ConversationPullRequestLinkObservation } from '@kontourai/station-contracts/conversation-pull-request-links';
import type { PullRequest } from '@kontourai/station-contracts/pull-request-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  CurrentBranchPullRequestLine,
  PullRequestsPanel,
} from '../PullRequestsPanel';

const refetch = vi.fn();
let contextQuery: any;
let listQuery: any;
let pageAnswer: object | undefined;
const contextInputs: unknown[] = [];
const listQueries: unknown[] = [];
let activeChat: string | null = 'conv-1';
let links: ConversationPullRequestLinkObservation[] = [];
const linkConversationPullRequest = vi.fn(async () => ({}));
const unlinkConversationPullRequest = vi.fn(async () => ({}));
const openExternalLink = vi.fn(async (_url: string) => {});

vi.mock('@kontourai/station-sdk', () => ({
  useCheckoutPullRequestPages: (
    _scope: unknown,
    _filter: unknown,
    cursors: string[],
  ) => cursors.map(() => ({ data: pageAnswer, isFetching: false })),
  usePullRequestContextQuery: (input: unknown) => {
    contextInputs.push(input);
    return contextQuery;
  },
  usePullRequestsQuery: (
    _p: string,
    _h: string,
    _o: string,
    _r: string,
    _c: unknown,
    query: unknown,
  ) => {
    listQueries.push(query);
    return listQuery;
  },
}));
vi.mock('@kontourai/station-sdk/conversation-pull-request-links', () => ({
  getConversationPullRequestLinks: async () => ({
    conversationId: 'conv-1',
    observedAt: '2026-10-01T00:00:00Z',
    links,
  }),
  linkConversationPullRequest: (...args: unknown[]) =>
    linkConversationPullRequest(...(args as [])),
  unlinkConversationPullRequest: (...args: unknown[]) =>
    unlinkConversationPullRequest(...(args as [])),
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: (select: (state: { activeChat: string | null }) => unknown) =>
    select({ activeChat }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'k',
    isCurrent: () => true,
  }),
}));
vi.mock('../../../platform/openExternalLink', () => ({
  openExternalLink: (url: string) => openExternalLink(url),
}));
vi.mock('../PullRequestReviewPanel', () => ({
  PullRequestReviewPanel: ({
    target,
    onBack,
    focusTitleOnOpen,
    stackContext,
  }: {
    target: { host: string; ref: string; repositoryRootHint?: string };
    onBack?: () => void;
    focusTitleOnOpen?: boolean;
    stackContext?: ReactNode;
  }) => (
    <section
      aria-label="Pull request review"
      data-focus-title={String(focusTitleOnOpen)}
    >
      Reviewing {target.host} #{target.ref}
      {target.repositoryRootHint ? ` in ${target.repositoryRootHint}` : ''}
      {onBack && (
        <button type="button" onClick={onBack}>
          Back to pull requests
        </button>
      )}
      {stackContext}
    </section>
  ),
}));

const pullRequest = (overrides: Partial<PullRequest> = {}): PullRequest => ({
  provider: 'github',
  host: 'github.com',
  ref: '17',
  url: 'https://github.com/kontourai/station/pull/17',
  repository: { owner: 'kontourai', name: 'station' },
  title: 'Ship repository PR actions',
  body: null,
  state: 'open',
  author: { login: 'casey' },
  sourceBranch: 'feat/prs',
  targetBranch: 'main',
  commits: 2,
  reviewStatus: 'approved',
  comments: 1,
  nativeId: '17',
  mergeability: 'mergeable',
  ...overrides,
});

function result(
  requests: PullRequest[],
  overrides: Record<string, unknown> = {},
) {
  return {
    available: true,
    data: requests,
    effectiveCapabilities: {
      list: true,
      detail: true,
      open: false,
      comment: false,
      approve: false,
      merge: true,
      autoMerge: true,
    },
    effectiveMergeMethods: ['squash', 'rebase'],
    mergeMethodsSource: 'repository',
    ...overrides,
  };
}

function mount(props: Partial<Parameters<typeof PullRequestsPanel>[0]> = {}) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <PullRequestsPanel
        projectSlug="station"
        activeRepoRoot="/repos/station"
        {...props}
      />
    </QueryClientProvider>,
  );
}

/** The rows of the pull request list (not the stack's ordered list). */
const rows = () =>
  screen
    .getAllByRole('listitem')
    .filter((item) => item.className.includes('pull-request-row'));

beforeEach(() => {
  vi.clearAllMocks();
  contextInputs.length = 0;
  listQueries.length = 0;
  activeChat = 'conv-1';
  pageAnswer = undefined;
  links = [];
  contextQuery = {
    isLoading: false,
    error: null,
    refetch,
    data: {
      available: true,
      provider: 'github',
      host: 'github.com',
      repository: { owner: 'kontourai', name: 'station' },
      branch: 'feat/prs',
    },
  };
  listQuery = {
    isLoading: false,
    isFetching: false,
    error: null,
    data: result([pullRequest()]),
    dataUpdatedAt: Date.now(),
    refetch,
  };
});

afterEach(() => cleanup());

test('the workspace groups observed branches and searches the loaded rows', () => {
  listQuery.data = result([
    pullRequest({
      draft: true,
      mergeability: 'conflicting',
      snapshot: {
        checks: 'pending',
        additions: 5,
        deletions: 2,
        changedFiles: 1,
      },
    }),
    pullRequest({
      ref: '18',
      title: 'Independent work',
      sourceBranch: 'feat/elsewhere',
    }),
  ]);
  mount();

  expect(screen.getByRole('heading', { name: 'This branch' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Repository' })).toBeTruthy();
  expect(screen.getByRole('img', { name: 'Draft' })).toBeTruthy();
  expect(screen.getAllByText('Checks pending')).toHaveLength(1);
  expect(screen.getByText('Has conflicts')).toBeTruthy();
  expect(screen.getByText('5 additions, 2 deletions, 1 file')).toBeTruthy();

  fireEvent.change(
    screen.getByRole('searchbox', { name: 'Search loaded pull requests' }),
    {
      target: { value: '18' },
    },
  );
  expect(rows()).toHaveLength(1);
  expect(rows()[0].textContent).toContain('Independent work');
  expect(screen.queryByText('Checks pending')).toBeNull();
});

test('filtering the rail keeps the same review mounted through a list reload', async () => {
  mount();
  fireEvent.click(
    screen.getByRole('button', { name: /Ship repository PR actions/ }),
  );
  const review = await screen.findByRole('region', {
    name: 'Pull request review',
  });
  const filter = screen.getByRole('group', { name: 'Pull request state' });
  contextQuery = { isLoading: true, refetch };
  fireEvent.click(within(filter).getByRole('button', { name: 'All' }));
  expect(screen.getByRole('region', { name: 'Pull request review' })).toBe(
    review,
  );
  expect(review.textContent).toContain('/repos/station');
  contextQuery = { error: Error('offline'), refetch };
  fireEvent.click(
    within(review).getByRole('button', { name: 'Back to pull requests' }),
  );
  expect(screen.getByRole('alert')).toBeTruthy();
});

test('a pull request linked to the chat earlier reopens in the review', async () => {
  links = [
    {
      provider: 'github',
      host: 'github.com',
      repository: { owner: 'kontourai', name: 'docs' },
      ref: '7',
      source: 'explicit',
      linkedAt: '2026-10-01T00:00:00Z',
      linkedBy: 'operator',
      observedAt: '2026-10-01T00:00:00Z',
      status: {
        state: 'current',
        title: 'Document the thing',
        pullRequestState: 'OPEN',
      },
    },
  ];
  const onOpenLinkedAsPane = vi.fn(() => false);
  mount({ onOpenLinkedAsPane });
  fireEvent.click(
    await screen.findByRole('button', { name: /Document the thing/ }),
  );
  // A dock pane is offered first; when it refuses, the inline review opens.
  expect(onOpenLinkedAsPane).toHaveBeenCalledWith(links[0]);
  const review = await screen.findByRole('region', {
    name: 'Pull request review',
  });
  // Another repository than the checkout's: no checkout hint is claimed.
  expect(review.textContent).toBe(
    'Reviewing github.com #7Back to pull requests',
  );
});

test('shows Closed for a formerly draft pull request', () => {
  listQuery.data = result([pullRequest({ state: 'CLOSED', draft: true })]);
  mount();
  const filter = screen.getByRole('group', { name: 'Pull request state' });
  fireEvent.click(within(filter).getByRole('button', { name: 'Closed' }));
  expect(
    within(filter).getByRole('button', { name: 'Closed', pressed: true }),
  ).toBeTruthy();
  expect(screen.getByRole('img', { name: 'Closed' })).toBeTruthy();
  expect(screen.queryByRole('img', { name: 'Draft' })).toBeNull();
});

test('labels restored checkout rows with their age until the first current answer', () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = () => (
    <QueryClientProvider client={client}>
      <PullRequestsPanel
        projectSlug="station"
        activeRepoRoot="/repos/station"
      />
    </QueryClientProvider>
  );
  contextQuery = {
    ...contextQuery,
    data: {
      ...contextQuery.data,
      pullRequests: result([pullRequest({ title: 'Saved title' })]),
    },
    dataUpdatedAt: Date.now() - 120_000,
    isLastKnown: true,
    isFetching: false,
  };

  const { rerender } = render(view());
  expect(screen.getByRole('button', { name: /^Saved title/ })).toBeTruthy();
  expect(screen.getByText(/Last known for/).textContent).toContain(
    'Last known for kontourai/station as of 2m',
  );
  expect(screen.queryByText('This branch')).toBeNull();

  contextQuery = {
    ...contextQuery,
    data: {
      ...contextQuery.data,
      pullRequests: result([pullRequest({ title: 'Current title' })]),
    },
    dataUpdatedAt: Date.now(),
    isLastKnown: false,
  };
  rerender(view());
  expect(screen.getByRole('button', { name: /^Current title/ })).toBeTruthy();
  expect(screen.getByText('This branch')).toBeTruthy();
  expect(screen.queryByText(/Last known for/)).toBeNull();
  expect(screen.queryByRole('button', { name: /^Saved title/ })).toBeNull();

  contextQuery = { ...contextQuery, isFetching: true };
  rerender(view());
  expect(screen.getByText('This branch')).toBeTruthy();
  expect(screen.queryByText(/Last known for/)).toBeNull();
});

test('keeps loaded pages during a list refresh and resets them when the checkout changes', () => {
  const client = new QueryClient();
  const view = () => (
    <QueryClientProvider client={client}>
      <PullRequestsPanel
        projectSlug="station"
        activeRepoRoot="/repos/station"
      />
    </QueryClientProvider>
  );
  contextQuery = {
    ...contextQuery,
    data: {
      ...contextQuery.data,
      pullRequests: result([pullRequest()], { nextCursor: 'more' }),
    },
  };
  pageAnswer = {
    ...contextQuery.data,
    pullRequests: result([pullRequest({ ref: '18', title: 'Second page' })]),
  };
  const { rerender } = render(view());
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  expect(
    screen.getByRole('button', { name: 'Second page, Open' }),
  ).toBeTruthy();
  contextQuery = { ...contextQuery, isFetching: true };
  rerender(view());
  expect(
    screen.getByRole('button', { name: 'Second page, Open' }),
  ).toBeTruthy();
  contextQuery = { ...contextQuery, isFetching: false, dataUpdatedAt: 1 };
  rerender(view());
  expect(
    screen.getByRole('button', { name: 'Second page, Open' }),
  ).toBeTruthy();
  pageAnswer = {
    ...pageAnswer,
    repository: { owner: 'kontourai', name: 'other' },
  };
  rerender(view());
  expect(refetch).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();

  contextQuery = {
    ...contextQuery,
    data: {
      ...contextQuery.data,
      repository: { owner: 'kontourai', name: 'other' },
    },
  };
  rerender(view());
  expect(
    screen.queryByRole('button', { name: 'Second page, Open' }),
  ).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy();
});

describe('PullRequestsPanel', () => {
  test('a row is the title as its one action; everything else is behind the row menu', async () => {
    listQuery.data = result([
      pullRequest(),
      pullRequest({
        ref: '18',
        title: 'Conflicting one',
        sourceBranch: 'fix/x',
        mergeability: 'conflicting',
        reviewStatus: 'CHANGES_REQUESTED',
      }),
    ]);
    mount();
    const [first, second] = rows();
    // One labelled control per row: the title. The `⋯` is icon-only.
    const buttons = within(first).getAllByRole('button');
    expect(
      buttons.map((b) => b.getAttribute('aria-label') ?? b.textContent),
    ).toEqual(['Ship repository PR actions, Open', 'More actions for #17']);
    expect(buttons[1].textContent).toBe('⋯');
    // Merge left the list for the review: no bordered actions.
    expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Enable auto-merge' }),
    ).toBeNull();
    // State as a named mark; review and conflicts as chips, not sentences.
    expect(within(first).getByRole('img', { name: 'Open' })).toBeTruthy();
    expect(within(first).getByText('Approved')).toBeTruthy();
    expect(within(second).getByText('Has conflicts')).toBeTruthy();
    expect(within(second).getByText('Changes requested')).toBeTruthy();
    expect(screen.queryByText(/unavailable because/)).toBeNull();
    // The checked-out branch's pull request is grouped apart.
    expect(screen.getByText('This branch')).toBeTruthy();
    // The row menu opens the pull request on its site.
    fireEvent.click(
      within(first).getByRole('button', { name: 'More actions for #17' }),
    );
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Open on GitHub' }),
    );
    expect(openExternalLink).toHaveBeenCalledWith(
      'https://github.com/kontourai/station/pull/17',
    );
  });

  test('opening a row shows the review beside the list, and Back returns focus to that row', async () => {
    listQuery.data = result([
      pullRequest({ ref: '16', title: 'Other one', sourceBranch: 'other' }),
      pullRequest(),
    ]);
    mount();
    fireEvent.click(
      screen.getByRole('button', { name: /^Ship repository PR actions/ }),
    );
    const review = await screen.findByRole('region', {
      name: 'Pull request review',
    });
    expect(review.textContent).toContain(
      'Reviewing github.com #17 in /repos/station',
    );
    // The list stays beside the review.
    expect(
      screen.getByRole('navigation', { name: 'Pull request navigation' }),
    ).toBeTruthy();
    fireEvent.click(
      within(review).getByRole('button', { name: 'Back to pull requests' }),
    );
    const row = await screen.findByRole('button', {
      name: /^Ship repository PR actions/,
    });
    expect(
      screen.queryByRole('region', { name: 'Pull request review' }),
    ).toBeNull();
    // Focus returns to the row the review was opened from, not <body>.
    expect(document.activeElement).toBe(row);
  });

  test('mounts on a review when asked, and Back still returns to the list', async () => {
    mount({
      initialSelected: {
        provider: 'github',
        host: 'github.com',
        repository: { owner: 'kontourai', name: 'station' },
        ref: '17',
      },
    });
    const review = await screen.findByRole('region', {
      name: 'Pull request review',
    });
    expect(review.textContent).toContain('Reviewing github.com #17');
    // Nothing on this pane had focus to keep: the review takes it.
    expect(review.dataset.focusTitle).toBe('true');
    fireEvent.click(
      within(review).getByRole('button', { name: 'Back to pull requests' }),
    );
    const row = await screen.findByRole('button', {
      name: /^Ship repository PR actions/,
    });
    expect(document.activeElement).toBe(row);
  });

  test('the state filter is a choice sent to the list read', () => {
    listQuery.data = result([
      pullRequest(),
      pullRequest({
        ref: '18',
        title: 'Closed PR',
        state: 'closed',
        sourceBranch: 'fix/closed',
      }),
      pullRequest({
        ref: '19',
        title: 'Locked PR',
        state: 'locked',
        sourceBranch: 'fix/locked',
      }),
    ]);
    mount();
    const filter = within(
      screen.getByRole('group', { name: 'Pull request state' }),
    );
    expect(
      filter.getAllByRole('button').map((button) => button.textContent),
    ).toEqual(['Open', 'Merged', 'Closed', 'All']);
    filter.getByRole('button', { name: 'Open', pressed: true });
    expect(listQueries.at(-1)).toEqual({ state: 'OPEN' });
    fireEvent.click(filter.getByRole('button', { name: 'All' }));
    filter.getByRole('button', { name: 'All', pressed: true });
    expect(listQueries.at(-1)).toEqual({ state: 'ALL' });
    // An enum the pane does not know is still a word, never raw.
    expect(screen.getByRole('img', { name: 'Locked' })).toBeTruthy();
    expect(screen.queryByText('LOCKED')).toBeNull();
  });

  test('the chat’s links elsewhere list above the repository’s rows; Unlink is in the row menu', async () => {
    links = [
      {
        provider: 'github',
        host: 'github.com',
        repository: { owner: 'kontourai', name: 'docs' },
        ref: '7',
        source: 'explicit',
        linkedAt: '2026-10-01T00:00:00Z',
        linkedBy: 'operator',
        observedAt: '2026-10-01T00:00:00Z',
        status: {
          state: 'current',
          title: 'Document the thing',
          pullRequestState: 'OPEN',
        },
      },
      {
        // The listed pull request, linked explicitly: it is the listed row,
        // which gains Unlink; it is not listed twice.
        provider: 'github',
        host: 'github.com',
        repository: { owner: 'kontourai', name: 'station' },
        ref: '17',
        source: 'explicit',
        linkedAt: '2026-10-01T00:00:00Z',
        linkedBy: 'operator',
        observedAt: '2026-10-01T00:00:00Z',
        status: {
          state: 'current',
          title: 'Ship repository PR actions',
          pullRequestState: 'OPEN',
        },
      },
    ];
    mount();
    await screen.findByText('This chat');
    const all = rows();
    expect(all).toHaveLength(2);
    expect(all[0].textContent).toContain('Document the thing');
    expect(all[0].textContent).toContain('github.com/kontourai/docs #7');
    expect(all[1].textContent).toContain('Ship repository PR actions');
    fireEvent.click(
      within(all[1]).getByRole('button', { name: 'More actions for #17' }),
    );
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Unlink from chat' }),
    );
    await waitFor(() =>
      expect(unlinkConversationPullRequest).toHaveBeenCalledWith(
        'http://station.test',
        'conv-1',
        links[1],
        expect.anything(),
      ),
    );
  });

  // #4834: GitLab's merge requests read as `!n`, in text and accessible names.
  test('a GitLab checkout’s rows and links read as merge requests (!n)', async () => {
    const gitlab = {
      provider: 'gitlab',
      host: 'gitlab.com',
      url: 'https://gitlab.com/kontourai/station/-/merge_requests/17',
    };
    listQuery.data = result([pullRequest(gitlab)]);
    links = [
      {
        ...gitlab,
        repository: { owner: 'kontourai', name: 'docs' },
        ref: '7',
        source: 'explicit',
        observedAt: '2026-10-01T00:00:00Z',
        status: { state: 'unavailable', reason: 'Not readable' },
      },
    ];
    mount();
    await screen.findByText('This chat');
    const [linked, listed] = rows();
    expect(linked.textContent).toContain('gitlab.com/kontourai/docs !7');
    expect(
      within(linked).getByRole('button', { name: 'More actions for !7' }),
    ).toBeTruthy();
    expect(listed.textContent).toContain('!17');
    expect(listed.textContent).not.toContain('#17');
    expect(
      within(listed).getByRole('button', { name: 'More actions for !17' }),
    ).toBeTruthy();
    // The rail's search finds a merge request by the number as GitLab writes it.
    cleanup();
    links = [];
    listQuery.data = result([
      pullRequest(gitlab),
      pullRequest({ ...gitlab, ref: '18', title: 'Independent work' }),
    ]);
    mount();
    fireEvent.change(
      screen.getByRole('searchbox', { name: 'Search loaded pull requests' }),
      { target: { value: '!17' } },
    );
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining('Ship repository PR actions'),
    ]);
  });

  // #4834: one host's list uses its plain name; a GitLab link beside a
  // GitHub checkout's list names both.
  test('a GitLab checkout’s list is “Merge requests”; with a GitHub link beside it, “Pull and merge requests”', async () => {
    const gitlab = { provider: 'gitlab', host: 'gitlab.com' };
    contextQuery.data = { ...contextQuery.data, ...gitlab };
    listQuery.data = result([]);
    mount();
    const list = screen.getByRole('region', { name: 'Merge requests' });
    expect(
      within(list).getByText('Merge requests will appear here'),
    ).toBeTruthy();
    expect(
      screen.getByRole('searchbox', { name: 'Search loaded merge requests' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('navigation', { name: 'Merge request navigation' }),
    ).toBeTruthy();
    cleanup();
    links = [
      {
        provider: 'github',
        host: 'github.com',
        repository: { owner: 'kontourai', name: 'docs' },
        ref: '7',
        source: 'explicit',
        observedAt: '2026-10-01T00:00:00Z',
        status: { state: 'unavailable', reason: 'Not readable' },
      },
    ];
    mount();
    expect(
      await screen.findByRole('region', { name: 'Pull and merge requests' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('searchbox', {
        name: 'Search loaded pull and merge requests',
      }),
    ).toBeTruthy();
  });

  test('a GitHub checkout’s list keeps “Pull requests”', () => {
    listQuery.data = result([]);
    mount();
    expect(screen.getByRole('region', { name: 'Pull requests' })).toBeTruthy();
    expect(screen.getByText('Pull requests will appear here')).toBeTruthy();
  });

  test('a GitLab stack names the merge request it is based on as !n', async () => {
    const gitlab = { provider: 'gitlab', host: 'gitlab.com' };
    listQuery.data = result([
      pullRequest({
        ...gitlab,
        ref: '16',
        title: 'Base layer',
        sourceBranch: 'feat/base',
      }),
      pullRequest({
        ...gitlab,
        ref: '17',
        title: 'Child layer',
        sourceBranch: 'feat/child',
        targetBranch: 'feat/base',
      }),
    ]);
    mount();
    // The stack's own rows number each layer as GitLab does.
    expect(
      [...document.querySelectorAll('.pull-request-stacks__title')].map(
        (title) => title.textContent,
      ),
    ).toEqual(['!16 Base layer', '!17 Child layer']);
    fireEvent.click(screen.getByRole('button', { name: 'Child layer, Open' }));
    const review = await screen.findByRole('region', {
      name: 'Pull request review',
    });
    expect(
      within(review).getByRole('button', { name: 'Based on !16' }),
    ).toBeTruthy();
    expect(review.textContent).not.toContain('Based on #16');
  });

  test('linking is one field behind a plus: a number reads against the checkout’s repository', async () => {
    mount();
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Link a pull request' }),
    );
    const field = screen.getByRole('textbox', { name: 'Pull request' });
    const link = screen.getByRole('button', { name: 'Link' });
    expect((link as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(field, { target: { value: '#42' } });
    expect((link as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(link);
    await waitFor(() =>
      expect(linkConversationPullRequest).toHaveBeenCalledWith(
        'http://station.test',
        'conv-1',
        {
          provider: 'github',
          host: 'github.com',
          repository: { owner: 'kontourai', name: 'station' },
          ref: '42',
        },
        expect.anything(),
      ),
    );
    // Linked: the field closes.
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  });

  test('without an open chat there is nothing to link to, so no plus', () => {
    activeChat = null;
    mount();
    expect(
      screen.queryByRole('button', { name: 'Link a pull request' }),
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
  });

  test('re-keys repository context when the active repo changes', () => {
    const rendered = mount({ activeRepoRoot: '/repos/a' });
    rendered.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <PullRequestsPanel projectSlug="station" activeRepoRoot="/repos/b" />
      </QueryClientProvider>,
    );
    expect(contextInputs).toContainEqual({
      project: 'station',
      workingDirectory: '/repos/a',
    });
    expect(contextInputs.at(-1)).toEqual({
      project: 'station',
      workingDirectory: '/repos/b',
    });
  });

  test('distinguishes availability failure from a successful empty list, each one line', () => {
    listQuery.data = {
      ...result([]),
      available: false,
      reason: 'gh authentication expired',
    };
    const rendered = mount();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('gh authentication expired');
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalled();
    expect(screen.queryByText('Pull requests will appear here')).toBeNull();

    listQuery.data = result([]);
    rendered.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <PullRequestsPanel projectSlug="station" />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Pull requests will appear here')).toBeTruthy();
  });

  test('a context-level unavailability renders its own reason even with stale list data', () => {
    contextQuery.data = {
      available: false,
      reason: 'repository context could not be resolved',
    };
    mount();
    expect(screen.getByRole('alert').textContent).toContain(
      'repository context could not be resolved',
    );
    expect(screen.queryByText('Ship repository PR actions')).toBeNull();
  });

  /**
   * #1536 G5: an ordinary local repository is not a failure. The server's
   * own cause classifies it; the panel never reads the sentence.
   */
  describe('a checkout with no remote', () => {
    test('states the fact in one quiet line, naming the sites it understands', () => {
      contextQuery.data = {
        available: false,
        reason: 'Checkout has no remote',
        cause: 'no-remote',
      };
      mount();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(
        screen.getByText(
          'No remote. Add a GitHub or GitLab remote to see pull requests.',
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/forge/i)).toBeNull();
    });

    test('a reason with no cause is still a failure, not a quiet state', () => {
      contextQuery.data = {
        available: false,
        reason: 'Checkout has no remote',
      };
      mount();
      expect(screen.getByRole('alert').textContent).toContain(
        'Checkout has no remote',
      );
      expect(screen.queryByText(/No remote\. Add/)).toBeNull();
    });
  });
});

describe('CurrentBranchPullRequestLine', () => {
  test('renders only the checked-out branch’s open pull request, and opens it', () => {
    const onOpen = vi.fn();
    listQuery.data = result([
      pullRequest({ ref: '16', title: 'Other branch', sourceBranch: 'other' }),
      pullRequest(),
    ]);
    render(
      <CurrentBranchPullRequestLine
        projectSlug="station"
        activeRepoRoot="/repos/station"
        onOpen={onOpen}
      />,
    );
    const line = screen.getByRole('button', {
      name: 'Open pull request #17: Ship repository PR actions',
    });
    expect(line.textContent).toContain('PR #17');
    expect(screen.queryByText('Other branch')).toBeNull();
    fireEvent.click(line);
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ ref: '17', host: 'github.com' }),
    );
  });

  test('names a GitLab branch’s merge request as an MR (!n)', () => {
    listQuery.data = result([
      pullRequest({ provider: 'gitlab', host: 'gitlab.com' }),
    ]);
    render(
      <CurrentBranchPullRequestLine
        projectSlug="station"
        activeRepoRoot="/repos/station"
        onOpen={vi.fn()}
      />,
    );
    const line = screen.getByRole('button', {
      name: 'Open merge request !17: Ship repository PR actions',
    });
    expect(line.textContent).toContain('MR !17');
    expect(line.textContent).not.toContain('#17');
  });

  test('renders nothing when the branch has no open pull request, or there is no remote', () => {
    listQuery.data = result([
      pullRequest({ ref: '16', title: 'Other branch', sourceBranch: 'other' }),
    ]);
    const { container, rerender } = render(
      <CurrentBranchPullRequestLine projectSlug="station" onOpen={vi.fn()} />,
    );
    expect(container.textContent).toBe('');
    contextQuery.data = { available: false, cause: 'no-remote', reason: '' };
    rerender(
      <CurrentBranchPullRequestLine projectSlug="station" onOpen={vi.fn()} />,
    );
    expect(container.textContent).toBe('');
  });
});
