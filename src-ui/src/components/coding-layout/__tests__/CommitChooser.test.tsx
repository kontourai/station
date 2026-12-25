// @vitest-environment jsdom

import type { CodingChangedFile } from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  copy: vi.fn(),
  commit: {} as Record<string, unknown>,
  changes: {} as Record<string, unknown>,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCodingChangesQuery: () => mocks.changes,
  useGitCommitMutation: (
    _location: unknown,
    config: { onSuccess: () => void },
  ) => ({
    mutate: (commit: unknown, answer: unknown) =>
      mocks.mutate(commit, answer, config),
    isPending: false,
    error: null,
    ...mocks.commit,
  }),
}));

vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('../../../lib/clipboard', () => ({ copyToClipboard: mocks.copy }));

import { CommitChooser } from '../CommitChooser';
import { forgetCommitChoices } from '../commit-choices';

const REVISION = 'b'.repeat(64);
const FILES: CodingChangedFile[] = [
  { path: 'src/api/bookings.ts', change: 'changed', staged: false },
  { path: 'src/api/weather.ts', change: 'deleted', staged: true },
  { path: 'docs/reply.md', change: 'new', staged: false },
  { path: '.env', change: 'new', staged: false, concern: 'environment file' },
];

function show(
  files = FILES,
  revision: string | null = REVISION,
  workingDir = '/repo',
) {
  mocks.changes = {
    data: { diff: '', files, revision },
    isLoading: false,
    isError: false,
  };
  const props = {
    location: { projectSlug: 'acme', workingDir },
    disabled: false,
    onStart: vi.fn(),
    onEdit: vi.fn(),
    onChooseBranch: vi.fn(),
    onCommitted: vi.fn(),
  };
  const view = render(<CommitChooser {...props} />);
  return {
    ...view,
    props,
    again: () => view.rerender(<CommitChooser {...props} />),
  };
}
const box = (name: RegExp) =>
  screen.getByRole('checkbox', { name }) as HTMLInputElement;
const write = (value: string) =>
  fireEvent.change(screen.getByLabelText('Commit message'), {
    target: { value },
  });
/** The notice on screen: its strip has a tone only while it says something. */
const notice = () =>
  document.querySelector<HTMLElement>('.attached-notice__strip[data-tone]');
const said = () => notice()?.textContent ?? null;
const commitButton = () =>
  screen.getByRole('button', { name: /^Commit/ }) as HTMLButtonElement;

