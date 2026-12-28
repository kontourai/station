import { expect, test } from 'vitest';
import {
  unsavedWorkLabel,
  worktreePreservationLabel,
} from '../worktree-preservation';

test.each([
  [{ files: 2, commits: 0 }, '2 files aren’t saved anywhere else'],
  [{ files: 0, commits: 1 }, '1 commit isn’t saved anywhere else'],
  [
    { files: 2, commits: 3 },
    '2 files and 3 commits aren’t saved anywhere else',
  ],
  [
    { files: 1, commits: 0, names: ['docs/plan.md'] },
    'plan.md isn’t saved anywhere else',
  ],
  // Several changed files are counted; one Git ignores is always named.
  [
    { files: 2, commits: 0, names: ['a.ts', 'b.ts'] },
    '2 files aren’t saved anywhere else',
  ],
  [
    { files: 2, commits: 1, ignored: 1, names: ['.env', 'b.ts'] },
    '.env, 1 more file and 1 commit aren’t saved anywhere else',
  ],
  [
    {
      files: 1,
      commits: 0,
      repositories: 1,
      names: ['node_modules/local/'],
    },
    'A Git repository in node_modules/local isn’t saved anywhere else',
  ],
  [
    {
      files: 4,
      commits: 1,
      ignored: 1,
      repositories: 1,
      names: ['apps/harbor-map/node_modules/@tides/parser/', '.env', 'a', 'b'],
    },
    'A Git repository in …/parser, .env, 2 more files and 1 commit aren’t saved anywhere else',
  ],
  [
    { files: 2, commits: 0, repositories: 2, names: ['a/', 'b/'] },
    '2 Git repositories aren’t saved anywhere else',
  ],
  [{ files: 1000, commits: 0 }, '1000+ files aren’t saved anywhere else'],
  [
    {
      files: 1,
      commits: 0,
      names: ['notes/a-very-long-file-name-that-somebody-wrote-by-hand.md'],
    },
    'a-very-long-file-na…e-by-hand.md isn’t saved anywhere else',
  ],
])('%o reads as one sentence', (unsaved, sentence) => {
  expect(unsavedWorkLabel(unsaved)).toBe(sentence);
});

test('nothing unsaved is no sentence, and a reason without numbers still is', () => {
  expect(unsavedWorkLabel({ files: 0, commits: 0 })).toBeUndefined();
  expect(worktreePreservationLabel({ reason: 'unsaved-work' })).toBe(
    'Kept because its work isn’t saved anywhere else',
  );
});
