/**
 * @vitest-environment jsdom
 */

import type { GitStatusResult } from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// ── Mutable hook state, reset per test ──────────────────────────────────────

const checkoutMutate = vi.fn();
const resetCheckout = vi.fn();
const commitMutate = vi.fn();
const pushMutate = vi.fn();
// What the toolbar handed each git hook (#2363, #2412: the Project and the
// active repository inside it).
const hookArgs = {
  repos: [] as unknown[],
  branches: [] as unknown[],
  checkout: [] as unknown[],
  commit: [] as unknown[],
  push: [] as unknown[],
  /** Whether the chats were read, once per render. */
  chats: [] as boolean[],
};

interface RepoLike {
  root: string;
  name: string;
  relativePath: string;
  branch: string;
}

interface ReposResultLike {
  workspace: string;
  workspaceIsRepo: boolean;
  repos: RepoLike[];
}

const REVISION = 'a'.repeat(64);
/** What every commit here sends beside its message. */
const SHOWN = { revision: REVISION, paths: ['src/app.ts'] };

const state = {
  files: [{ path: 'src/app.ts', change: 'changed', staged: false }],
  commitError: null as Error | null,
  checkoutError: null as Error | null,
  pushError: null as Error | null,
  // The path the most recent useGitStatus call was made against — lets tests
  // assert which repo the toolbar is currently targeting.
  statusPath: null as string | null,
  // git-status keyed by repo root so different active repos resolve to the
  // right branch.
  statusByRoot: {} as Record<string, GitStatusResult | null>,
  repos: {
    data: undefined as ReposResultLike | undefined,
    isLoading: false,
    error: null as Error | null,
  },
  branches: {
    data: [] as Array<{
      name: string;
      sha: string;
      date: string;
      current: boolean;
      openIn?: string;
    }>,
    isLoading: false,
    error: null as Error | null,
  },
  // Query-lifecycle flags for the git-status query itself, independent of
  // its resolved data — lets tests drive loading/errored states.
  status: {
    isLoading: false,
    isError: false,
    error: null as Error | null,
  },
};

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('../hooks/useGitStatus', () => ({
  // #2412: git reads name the Project first; the mock keys on the folder.
  useGitStatus: (_projectSlug: string | null, path: string | null) => {
    state.statusPath = path;
    return {
      data: path ? (state.statusByRoot[path] ?? null) : null,
      isLoading: state.status.isLoading,
      isError: state.status.isError,
      error: state.status.error,
    };
  },
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useReposQuery: (...args: unknown[]) => {
    hookArgs.repos = args;
    return state.repos;
  },
  useGitBranchesQuery: (...args: unknown[]) => {
    hookArgs.branches = args;
    return state.branches;
  },
  useOrchestrationSessionsQuery: ({
    enabled,
    select,
  }: {
    enabled: boolean;
    select: (sessions: unknown[]) => unknown;
  }) => {
    hookArgs.chats.push(enabled);
    return {
      data: enabled
        ? select([{ threadId: 'claude:tides', displayTitle: 'Harbor tides' }])
        : undefined,
    };
  },
  useGitCheckoutMutation: (...args: unknown[]) => {
    hookArgs.checkout = args;
    return {
      mutate: checkoutMutate,
      reset: resetCheckout,
      isPending: false,
      error: state.checkoutError,
    };
  },
  useCodingChangesQuery: () => ({
    data: { diff: '', files: state.files, revision: REVISION },
    isLoading: false,
    isError: false,
  }),
  useGitCommitMutation: (...args: unknown[]) => {
    hookArgs.commit = args;
    return { mutate: commitMutate, isPending: false, error: state.commitError };
  },
  useGitPushMutation: (...args: unknown[]) => {
    hookArgs.push = args;
    return {
      mutate: pushMutate,
      reset: vi.fn(),
      isPending: false,
      error: state.pushError,
    };
  },
}));

import { BranchToolbar } from '../components/coding-layout/BranchToolbar';
import { forgetCommitChoices } from '../components/coding-layout/commit-choices';

/** The repo-present branch of the union, so callers can extend it. */
type RepoGitStatus = Extract<GitStatusResult, { isRepo: true }>;

