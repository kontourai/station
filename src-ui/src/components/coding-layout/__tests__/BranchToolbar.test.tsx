// @vitest-environment jsdom

import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

let reposData: unknown;
let reposLoading = false;
let reposError: Error | null = null;
const refetchRepos = vi.fn();
let branchesData: unknown[] = [];
let branchesLoading = false;
let branchesError: Error | null = null;
const refetchBranches = vi.fn();

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useReposQuery: () => ({
    data: reposData,
    isLoading: reposLoading,
    isError: reposError !== null,
    error: reposError,
    refetch: refetchRepos,
  }),
  useGitBranchesQuery: () => ({
    data: branchesData,
    isLoading: branchesLoading,
    isError: branchesError !== null,
    error: branchesError,
    refetch: refetchBranches,
  }),
  useOrchestrationSessionsQuery: ({
    enabled,
    select,
  }: {
    enabled: boolean;
    select: (sessions: unknown[]) => unknown;
  }) => ({
    data: enabled
      ? select([
          { threadId: 'codex:parse/1', displayTitle: 'Write the parser' },
          { threadId: 'unnamed' },
        ])
      : undefined,
  }),
  useGitCheckoutMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
    error: null,
  }),
  useCodingChangesQuery: () => ({ data: undefined, isLoading: true }),
  useGitCommitMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
    error: null,
  }),
  useGitPushMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
    error: null,
  }),
}));

vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('../../../hooks/useGitStatus', () => ({
  useGitStatus: () => ({ data: undefined, isLoading: false, isError: false }),
}));

import { BranchToolbar } from '../BranchToolbar';

/**
 * archive#771 regression. Both `reposQuery.isLoading` and
 * `branchesQuery.isLoading` gates in this file were consulted without their
 * matching `isError` — a settled discovery/list failure rendered the
 * indistinguishable "No git repository in this folder" / "No branches"
 * fallback, with no error and no retry.
 */
describe('BranchToolbar (#771)', () => {
  beforeEach(() => {
    reposData = { workspace: '/repo', workspaceIsRepo: true, repos: [] };
    reposLoading = false;
    reposError = null;
    refetchRepos.mockReset();
    branchesData = [];
    branchesLoading = false;
    branchesError = null;
    refetchBranches.mockReset();
  });

  test('renders a discovery error with retry instead of "No git repository" when repo discovery fails', () => {
    reposData = undefined;
    reposError = new Error('repo discovery failed');

    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);

    expect(screen.getByText(/Couldn.t discover git repositories/)).toBeTruthy();
    expect(screen.queryByText('No git repository in this folder')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetchRepos).toHaveBeenCalledTimes(1);
  });

  test('still shows "No git repository" when discovery genuinely found none', () => {
    render(<BranchToolbar projectSlug="acme" workingDir="/repo" />);
    expect(screen.getByText('No git repository in this folder')).toBeTruthy();
  });

  test('renders a branches error with retry inside the branch menu when the branch list fails', () => {
    reposData = {
      workspace: '/repo',
      workspaceIsRepo: true,
      repos: [{ root: '/repo', branch: 'main' }],
    };
    branchesData = undefined as unknown as unknown[];
    branchesError = new Error('branches unavailable');

    render(
      <BranchToolbar
        projectSlug="acme"
        workingDir="/repo"
        activeFile="/repo/a.ts"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /No branch|main/ }));

    expect(screen.getByText(/Couldn.t load branches/)).toBeTruthy();
    expect(screen.queryByText('No branches')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetchBranches).toHaveBeenCalledTimes(1);
  });

  test('keeps the branches agents left apart from the person’s own, folded', () => {
    const left = `station/session/codex-parse-1-${'a'.repeat(32)}`;
    const unknown = `station/session/unnamed-${'c'.repeat(32)}`;
    reposData = {
      workspace: '/repo',
      workspaceIsRepo: true,
      repos: [{ root: '/repo', branch: 'main' }],
    };
    const own = `idea-${'b'.repeat(32)}`;
    branchesData = [`${left}-1`, 'main', left, unknown, own].map((name) => ({
      name,
      date: '2 days ago',
    }));
    render(
      <BranchToolbar
        projectSlug="acme"
        workingDir="/repo"
        activeFile="/repo/a.ts"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /main/ }));
    const names = () =>
      screen
        .getAllByRole('menuitemradio')
        .map((item) => item.textContent?.trim());
    expect(names()).toEqual(['main', own]);
    const group = screen.getByRole('menuitem', {
      name: '3 branches of agents',
    });
    expect(group.getAttribute('aria-expanded')).toBe('false');

    // The arrow keys reach the group and what is in it.
    const menu = screen.getByRole('menu');
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'Enter' });
    // By the chat they come from and the day, the whole name on hover.
    expect(names()).toEqual([
      'main',
      own,
      'Write the parser · commits made on no branch2 days ago',
      'Write the parser2 days ago',
      `${unknown}2 days ago`,
    ]);
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    const active = screen.getByTitle(`${left}-1`);
    expect(active.className).toContain('--active');
    expect(menu.getAttribute('aria-activedescendant')).toBe(active.id);

    // Reached with Tab, the group opens and closes itself.
    act(() => group.focus());
    expect(fireEvent.keyDown(group, { key: 'Enter' })).toBe(true);
    // An arrow key goes on from there, and the focus is the menu's again.
    fireEvent.keyDown(group, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(menu);
    expect(menu.getAttribute('aria-activedescendant')).toBe(active.id);
  });
});
