import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { execGitSync } from '../../../utils/git-exec.js';
import {
  FileMentionIndex,
  indexFromFiles,
  isIgnored,
  listGitWorkspaceFiles,
  parseIgnoreRules,
  rankIndexedPaths,
} from '../file-mention-index.js';

const makeTempDir = trackTempDirs();

function paths(result: { candidates: { path: string }[] }): string[] {
  return result.candidates.map((candidate) => candidate.path);
}

function write(root: string, rel: string, content = ''): void {
  const abs = join(root, ...rel.split('/'));
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content);
}

/** A manually advanced clock for freshness and idle tests. */
function clock(start = 1_000_000) {
  let time = start;
  return {
    now: () => time,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

describe('indexFromFiles', () => {
  test('adds each ancestor folder once and keeps file types', () => {
    const { entries, truncated } = indexFromFiles(
      ['src/app/main.ts', 'src/app/util.ts', 'README.md', 'vendor/nested/'],
      100,
    );
    expect(truncated).toBe(false);
    expect(entries.map((e) => [e.path, e.type])).toEqual([
      ['src', 'directory'],
      ['src/app', 'directory'],
      ['src/app/main.ts', 'file'],
      ['src/app/util.ts', 'file'],
      ['README.md', 'file'],
      ['vendor', 'directory'],
      ['vendor/nested', 'directory'],
    ]);
  });

  test('stops at its entry cap and reports truncation', () => {
    const { entries, truncated } = indexFromFiles(['a/b/c.ts', 'd.ts'], 2);
    expect(entries.map((e) => e.path)).toEqual(['a', 'a/b']);
    expect(truncated).toBe(true);
  });

  test('refuses paths that leave the listing root', () => {
    const { entries } = indexFromFiles(
      ['../outside.ts', '/abs.ts', 'ok.ts'],
      9,
    );
    expect(entries.map((e) => e.path)).toEqual(['ok.ts']);
  });
});

describe('rankIndexedPaths', () => {
  const { entries } = indexFromFiles(
    [
      'src/rebutton.ts',
      'src/b-u-t-t-o-n.ts',
      'src/icon-button.ts',
      'src/IconButton.ts',
      'src/Button.tsx',
      'src/button.ts',
      'button-docs/readme.md',
      'packages/button/',
      'src/other.ts',
    ],
    100,
  );

  test('orders exact, prefix, boundary, contains, then fuzzy matches', () => {
    expect(paths(rankIndexedPaths(entries, 'button', 50))).toEqual([
      // exact basename
      'packages/button',
      // basename prefix, shorter path first
      'button-docs',
      'src/button.ts',
      'src/Button.tsx',
      // path prefix outside the basename
      'button-docs/readme.md',
      // word boundary: camelCase at 8 before `-` at 9
      'src/IconButton.ts',
      'src/icon-button.ts',
      // plain substring
      'src/rebutton.ts',
      // subsequence only
      'src/b-u-t-t-o-n.ts',
    ]);
  });

  test('counts every match while returning only the bound', () => {
    const result = rankIndexedPaths(entries, 'button', 3);
    expect(paths(result)).toEqual([
      'packages/button',
      'button-docs',
      'src/button.ts',
    ]);
    expect(result.matched).toBe(9);
  });

  test('matches path queries with either separator and a leading ./', () => {
    expect(paths(rankIndexedPaths(entries, './src\\Butt', 2))).toEqual([
      'src/button.ts',
      'src/Button.tsx',
    ]);
  });

  test('breaks equal scores by path so repeated queries agree', () => {
    const tied = indexFromFiles(['b/x.ts', 'a/x.ts', 'c/x.ts'], 10).entries;
    const first = paths(rankIndexedPaths(tied, 'x.ts', 10));
    expect(first).toEqual(['a/x.ts', 'b/x.ts', 'c/x.ts']);
    expect(paths(rankIndexedPaths([...tied].reverse(), 'x.ts', 10))).toEqual(
      first,
    );
  });

  test('the bounded selection equals the head of a full ranking', () => {
    const many = indexFromFiles(
      Array.from(
        { length: 400 },
        (_, i) => `dir-${i % 17}/file-${(i * 7919) % 400}.ts`,
      ),
      10_000,
    ).entries;
    const full = paths(rankIndexedPaths(many, 'fi1', 10_000));
    expect(paths(rankIndexedPaths(many, 'fi1', 25))).toEqual(full.slice(0, 25));
  });

  test('an empty query lists shallow paths first, folders before files', () => {
    expect(paths(rankIndexedPaths(entries, '', 4))).toEqual([
      'button-docs',
      'packages',
      'src',
      'packages/button',
    ]);
  });
});

describe('ignore rules', () => {
  test('applies globs, anchoring, folder-only rules and negation', () => {
    const rules = parseIgnoreRules(
      [
        '# comment',
        '*.log',
        '/out',
        'cache/',
        'docs/**/draft-*.md',
        '!keep.log',
      ].join('\n'),
      '',
    );
    expect(isIgnored(rules, 'a/b/trace.log', false)).toBe(true);
    expect(isIgnored(rules, 'a/keep.log', false)).toBe(false);
    expect(isIgnored(rules, 'out', true)).toBe(true);
    expect(isIgnored(rules, 'src/out', true)).toBe(false);
    expect(isIgnored(rules, 'src/cache', true)).toBe(true);
    expect(isIgnored(rules, 'src/cache', false)).toBe(false);
    expect(isIgnored(rules, 'docs/x/y/draft-1.md', false)).toBe(true);
    expect(isIgnored(rules, 'docs/draft-1.md', false)).toBe(true);
    expect(isIgnored(rules, 'docs/final.md', false)).toBe(false);
  });

  test('scopes a nested ignore file to its own folder', () => {
    const rules = parseIgnoreRules('generated', 'pkg');
    expect(isIgnored(rules, 'pkg/generated', true)).toBe(true);
    expect(isIgnored(rules, 'pkg/sub/generated', true)).toBe(true);
    expect(isIgnored(rules, 'other/generated', true)).toBe(false);
  });
});

describe('FileMentionIndex', () => {
  test('lists a workspace once for many queries', async () => {
    const listGitFiles = vi.fn(async () => ['src/a.ts', 'src/b.ts']);
    const index = new FileMentionIndex({ listGitFiles });
    for (const query of ['s', 'sr', 'src', 'src/', 'src/a'])
      await index.query('/workspace', query, 10);
    expect(listGitFiles).toHaveBeenCalledTimes(1);
    index.dispose();
  });

  test('coalesces concurrent first queries into one listing', async () => {
    const listGitFiles = vi.fn(async () => ['a.ts']);
    const index = new FileMentionIndex({ listGitFiles });
    await Promise.all([
      index.query('/w', 'a', 5),
      index.query('/w', 'b', 5),
      index.query('/w', '', 5),
    ]);
    expect(listGitFiles).toHaveBeenCalledTimes(1);
    index.dispose();
  });

  test('rebuilds after its freshness window and finds a new file', async () => {
    const time = clock();
    const files = ['old.ts'];
    const listGitFiles = vi.fn(async () => [...files]);
    const index = new FileMentionIndex({
      listGitFiles,
      now: time.now,
      freshMs: 1_000,
    });
    expect(paths(await index.query('/w', 'new', 5))).toEqual([]);
    files.push('new.ts');
    time.advance(999);
    expect(paths(await index.query('/w', 'new', 5))).toEqual([]);
    time.advance(2);
    expect(paths(await index.query('/w', 'new', 5))).toEqual(['new.ts']);
    expect(listGitFiles).toHaveBeenCalledTimes(2);
    index.dispose();
  });

  test('answers from the previous index when a rebuild is slow', async () => {
    const time = clock();
    let release: (() => void) | undefined;
    let calls = 0;
    const index = new FileMentionIndex({
      now: time.now,
      freshMs: 10,
      refreshWaitMs: 5,
      listGitFiles: async () => {
        calls += 1;
        if (calls === 1) return ['old.ts'];
        await new Promise<void>((resolveRelease) => {
          release = resolveRelease;
        });
        return ['old.ts', 'new.ts'];
      },
    });
    await index.query('/w', '', 5);
    time.advance(20);
    expect(paths(await index.query('/w', '', 5))).toEqual(['old.ts']);
    release?.();
    await vi.waitFor(async () => {
      expect(paths(await index.query('/w', '', 5))).toEqual([
        'new.ts',
        'old.ts',
      ]);
    });
    index.dispose();
  });

  test('invalidate and markStale force the next query to relist', async () => {
    const listGitFiles = vi.fn(async () => ['a.ts']);
    const index = new FileMentionIndex({ listGitFiles });
    await index.query('/w', 'a', 5);
    index.invalidate('/w/sub/file.ts');
    await index.query('/w', 'a', 5);
    expect(listGitFiles).toHaveBeenCalledTimes(2);
    index.markStale('/w');
    await index.query('/w', 'a', 5);
    expect(listGitFiles).toHaveBeenCalledTimes(3);
    // A change elsewhere leaves the index alone.
    index.invalidate('/elsewhere/file.ts');
    await index.query('/w', 'a', 5);
    expect(listGitFiles).toHaveBeenCalledTimes(3);
    index.dispose();
  });

  test('evicts an index nobody queried within the idle window', async () => {
    const time = clock();
    const index = new FileMentionIndex({
      now: time.now,
      idleMs: 1_000,
      listGitFiles: async () => ['a.ts'],
    });
    await index.query('/one', '', 5);
    time.advance(500);
    await index.query('/two', '', 5);
    expect(index.roots()).toEqual(['/one', '/two']);
    time.advance(600);
    await index.query('/two', '', 5);
    expect(index.roots()).toEqual(['/two']);
    index.dispose();
  });

  test('drops least recently used workspaces past the total path cap', async () => {
    const index = new FileMentionIndex({
      maxTotalEntries: 5,
      listGitFiles: async () => ['a.ts', 'b.ts', 'c.ts'],
    });
    await index.query('/one', '', 5);
    await index.query('/two', '', 5);
    expect(index.roots()).toEqual(['/two']);
    index.dispose();
  });

  test('walks outside git, honoring .gitignore and skipping symlinks', async () => {
    const root = realpathSync(makeTempDir('mention-walk-'));
    write(root, '.gitignore', 'coverage/\n*.tmp\n!keep.tmp\n');
    write(root, 'src/app.ts');
    write(root, 'src/scratch.tmp');
    write(root, 'src/keep.tmp');
    write(root, 'coverage/report.html');
    write(root, 'node_modules/pkg/index.js');
    write(root, 'pkg/.gitignore', 'generated\n');
    write(root, 'pkg/generated/out.ts');
    write(root, 'pkg/source.ts');
    symlinkSync(join(root, 'src'), join(root, 'linked-src'));
    const index = new FileMentionIndex({ listGitFiles: async () => null });
    const listed = paths(await index.query(root, '', 100)).sort();
    expect(listed).toEqual(
      [
        '.gitignore',
        'pkg',
        'pkg/.gitignore',
        'pkg/source.ts',
        'src',
        'src/app.ts',
        'src/keep.tmp',
      ].sort(),
    );
    index.dispose();
  });

  test('lists tracked and untracked files from git without ignored ones', async () => {
    const root = realpathSync(makeTempDir('mention-git-'));
    execGitSync(['init', '-q'], { cwd: root });
    write(root, '.gitignore', 'node_modules/\ndist/\n*.log\n');
    write(root, 'src/tracked.ts');
    execGitSync(['add', '.gitignore', 'src/tracked.ts'], { cwd: root });
    write(root, 'src/untracked.ts');
    write(root, 'debug.log');
    write(root, 'dist/bundle.js');
    write(root, 'node_modules/pkg/index.js');
    expect((await listGitWorkspaceFiles(root))?.sort()).toEqual([
      '.gitignore',
      'src/tracked.ts',
      'src/untracked.ts',
    ]);
    const index = new FileMentionIndex();
    expect(paths(await index.query(root, 'ts', 10)).sort()).toEqual([
      'src/tracked.ts',
      'src/untracked.ts',
    ]);
    index.dispose();
  });
});