function makeStatus(branch: string, dirty = true): RepoGitStatus {
  return {
    isRepo: true,
    branch,
    changes: dirty ? ['M src/app.ts'] : [],
    staged: 0,
    unstaged: dirty ? 1 : 0,
    untracked: 0,
    lastCommit: null,
    ahead: 2,
    behind: 0,
  };
}

const SINGLE_REPO: ReposResultLike = {
  workspace: '/repo',
  workspaceIsRepo: true,
  repos: [{ root: '/repo', name: 'repo', relativePath: '.', branch: 'main' }],
};

const MULTI_REPO: ReposResultLike = {
  workspace: '/workspace',
  workspaceIsRepo: false,
  repos: [
    {
      root: '/workspace/repo-a',
      name: 'repo-a',
      relativePath: 'repo-a',
      branch: 'main',
    },
    {
      root: '/workspace/repo-b',
      name: 'repo-b',
      relativePath: 'repo-b',
      branch: 'develop',
    },
  ],
};

/** The notice on screen: its strip has a tone only while it says something. */
const notice = () =>
  document.querySelector<HTMLElement>('.attached-notice__strip[data-tone]');
const said = () => notice()?.textContent ?? null;

beforeEach(() => {
  hookArgs.chats.length = 0;
  state.pushError = null;
  forgetCommitChoices();
  state.commitError = null;
  state.checkoutError = null;
  state.statusPath = null;
  state.statusByRoot = { '/repo': makeStatus('main') };
  state.repos = { data: SINGLE_REPO, isLoading: false, error: null };
  state.branches = {
    data: [
      { name: 'main', sha: 'aaa', date: '1 day ago', current: true },
      { name: 'feature/x', sha: 'bbb', date: '2 hours ago', current: false },
    ],
    isLoading: false,
    error: null,
  };
  state.status = { isLoading: false, isError: false, error: null };
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('BranchToolbar', () => {
  test('shows the current branch from git status', () => {
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    expect(screen.getByText('main')).toBeTruthy();
  });

  describe('in a repository that uses jj', () => {
    const inJj = (changes: string[], status?: GitStatusResult) => {
      state.repos = {
        data: {
          ...SINGLE_REPO,
          repos: SINGLE_REPO.repos.map((repo) => ({
            ...repo,
            branch: 'HEAD',
            versionControl: 'jj',
          })),
        },
        isLoading: false,
        error: null,
      };
      state.statusByRoot = {
        '/repo': status ?? {
          ...makeStatus('HEAD'),
          versionControl: 'jj',
          changes,
          unpushed: 0,
        },
      };
      render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    };
    const advice =
      'Use jj in Terminal to commit, switch or push, or ask an agent.';

    test('"jj" stands where the branch stands, and nothing offers git’s commit, push or branches', () => {
      inJj([' M a.ts']);
      expect(screen.getByText('jj')).toBeTruthy();
      expect(screen.queryByText('HEAD')).toBeNull();
      expect(screen.getByText(advice)).toBeTruthy();
      expect(screen.queryAllByRole('button')).toEqual([]);
      expect(screen.queryAllByRole('textbox')).toEqual([]);
    });

    test('discovery of jj hides Git actions even with an older Git status', () => {
      inJj([], makeStatus('main'));
      expect(screen.getByText('jj')).toBeTruthy();
      expect(screen.getByText(advice)).toBeTruthy();
      expect(hookArgs.branches).toEqual([null]);
      expect(screen.queryAllByRole('button')).toEqual([]);
      expect(screen.queryByRole('textbox')).toBeNull();
    });

    test('a standalone workspace needs no Git status to explain its actions', () => {
      inJj([], { isRepo: false });
      expect(screen.getByText(advice)).toBeTruthy();
      expect(screen.queryAllByRole('button')).toEqual([]);
      expect(screen.queryByRole('textbox')).toBeNull();
    });

    test('says nothing about committing when there is nothing to commit', () => {
      inJj([]);
      expect(screen.getByText('jj')).toBeTruthy();
      expect(screen.queryByText(advice)).toBeNull();
    });
  });

  test('renders branches in the switcher menu', () => {
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    fireEvent.click(screen.getByRole('button', { name: /Switch branch/ }));
    expect(screen.getByRole('menu', { name: 'Branches' })).toBeTruthy();
    expect(
      screen.getByRole('menuitemradio', { name: /feature\/x/ }),
    ).toBeTruthy();
  });

  test('selecting a branch fires checkout', () => {
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    fireEvent.click(screen.getByRole('button', { name: /Switch branch/ }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /feature\/x/ }));
    expect(checkoutMutate).toHaveBeenCalledWith({ branch: 'feature/x' });
  });

  test('a branch another folder has open says so before the click, and is refused at the button', () => {
    state.branches = {
      ...state.branches,
      data: [
        { name: 'main', sha: 'aaa', date: 'now', current: true },
        {
          name: 'tides',
          sha: 'bbb',
          date: 'now',
          current: false,
          openIn: 'work/harbor-tides',
        },
      ],
    };
    const view = render(
      <BranchToolbar projectSlug="acme" workingDir="/repo" />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Switch branch/ }));
    expect(
      screen.getAllByRole('menuitemradio').map((item) => item.textContent),
    ).toEqual(['main', 'tidesOpen in harbor-tides']);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /tides/ }));

    state.checkoutError = new StationHttpError(
      409,
      'tides is already open in another folder: work/harbor-tides',
      { code: 'branch-open-elsewhere' },
    );
    view.rerender(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    expect(said()).toBe(
      'Still on maintides is already open in another folder: work/harbor-tides',
    );
    // Opening the list again takes it away from the first entries.
    resetCheckout.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /Switch branch/ }));
    expect(resetCheckout).toHaveBeenCalledOnce();
  });

  test('a branch of an agent has its chat’s title, read only once the group is open, and is switched to by its own name', () => {
    const left = `station/session/claude-tides-${'a'.repeat(32)}`;
    state.branches = {
      ...state.branches,
      data: [
        ...state.branches.data,
        { name: left, sha: 'ccc', date: '3 days ago', current: false },
      ],
    };
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    fireEvent.click(screen.getByRole('button', { name: /Switch branch/ }));
    expect(screen.queryByTitle(left)).toBeNull();
    expect(hookArgs.chats).not.toContain(true);

    fireEvent.click(
      screen.getByRole('menuitem', { name: '1 branch of an agent' }),
    );
    expect(hookArgs.chats.at(-1)).toBe(true);
    const row = screen.getByTitle(left);
    expect(row.textContent).toBe('Harbor tides3 days ago');
    fireEvent.click(row);
    expect(checkoutMutate).toHaveBeenCalledWith({ branch: left });
  });

  test('folders that already share a branch are told, with the way out below', () => {
    state.branches = {
      ...state.branches,
      data: [
        {
          name: 'main',
          sha: 'aaa',
          date: 'now',
          current: true,
          openIn: 'work/harbor-tides',
        },
      ],
    };
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    fireEvent.click(screen.getByRole('button', { name: /Switch branch/ }));
    expect(screen.getByRole('menuitemradio').textContent).toBe(
      'mainAlso open in harbor-tides',
    );
    expect(
      screen.getByRole('menu', { name: 'Branches' }).textContent,
    ).toContain('Make a new branch to keep them apart.');
    expect(screen.getByRole('menuitem', { name: /New branch/ })).toBeTruthy();
    expect(checkoutMutate).not.toHaveBeenCalled();
  });

  test('a failed checkout points to local changes and does not mask the next commit', () => {
    state.checkoutError = new StationHttpError(400, 'private git diagnostic');
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    expect(screen.getByRole('alert').textContent).toBe(
      'Check the current branch and local changes before switching branches again.',
    );
    fireEvent.change(screen.getByLabelText('Commit message'), {
      target: { value: 'Keep my edits' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Commit 1 file' }));
    expect(resetCheckout).toHaveBeenCalledOnce();
    expect(commitMutate).toHaveBeenCalledOnce();
    expect(checkoutMutate).not.toHaveBeenCalled();
  });

  test('every git hook is bound to the Project and the active repository, not the workspace (#2363)', () => {
    state.repos = { data: MULTI_REPO, isLoading: false, error: null };
    render(
      <BranchToolbar
        projectSlug="acme"
        workingDir="/workspace"
        activeFile="/workspace/repo-b/lib/util.ts"
      />,
    );
    // Discovery looks across the whole workspace…
    expect(hookArgs.repos).toEqual([
      { projectSlug: 'acme', workingDir: '/workspace' },
    ]);
    // …and every read and write acts on the repository holding the file.
    const repoB = [{ projectSlug: 'acme', workingDir: '/workspace/repo-b' }];
    expect(hookArgs.branches).toEqual(repoB);
    expect(hookArgs.checkout).toEqual(repoB);
    // The commit also says what to do once it is recorded.
    expect(hookArgs.commit).toEqual([
      ...repoB,
      { onSuccess: expect.any(Function) },
    ]);
    expect(hookArgs.push).toEqual(repoB);
  });

  test('Commit fires commit with the message', () => {
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    const input = screen.getByLabelText('Commit message');
    fireEvent.change(input, { target: { value: 'wip: changes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Commit 1 file' }));
    expect(commitMutate).toHaveBeenCalledWith(
      { message: 'wip: changes', ...SHOWN },
      expect.anything(),
    );
  });

  test('one conflicted path counts once and a refused commit keeps the message for retry', () => {
    state.statusByRoot['/repo'] = {
      ...makeStatus('main'),
      changes: ['UU draft.md'],
      staged: 1,
      unstaged: 1,
    };
    const view = render(
      <BranchToolbar projectSlug="acme" workingDir="/repo" />,
    );
    const input = screen.getByLabelText('Commit message');
    fireEvent.change(input, { target: { value: 'merge' } });
    fireEvent.click(screen.getByRole('button', { name: 'Commit 1 file' }));
    state.commitError = new StationHttpError(
      409,
      'Resolve and stage the conflicting files in Git, then commit again',
      {
        code: 'unresolved-conflicts',
      },
    );
    view.rerender(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    expect(said()).toContain(
      'Resolve and stage the conflicting files in Git, then commit again',
    );
    expect(screen.getByDisplayValue('merge')).toBe(input);
    expect(commitMutate).toHaveBeenCalledOnce();
  });

  test('IME Enter does not commit, then plain Enter commits', () => {
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    const input = screen.getByLabelText('Commit message');
    fireEvent.change(input, { target: { value: 'IME commit message' } });
    fireEvent.keyDown(input, {
      key: 'Enter',
      isComposing: true,
      keyCode: 229,
    });
    expect(commitMutate).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(commitMutate).toHaveBeenCalledWith(
      { message: 'IME commit message', ...SHOWN },
      expect.anything(),
    );
  });

  test('the commit row is absent when the tree is clean', () => {
    state.statusByRoot = { '/repo': makeStatus('main', false) };
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    // Happy path: a genuinely resolved, genuinely clean tree has nothing to
    // commit, so the pane shows nothing to commit with — no disabled field,
    // no disabled button. The tri-state fix must not regress this case.
    expect(screen.queryByRole('button', { name: 'Commit 1 file' })).toBeNull();
    expect(screen.queryByLabelText('Commit message')).toBeNull();
    // Push stays: the ahead count is what it carries.
    expect(screen.getByRole('button', { name: 'Push 2 commits' })).toBeTruthy();
  });

  test('showCommit={false} keeps the first row and drops the commit row even on a dirty tree', () => {
    render(
      <BranchToolbar
        projectSlug="acme"
        workingDir="/repo"
        showCommit={false}
      />,
    );
    expect(screen.queryByLabelText('Commit message')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Commit 1 file' })).toBeNull();
    expect(
      screen.getByRole('button', { name: /Current branch: main/ }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Push 2 commits' })).toBeTruthy();
  });

  test('a commit that empties the tree hands focus to the branch chip, not <body>', () => {
    commitMutate.mockImplementation(
      (
        _input: unknown,
        opts?: { onSuccess?: (result: { sha: string }) => void },
      ) => opts?.onSuccess?.({ sha: 'committed' }),
    );
    const view = render(
      <BranchToolbar projectSlug="acme" workingDir="/repo" />,
    );
    const input = screen.getByLabelText('Commit message') as HTMLInputElement;
    input.focus();
    fireEvent.change(input, { target: { value: 'Ship it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Commit 1 file' }));
    // The status read comes back clean: the row leaves, focus moves on.
    state.statusByRoot = { '/repo': makeStatus('main', false) };
    view.rerender(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    expect(screen.queryByLabelText('Commit message')).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: /Current branch: main/ }),
    );
    // The answer stays when the row that gave it has gone.
    expect(said()).toContain('Committed 1 file');
  });

  test.each([
    { name: 'leaves by itself', changedByHook: [], stays: false },
    {
      name: 'stays when a hook changed files',
      changedByHook: ['a.ts'],
      stays: true,
    },
  ])('the notice that a commit worked $name', ({ changedByHook, stays }) => {
    vi.useFakeTimers();
    try {
      commitMutate.mockImplementation(
        (_input: unknown, opts?: { onSuccess?: (result: object) => void }) =>
          opts?.onSuccess?.({ sha: 'committed', changedByHook }),
      );
      render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
      const input = screen.getByLabelText('Commit message');
      fireEvent.change(input, { target: { value: 'Ship it' } });
      fireEvent.click(screen.getByRole('button', { name: 'Commit 1 file' }));
      expect(notice()).not.toBeNull();
      // Not while the keyboard is on its Dismiss button.
      const close = screen.getByRole('button', { name: 'Dismiss' });
      close.focus();
      act(() => void vi.advanceTimersByTime(60_000));
      expect(notice()).not.toBeNull();
      close.blur();
      act(() => void vi.advanceTimersByTime(60_000));
      expect(notice() !== null).toBe(stays);
      // The next commit starts: the last answer is over.
      fireEvent.change(input, { target: { value: 'Next' } });
      expect(notice()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test('Push is an icon that counts the commits ahead, and bare when none', () => {
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    const push = screen.getByRole('button', { name: 'Push 2 commits' });
    // No word on the control: the glyph and the count.
    expect(push.textContent).toBe('2');
    expect(push.querySelector('svg')).toBeTruthy();
    cleanup();
    state.statusByRoot = { '/repo': { ...makeStatus('main'), ahead: 0 } };
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    const bare = screen.getByRole('button', { name: 'Push to remote' });
    expect(bare.textContent).toBe('');
  });

  test('a loading git-status query does not claim the tree is clean, and does not disable commit', () => {
    // The fixture MUST be clean. With a dirty one, `dirtyCount === 0` is false
    // whatever the query state, so the boolean collapse this test exists to
    // forbid is unobservable and the test passes against the bug. Verified by
    // injection: with the default dirty fixture, reverting isClean to
    // `dirtyCount === 0` left all 14 tests green.
    state.statusByRoot = { '/repo': makeStatus('main', false) };
    state.status = { isLoading: true, isError: false, error: null };
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    const input = screen.getByLabelText('Commit message') as HTMLInputElement;
    expect(input.placeholder).not.toMatch(/clean/i);
    expect(input.disabled).toBe(false);
    const button = screen.getByRole('button', {
      name: 'Commit 1 file',
    }) as HTMLButtonElement;
    // It asks for a message, whatever the unresolved status.
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(said()).toContain('Write a message first');
    expect(commitMutate).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'wip' } });
    expect(
      (
        screen.getByRole('button', {
          name: 'Commit 1 file',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  test('an errored git-status query does not claim the tree is clean, and does not disable commit', () => {
    // Clean fixture, for the same reason as the loading case above.
    state.statusByRoot = { '/repo': makeStatus('main', false) };
    state.status = {
      isLoading: false,
      isError: true,
      error: new Error('status failed'),
    };
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    const input = screen.getByLabelText('Commit message') as HTMLInputElement;
    expect(input.placeholder).not.toMatch(/clean/i);
    expect(input.disabled).toBe(false);
    fireEvent.change(input, { target: { value: 'wip: recover' } });
    fireEvent.click(screen.getByRole('button', { name: 'Commit 1 file' }));
    expect(commitMutate).toHaveBeenCalledWith(
      { message: 'wip: recover', ...SHOWN },
      expect.anything(),
    );
  });

  test('Push fires push', () => {
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    fireEvent.click(screen.getByRole('button', { name: /Push/ }));
    expect(pushMutate).toHaveBeenCalledWith(
      { setUpstream: true },
      expect.anything(),
    );
  });

  /**
   * #1536 G5: Push was live in a checkout with nowhere to push, so the only
   * way to learn there was no remote was to press it and read git's error.
   * `absent` is a positive observation; `unknown` is not, and taking the
   * action away on no evidence is the mirror defect.
   */
  test('with nothing left to commit, what is not pushed yet offers Push where the list was', () => {
    const status = (change: object) => {
      state.statusByRoot = {
        '/repo': { ...makeStatus('fix/tide', false), ahead: 0, ...change },
      };
    };
    // A new branch follows none, so it is ahead of none and still unpushed.
    status({ unpushed: 1 });
    const bar = (showCommit?: boolean) => (
      <BranchToolbar
        projectSlug="acme"
        workingDir="/repo"
        showCommit={showCommit}
      />
    );
    const { rerender } = render(bar());
    const row = screen
      .getByText('1 commit not pushed')
      .closest<HTMLElement>('.branch-toolbar__unpushed')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Push' }));
    expect(pushMutate).toHaveBeenCalledTimes(1);
    act(() => pushMutate.mock.calls[0]![1].onSuccess());
    expect(said()).toContain('Pushed 1 commit');

    for (const change of [
      { unpushed: 0 },
      { unpushed: 1, remote: 'absent' },
      { unpushed: 1, changes: ['M src/app.ts'], unstaged: 1 },
    ]) {
      status(change);
      rerender(bar());
      expect(screen.queryByText('1 commit not pushed')).toBeNull();
    }
    // The pull requests view has its own work to show.
    status({ unpushed: 1 });
    rerender(bar(false));
    expect(screen.queryByText('1 commit not pushed')).toBeNull();
  });

  test.each([
    [
      new StationHttpError(
        409,
        'Not pushed: Station pushes only to https:// or SSH addresses.',
        { code: 'remote-unsupported-transport' },
      ),
      0,
      'Station pushes only to https:// or SSH addresses.',
    ],
    [
      new StationHttpError(400, '! [rejected] main -> main (fetch first)'),
      2,
      'The remote is 2 commits ahead. Pull in a terminal, then push again.',
    ],
  ])(
    'a refused push says why at the button that asked, once: %s',
    (error, behind, why) => {
      state.pushError = error;
      for (const clean of [true, false]) {
        state.statusByRoot = {
          '/repo': { ...makeStatus('main', !clean), unpushed: 1, behind },
        };
        const { container } = render(
          <BranchToolbar projectSlug="acme" workingDir="/repo" />,
        );
        expect(said()).toContain('Not pushed');
        expect(said()).toContain(why);
        expect(
          container.querySelectorAll('.attached-notice__strip[data-tone]'),
        ).toHaveLength(1);
        expect(notice()!.closest('.branch-toolbar__unpushed') !== null).toBe(
          clean,
        );
        expect(container.querySelector('.branch-toolbar__error')).toBeNull();
        cleanup();
      }
    },
  );

  describe('Push and the remote it needs', () => {
    test('is disabled, and says why, when the checkout has no remote', () => {
      state.statusByRoot = {
        '/repo': { ...makeStatus('main'), remote: 'absent' },
      };
      render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);

      const push = screen.getByRole('button', {
        name: 'Push unavailable — no remote configured',
      }) as HTMLButtonElement;
      expect(push.disabled).toBe(true);
      expect(push.title).toBe(
        'This checkout has no remote configured, so there is nowhere to push.',
      );
      fireEvent.click(push);
      expect(pushMutate).not.toHaveBeenCalled();
    });

    test.each(['present', 'unknown', undefined] as const)(
      'stays live for remote=%s',
      (remote) => {
        state.statusByRoot = {
          '/repo': { ...makeStatus('main'), ...(remote ? { remote } : {}) },
        };
        render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);

        const push = screen.getByRole('button', {
          name: /^Push/,
        }) as HTMLButtonElement;
        expect(push.disabled).toBe(false);
        fireEvent.click(push);
        expect(pushMutate).toHaveBeenCalledWith(
          { setUpstream: true },
          expect.anything(),
        );
      },
    );
  });

  // ── Multi-repo awareness ────────────────────────────────────────────────

  test('single repo renders no repo chip; the branch chip names the repo in its title', () => {
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    // Nothing to switch, so no switcher and no static label repeating the
    // pane's project; the folder is on the branch chip's title.
    expect(
      screen.queryByRole('button', { name: /Switch repository/ }),
    ).toBeNull();
    expect(screen.queryByText('repo')).toBeNull();
    expect(
      screen.getByRole('button', { name: /Current branch: main/ }).title,
    ).toBe('repo · main');
  });

  test('multiple repos render a switcher listing names and branches', () => {
    state.repos = { data: MULTI_REPO, isLoading: false, error: null };
    state.statusByRoot = {
      '/workspace/repo-a': makeStatus('main'),
      '/workspace/repo-b': makeStatus('develop'),
    };
    render(<BranchToolbar projectSlug="acme" workingDir="/workspace" />);

    const trigger = screen.getByRole('button', {
      name: /Switch repository/,
    });
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.click(trigger);

    const menu = screen.getByRole('menu', { name: 'Repositories' });
    expect(menu).toBeTruthy();
    expect(screen.getByRole('menuitemradio', { name: /repo-a/ })).toBeTruthy();
    const repoB = screen.getByRole('menuitemradio', { name: /repo-b/ });
    expect(repoB).toBeTruthy();
    // Branch names are surfaced in the list.
    expect(screen.getByText(/develop/)).toBeTruthy();
  });

  test('selecting a repo pins it as the active context', () => {
    state.repos = { data: MULTI_REPO, isLoading: false, error: null };
    state.statusByRoot = {
      '/workspace/repo-a': makeStatus('main'),
      '/workspace/repo-b': makeStatus('develop'),
    };
    render(<BranchToolbar projectSlug="acme" workingDir="/workspace" />);

    // Default (no active file, not workspaceIsRepo) → first repo, repo-a.
    expect(state.statusPath).toBe('/workspace/repo-a');

    fireEvent.click(screen.getByRole('button', { name: /Switch repository/ }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /repo-b/ }));

    // Active git status now targets repo-b's root.
    expect(state.statusPath).toBe('/workspace/repo-b');
    // And its branch is reflected.
    expect(
      screen
        .getByRole('button', { name: /Current branch/ })
        .textContent?.includes('develop'),
    ).toBe(true);
  });

  test('auto-follows the active file to the longest-prefix repo', () => {
    state.repos = { data: MULTI_REPO, isLoading: false, error: null };
    state.statusByRoot = {
      '/workspace/repo-a': makeStatus('main'),
      '/workspace/repo-b': makeStatus('develop'),
    };
    const { rerender } = render(
      <BranchToolbar
        projectSlug="acme"
        workingDir="/workspace"
        activeFile="/workspace/repo-a/src/index.ts"
      />,
    );
    expect(state.statusPath).toBe('/workspace/repo-a');

    // Changing the active file to a path under repo-b switches the active repo.
    rerender(
      <BranchToolbar
        projectSlug="acme"
        workingDir="/workspace"
        activeFile="/workspace/repo-b/lib/util.ts"
      />,
    );
    expect(state.statusPath).toBe('/workspace/repo-b');
  });

  test('empty repos render a subtle no-repository state', () => {
    state.repos = {
      data: { workspace: '/empty', workspaceIsRepo: false, repos: [] },
      isLoading: false,
      error: null,
    };
    render(<BranchToolbar projectSlug="acme" workingDir="/empty" />);
    expect(screen.getByText(/No git repository in this folder/)).toBeTruthy();
    // No branch switcher in the empty state.
    expect(screen.queryByRole('button', { name: /Switch branch/ })).toBeNull();
  });
});
