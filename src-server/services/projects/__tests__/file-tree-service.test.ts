import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type { FileEntry } from '../file-tree-service.js';

vi.mock('../../../telemetry/metrics.js', () => ({
  fileTreeOps: { add: vi.fn() },
}));

const { FileTreeService, isAccessRefusal } = await import(
  '../file-tree-service.js'
);
const { FileMentionIndex } = await import('../file-mention-index.js');

const makeTempDir = trackTempDirs();

describe('FileTreeService', () => {
  let dir: string;
  let svc: InstanceType<typeof FileTreeService>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'filetree-test-'));
    svc = new FileTreeService();
    // Create test structure
    mkdirSync(join(dir, 'src'), { recursive: true });
    mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(dir, 'index.ts'), 'export {}');
    writeFileSync(join(dir, 'src', 'app.ts'), 'const x = 1;');
    writeFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), '');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('listDirectory returns files and directories', async () => {
    const { entries } = await svc.listDirectory(dir);
    const names = entries.map((e) => e.name);
    expect(names).toContain('index.ts');
    expect(names).toContain('src');
  });

  test('listDirectory skips node_modules', async () => {
    const { entries } = await svc.listDirectory(dir, { depth: 3 });
    const allPaths = JSON.stringify(entries);
    expect(allPaths).not.toContain('node_modules');
  });

  test('a folder with many files hides nothing beside it: it is marked and lists on its own', async () => {
    mkdirSync(join(dir, 'assets'));
    for (let i = 1; i <= 520; i += 1)
      writeFileSync(join(dir, 'assets', `tile-${i}.svg`), '');
    writeFileSync(join(dir, 'zebra.md'), '');

    const { entries, truncated, total } = await svc.listDirectory(dir);
    expect(truncated).toBe(false);
    expect(total).toBe(entries.length);
    expect(entries.map(({ name }) => name)).toEqual(
      expect.arrayContaining(['assets', 'index.ts', 'src', 'zebra.md']),
    );
    expect(entries.find(({ name }) => name === 'assets')).toMatchObject({
      children: [],
      contents: 'not-loaded',
    });
    // The other folder is still opened.
    const src = entries.find(({ name }) => name === 'src')!;
    expect(src.contents).toBeUndefined();
    expect(src.children!.length).toBeGreaterThan(0);

    const alone = await svc.listDirectory(join(dir, 'assets'), { depth: 0 });
    expect(alone.entries).toHaveLength(520);
    expect(alone.entries[1]!.name).toBe('tile-2.svg');
  });

  test('a folder below the asked depth is marked, never shown as empty', async () => {
    mkdirSync(join(dir, 'a', 'b', 'c', 'd', 'e'), { recursive: true });
    mkdirSync(join(dir, 'really-empty'));
    const { entries } = await svc.listDirectory(dir);
    const at = (path: string) =>
      path
        .split('/')
        .reduce<FileEntry[]>(
          (level, name) => level.find((e) => e.name === name)!.children!,
          entries,
        );
    expect(at('a/b/c')).toMatchObject([
      { path: 'a/b/c/d', contents: 'not-loaded' },
    ]);
    expect(
      entries.find(({ name }) => name === 'really-empty'),
    ).not.toHaveProperty('contents');
  });

  test('says when one folder holds more than an answer carries', async () => {
    for (const name of ['c.md', 'd.md', 'node_modules-notes.md'])
      writeFileSync(join(dir, name), '');
    const whole = await svc.listDirectory(dir, { depth: 0 });
    const { entries, truncated, total } = await svc.listDirectory(dir, {
      depth: 0,
      maxEntries: 2,
    });
    expect(truncated).toBe(true);
    // The same first entries, and how many there are in all.
    expect(entries).toEqual(whole.entries.slice(0, 2));
    expect(total).toBe(whole.entries.length);
  });

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'a folder Station may not read says so, inside a list and on its own',
    async () => {
      const locked = join(dir, 'locked');
      mkdirSync(locked);
      writeFileSync(join(locked, 'a.txt'), '');
      chmodSync(locked, 0o000);
      try {
        const { entries } = await svc.listDirectory(dir);
        expect(entries.find(({ name }) => name === 'locked')!.contents).toBe(
          'unreadable',
        );
        await expect(svc.listDirectory(locked)).rejects.toSatisfy(
          isAccessRefusal,
        );
      } finally {
        chmodSync(locked, 0o755);
      }
    },
  );

  test('listDirectory yields to the event loop while traversing files', async () => {
    for (let i = 0; i < 100; i += 1) writeFileSync(join(dir, `entry-${i}`), '');
    let heartbeats = 0;
    const timer = setInterval(() => {
      heartbeats += 1;
    }, 1);
    try {
      const { entries } = await svc.listDirectory(dir);
      expect(entries.length).toBeGreaterThanOrEqual(100);
      expect(heartbeats).toBeGreaterThan(0);
    } finally {
      clearInterval(timer);
    }
  });

  test('readFile returns content', async () => {
    await expect(svc.readFile(join(dir, 'index.ts'))).resolves.toBe(
      'export {}',
    );
  });

  test('readFile throws for missing file', async () => {
    await expect(svc.readFile(join(dir, 'nope.ts'))).rejects.toMatchObject({
      code: 'not-found',
    });
  });

  test('readFileWithin refuses oversized files', async () => {
    const path = join(dir, 'large.txt');
    writeFileSync(path, 'x'.repeat(2 * 1024 * 1024 + 1));
    await expect(svc.readFileWithin(dir, 'large.txt')).rejects.toMatchObject({
      code: 'file-too-large',
    });
  });

  test('readFileWithin yields to the event loop during a contained file read', async () => {
    writeFileSync(join(dir, 'large.txt'), 'x'.repeat(2 * 1024 * 1024));
    let yielded = false;
    const heartbeat = setImmediate(() => {
      yielded = true;
    });
    try {
      expect(await svc.readFileWithin(dir, 'large.txt')).toHaveLength(
        2 * 1024 * 1024,
      );
      expect(yielded).toBe(true);
    } finally {
      clearImmediate(heartbeat);
    }
  });

  test('searchFiles finds matching files', async () => {
    const results = await svc.searchFiles(dir, 'index');
    expect(results.entries.some((e) => e.name === 'index.ts')).toBe(true);
  });

  test('searchFiles returns nested files and directories within its result bound', async () => {
    const results = await svc.searchFiles(dir, '', 2);
    expect(results.entries).toHaveLength(2);
    expect((await svc.searchFiles(dir, 'src/app')).entries).toEqual([
      expect.objectContaining({ path: join('src', 'app.ts'), type: 'file' }),
    ]);
  });

  test('searchFiles finds a path beyond the legacy first-500 listing window', async () => {
    const crowded = join(dir, 'crowded');
    mkdirSync(crowded);
    for (let index = 0; index < 520; index += 1)
      writeFileSync(
        join(crowded, `filler-${String(index).padStart(3, '0')}`),
        '',
      );
    writeFileSync(join(crowded, 'target-after-window.ts'), '');

    expect(
      (await svc.searchFiles(dir, 'crowded/target-after')).entries,
    ).toEqual([
      expect.objectContaining({
        path: join('crowded', 'target-after-window.ts'),
      }),
    ]);
  });

  test('searchFiles does not offer dependency or build folders', async () => {
    const results = await svc.searchFiles(dir, 'index');
    expect(results.entries.map((e) => e.path)).toEqual(['index.ts']);
  });

  test('searchFiles finds a file beyond the old 5,000-entry scan cap', async () => {
    // 5,200 filler files before the target in name order: the previous walk
    // stopped after scanning 5,000 entries and never reached `zz-late/`.
    for (let directory = 0; directory < 52; directory += 1) {
      const bulk = join(dir, `bulk-${String(directory).padStart(2, '0')}`);
      mkdirSync(bulk);
      for (let file = 0; file < 100; file += 1)
        writeFileSync(
          join(bulk, `filler-${String(file).padStart(3, '0')}.txt`),
          '',
        );
    }
    mkdirSync(join(dir, 'zz-late'));
    writeFileSync(join(dir, 'zz-late', 'target-beyond-cap.ts'), '');

    const result = await svc.searchFiles(dir, 'target-beyond', 10);
    expect(result.entries).toEqual([
      expect.objectContaining({
        name: 'target-beyond-cap.ts',
        path: join('zz-late', 'target-beyond-cap.ts'),
        type: 'file',
      }),
    ]);
    expect(result.scanTruncated).toBe(false);
  });

  test('searchFiles ranks basename prefixes above folder-only matches', async () => {
    mkdirSync(join(dir, 'app-config'));
    writeFileSync(join(dir, 'app-config', 'settings.json'), '');
    const result = await svc.searchFiles(dir, 'app', 10);
    expect(result.entries.map((e) => e.path)).toEqual([
      'app-config',
      join('src', 'app.ts'),
      join('app-config', 'settings.json'),
    ]);
  });

  test('searchFiles by name matches what was typed, and counts only that', async () => {
    mkdirSync(join(dir, 'envoy'));
    writeFileSync(join(dir, 'envoy', 'plan-v.md'), '');
    writeFileSync(join(dir, '.env.sample'), '');
    const paths = async (query: string) =>
      (await svc.searchFiles(dir, query, 1, 'name')).entries.map(
        ({ path }) => path,
      );
    // Scattered letters match a mention, never a filter.
    const { scanTruncated, entries } = await svc.searchFiles(
      dir,
      '.env',
      1,
      'name',
    );
    expect(entries.map(({ path }) => path)).toEqual(['.env.sample']);
    expect(scanTruncated).toBe(false);
    // Names only, until the query names a folder.
    expect(await paths('envoy')).toEqual(['envoy']);
    expect(await paths('envoy/pl')).toEqual(['envoy/plan-v.md']);
  });

  test('searchFiles reports truncation when the index hits its cap', async () => {
    const capped = new FileTreeService({
      mentionIndex: new FileMentionIndex({ maxEntriesPerWorkspace: 2 }),
    });
    expect((await capped.searchFiles(dir, '', 50)).scanTruncated).toBe(true);
  });

  test('searchFiles reports truncation when more paths match than it returns', async () => {
    const result = await svc.searchFiles(dir, '', 1);
    expect(result.entries).toHaveLength(1);
    expect(result.scanTruncated).toBe(true);
  });

  test('searchFiles reuses its index across queries instead of walking per query', async () => {
    const listGitFiles = vi.fn(async () => ['index.ts', 'src/app.ts']);
    const indexed = new FileTreeService({
      mentionIndex: new FileMentionIndex({ listGitFiles }),
    });
    for (const query of ['a', 'ap', 'app', 'src/app', 'index'])
      await indexed.searchFiles(dir, query);
    expect(listGitFiles).toHaveBeenCalledTimes(1);
  });

  test('searchFiles verifies index entries on disk and never follows a symlink out', async () => {
    const outside = makeTempDir('filetree-outside-');
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    symlinkSync(join(outside, 'secret.txt'), join(dir, 'secret-link.txt'));
    symlinkSync(outside, join(dir, 'outside-dir'));
    const indexed = new FileTreeService({
      mentionIndex: new FileMentionIndex({
        // A hostile or stale listing: escapes, symlinks and a deleted file.
        listGitFiles: async () => [
          '../outside-secret.txt',
          'secret-link.txt',
          'outside-dir/secret.txt',
          'deleted.txt',
          'index.ts',
        ],
      }),
    });
    expect(
      (await indexed.searchFiles(dir, '')).entries.map((e) => e.path),
    ).toEqual(['index.ts']);
    expect((await indexed.searchFiles(dir, 'secret')).entries).toEqual([]);
  });

  test('searchFiles offers a file created through the service immediately', async () => {
    await svc.searchFiles(dir, 'fresh');
    svc.createEntry(dir, 'src/fresh-file.ts', 'file');
    expect(
      (await svc.searchFiles(dir, 'fresh')).entries.map((e) => e.path),
    ).toEqual([join('src', 'fresh-file.ts')]);
    svc.deleteEntry(dir, 'src/fresh-file.ts');
    expect((await svc.searchFiles(dir, 'fresh')).entries).toEqual([]);
  });

  describe('mutations', () => {
    test('a replacement and its retry leave an existing staging file and the original intact', () => {
      const target = join(dir, 'index.ts');
      const staging = `${target}.station-replace-${process.pid}`;
      writeFileSync(staging, 'another draft');
      for (const content of ['next', 'retry']) {
        expect(() => svc.writeTextFileWithin(dir, 'index.ts', content)).toThrow(
          expect.objectContaining({ code: 'EEXIST' }),
        );
        expect(readFileSync(staging, 'utf8')).toBe('another draft');
        expect(readFileSync(target, 'utf8')).toBe('export {}');
      }
    });

    test('atomically replaces bounded text inside the workspace', () => {
      const entry = svc.writeTextFileWithin(dir, 'src/app.ts', 'next\n');
      expect(entry.path).toBe(join('src', 'app.ts'));
      expect(readFileSync(join(dir, 'src', 'app.ts'), 'utf8')).toBe('next\n');
      expect(() =>
        svc.writeTextFileWithin(dir, '../outside.txt', 'no'),
      ).toThrow('Path escapes workspace');
      expect(() =>
        svc.writeTextFileWithin(dir, 'too-large.txt', 'x'.repeat(513 * 1024)),
      ).toThrow('write budget');
    });

    test('createEntry creates a file and returns a relative entry', () => {
      const entry = svc.createEntry(dir, 'src/new.ts', 'file');
      expect(entry).toMatchObject({
        name: 'new.ts',
        path: join('src', 'new.ts'),
        type: 'file',
      });
      expect(existsSync(join(dir, 'src', 'new.ts'))).toBe(true);
    });

    test('createEntry creates intermediate directories for a nested file', () => {
      svc.createEntry(dir, 'a/b/c/leaf.ts', 'file');
      expect(existsSync(join(dir, 'a', 'b', 'c', 'leaf.ts'))).toBe(true);
    });

    test('createEntry creates a directory', () => {
      const entry = svc.createEntry(dir, 'pkg', 'directory');
      expect(entry.type).toBe('directory');
      expect(existsSync(join(dir, 'pkg'))).toBe(true);
    });

    test('createEntry rejects an existing path', () => {
      expect(() => svc.createEntry(dir, 'index.ts', 'file')).toThrow(
        'Already exists',
      );
    });

    test('renameEntry moves content and removes the source', () => {
      svc.renameEntry(dir, 'index.ts', 'src/renamed.ts');
      expect(existsSync(join(dir, 'index.ts'))).toBe(false);
      expect(readFileSync(join(dir, 'src', 'renamed.ts'), 'utf8')).toBe(
        'export {}',
      );
    });

    test('renameEntry rejects when the destination exists', () => {
      expect(() => svc.renameEntry(dir, 'index.ts', 'src/app.ts')).toThrow(
        'Already exists',
      );
    });

    test('deleteEntry removes a file', () => {
      svc.deleteEntry(dir, 'index.ts');
      expect(existsSync(join(dir, 'index.ts'))).toBe(false);
    });

    test('deleteEntry removes a directory recursively', () => {
      svc.deleteEntry(dir, 'src');
      expect(existsSync(join(dir, 'src'))).toBe(false);
    });

    test('deleteEntry throws for a missing target', () => {
      expect(() => svc.deleteEntry(dir, 'nope.ts')).toThrow('Not found');
    });

    describe('workspace containment', () => {
      test('rejects a final symlink instead of reading outside content', async () => {
        const outside = join(dir, '..', `outside-${Date.now()}.txt`);
        writeFileSync(outside, 'outside secret');
        symlinkSync(outside, join(dir, 'outside-link.txt'));

        await expect(
          svc.readFileWithin(dir, 'outside-link.txt'),
        ).rejects.toThrow('Symlink target is not allowed');
        rmSync(outside, { force: true });
      });

      test('rejects a final symlink instead of deleting its in-workspace target', () => {
        writeFileSync(join(dir, 'protected.txt'), 'keep me');
        symlinkSync('protected.txt', join(dir, 'protected-link.txt'));

        expect(() => svc.deleteEntry(dir, 'protected-link.txt')).toThrow(
          'Symlink target is not allowed',
        );
        expect(readFileSync(join(dir, 'protected.txt'), 'utf8')).toBe(
          'keep me',
        );
      });

      test('rejects an intermediate symlink that escapes the workspace', async () => {
        const outside = mkdtempSync(join(tmpdir(), 'filetree-outside-'));
        writeFileSync(join(outside, 'secret.txt'), 'outside secret');
        symlinkSync(outside, join(dir, 'outside-directory'));

        await expect(
          svc.readFileWithin(dir, 'outside-directory/secret.txt'),
        ).rejects.toThrow('Path escapes workspace');
        rmSync(outside, { recursive: true, force: true });
      });

      test('rejects a parent-traversal target', () => {
        expect(() => svc.createEntry(dir, '../escape.ts', 'file')).toThrow(
          'escapes workspace',
        );
        expect(existsSync(join(dir, '..', 'escape.ts'))).toBe(false);
      });

      test('rejects a deep traversal payload', () => {
        expect(() =>
          svc.deleteEntry(dir, '../../../../../../tmp/anything'),
        ).toThrow('escapes workspace');
      });

      test('rejects an absolute target', () => {
        expect(() => svc.createEntry(dir, '/etc/evil', 'file')).toThrow(
          'escapes workspace',
        );
      });

      test('rejects operating on the workspace root itself', () => {
        expect(() => svc.deleteEntry(dir, '.')).toThrow('escapes workspace');
      });

      test('rejects a traversal rename in either operand', () => {
        expect(() => svc.renameEntry(dir, 'index.ts', '../out.ts')).toThrow(
          'escapes workspace',
        );
        expect(() => svc.renameEntry(dir, '../in.ts', 'index2.ts')).toThrow(
          'escapes workspace',
        );
      });
    });
  });
});
