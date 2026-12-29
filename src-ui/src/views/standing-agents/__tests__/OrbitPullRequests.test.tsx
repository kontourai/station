// @vitest-environment jsdom

import type {
  ConversationPullRequestLinkObservation,
  LinkedPullRequestSnapshot,
  PullRequestLinkIdentity,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import type { PullRequestFeedbackByPullRequest } from '@kontourai/station-contracts/pull-request-feedback';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * The Orbit dashboard's pull requests: the home chat's own linked pull
 * requests through the shared scoped read, failures first, and a button per
 * row that only hands a draft to the composer.
 */

const NOW = Date.parse('2026-11-10T12:05:00Z');
const HEAD = '0123456789abcdef0123456789abcdef01234567';

const host = vi.hoisted(() => ({
  current: true,
  feedbackPreview: true,
  linkedPreview: false,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'k',
    isCurrent: () => host.current,
  }),
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () =>
    new Set(host.feedbackPreview ? ['pull-request-agent-feedback'] : []),
}));
vi.mock('../../../hooks/useLinkedPullRequestsPreview', () => ({
  useLinkedPullRequestsPreview: () => host.linkedPreview,
}));

const sdk = vi.hoisted(() => ({
  capability: vi.fn(),
  links: vi.fn(),
  link: vi.fn(),
  unlink: vi.fn(),
  byPullRequest: vi.fn(),
}));
vi.mock('@kontourai/station-sdk/conversation-pull-request-links', () => ({
  getConversationPullRequestLinks: (...args: unknown[]) => sdk.links(...args),
  linkConversationPullRequest: (...args: unknown[]) => sdk.link(...args),
  unlinkConversationPullRequest: (...args: unknown[]) => sdk.unlink(...args),
}));
vi.mock('@kontourai/station-sdk/pull-request-feedback', async (original) => ({
  ...(await original<
    typeof import('@kontourai/station-sdk/pull-request-feedback')
  >()),
  readPullRequestFeedbackCapability: () => sdk.capability(),
  getPullRequestFeedbackByPullRequest: (
    _apiBase: string,
    identity: PullRequestLinkIdentity,
  ) => sdk.byPullRequest(identity),
}));

import { OrbitPullRequests } from '../OrbitPullRequests';

function identity(ref: string): PullRequestLinkIdentity {
  return {
    provider: 'github',
    host: 'github.com',
    repository: { owner: 'acme', name: 'widgets' },
    ref,
  };
}

function link(
  ref: string,
  snapshot: Partial<LinkedPullRequestSnapshot> = {},
  overrides: Partial<ConversationPullRequestLinkObservation> = {},
): ConversationPullRequestLinkObservation {
  return {
    ...identity(ref),
    source: 'explicit',
    observedAt: '2026-11-10T12:00:00Z',
    status: {
      state: 'current',
      title: `Change ${ref}`,
      pullRequestState: 'OPEN',
      head: HEAD,
      sourceBranch: `fix/${ref}`,
      ...snapshot,
    },
    ...overrides,
  };
}

function projection(links: ConversationPullRequestLinkObservation[]) {
  return { conversationId: 'c1', observedAt: '2026-11-10T12:00:00Z', links };
}

function sentChecks(
  ref: string,
  headSha: string,
  names: string[],
): PullRequestFeedbackByPullRequest {
  return {
    identity: identity(ref),
    owner: { readable: true, conversationId: 'c1', title: 'Home' },
    sentChecks: {
      headSha,
      checks: names.map((name) => ({ name, at: '2026-11-10T11:58:00Z' })),
    },
  };
}

let client: QueryClient;

function renderPanel(onDraft = vi.fn()) {
  client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <OrbitPullRequests conversationId="c1" onDraft={onDraft} />
    </QueryClientProvider>,
  );
  return onDraft;
}