describe('CommitChooser', () => {
  beforeEach(() => {
    mocks.mutate.mockReset();
    mocks.copy.mockReset();
    forgetCommitChoices();
    mocks.commit = {};
  });

  test('says what happened to each file, marks staged ones, and leaves a risky new file out with the reason', () => {
    show();
    expect(screen.getByText('3 of 4 files chosen')).toBeTruthy();
    expect(box(/Changed.*bookings/).checked).toBe(true);
    expect(box(/Deleted.*weather\.ts.*Staged/).checked).toBe(true);
    expect(box(/New.*\.env.*Left out: environment file/).checked).toBe(false);
    expect(commitButton().textContent).toBe('Commit 3 files');
  });

  test('a file whose contents are not drawn says so, and ticking a risky one adds no line', () => {
    const view = show();
    mocks.changes = {
      ...mocks.changes,
      data: {
        diff: '',
        files: FILES,
        revision: REVISION,
        undrawn: ['docs/reply.md', '.env'],
      },
    };
    view.again();
    expect(box(/reply\.md.*Contents not shown below/)).toBeTruthy();
    fireEvent.click(box(/\.env/));
    expect(box(/\.env.*Check first: environment file/).checked).toBe(true);
    expect(screen.getAllByText('Contents not shown below')).toHaveLength(1);
  });

  test('sends the chosen files and the revision they were shown with', () => {
    const { props } = show();
    fireEvent.click(box(/weather/));
    write('  Fix page 2 ');
    expect(commitButton().textContent).toBe('Commit 2 files');
    fireEvent.click(commitButton());
    expect(props.onStart).toHaveBeenCalledOnce();
    expect(mocks.mutate).toHaveBeenCalledWith(
      {
        message: 'Fix page 2',
        revision: REVISION,
        paths: ['src/api/bookings.ts', 'docs/reply.md'],
      },
      // What this view does with the answer, and what still happens without it.
      expect.anything(),
      expect.anything(),
    );
  });

  test('a press that cannot commit says why in a notice with the next step, again on every press', () => {
    show();
    fireEvent.click(commitButton());
    expect(said()).toBe('Write a message first');
    expect(within(notice()!).getByRole('status')).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByLabelText('Commit message'),
    );
    fireEvent.click(commitButton());
    // A new answer, so it changes and is read out again.
    expect(said()).toBe('Write a message first Tried 2 times.');
    fireEvent.click(within(notice()!).getByRole('button', { name: 'Dismiss' }));
    expect(notice()).toBeNull();

    write('Something');
    fireEvent.click(screen.getByRole('button', { name: 'Choose all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose none' }));
    fireEvent.keyDown(screen.getByLabelText('Commit message'), {
      key: 'Enter',
    });
    // Another cause starts counting afresh.
    expect(said()).toBe('Choose at least one fileChoose all');
    fireEvent.click(
      within(notice()!).getByRole('button', { name: 'Choose all' }),
    );
    expect(screen.getByText('4 of 4 files chosen')).toBeTruthy();
    expect(notice()).toBeNull();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  test('a long list can be filtered, and Choose none then only touches what is shown', () => {
    const many = Array.from({ length: 12 }, (_, index) => ({
      path: index < 3 ? `docs/page-${index}.md` : `src/part-${index}.ts`,
      change: 'changed' as const,
      staged: false,
    }));
    show(many);
    fireEvent.change(screen.getByLabelText('Filter files to commit'), {
      target: { value: 'DOCS/' },
    });
    expect(
      within(screen.getByRole('list')).getAllByRole('checkbox'),
    ).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Choose none' }));
    expect(screen.getByText('9 of 12 files chosen')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Filter files to commit'), {
      target: { value: 'nothing here' },
    });
    expect(screen.getByText('Nothing matches this filter')).toBeTruthy();
    // What the button would commit is never out of sight without a word.
    fireEvent.click(
      screen.getByRole('button', { name: /^9 chosen, not shown here/ }),
    );
    expect(
      within(screen.getByRole('list')).getAllByRole('checkbox'),
    ).toHaveLength(12);
    expect(screen.queryByText(/not shown here/)).toBeNull();
  });

  test('a refusal keeps the message and the choices, and shows the new list', () => {
    const { again } = show();
    fireEvent.click(box(/bookings/));
    write('Keep me');
    fireEvent.click(commitButton());
    mocks.commit = {
      error: new StationHttpError(409, 'moved', { code: 'changes-moved' }),
    };
    mocks.changes = {
      ...mocks.changes,
      data: {
        diff: '',
        revision: 'c'.repeat(64),
        files: [...FILES, { path: 'late.ts', change: 'new', staged: false }],
      },
    };
    again();
    expect(said()).toContain('Nothing was committed: the files changed');
    expect(screen.getByDisplayValue('Keep me')).toBeTruthy();
    expect(box(/bookings/).checked).toBe(false);
    expect(box(/late\.ts/).checked).toBe(true);
  });

  test('names a nested repository it leaves out, and still commits when the patch cannot be drawn', () => {
    const { again } = show();
    mocks.changes = {
      ...mocks.changes,
      data: {
        diff: '',
        patchError: 'Worktree diff unavailable: too large',
        files: FILES,
        nested: ['vendor/map'],
        revision: REVISION,
      },
    };
    again();
    expect(screen.getByText('vendor/map').closest('li')?.textContent).toContain(
      'A repository of its own',
    );
    write('x');
    fireEvent.click(commitButton());
    expect(mocks.mutate).toHaveBeenCalledOnce();
  });

  test.each([
    [
      'partial-merge',
      'Choose all files',
      () => screen.getByText('4 of 4 files chosen'),
    ],
    ['detached-head', 'Choose a branch', null],
  ])('a %s refusal offers %s', (code, action, after) => {
    const { again, props } = show();
    write('x');
    fireEvent.click(commitButton());
    mocks.commit = { error: new StationHttpError(409, 'raw', { code }) };
    again();
    fireEvent.click(within(notice()!).getByRole('button', { name: action }));
    expect(notice()).toBeNull();
    after?.();
    expect(props.onChooseBranch).toHaveBeenCalledTimes(
      code === 'detached-head' ? 1 : 0,
    );
  });

  test('a notice leaves by itself once its cause is gone, and not before', () => {
    const { again } = show();
    fireEvent.click(commitButton());
    fireEvent.click(box(/bookings/));
    expect(said()).toContain('Write a message first');
    write('Now there is one');
    expect(notice()).toBeNull();

    fireEvent.click(commitButton());
    mocks.commit = {
      error: new StationHttpError(409, 'moved', { code: 'changes-moved' }),
    };
    again();
    expect(notice()).not.toBeNull();
    fireEvent.click(box(/bookings/));
    expect(notice()).toBeNull();
  });

  test('a secret can be left out from the refusal itself', () => {
    const { again } = show();
    fireEvent.click(box(/\.env/));
    write('x');
    fireEvent.click(commitButton());
    mocks.commit = {
      error: new StationHttpError(409, 'Not committed: .env', {
        code: 'secrets',
        details: { files: [{ path: '.env', reason: 'environment file' }] },
      }),
    };
    again();
    expect(said()).toContain('.env looks like a secret.');
    fireEvent.click(screen.getByRole('button', { name: 'Leave it out' }));
    expect(box(/\.env/).checked).toBe(false);
  });

  test('the list a commit recorded cannot be pressed again while the new one is read', () => {
    const { again } = show();
    fireEvent.click(box(/bookings/));
    write('x');
    fireEvent.click(commitButton());
    const { onSuccess } = mocks.mutate.mock.calls[0]![1] as {
      onSuccess: (result: { sha: string }) => void;
    };
    mocks.changes = { ...mocks.changes, isFetching: true };
    act(() => onSuccess({ sha: 'd' }));
    expect(commitButton().disabled).toBe(true);
    // It still shows what was committed, not what a fresh list would choose.
    expect(commitButton().textContent).toBe('Committed');
    expect(screen.getByText('2 of 4 files chosen')).toBeTruthy();
    mocks.changes = {
      ...mocks.changes,
      isFetching: false,
      data: {
        diff: '',
        files: [
          FILES[0]!,
          { path: 'src/new.ts', change: 'new', staged: false },
        ],
        revision: 'c'.repeat(64),
      },
    };
    again();
    expect(commitButton().disabled).toBe(false);
    // Left out stays left out; only a file new to the list starts ticked.
    expect(box(/bookings/).checked).toBe(false);
    expect(box(/src\/new\.ts/).checked).toBe(true);
  });

  test('a file left out stays out when the list leaves, and when the file changes again', () => {
    const { unmount } = show();
    fireEvent.click(box(/bookings/));
    unmount();
    const { again } = show();
    expect(box(/bookings/).checked).toBe(false);
    mocks.changes = {
      ...mocks.changes,
      data: { diff: '', files: [], revision: 'c'.repeat(64) },
    };
    again();
    mocks.changes = {
      ...mocks.changes,
      data: { diff: '', files: FILES, revision: 'd'.repeat(64) },
    };
    again();
    expect(box(/bookings/).checked).toBe(false);
    expect(box(/weather/).checked).toBe(true);
  });

  test('a half-written message and the ticks belong to their folder, and are there again on the way back', () => {
    const main = show();
    write('Round the tides');
    fireEvent.click(box(/bookings/));
    main.unmount();
    const message = () =>
      (screen.getByLabelText('Commit message') as HTMLInputElement).value;
    const copy = show(FILES, REVISION, '/copies/chat-1');
    expect(message()).toBe('');
    expect(box(/bookings/).checked).toBe(true);
    write('Fix page two');
    copy.unmount();
    show();
    expect(message()).toBe('Round the tides');
    expect(box(/bookings/).checked).toBe(false);
  });

  test('a commit that finishes after the person went to another folder still clears its own message, and only that', () => {
    const copy = show(FILES, REVISION, '/copies/chat-1');
    write('Fix page two');
    fireEvent.click(commitButton());
    const { onSuccess } = mocks.mutate.mock.calls[0]![2] as {
      onSuccess: () => void;
    };
    copy.unmount();
    const main = show();
    write('Round the tides');
    act(() => onSuccess());
    const message = () =>
      (screen.getByLabelText('Commit message') as HTMLInputElement).value;
    expect(message()).toBe('Round the tides');
    main.unmount();
    show(FILES, REVISION, '/copies/chat-1');
    expect(message()).toBe('');
  });

  test('a secret ticked for one commit starts unticked for the next', () => {
    const { again } = show();
    fireEvent.click(box(/\.env/));
    write('x');
    fireEvent.click(commitButton());
    const { onSuccess } = mocks.mutate.mock.calls[0]![1] as {
      onSuccess: (result: { sha: string }) => void;
    };
    act(() => onSuccess({ sha: 'd' }));
    mocks.changes = {
      ...mocks.changes,
      data: { diff: '', files: FILES, revision: 'c'.repeat(64) },
    };
    again();
    expect(box(/\.env/).checked).toBe(false);
  });

  test('copying the author commands answers in the same notice', async () => {
    mocks.copy.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { again } = show();
    write('x');
    fireEvent.click(commitButton());
    mocks.commit = {
      error: new StationHttpError(409, 'no author', { code: 'no-author' }),
    };
    again();
    const copy = () => screen.getByRole('button', { name: /^Copy/ });
    fireEvent.click(copy());
    expect(await screen.findByText(/^Couldn’t copy\./)).toBeTruthy();
    fireEvent.click(copy());
    expect(await screen.findByText(/^Copied\. Put in your name/)).toBeTruthy();
  });

  test('success reports how many files and what a hook changed, and an old Station says it cannot', () => {
    const { props, unmount } = show();
    write('x');
    fireEvent.click(commitButton());
    const { onSuccess } = mocks.mutate.mock.calls[0]![1] as {
      onSuccess: (result: { sha: string; changedByHook?: string[] }) => void;
    };
    act(() => onSuccess({ sha: 'd', changedByHook: ['src/api/bookings.ts'] }));
    expect(props.onCommitted).toHaveBeenCalledExactlyOnceWith({
      title: 'Committed 3 files',
      body: 'A Git hook also changed src/api/bookings.ts.',
    });
    unmount();
    show([], null);
    expect(screen.getByText(/too old to commit chosen files/)).toBeTruthy();
    expect(commitButton().disabled).toBe(true);
  });
});
