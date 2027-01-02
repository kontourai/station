import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { parsePatchFiles } from '@pierre/diffs';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { codingDiffFixture } from '../../../routes/projects/__tests__/fixtures/coding-worktree-diff.js';
import { textOf } from '../git-names.js';
import { readProjectRepository } from '../git-read-repository.js';
import { patchedName, readWorkspaceDiff } from '../workspace-diff-service.js';
import type { WorkspaceFilePreviewFsPort } from '../workspace-file-preview-service.js';

/** What happens in the folder just before Git does something. */
type Once = { once: (() => void) | undefined };
const [beforeNames, beforePatch, listing] = vi.hoisted(() => [
  { once: undefined } as Once,
  { once: undefined } as Once,
  /** Right after Git has listed the new files, not before. */
  { once: undefined } as Once,
]);
/** The same, each time and not only once. */
const listings = vi.hoisted(() => ({ done: () => undefined as void }));
vi.mock('../../../utils/git-exec.js', async (importActual) => {
  const actual =
    await importActual<typeof import('../../../utils/git-exec.js')>();
  const run = (what: Once) => {
    const { once } = what;
    what.once = undefined;
    once?.();
  };
  return {
    ...actual,
    execGit: async (...call: Parameters<typeof actual.execGit>) => {
      const [args] = call;
      if (args.includes('--name-only')) run(beforeNames);
      else if (args.includes('diff')) run(beforePatch);
      const answer = await actual.execGit(...call);
      if (args.includes('ls-files') && args.includes('--others')) {
        run(listing);
        listings.done();
      }
      return answer;
    },
  };
});

const makeTempDir = trackTempDirs();
const fixture = () => codingDiffFixture(makeTempDir('station-diff-safety-'));
const fsPort: WorkspaceFilePreviewFsPort = {
  noFollow: constants.O_NOFOLLOW,
  lstat: lstatSync,
  realpath: realpathSync,
  open: openSync,
  fstat: fstatSync,
  read: readSync,
  close: closeSync,
};
/** Commits all there is; thousands of files take their time on Windows. */
function commitAll(f: ReturnType<typeof fixture>): void {
  const who = ['-c', 'user.name=Kim', '-c', 'user.email=kim@example.test'];
  for (const args of [
    ['add', '--all'],
    [...who, 'commit', '-qm', 'Files'],
  ])
    execFileSync('git', args, {
      cwd: f.root,
      windowsHide: true,
      timeout: 150_000,
      // Windows warns of the line endings of each of them.
      stdio: 'ignore',
    });
}
async function patch(f: ReturnType<typeof fixture>, query = '') {
  const response = await f.request(query);
  const body = (await response.json()) as {
    success: boolean;
    data?: {
      diff: string;
      undrawn?: string[];
      undrawnReasons?: Record<string, string>;
      changing?: boolean;
      unnamed?: number;
      files?: { path: string }[];
      nested?: string[];
    };
    error?: string;
  };
  return { response, body };
}

/** The files a patch shows, by name. */
const drawn = (body: Awaited<ReturnType<typeof patch>>['body']) =>
  parsePatchFiles(body.data?.diff ?? '')
    .flatMap((part) => part.files)
    .map((file) => file.name)
    .sort();