/** Every read that started has answered and its rows have drawn. */
async function settled() {
  await waitFor(() => expect(client.isFetching()).toBe(0));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const rows = () => screen.getAllByRole('listitem');
const findRow = async (title: string) =>
  within((await screen.findByText(title)).closest('li') as HTMLElement);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  host.current = true;
  host.feedbackPreview = true;
  host.linkedPreview = false;
  for (const mock of Object.values(sdk)) mock.mockReset();
  sdk.capability.mockResolvedValue(true);
  sdk.byPullRequest.mockImplementation(async (id: PullRequestLinkIdentity) => ({
    identity: id,
    owner: null,
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('OrbitPullRequests', () => {
  test('puts failures first, then open, unread and settled pull requests', async () => {
    sdk.links.mockResolvedValue(
      projection([
        link('1', { pullRequestState: 'MERGED' }),
        link(
          '2',
          {},
          {
            status: { state: 'unavailable', reason: 'GitHub is not signed in' },
          },
        ),
        link('3', { checks: 'passing' }),
        link('4', { checks: 'failing' }),
      ]),
    );
    renderPanel();
    await screen.findByText('Change 4');

    expect(
      screen.getByRole('heading', { level: 3, name: 'Pull requests' }),
    ).toBeTruthy();
    // The settled one is last, so it is the one folded away.
    fireEvent.click(
      screen.getByRole('button', { name: 'More pull requests · 1' }),
    );
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining('Change 4'),
      expect.stringContaining('Change 3'),
      expect.stringContaining('acme/widgets #2'),
      expect.stringContaining('Change 1'),
    ]);
  });

  test('shows where a pull request is, how it was linked, and what Station observed when', async () => {
    sdk.links.mockResolvedValue(
      projection([
        link('42', {
          checks: 'failing',
          isDraft: true,
          reviewDecision: 'review_required',
        }),
      ]),
    );
    renderPanel();
    const row = await findRow('Change 42');

    expect(row.getByText('github.com/acme/widgets #42 · linked')).toBeTruthy();
    expect(row.getByRole('status').textContent).toBe('Checks failing');
    expect(
      row.getByText('draft · review required · head 0123456'),
    ).toBeTruthy();
    const time = row.getByText('Checked 5m ago');
    expect(time.getAttribute('datetime')).toBe('2026-11-10T12:00:00.000Z');
  });

  // #4834: a GitLab link is merge request `!n` in the row, the button's
  // name, the draft and the heading over a GitLab-only list.
  test('a GitLab merge request reads !n and “merge request” throughout', async () => {
    const gitlab = { provider: 'gitlab', host: 'gitlab.com' };
    sdk.links.mockResolvedValue(
      projection([link('42', { checks: 'failing' }, gitlab)]),
    );
    sdk.byPullRequest.mockResolvedValue(sentChecks('42', HEAD, ['ci / unit']));
    const onDraft = renderPanel();
    const row = await findRow('Change 42');
    expect(
      screen.getByRole('heading', { level: 3, name: 'Merge requests' }),
    ).toBeTruthy();
    expect(row.getByText('gitlab.com/acme/widgets !42 · linked')).toBeTruthy();
    fireEvent.click(
      row.getByRole('button', {
        name: 'Investigate failure for acme/widgets !42',
      }),
    );
    expect(onDraft.mock.calls[0]?.[0]).toMatch(
      /^Investigate the failure on merge request acme\/widgets !42 \(gitlab\.com\)/,
    );
  });

  test('GitHub and GitLab links together head “Pull and merge requests”', async () => {
    sdk.links.mockResolvedValue(
      projection([
        link('41'),
        link('42', {}, { provider: 'gitlab', host: 'gitlab.com' }),
      ]),
    );
    renderPanel();
    await screen.findByText('Change 42');
    expect(
      screen.getByRole('heading', {
        level: 3,
        name: 'Pull and merge requests',
      }),
    ).toBeTruthy();
  });

  test('names one pull request once, with every way it is linked', async () => {
    sdk.links.mockResolvedValue(
      projection([
        link('42'),
        link('42', {}, { source: 'branch-derived' }),
        link('42', {}, { repository: { owner: 'Acme', name: 'Widgets' } }),
      ]),
    );
    renderPanel();
    await screen.findByText('Change 42');

    expect(rows()).toHaveLength(1);
    expect(
      screen.getByText(
        "github.com/acme/widgets #42 · linked, from this Task's branch",
      ),
    ).toBeTruthy();
  });

  test('Investigate failure drafts the repository, number, head and the failing checks read for that head', async () => {
    sdk.links.mockResolvedValue(
      projection([link('42', { checks: 'failing' }), link('43')]),
    );
    sdk.byPullRequest.mockResolvedValue(
      sentChecks('42', HEAD, ['ci / unit', 'ci /\n lint', 'ci / unit']),
    );
    const onDraft = renderPanel();
    const row = await findRow('Change 42');
    await row.findByText('Failing: ci / unit, ci / lint');

    fireEvent.click(
      row.getByRole('button', {
        name: 'Investigate failure for acme/widgets #42',
      }),
    );

    expect(onDraft).toHaveBeenCalledTimes(1);
    expect(onDraft).toHaveBeenCalledWith(
      [
        `Investigate the failure on pull request acme/widgets #42 (github.com), head ${HEAD} on branch fix/42.`,
        'Station observed at 2026-11-10T12:00:00Z: checks failing.',
        'Failing checks for this head: ci / unit, ci / lint.',
        'Find the cause and propose a fix.',
      ].join('\n'),
    );
    // Only the failing row reads check names, and nothing is written.
    expect(sdk.byPullRequest.mock.calls.map(([id]) => id.ref)).toEqual(['42']);
    expect(sdk.link).not.toHaveBeenCalled();
    expect(sdk.unlink).not.toHaveBeenCalled();
  });

  test('counts the failing checks past the first few, in the row and in the draft', async () => {
    sdk.links.mockResolvedValue(
      projection([link('42', { checks: 'failing', head: undefined })]),
    );
    const names = Array.from({ length: 10 }, (_, index) => `job ${index + 1}`);
    sdk.byPullRequest.mockResolvedValue(sentChecks('42', HEAD, names));
    const onDraft = renderPanel();
    const row = await findRow('Change 42');
    await row.findByText('Failing: job 1, job 2, job 3, and 7 more');

    fireEvent.click(row.getByRole('button', { name: /Investigate/ }));

    const draft = onDraft.mock.calls[0]?.[0] as string;
    expect(draft).toContain(
      'Failing checks for this head: job 1, job 2, job 3, job 4, job 5, job 6, job 7, job 8, and 2 more.',
    );
    // The link named no head, so the draft names the one the checks ran on.
    expect(draft).toContain(`head ${HEAD} on branch fix/42`);
  });

  test('leaves out check names read for another head and says they are unknown', async () => {
    sdk.links.mockResolvedValue(
      projection([link('42', { checks: 'failing' })]),
    );
    sdk.byPullRequest.mockResolvedValue(
      sentChecks('42', 'f'.repeat(40), ['ci / unit']),
    );
    const onDraft = renderPanel();
    await screen.findByText('Change 42');
    await waitFor(() => expect(sdk.byPullRequest).toHaveBeenCalled());
    await settled();
    expect(screen.queryByText(/^Failing:/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Investigate/ }));

    const draft = onDraft.mock.calls[0]?.[0] as string;
    expect(draft).toContain(`head ${HEAD}`);
    expect(draft).toContain(
      'Station does not have the names of the failing checks, so list them first.',
    );
    expect(draft).not.toContain('ci / unit');
  });

  test('never reads check names while the agent feedback preview is off', async () => {
    host.feedbackPreview = false;
    sdk.links.mockResolvedValue(
      projection([link('42', { checks: 'failing' })]),
    );
    const onDraft = renderPanel();
    await screen.findByText('Change 42');
    await settled();

    fireEvent.click(screen.getByRole('button', { name: /Investigate/ }));

    expect(sdk.capability).not.toHaveBeenCalled();
    expect(sdk.byPullRequest).not.toHaveBeenCalled();
    expect(onDraft.mock.calls[0]?.[0]).toContain(
      'Station does not have the names of the failing checks',
    );
  });

  test('a conflict is a failure, drafted as what Station observed and without check names', async () => {
    sdk.links.mockResolvedValue(
      projection([
        link('42', { checks: 'passing', mergeability: 'conflicting' }),
      ]),
    );
    const onDraft = renderPanel();
    const row = await findRow('Change 42');
    expect(row.getByRole('status').textContent).toBe('Conflicts with base');

    fireEvent.click(row.getByRole('button', { name: /Investigate failure/ }));

    expect(onDraft).toHaveBeenCalledWith(
      [
        `Investigate the failure on pull request acme/widgets #42 (github.com), head ${HEAD} on branch fix/42.`,
        'Station observed at 2026-11-10T12:00:00Z: conflicts with base.',
        'Find the cause and propose a fix.',
      ].join('\n'),
    );
  });

  test('other open pull requests draft a summary, or a review when one is required', async () => {
    sdk.links.mockResolvedValue(
      projection([
        link('43', { checks: 'pending', head: undefined }),
        link('44', { reviewDecision: 'review_required' }),
      ]),
    );
    const onDraft = renderPanel();
    await screen.findByText('Change 43');

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Summarize changes for acme/widgets #43',
      }),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Review changes for acme/widgets #44',
      }),
    );

    expect(onDraft.mock.calls.map(([text]) => text)).toEqual([
      'Summarize the changes in pull request acme/widgets #43 (github.com), branch fix/43: what changed, why, and anything risky.',
      `Review pull request acme/widgets #44 (github.com), head ${HEAD} on branch fix/44. List what should block approval, most serious first.`,
    ]);
    expect(screen.queryByRole('button', { name: /Investigate/ })).toBeNull();
    await settled();
    expect(sdk.byPullRequest).not.toHaveBeenCalled();
  });

  test('a settled or unread pull request offers no draft and gives the reason it is unread', async () => {
    sdk.links.mockResolvedValue(
      projection([
        link('1', { pullRequestState: 'MERGED', checks: 'failing' }),
        link('2', { pullRequestState: 'CLOSED' }),
        link(
          '3',
          {},
          {
            status: { state: 'unavailable', reason: 'GitHub is not signed in' },
          },
        ),
      ]),
    );
    renderPanel();
    await screen.findByText('Change 1');

    expect(
      screen.getAllByRole('status').map((badge) => badge.textContent),
    ).toEqual(['Status unavailable', 'Merged', 'Closed']);
    expect(screen.getByText('GitHub is not signed in')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /Investigate|Summarize|Review/ }),
    ).toBeNull();
  });

  test('folds past three rows and counts the failures still folded', async () => {
    sdk.links.mockResolvedValue(
      projection([
        link('1'),
        ...['2', '3', '4', '5'].map((ref) => link(ref, { checks: 'failing' })),
      ]),
    );
    renderPanel();
    await screen.findByText('Change 2');
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining('Change 2'),
      expect.stringContaining('Change 3'),
      expect.stringContaining('Change 4'),
    ]);

    const more = screen.getByRole('button', {
      name: 'More pull requests · 2, 1 failing',
    });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);

    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(rows()).toHaveLength(5);
    expect(screen.getByText('Change 1')).toBeTruthy();
  });

  test('three rows need no fold', async () => {
    sdk.links.mockResolvedValue(projection([link('1'), link('2'), link('3')]));
    renderPanel();
    await screen.findByText('Change 1');

    expect(rows()).toHaveLength(3);
    expect(
      screen.queryByRole('button', { name: /More pull requests/ }),
    ).toBeNull();
  });

  test('says it is reading, then that nothing is linked', async () => {
    let settle: (value: unknown) => void = () => undefined;
    sdk.links.mockReturnValue(new Promise((resolve) => (settle = resolve)));
    renderPanel();

    expect(
      screen.getByRole('status', { name: 'Reading pull requests' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();

    settle(projection([]));
    expect(
      await screen.findByText('No pull requests linked to this chat'),
    ).toBeTruthy();
    expect(screen.queryByRole('status', { name: /Reading/ })).toBeNull();
  });

  test('a failed first read shows no rows and retries', async () => {
    sdk.links.mockRejectedValueOnce(new Error('Conversation unavailable'));
    sdk.links.mockResolvedValue(projection([link('42')]));
    renderPanel();

    expect(await screen.findByText("Couldn't load pull requests")).toBeTruthy();
    expect(screen.queryByRole('listitem')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Change 42')).toBeTruthy();
    expect(screen.queryByText("Couldn't load pull requests")).toBeNull();
  });

  test('a failed refresh keeps the rows, says they are held, and refreshes again', async () => {
    sdk.links.mockResolvedValueOnce(projection([link('42')]));
    sdk.links.mockRejectedValueOnce(new Error('offline'));
    sdk.links.mockResolvedValue(projection([link('42', { title: 'Renamed' })]));
    renderPanel();
    await screen.findByText('Change 42');
    const held = () => document.querySelector('.held-read-note');
    expect(held()).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() => expect(held()?.textContent).toMatch(/^As of \S/));
    expect(screen.getByText('Change 42')).toBeTruthy();
    // One way to ask again, in the note that says the rows are held.
    const again = screen.getAllByRole('button', { name: 'Refresh' });
    expect(again).toHaveLength(1);
    expect(held()?.contains(again[0])).toBe(true);
    fireEvent.click(again[0]);

    expect(await screen.findByText('Renamed')).toBeTruthy();
    expect(held()).toBeNull();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
  });

  test('reads nothing, and says so, when the connection is not current', async () => {
    host.current = false;
    sdk.links.mockResolvedValue(projection([link('42')]));
    renderPanel();

    expect(
      screen.getByText('Pull requests can’t be read right now'),
    ).toBeTruthy();
    expect(screen.queryByRole('status', { name: /Reading/ })).toBeNull();
    expect(sdk.links).not.toHaveBeenCalled();
  });

  test('reads the chat it was given through the scoped SDK read', async () => {
    sdk.links.mockResolvedValue(projection([]));
    renderPanel();
    await screen.findByText('No pull requests linked to this chat');

    expect(sdk.links).toHaveBeenCalledWith(
      'http://station.test',
      'c1',
      expect.objectContaining({
        requestScope: expect.objectContaining({ authorityKey: 'k' }),
      }),
    );
  });

  test('draws the state mark only under the Linked pull requests preview', async () => {
    sdk.links.mockResolvedValue(projection([link('42', { isDraft: true })]));
    renderPanel();
    await screen.findByText('Change 42');
    expect(document.querySelector('.linked-pr-mark')).toBeNull();

    cleanup();
    host.linkedPreview = true;
    renderPanel();
    await screen.findByText('Change 42');

    expect(
      document.querySelector('.linked-pr-mark')?.getAttribute('data-state'),
    ).toBe('draft');
    // The mark is decoration: the number is still read from the reference.
    expect(
      screen.getByText('github.com/acme/widgets #42 · linked'),
    ).toBeTruthy();
  });
});
