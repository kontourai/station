/** @vitest-environment jsdom */

/**
 * The Diff pane body shows ONE view at full width: the working tree's
 * changes or the pull requests, never both as columns. Reverting the
 * switch to render both fails the first test; dropping the jump fails the
 * third.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

const repos = vi.hoisted(() => ({
  asked: [] as unknown[],
  data: undefined as
    | {
        folderMissing?: true;
        gitMissing?: true;
        workspaceIsRepo: boolean;
        repos: unknown[];
      }
    | undefined,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useReposQuery: (location: unknown) => {
    repos.asked.push(location);
    return { data: repos.data };
  },
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: () => undefined }),
}));
vi.mock('../TrackChangesCard', () => ({
  TrackChangesCard: ({ fallback }: { fallback: React.ReactNode }) => (
    <section data-testid="track-changes">{fallback}</section>
  ),
}));
vi.mock('../BranchToolbar', () => ({
  BranchToolbar: ({
    leading,
    onActiveRepoChange,
    showCommit,
  }: {
    leading: React.ReactNode;
    onActiveRepoChange?: (root: string) => void;
    showCommit?: boolean;
  }) => (
    <div data-testid="git-rows" data-show-commit={String(showCommit)}>
      {leading}
      <button type="button" onClick={() => onActiveRepoChange?.('/nested')}>
        pin nested
      </button>
    </div>
  ),
}));
vi.mock('../../git-install/GitMissingCard', () => ({
  GitMissingCard: () => <p data-testid="git-missing" />,
}));
vi.mock('../DiffPanel', () => ({
  DiffPanel: ({ workingDir }: { workingDir: string }) => (
    <p data-testid="diff" data-working-dir={workingDir} />
  ),
}));
vi.mock('../PullRequestsPanel', () => ({
  PullRequestsPanel: ({
    activeRepoRoot,
    initialSelected,
  }: {
    activeRepoRoot: string;
    initialSelected: { ref: string } | null;
  }) => (
    <section
      aria-label="Pull requests"
      data-testid="prs"
      data-repo-root={activeRepoRoot}
    >
      {initialSelected ? `review #${initialSelected.ref}` : 'list'}
    </section>
  ),
  CurrentBranchPullRequestLine: ({
    onOpen,
  }: {
    onOpen: (pr: { ref: string }) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        onOpen({
          provider: 'github',
          host: 'github.com',
          repository: { owner: 'o', name: 'r' },
          ref: '42',
        } as never)
      }
    >
      PR #42
    </button>
  ),
}));

import { CodingDiffPaneBody } from '../CodingDiffPaneBody';

afterEach(() => cleanup());

const mount = () =>
  render(<CodingDiffPaneBody projectSlug="repo" workingDir="/repo" />);

describe('CodingDiffPaneBody', () => {
  test('a folder that is gone is reported', () => {
    const onFolderMissing = vi.fn();
    const view = (
      <CodingDiffPaneBody
        projectSlug="repo"
        workingDir="/copies/fix-tide"
        onFolderMissing={onFolderMissing}
      />
    );
    repos.asked = [];
    const { rerender } = render(view);
    // About the folder itself, not a repository pinned inside it.
    fireEvent.click(screen.getByRole('button', { name: 'pin nested' }));
    expect(new Set(repos.asked.map((asked) => JSON.stringify(asked)))).toEqual(
      new Set([
        JSON.stringify({ projectSlug: 'repo', workingDir: '/copies/fix-tide' }),
      ]),
    );
    expect(onFolderMissing).not.toHaveBeenCalled();
    repos.data = { folderMissing: true, workspaceIsRepo: false, repos: [] };
    try {
      rerender(
        <CodingDiffPaneBody
          projectSlug="repo"
          workingDir="/copies/fix-tide"
          onFolderMissing={onFolderMissing}
        />,
      );
      expect(onFolderMissing).toHaveBeenCalledTimes(1);
    } finally {
      repos.data = undefined;
    }
  });

  test('a folder without a repository offers to track changes, one with repositories inside shows them', async () => {
    repos.data = { workspaceIsRepo: false, repos: [] };
    try {
      const { unmount } = mount();
      expect((await screen.findByTestId('track-changes')).textContent).toBe(
        'This folder has no Git repository',
      );
      unmount();
      repos.data = { workspaceIsRepo: false, repos: [{ root: '/repo/api' }] };
      mount();
      expect(screen.queryByTestId('track-changes')).toBeNull();
      expect(screen.getByTestId('diff')).toBeTruthy();
    } finally {
      repos.data = undefined;
    }
  });

  test('repositories on a computer without Git offer to get it, not an empty diff', async () => {
    repos.data = {
      gitMissing: true,
      workspaceIsRepo: true,
      repos: [{ root: '/repo' }],
    };
    try {
      mount();
      expect(await screen.findByTestId('git-missing')).toBeTruthy();
      expect(screen.queryByTestId('diff')).toBeNull();
    } finally {
      repos.data = undefined;
    }
  });

  test('starts on Changes: the diff alone, at the full width, with the switch pressed', () => {
    mount();
    expect(screen.getByTestId('diff').dataset.workingDir).toBe('/repo');
    expect(screen.queryByTestId('prs')).toBeNull();
    const group = screen.getByRole('group', { name: 'Diff view' });
    const [changes, pulls] = Array.from(group.querySelectorAll('button'));
    expect(changes.textContent).toBe('Changes');
    expect(changes.getAttribute('aria-pressed')).toBe('true');
    expect(pulls.textContent).toBe('Pull requests');
    expect(pulls.getAttribute('aria-pressed')).toBe('false');
    // The switch is a choice, not two actions: no plain unlabelled rows of
    // buttons, and the old two-column wrapper is gone.
    expect(
      document.querySelector('.workspace-coding-review-panels'),
    ).toBeNull();
  });

  test('Pull requests replaces the diff and the commit row; the view follows the active repository', () => {
    mount();
    // The commit row belongs to the Changes view alone; the first git row
    // (switch, branch chip, push) stays at pane scope.
    expect(screen.getByTestId('git-rows').dataset.showCommit).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'pin nested' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pull requests' }));
    expect(screen.queryByTestId('diff')).toBeNull();
    const prs = screen.getByTestId('prs');
    expect(prs.textContent).toBe('list');
    expect(prs.dataset.repoRoot).toBe('/nested');
    expect(screen.getByTestId('git-rows').dataset.showCommit).toBe('false');
    expect(
      screen
        .getByRole('button', { name: 'Pull requests' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      screen
        .getByRole('button', { name: 'Changes' })
        .getAttribute('aria-pressed'),
    ).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Changes' }));
    expect(screen.getByTestId('diff').dataset.workingDir).toBe('/nested');
  });

  test('the branch line jumps to that review; choosing Pull requests afresh shows the list', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'PR #42' }));
    expect(screen.getByTestId('prs').textContent).toBe('review #42');
    expect(
      screen
        .getByRole('button', { name: 'Pull requests' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Changes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pull requests' }));
    expect(screen.getByTestId('prs').textContent).toBe('list');
  });
});