describe('bounded worktree additions', () => {
  test('clean stays empty; staged and unstaged edits read against the last commit; ignored files stay excluded', async () => {
    const f = fixture();
    expect((await patch(f)).body.data?.diff).toBe('');
    f.put('tracked.txt', 'staged\n');
    f.git(['add', 'tracked.txt']);
    // Commit records it, so the person has to see it.
    expect((await patch(f)).body.data?.diff).toContain('+staged');
    f.put('tracked.txt', 'unstaged\n');
    f.put('ignored/.env', 'secret ignored\n');
    writeFileSync(join(f.root, '.git/info/exclude'), 'private.txt\n');
    f.put('private.txt', 'private excluded\n');
    const before = f.state();
    expect((await patch(f)).body.data?.diff).toBe(
      f.git(['diff', '--no-color', 'HEAD']),
    );
    expect(f.state()).toEqual(before);
  });

  test('literal quoted, newline, Unicode and shell-looking names parse as distinct additions, including no final newline', async () => {
    const f = fixture();
    const names =
      process.platform === 'win32'
        ? ['日本語.txt', 'space name.txt']
        : [
            'quote".txt',
            'line\nbreak.txt',
            '日本語.txt',
            '$(touch owned).txt',
            'control' + String.fromCharCode(1) + '.txt',
            'separator' + String.fromCharCode(0x2028) + '.txt',
          ];
    for (const name of names)
      f.put(name, `literal ${name.replaceAll('\n', ' ')} content`);
    const { body } = await patch(f);
    expect(body.success).toBe(true);
    const files = parsePatchFiles(body.data!.diff).flatMap(
      (part) => part.files,
    );
    expect(files.map((file) => file.name).sort()).toEqual(names.sort());
    expect(files.every((file) => file.hunks.length === 1)).toBe(true);
    expect(body.data!.diff).toContain('\\ No newline at end of file');
    expect(
      f
        .git(['ls-files', '--others', '--exclude-standard', '-z'])
        .split('\0')
        .filter(Boolean)
        .sort(),
    ).toEqual(names.sort());
  });

  test('empty and binary additions are real parseable file entries without invented text', async () => {
    const f = fixture();
    f.put('empty.txt', '');
    f.put('binary.dat', Buffer.from([0, 1, 255]));
    const { body } = await patch(f);
    expect(body.success).toBe(true);
    const files = parsePatchFiles(body.data!.diff).flatMap(
      (part) => part.files,
    );
    expect(files.map((file) => file.name).sort()).toEqual([
      'binary.dat',
      'empty.txt',
    ]);
    expect(files.every((file) => file.type === 'new')).toBe(true);
    expect(body.data!.diff).toContain(
      'Binary files /dev/null and b/binary.dat differ',
    );
    expect(files.every((file) => file.hunks.length === 0)).toBe(true);
  });

  test.each(['oversized', 'count', 'total', 'output', 'listing'] as const)(
    'refuses the entire public read on %s overflow',
    async (kind) => {
      const f = fixture();
      f.put('valid.txt', 'do not return a partial patch\n');
      if (kind === 'oversized')
        f.put('large.txt', Buffer.alloc(256 * 1024 + 1, 65));
      if (kind === 'count')
        for (let i = 0; i < 128; i++) f.put(`file-${i}.txt`, 'x');
      if (kind === 'total')
        for (let i = 0; i < 9; i++)
          f.put(`file-${i}.txt`, Buffer.alloc(256 * 1024, 65));
      if (kind === 'output')
        f.put('tracked.txt', 'x\n'.repeat(2 * 1024 * 1024));
      if (kind === 'listing')
        for (let i = 0; i < 300; i++) f.put(`${i}-${'x'.repeat(220)}`, 'x');
      const before = f.state();
      const { response, body } = await patch(f);
      expect(response.status).toBe(400);
      expect(body.success).toBe(false);
      expect(body.error).toContain('Worktree diff unavailable:');
      // The files are still named, so they can be chosen and committed.
      expect(body).toMatchObject({ code: 'patch-unavailable' });
      expect((body as { files?: unknown[] }).files?.length).toBeGreaterThan(0);
      expect(body.data).toBeUndefined();
      expect(f.state()).toEqual(before);
    },
  );

  test.each(['symlink', 'hardlink', 'credential'] as const)(
    'refuses %s entries rather than reporting no changes',
    async (kind) => {
      const f = fixture();
      const outside = join(
        realpathSync(makeTempDir('station-diff-outside-')),
        'secret.txt',
      );
      writeFileSync(outside, 'outside secret\n');
      if (kind === 'symlink') symlinkSync(outside, join(f.root, 'entry.txt'));
      if (kind === 'hardlink') linkSync(outside, join(f.root, 'entry.txt'));
      if (kind === 'credential') f.put('.env.local', 'credential secret\n');
      const { response, body } = await patch(f);
      expect(response.status).toBe(400);
      expect(body.success).toBe(false);
      expect(body.data).toBeUndefined();
      expect(body.error).not.toContain('outside secret');
      expect(body.error).not.toContain('credential secret');
    },
  );

  describe('while an agent writes in the folder', () => {
    /** A new file right after git has listed them, `count` times in all. */
    async function whileWriting(count: number) {
      const f = fixture();
      f.put('tracked.txt', 'changed\n');
      f.put('new.txt', 'new\n');
      let written = 0;
      listings.done = () => {
        if (written === count) return;
        written += 1;
        f.put(`agent/${written}.txt`, 'new\n');
      };
      try {
        return (await patch(f, '&undrawn=named')).body;
      } finally {
        listings.done = () => undefined;
      }
    }

    test('it reads again by itself, and the answer is whole', async () => {
      const body = await whileWriting(1);
      expect(body.data?.changing).toBeUndefined();
      const all = ['agent/1.txt', 'new.txt', 'tracked.txt'];
      expect(drawn(body)).toEqual(all);
      // The list to commit is of the same moment as the patch.
      expect(body.data?.files?.map(({ path }) => path)).toEqual(all);
    });

    test('it never ends: the last reading, and a word that files still change', async () => {
      const body = await whileWriting(Number.POSITIVE_INFINITY);
      expect(body.error).toBeUndefined();
      expect(body.data?.changing).toBe(true);
      expect(drawn(body)).toEqual(
        expect.arrayContaining(['agent/1.txt', 'new.txt', 'tracked.txt']),
      );
    });
  });

  test('names with accents arrive whole, and git keeps the settings of the person', async () => {
    const f = fixture();
    const [changed, fresh, secret] = [
      'Übergröße/café 日本.txt',
      'neu/naïve ñ.txt',
      'schlüssel/é.pem',
    ];
    f.put(changed, 'x\n');
    commitAll(f);
    const settings = makeTempDir('station-diff-settings-');
    writeFileSync(join(settings, 'ignore'), 'only-for-me.txt\n');
    writeFileSync(
      join(settings, 'config'),
      `[core]\n\texcludesFile = ${join(settings, 'ignore').replaceAll('\\', '/')}\n`,
    );
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(settings, 'config'));
    try {
      f.put(changed, 'y\n');
      f.put(fresh, 'new\n');
      f.put(secret, 'x');
      f.put('only-for-me.txt', 'x');
      const { body } = await patch(f, '&undrawn=named');
      const same = (name: string) => name.normalize('NFC');
      expect(drawn(body).map(same).sort()).toEqual([fresh, changed].sort());
      expect(body.data?.undrawn?.map(same)).toEqual([secret]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test.each([
    ['mnemonicPrefix', 'true'],
    ['noprefix', 'true'],
    ['srcPrefix', 'old/'],
  ])(
    'the names are those of the files, however a person has git write them: %s',
    async (name, value) => {
      const f = fixture();
      f.put('w/a.txt', 'x\n');
      commitAll(f);
      const settings = join(makeTempDir('station-diff-names-'), 'config');
      writeFileSync(settings, `[diff]\n\t${name} = ${value}\n`);
      vi.stubEnv('GIT_CONFIG_GLOBAL', settings);
      try {
        f.put('w/a.txt', 'y\n');
        f.put('new.txt', 'new\n');
        const { body } = await patch(f);
        expect(drawn(body)).toEqual(['new.txt', 'w/a.txt']);
        expect(body.data?.diff).toContain('diff --git a/w/a.txt b/w/a.txt');
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  test('git names every ordinary file itself, whatever lies beside it', async () => {
    const f = fixture();
    const markers: Record<string, (folder: string) => void> = {
      'an empty marker': (at) => writeFileSync(join(at, '.git'), ''),
      'an empty folder': (at) => mkdirSync(join(at, '.git')),
      'a pointer to nowhere': (at) =>
        writeFileSync(join(at, '.git'), 'gitdir: /nowhere/x\n'),
      'half a repository': (at) => {
        mkdirSync(join(at, '.git'));
        writeFileSync(join(at, '.git/HEAD'), 'ref: refs/heads/main\n');
      },
      ...(process.platform === 'win32'
        ? {}
        : {
            'a pipe': (at) =>
              void execFileSync('mkfifo', [join(at, 'pipe')], {
                windowsHide: true,
                timeout: 5000,
              }),
          }),
    };
    for (const [name, make] of Object.entries(markers)) {
      f.put(`${name}/new.txt`, `${name}\n`);
      make(join(f.root, name));
    }
    const { body } = await patch(f, '&undrawn=named');
    expect(body.data?.undrawn).toEqual([]);
    expect(drawn(body)).toEqual(
      Object.keys(markers)
        .map((name) => `${name}/new.txt`)
        .sort(),
    );
  });

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'a folder Station may not open is named, and hides nothing else',
    async () => {
      const f = fixture();
      f.put('fine.txt', 'drawn\n');
      f.put('gesperrt é/a.txt', 'x');
      chmodSync(join(f.root, 'gesperrt é'), 0);
      try {
        const { body } = await patch(f, '&undrawn=named');
        expect(drawn(body)).toEqual(['fine.txt']);
        expect(body.data?.undrawnReasons).toEqual({ 'gesperrt é/': 'closed' });
        expect((await patch(f)).response.status).toBe(400);
      } finally {
        chmodSync(join(f.root, 'gesperrt é'), 0o755);
      }
    },
  );

  // Writing them takes minutes on Windows; it says nothing new there.
  test.skipIf(process.platform === 'win32')(
    'a repository of 25,000 files with three changes shows the three',
    async () => {
      const f = fixture();
      for (let folder = 0; folder < 300; folder++)
        mkdirSync(join(f.root, 'src', `${folder}`), { recursive: true });
      for (let i = 0; i < 25_000; i++)
        writeFileSync(join(f.root, 'src', `${i % 300}`, `${i}.ts`), `${i}\n`);
      commitAll(f);
      f.put('src/7/7.ts', 'changed\n');
      rmSync(join(f.root, 'src/9/9.ts'));
      f.put('src/new.ts', 'new\n');
      const { body } = await patch(f);
      expect(body.error).toBeUndefined();
      expect(drawn(body)).toEqual(['src/7/7.ts', 'src/9/9.ts', 'src/new.ts']);
    },
    180_000,
  );

  test('200 small folders side by side, each with one inside', async () => {
    const f = fixture();
    for (let i = 0; i < 200; i++) {
      f.put(`customer-${i}/a.txt`, 'x\n');
      f.put(`customer-${i}/notes/b.txt`, 'x\n');
    }
    commitAll(f);
    f.put('customer-7/a.txt', 'changed\n');
    f.put('customer-9/notes/new.txt', 'new\n');
    const { body } = await patch(f);
    expect(body.error).toBeUndefined();
    expect(drawn(body)).toEqual([
      'customer-7/a.txt',
      'customer-9/notes/new.txt',
    ]);
  }, 60_000);

  test('5,000 pictures in one folder: a changed one shows, and as many new ones are named', async () => {
    const f = fixture();
    const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]);
    for (let i = 0; i < 5_000; i++) f.put(`pictures/${i}.png`, picture);
    const { body: fresh } = await patch(f, '&undrawn=named');
    expect(drawn(fresh)).toHaveLength(128);
    expect(fresh.data?.undrawn).toHaveLength(5_000 - 128);
    commitAll(f);
    f.put('pictures/7.png', Buffer.concat([picture, picture]));
    expect(drawn((await patch(f)).body)).toEqual(['pictures/7.png']);
  }, 120_000);

  test('a change too large to show is named, and the others are shown', async () => {
    const f = fixture();
    f.put('a-small.txt', 'x\n');
    f.put('b-huge.txt', 'x\n');
    f.put('c-small.txt', 'x\n');
    commitAll(f);
    f.put('a-small.txt', 'a\n');
    f.put('b-huge.txt', 'x\n'.repeat(3 * 1024 * 1024));
    f.put('c-small.txt', 'c\n');
    const { body } = await patch(f, '&undrawn=named');
    expect(drawn(body)).toEqual(['a-small.txt', 'c-small.txt']);
    expect(body.data?.undrawnReasons).toEqual({ 'b-huge.txt': 'large' });
    expect((await patch(f)).body.error).toContain('the patch exceeds 4 MiB');
  });

  test('files that change back during the read take no other file with them', async () => {
    const f = fixture();
    for (const path of ['a.txt', 'b.txt', 'huge.txt', 'z.txt'])
      f.put(path, 'x\n');
    commitAll(f);
    for (const path of ['a.txt', 'b.txt', 'z.txt']) f.put(path, 'new\n');
    f.put('huge.txt', 'x\n'.repeat(3 * 1024 * 1024));
    beforeNames.once = () => f.put('a.txt', 'x\n');
    const { body } = await patch(f, '&undrawn=named');
    // Each file that is changed now is drawn or named.
    expect(drawn(body)).toEqual(['b.txt', 'z.txt']);
    expect(body.data?.undrawnReasons).toEqual({ 'huge.txt': 'large' });

    // The large one itself: the others are still all there.
    f.put('a.txt', 'new\n');
    beforeNames.once = () => f.put('huge.txt', 'x\n');
    const { body: again } = await patch(f, '&undrawn=named');
    expect(drawn(again)).toEqual(['a.txt', 'b.txt', 'z.txt']);
    expect(again.data?.undrawn ?? []).toEqual([]);
  });

  test.skipIf(process.platform === 'win32')(
    'a link that became a file is one name, before and at the limit',
    async () => {
      const f = fixture();
      for (const path of ['k.txt', 'z.txt']) f.put(path, 'x\n');
      symlinkSync('k.txt', join(f.root, 'link'));
      commitAll(f);
      rmSync(join(f.root, 'link'));
      f.put('link', 'x\n'.repeat(3 * 1024 * 1024));
      f.put('z.txt', 'new\n');
      const { body } = await patch(f, '&undrawn=named');
      expect(drawn(body)).toEqual(['z.txt']);
      expect(body.data?.undrawnReasons).toEqual({ link: 'large' });
      f.put('link', 'now a file\n');
      f.put('z.txt', 'x\n'.repeat(3 * 1024 * 1024));
      const { body: other } = await patch(f, '&undrawn=named');
      expect(new Set(drawn(other))).toEqual(new Set(['link']));
      expect(other.data?.undrawnReasons).toEqual({ 'z.txt': 'large' });
    },
  );

  test.skipIf(process.platform === 'win32')(
    'a name with a control letter is not taken for another file’s',
    async () => {
      const f = fixture();
      // Git writes the first one as "\a.txt".
      const all = ['\x07.txt', '0.txt', 'a.txt'];
      for (const path of all) f.put(path, 'x\n');
      commitAll(f);
      f.put('\x07.txt', 'line\n'.repeat(450_000));
      f.put('0.txt', 'line\n'.repeat(450_000));
      f.put('a.txt', 'new\n');
      const { body } = await patch(f, '&undrawn=named');
      expect([...drawn(body), ...(body.data?.undrawn ?? [])].sort()).toEqual(
        all,
      );
    },
  );

  test('a listed change that is undone during the read: it is read again, and nothing is missing', async () => {
    const f = fixture();
    f.put('a.txt', 'x\n');
    f.put('b.txt', 'x\n');
    commitAll(f);
    f.put('a.txt', 'new\n');
    f.put('b.txt', 'new\n');
    beforePatch.once = () => f.put('a.txt', 'x\n');
    const { body } = await patch(f, '&undrawn=named');
    // The list and the patch are from the same reading.
    expect(body.data?.files?.map(({ path }) => path)).toEqual(['b.txt']);
    expect(drawn(body)).toEqual(['b.txt']);
    expect(body.data).not.toHaveProperty('changing');
  });

  test.each([
    ['a clean file is edited', 'clean.txt', ['clean.txt', 'edited.txt']],
    ['a listed file is edited once more', 'edited.txt', ['edited.txt']],
  ])(
    '%s during the read: both answers are of one moment',
    async (_case, path, all) => {
      const f = fixture();
      f.put('clean.txt', 'x\n');
      f.put('edited.txt', 'x\n');
      commitAll(f);
      f.put('edited.txt', 'new\n');
      // After the changed files were read, and before anything else is.
      listing.once = () => f.put(path, 'newer\n');
      const { body } = await patch(f, '&undrawn=named');
      expect(body.data?.files?.map((file) => file.path)).toEqual(all);
      expect(drawn(body)).toEqual(all);
      expect(body.data?.diff).toContain('+newer');
      expect(body.data).not.toHaveProperty('changing');
    },
  );

  test('names that are no text stay as many as they are, and none is taken for another', async () => {
    const f = fixture();
    f.put('blob.txt', 'x\n');
    commitAll(f);
    const blob = f.git(['rev-parse', 'HEAD:blob.txt']).trim();
    // Not every disk keeps such names, but a commit does.
    const names = [
      Buffer.from('same\xfe', 'latin1'),
      Buffer.from('same\xff', 'latin1'),
      Buffer.from('same\ufffd'),
    ];
    execFileSync('git', ['update-index', '-z', '--index-info'], {
      cwd: f.root,
      windowsHide: true,
      input: Buffer.concat(
        names.flatMap((name) => [
          Buffer.from(`100644 ${blob}\t`),
          name,
          Buffer.from([0]),
        ]),
      ),
    });
    const who = ['-c', 'user.name=Kim', '-c', 'user.email=kim@example.test'];
    f.git([...who, 'commit', '-qm', 'Names']);
    // All three are missing in the folder, and one real change is beside them.
    f.put('blob.txt', 'new\n');
    const { body } = await patch(f, '&undrawn=named');
    expect(body.data?.unnamed).toBe(2);
    expect(body.data?.files?.map(({ path }) => path)).toEqual([
      'blob.txt',
      'same\ufffd',
    ]);
    expect(body.data?.diff.match(/^diff --git /gm)).toHaveLength(4);
    expect(body.data?.undrawn).toEqual([]);
    expect(body.data).not.toHaveProperty('changing');
  });

  test('more names than Station can list: it says so, instead of listing some', async () => {
    const f = fixture();
    f.put('blob.txt', 'x\n');
    commitAll(f);
    const blob = f.git(['rev-parse', 'HEAD:blob.txt']).trim();
    // Only in the index: the folder needs none of them to have them deleted.
    const long = 'n'.repeat(230);
    execFileSync('git', ['update-index', '-z', '--index-info'], {
      cwd: f.root,
      windowsHide: true,
      input: Array.from(
        { length: 75_000 },
        (_, at) => `100644 ${blob}\t${long}${at}\0`,
      ).join(''),
      maxBuffer: 1024,
    });
    const who = ['-c', 'user.name=Kim', '-c', 'user.email=kim@example.test'];
    f.git([...who, 'commit', '-qm', 'Names']);
    const { response, body } = await patch(f, '&undrawn=named');
    expect(response.status).toBe(400);
    expect(body.error).toContain('more changed files here than Station can');
  }, 60_000);

  test('a first new file that comes during the read is not missed', async () => {
    const f = fixture();
    listing.once = () => f.put('late.txt', 'new\n');
    const { body } = await patch(f, '&undrawn=named');
    expect(drawn(body)).toEqual(['late.txt']);
  });

  test('staged, and then put back in the folder: named, since the patch can’t show it', async () => {
    const f = fixture();
    f.put('a.txt', 'x\n');
    commitAll(f);
    f.put('a.txt', 'staged\n');
    f.git(['add', 'a.txt']);
    f.put('a.txt', 'x\n');
    const { body } = await patch(f, '&undrawn=named');
    expect(body.data?.files?.map(({ path }) => path)).toEqual(['a.txt']);
    expect(drawn(body)).toEqual([]);
    expect(body.data?.undrawnReasons).toEqual({ 'a.txt': 'staged' });
    expect(body.data).not.toHaveProperty('changing');
  });

  test('a renamed file accounts for both of its names', async () => {
    const f = fixture();
    f.put('old name.txt', 'line\n'.repeat(20));
    commitAll(f);
    renameSync(join(f.root, 'old name.txt'), join(f.root, 'new name.txt'));
    f.git(['add', '--all']);
    const { body } = await patch(f, '&undrawn=named');
    expect(body.data?.undrawn).toEqual([]);
    expect(drawn(body)).toEqual(['new name.txt']);
  });

  test('each part of a patch says which file it is about', () => {
    const f = fixture();
    const windows = process.platform === 'win32';
    const kept = ['plain.txt', 'with b/space in.txt', 'ümlaut.txt'];
    if (!windows)
      kept.push(
        'a "quote"\tand tab.txt',
        'line\nbreak.txt',
        'back\\slash.txt',
        ...'\x07\x08\x0b\x0c\r\x01\x7f'.split('').map((c) => `${c}control.txt`),
      );
    for (const path of [...kept, 'gone.txt', 'old name.txt', 'mode run.sh'])
      f.put(path, `${path}\n`.repeat(20));
    f.put('pic ture.png', Buffer.from([0, 1, 2]));
    commitAll(f);
    for (const path of kept) f.put(path, 'x\n');
    f.put('pic ture.png', Buffer.from([0, 3]));
    f.put('empty one.txt', '');
    rmSync(join(f.root, 'gone.txt'));
    renameSync(join(f.root, 'old name.txt'), join(f.root, 'new name.txt'));
    if (!windows) chmodSync(join(f.root, 'mode run.sh'), 0o755);
    f.git(['add', '--all']);
    const text = f.git([
      ...['-c', 'core.quotePath=true'],
      ...['diff', '--no-color', '-M', 'HEAD'],
    ]);
    const parts = text.split(/^(?=diff --git )/m);
    expect(
      parts.map((part) => textOf(patchedName(part) ?? 'none')).sort(),
    ).toEqual(
      [
        ...kept,
        'gone.txt',
        'pic ture.png',
        'empty one.txt',
        'new name.txt',
        ...(windows ? [] : ['mode run.sh']),
      ].sort(),
    );
    // A line that didn't arrive whole names nothing.
    expect(patchedName('diff --git a/some/fi')).toBeUndefined();
    expect(patchedName('diff --cc both.txt\nindex 1,2..3\n')).toBe('both.txt');
  });

  test('more changes than fit: whole files up to the limit, and every other one by name', async () => {
    const f = fixture();
    const all = Array.from({ length: 12 }, (_, i) => `file-${10 + i}.txt`);
    for (const path of all) f.put(path, 'x\n');
    commitAll(f);
    for (const path of all) f.put(path, 'line\n'.repeat(100_000));
    const { body } = await patch(f, '&undrawn=named');
    const shown = drawn(body);
    expect(shown.length).toBeGreaterThan(3);
    expect([...shown, ...(body.data?.undrawn ?? [])]).toEqual(all);
    // Not cut in the middle of one.
    expect(body.data?.diff.match(/^\+line$/gm)).toHaveLength(
      shown.length * 100_000,
    );
  });

  test('a caller that names what is missing gets the rest of the patch, without a credential or a large file', async () => {
    const f = fixture();
    f.put('fine.txt', 'drawn\n');
    f.put('.env.local', 'credential secret\n');
    f.put('large.txt', Buffer.alloc(256 * 1024 + 1, 65));
    const before = f.state();
    const { response, body } = await patch(f, '&undrawn=named');
    expect(response.status).toBe(200);
    expect(body.data!.diff).toContain('+drawn');
    expect(body.data!.diff).not.toContain('credential secret');
    expect(body.data).toMatchObject({
      undrawn: ['.env.local', 'large.txt'],
      undrawnReasons: { '.env.local': 'secret', 'large.txt': 'large' },
    });
    expect(body.data).not.toHaveProperty('changing');
    expect(f.state()).toEqual(before);
  });

  test('an untracked repository git recognizes does not hide the other changes', async () => {
    const f = fixture();
    f.put('fine.txt', 'drawn\n');
    f.put('vendor/map/tiles.txt', 'its own\n');
    execFileSync('git', ['init', '-q', join(f.root, 'vendor/map')], {
      windowsHide: true,
    });
    const { response, body } = await patch(f);
    expect(response.status).toBe(200);
    expect(body.data!.diff).toContain('+drawn');
    expect(body.data!.diff).not.toContain('its own');
    expect(body.data).toMatchObject({ nested: ['vendor/map'] });
  });

  test('indexed submodule contents are never entered even with an invalid marker', async () => {
    const f = fixture();
    f.git([
      'update-index',
      '--add',
      '--cacheinfo',
      `160000,${f.git(['rev-parse', 'HEAD']).trim()},sub`,
    ]);
    f.put('sub/.git', 'not a valid gitfile');
    f.put('sub/.env', 'submodule contents must not be read\n');
    const state = () => ({
      index: readFileSync(join(f.root, '.git/index')).toString('hex'),
      status: f.git([
        'status',
        '--porcelain=v1',
        '-z',
        '--ignore-submodules=all',
      ]),
    });
    const before = state();
    const { response, body } = await patch(f);
    expect(response.status).toBe(200);
    expect(body.data?.diff).toBe('');
    expect(state()).toEqual(before);
  });

  test.each([
    'file-symlink',
    'parent-swap',
    'grow',
    'hardlink-after-open',
  ] as const)(
    'rejects %s during descriptor read, including without O_NOFOLLOW',
    async (kind) => {
      const f = fixture();
      f.put('sub/new.txt', 'public\n');
      const outside = realpathSync(makeTempDir('station-diff-race-'));
      writeFileSync(join(outside, 'new.txt'), 'outside secret\n');
      let changed = false;
      const port: WorkspaceFilePreviewFsPort = {
        ...fsPort,
        noFollow: 0,
        open: (path, flags) => {
          if (kind === 'file-symlink') {
            rmSync(path);
            symlinkSync(join(outside, 'new.txt'), path);
          }
          const descriptor = openSync(path, flags);
          if (kind === 'hardlink-after-open')
            linkSync(path, join(outside, 'linked.txt'));
          return descriptor;
        },
        read: (...args) => {
          if (!changed) {
            changed = true;
            if (kind === 'parent-swap') {
              renameSync(join(f.root, 'sub'), join(f.root, 'saved'));
              symlinkSync(outside, join(f.root, 'sub'));
            }
            if (kind === 'grow')
              writeFileSync(
                join(f.root, 'sub/new.txt'),
                'more data than was observed\n',
              );
          }
          return readSync(...args);
        },
      };
      await expect(
        readProjectRepository(f.root, f.root, {}, (repository) =>
          readWorkspaceDiff(repository, port),
        ),
      ).rejects.toThrow('Worktree diff unavailable:');
    },
  );
});
