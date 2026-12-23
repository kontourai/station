// @vitest-environment jsdom

import type { CodingChangedFile } from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  commit: {} as Record<string, unknown>,
  changes: {} as Record<string, unknown>,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCodingChangesQuery: () => mocks.changes,
  useGitCommitMutation: () => ({
    mutate: mocks.mutate,
    isPending: false,
    error: null,
    ...mocks.commit,
  }),
}));

import { CommitChooser } from '../CommitChooser';

const REVISION = 'b'.repeat(64);
const FILES: CodingChangedFile[] = [
  { path: 'src/api/bookings.ts', change: 'changed', staged: false },
  { path: 'src/api/weather.ts', change: 'deleted', staged: true },
  { path: 'docs/reply.md', change: 'new', staged: false },
  { path: '.env', change: 'new', staged: false, concern: 'environment file' },
];

function show(files = FILES, revision: string | null = REVISION) {
  mocks.changes = {
    data: { diff: '', files, revision },
    isLoading: false,
    isError: false,
  };
  const props = {
    location: { projectSlug: 'acme', workingDir: '/repo' },
    disabled: false,
    onStart: vi.fn(),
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
const commitButton = () =>
  screen.getByRole('button', { name: /^Commit/ }) as HTMLButtonElement;

describe('CommitChooser', () => {
  beforeEach(() => {
    mocks.mutate.mockReset();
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
      expect.anything(),
    );
  });

  test('the message and at least one file are asked for in words, and Enter cannot skip them', () => {
    show();
    fireEvent.keyDown(screen.getByLabelText('Commit message'), {
      key: 'Enter',
    });
    expect(commitButton().disabled).toBe(true);
    write('Something');
    fireEvent.click(screen.getByRole('button', { name: 'Choose all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose none' }));
    expect(screen.getByText('Choose at least one file.')).toBeTruthy();
    expect(commitButton().textContent).toBe('Commit');
    fireEvent.keyDown(screen.getByLabelText('Commit message'), {
      key: 'Enter',
    });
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
    expect(screen.getByText('No file matches this filter.')).toBeTruthy();
  });

  test('a refusal keeps the message and the choices, and shows the new list', () => {
    const { again } = show();
    fireEvent.click(box(/bookings/));
    write('Keep me');
    fireEvent.click(commitButton());
    const sentence =
      'Nothing was committed: the files changed after this list was read. Look at the new list, then commit again';
    mocks.commit = {
      error: new StationHttpError(409, sentence, { code: 'changes-moved' }),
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
    expect(screen.getByRole('alert').textContent).toBe(sentence);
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
    expect(
      screen.getByText('Not included: vendor/map, a repository of its own.'),
    ).toBeTruthy();
    write('x');
    expect(commitButton().disabled).toBe(false);
  });

  test('says when a hook changed files, and when the Station cannot commit chosen files', () => {
    mocks.commit = {
      data: { sha: 'd', changedByHook: ['src/api/bookings.ts'] },
    };
    const { unmount } = show();
    expect(screen.getByRole('status').textContent).toContain(
      'src/api/bookings.ts',
    );
    unmount();
    mocks.commit = {};
    show([], null);
    write('x');
    expect(screen.getByText(/too old to commit chosen files/)).toBeTruthy();
    expect(commitButton().disabled).toBe(true);
  });
});
