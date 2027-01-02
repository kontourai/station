/** "Track changes" on real folders, with the real git. */
import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyWindowsPrivateTree } from '@kontourai/station-shared/windows-file-security';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../__test-utils__/temp-dirs.js';
import { readProjectRepository } from '../../git-read-repository.js';
import { readWorkspaceDiff } from '../../workspace-diff-service.js';
import {
  failureOf,
  TrackChanges,
  type WorkInFolder,
} from '../track-changes.js';

const temp = trackTempDirs();
const windows = process.platform === 'win32';
const superuser = process.getuid?.() === 0;

function station({
  home = temp('station-home-'),
  work = 'nobody',
  ready = true,
  allowed = async () => true,
  maxFiles,
  onStep,
}: {
  home?: string;
  work?: WorkInFolder;
  ready?: boolean;
  /** Whether the person still may, each time it is asked. */
  allowed?: () => Promise<boolean>;
  maxFiles?: number;
  onStep?: (step: string) => Promise<void> | void;
} = {}) {
  const changes = new TrackChanges({
    stationHome: home,
    workIn: async () => work,
    host: {
      gitIsReady: async () => ready,
      installPlan: async () => ({ how: 'copy', command: 'install git' }),
    },
    ...(maxFiles ? { maxFiles } : {}),
    ...(onStep ? { onStep } : {}),
  });
  return Object.assign(changes, {
    /** Looks, and presses with what the look showed. */
    press: async (at: string, seen?: string) => {
      const offer = seen === undefined ? await changes.offer(at) : undefined;
      return changes.start(
        at,
        seen ?? (offer?.state === 'offer' ? offer.fingerprint : undefined),
        allowed,
      );
    },
    back: (at: string) => changes.undo(at, allowed),
  });
}
function folder(files: Record<string, string> = {}): string {
  const at = realpathSync(temp('track-changes-'));
  put(at, files);
  return at;
}
function put(at: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(at, path)), { recursive: true });
    writeFileSync(join(at, path), content);
  }
}
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
const saved = (at: string) =>
  git(at, 'ls-tree', '-r', '-z', '--name-only', 'HEAD')
    .split('\0')
    .filter(Boolean);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What the card does: press, and follow it until it is over. */
async function press(at: string, changes = station()) {
  const start = await changes.press(at);
  if (start.state !== 'saving') return start;
  for (;;) {
    const offer = await changes.offer(at);
    if (offer.state !== 'saving') return offer;
    await pause(10);
  }
}
/** One commit by Station, a clean folder, and a history without a fault. */
function expectSnapshot(at: string, files: string[]): void {
  expect(saved(at)).toEqual(files);
  expect(git(at, 'log', '--format=%an|%s').trim()).toBe(
    'Station|Starting point',
  );
  expect(git(at, 'status', '--porcelain')).toBe('');
  expect(git(at, 'fsck', '--strict', '--no-dangling')).toBe('');
}
/** What the Changes view shows afterwards, through its own reader. */
async function firstDiff(at: string): Promise<string> {
  const read = await readProjectRepository(at, at, {}, (repository) =>
    readWorkspaceDiff(repository),
  );
  if (!read.ok) throw new Error(JSON.stringify(read));
  return read.value.diff;
}

function gitSettings(text: string): void {
  const file = join(temp('git-settings-'), 'config');
  writeFileSync(file, text);
  vi.stubEnv('GIT_CONFIG_GLOBAL', file);
}
afterEach(() => vi.unstubAllEnvs());

/** Everything directly in the folder that Station could have put there. */
const own = (at: string) =>
  readdirSync(at).filter(
    (name) => name === '.git' || name.startsWith('.station-'),
  );
/** What an offer says, without its number. */
async function shown(at: string, changes = station()) {
  const offer = await changes.offer(at);
  if (offer.state !== 'offer') return offer;
  const { fingerprint, ...rest } = offer;
  if (!rest.install) expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
  return rest;
}
const AGENT = ['-c', 'user.name=Agent', '-c', 'user.email=agent@example.test'];
const KEY = '-----BEGIN OPENSSH PRIVATE KEY-----\nfixture\n';

describe('the first snapshot', () => {
  test('saves exactly what was shown, names what stays out, and the view works', async () => {
    // Windows allows no quotation mark in a name.
    const odd = windows ? 'src/ü q.js' : 'src/ü "q".js';
    const at = folder({
      '.gitignore': 'dist/\n',
      'index.html': 'hi',
      'src/a b.js': '1',
      [odd]: '1',
      '.env': 'KEY=1',
      '.env.example': 'API_KEY=\nTOKEN=<your token>\nPORT=8080\n',
      '.docker/config.json': '{}',
      'deploy.pem': 'x',
      'dist/out.js': '1',
      'node_modules/x/index.js': '1',
      'web/node_modules/y/index.js': '1',
    });
    const changes = station();
    const leavesOut = [
      '.docker/config.json',
      '.env',
      'deploy.pem',
      'dist/',
      'node_modules/',
      'web/node_modules/',
    ];
    expect(await shown(at, changes)).toEqual({
      state: 'offer',
      files: 5,
      leavesOut,
    });
    // Looking has written nothing.
    expect(own(at)).toEqual([]);
    expect(await press(at, changes)).toEqual({
      state: 'none',
      undo: true,
      leavesOut,
    });
    expect(own(at)).toEqual(['.git']);
    expectSnapshot(at, [
      '.env.example',
      '.gitignore',
      'index.html',
      'src/a b.js',
      odd,
    ]);
    expect(await firstDiff(at)).toBe('');
    writeFileSync(join(at, 'index.html'), 'changed');
    expect(await firstDiff(at)).toContain('+changed');
    expect(readFileSync(join(at, '.gitignore'), 'utf8')).toBe('dist/\n');
  });

  test('keys and filled-in templates stay out by how they begin, under any name', async () => {
    const field = 'STRIPE_SECRET_KEY';
    const filledValue = ['pretend', 'value'].join('-');
    const at = folder({
      'notes/server.txt': KEY,
      'work.dat': 'PuTTY-User-Key-File-3: ssh-ed25519\n',
      '.env.example': `PORT=1\n${field}=${filledValue}\n`,
      'a.txt': 'the words PRIVATE KEY alone are none',
      // Only the beginning of small files is read.
      'big.log': `${'x'.repeat(300 * 1024)}${KEY}`,
    });
    const leavesOut = ['.env.example', 'notes/server.txt', 'work.dat'];
    expect(await shown(at)).toEqual({ state: 'offer', files: 2, leavesOut });
    expect(await press(at)).toMatchObject({ state: 'none', leavesOut });
    expectSnapshot(at, ['a.txt', 'big.log']);
  });

  test('an empty folder, links, and line endings that git changes', async () => {
    const empty = folder();
    expect(await press(empty)).toMatchObject({ state: 'none' });
    expectSnapshot(empty, []);
    const at = folder({
      '.gitattributes': '*.txt text\n',
      'crlf.txt': 'a\r\nb\r\n',
      'mixed.md': 'a\r\nb\n',
    });
    if (!windows) symlinkSync('/etc/hosts', join(at, 'link'));
    expect(await press(at)).toMatchObject({ state: 'none' });
    expect(git(at, 'status', '--porcelain')).toBe('');
    expect(readFileSync(join(at, 'crlf.txt'), 'utf8')).toBe('a\r\nb\r\n');
    if (!windows) expect(git(at, 'show', 'HEAD:link')).toBe('/etc/hosts');
  });

  test('their own rule is stronger: the file is not saved, and shows as new', async () => {
    const at = folder({ '.gitignore': '!deploy.pem\n', 'deploy.pem': 'x' });
    expect(await press(at)).toMatchObject({ state: 'none' });
    expect(saved(at)).toEqual(['.gitignore']);
    expect(git(at, 'status', '--porcelain')).toBe('?? deploy.pem\n');
  });

  test('very large files stay out', async () => {
    const at = folder({ 'a.txt': '1', 'film.mov': '' });
    truncateSync(join(at, 'film.mov'), 100 * 1024 * 1024 + 1);
    expect(await press(at)).toMatchObject({ state: 'none' });
    expectSnapshot(at, ['a.txt']);
  });

  test('is for its owner alone, from the first moment', async () => {
    const at = folder({ 'notes.txt': 'private' });
    if (!windows) chmodSync(at, 0o755);
    const before = process.umask(0o022);
    const seen: string[] = [];
    const isPrivate = (name: string) => {
      if (windows) verifyWindowsPrivateTree(join(at, name));
      else expect(statSync(join(at, name)).mode & 0o777).toBe(0o700);
    };
    try {
      await press(
        at,
        station({
          onStep: (step) => {
            for (const name of own(at)) isPrivate(name);
            seen.push(`${step} ${own(at).length}`);
          },
        }),
      );
    } finally {
      process.umask(before);
    }
    expect(seen.slice(0, 2)).toEqual(['room 0', 'init 1']);
    isPrivate('.git');
  });

  test('takes nothing from anybody: no template, hook, filter or signing program', async () => {
    const ran = join(temp('ran-'), 'yes').replaceAll('\\', '/');
    const program = `#!/bin/sh\ntouch '${ran}'\nexit 1\n`;
    const template = temp('template-');
    mkdirSync(join(template, 'hooks'));
    const signer = join(temp('signer-'), 'sign');
    writeFileSync(signer, program, { mode: 0o755 });
    for (const hook of ['pre-commit', 'post-commit', 'reference-transaction'])
      writeFileSync(join(template, 'hooks', hook), program, { mode: 0o755 });
    const slashes = (path: string) => path.replaceAll('\\', '/');
    const attributes = join(temp('attributes-'), 'all');
    writeFileSync(attributes, '* filter=own\n');
    const ignored = join(temp('ignored-'), 'all');
    writeFileSync(ignored, '*.tmp\n');
    gitSettings(
      `[init]\n\ttemplateDir = ${slashes(template)}\n\tdefaultBranch = trunk\n[core]\n\thooksPath = ${slashes(join(template, 'hooks'))}\n\tattributesFile = ${slashes(attributes)}\n\texcludesFile = ${slashes(ignored)}\n[filter "own"]\n\tclean = ${slashes(signer)}\n\trequired = true\n[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = ${slashes(signer)}\n`,
    );
    // Two of their settings do count: the branch's name and what they ignore.
    const at = folder({ 'a.txt': '1', 'b.tmp': '1' });
    // A filter that is chosen only while it runs starts nothing either.
    expect(
      await press(
        at,
        station({
          onStep: (step) => {
            if (step === 'add') put(at, { '.gitattributes': '* filter=own\n' });
          },
        }),
      ),
    ).toMatchObject({ state: 'none', leavesOut: ['b.tmp'] });
    expect(existsSync(ran)).toBe(false);
    expect(git(at, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('trunk');
    expect(saved(at)).toEqual(['a.txt']);
  });
});

describe('what was shown is what is saved', () => {
  test('a press for anything else shows the folder again', async () => {
    const at = folder({ 'a.txt': '1' });
    const changes = station();
    const first = await changes.offer(at);
    if (first.state !== 'offer') throw new Error('no offer');
    for (const change of [
      () => put(at, { 'new.txt': '1' }),
      () => put(at, { '.env': 'KEY=1' }),
      () => put(at, { 'new.txt': KEY }),
    ]) {
      const before = await changes.offer(at);
      change();
      const answer = await changes.press(
        at,
        before.state === 'offer' ? before.fingerprint : '',
      );
      expect(answer).toMatchObject({
        state: 'look-again',
        offer: { state: 'offer' },
      });
    }
    expect(await changes.start(at, undefined, async () => true)).toMatchObject({
      state: 'look-again',
    });
    expect(own(at)).toEqual([]);
    // Only what is in a file may change: it is still the same file.
    const offer = await changes.offer(at);
    put(at, { 'a.txt': 'another line' });
    expect(
      await changes.press(at, offer.state === 'offer' ? offer.fingerprint : ''),
    ).toEqual({ state: 'saving' });
    await press(at, changes);
    expect(saved(at)).toEqual(['a.txt']);
  });

  test('a file that comes meanwhile is not saved, and shows as new', async () => {
    const at = folder({ 'a.txt': '1' });
    const changes = station({
      onStep: (step) => {
        if (step === 'add') put(at, { '.env': 'KEY=1', 'late.txt': '1' });
      },
    });
    expect(await press(at, changes)).toMatchObject({ state: 'none' });
    expect(saved(at)).toEqual(['a.txt']);
    expect(git(at, 'status', '--porcelain')).toBe('?? .env\n?? late.txt\n');
  });

  test.each([
    ['is gone', (path: string) => rmSync(path)],
    [
      'is a folder',
      (path: string) => {
        rmSync(path);
        mkdirSync(path);
        writeFileSync(join(path, 'inside.txt'), 'never shown');
      },
    ],
    ...(windows
      ? []
      : ([
          [
            'is a link',
            (path: string) => {
              rmSync(path);
              symlinkSync('/etc/hosts', path);
            },
          ],
        ] as const)),
  ] as const)(
    'a listed file that %s by then: nothing has happened',
    async (_case, change) => {
      const at = folder({ 'a.txt': '1', 'b.txt': '1' });
      const changes = station({
        onStep: (step) => {
          if (step === 'add') change(join(at, 'b.txt'));
        },
      });
      expect(await press(at, changes)).toMatchObject({
        state: 'offer',
        failed: 'changed',
      });
      expect(own(at)).toEqual([]);
    },
  );
});

describe('where it does not start', () => {
  const refusal = (reason: string, path?: string) => ({
    state: 'refused',
    reason,
    ...(path === undefined ? {} : { path }),
  });

  test('the home folder, above it, a disk, and the data of Station in both directions', async () => {
    const changes = station();
    for (const at of [homedir(), dirname(homedir()), dirname(process.execPath)])
      if (
        !at.includes('hostedtoolcache') &&
        !at.startsWith(join(homedir(), ''))
      )
        expect(await changes.offer(at)).toEqual(
          refusal('not-a-project-folder'),
        );
    const around = folder({ 'a.txt': '1', 'station/data/db.txt': '1' });
    const own = station({ home: join(around, 'station') });
    for (const at of [around, join(around, 'station', 'data')])
      expect(await own.offer(at)).toEqual(refusal('station-folder'));
    // A Project beside it is fine.
    put(around, { 'site/a.txt': '1' });
    expect(await own.offer(join(around, 'site'))).toMatchObject({
      state: 'offer',
    });
  });

  test.runIf(process.platform === 'linux' && existsSync('/dev/shm'))(
    'a disk by what the system says of it, whatever its name',
    async () => {
      expect(await station().offer('/dev/shm')).toEqual(
        refusal('not-a-project-folder'),
      );
    },
  );

  test('another history in it or around it', async () => {
    const inside = folder({ 'a.txt': '1', 'app/b.txt': '1' });
    git(join(inside, 'app'), 'init', '-q');
    expect(await station().offer(inside)).toEqual(
      refusal('repositories-inside', 'app/'),
    );
    // Part of a repository: the view shows that one.
    put(inside, { 'app/deep/c.txt': '1' });
    expect(await station().offer(join(inside, 'app', 'deep'))).toEqual({
      state: 'none',
    });
    const bare = folder();
    git(bare, 'init', '-q', '--bare');
    expect(await station().offer(bare)).toEqual(refusal('repositories-inside'));
    const jj = folder({ 'x/.jj/repo': '1', 'x/y/a.txt': '1' });
    expect(await station().offer(jj)).toEqual(
      refusal('other-version-control', 'x'),
    );
    expect(await station().offer(join(jj, 'x', 'y'))).toEqual(
      refusal('other-version-control'),
    );
  });

  test('files that need another tool, whether it is installed or not', async () => {
    for (const rule of [
      '*.psd filter=lfs',
      '*.psd working-tree-encoding=UTF-16',
      '*.psd ident',
    ])
      expect(
        await station().offer(
          folder({ '.gitattributes': `${rule}\n`, 'a.psd': '1' }),
        ),
      ).toEqual(refusal('needs-other-tools', 'a.psd'));
  });

  test.skipIf(windows || superuser)('what Station cannot open', async () => {
    const at = folder({ 'a.txt': '1', 'locked.txt': '1' });
    chmodSync(join(at, 'locked.txt'), 0);
    expect(await station().offer(at)).toEqual(
      refusal('unreadable', 'locked.txt'),
    );
    chmodSync(join(at, 'locked.txt'), 0o600);
    mkdirSync(join(at, 'closed'), { mode: 0 });
    try {
      expect(await station().offer(at)).toEqual(
        refusal('unreadable', 'closed/'),
      );
    } finally {
      chmodSync(join(at, 'closed'), 0o755);
    }
    chmodSync(join(at, 'locked.txt'), 0);
    writeFileSync(join(at, '.gitignore'), 'locked.txt\n');
    expect(await station().offer(at)).toMatchObject({ state: 'offer' });
  });

  test('more files than it takes says how many, and thousands in one folder are fine', async () => {
    const at = folder();
    for (let file = 0; file < 5_000; file += 1)
      writeFileSync(join(at, `${file}.txt`), `${file}`);
    const less = station({ maxFiles: 4_999 });
    expect(await less.offer(at)).toEqual({
      ...refusal('too-many-files'),
      found: 5_000,
      limit: 4_999,
    });
    expect(await less.press(at)).toMatchObject({ state: 'look-again' });
    expect(own(at)).toEqual([]);
    expect(await press(at)).toMatchObject({ state: 'none' });
    expect(await firstDiff(at)).toBe('');
  }, 120_000);

  test('names that stay out: as many as the view can read afterwards, and no more', async () => {
    // Each rule is about 240 bytes, and the view reads 1 MiB of them.
    const long = 'x'.repeat(225);
    const at = folder();
    const name = (file: number) => `${`${file}`.padStart(5, '0')}${long}.pem`;
    for (let file = 0; file < 4_200; file += 1)
      writeFileSync(join(at, name(file)), '');
    const offer = await shown(at);
    expect(offer).toMatchObject({
      state: 'offer',
      files: 0,
      leavesOutMore: 3_200,
    });
    expect(await press(at)).toMatchObject({ state: 'none' });
    expect(await firstDiff(at)).toBe('');
    const more = folder();
    for (let file = 0; file < 4_800; file += 1)
      writeFileSync(join(more, name(file)), '');
    expect(await station().offer(more)).toEqual({
      ...refusal('too-many-left-out'),
      found: 4_800,
    });
  }, 120_000);

  test('200 small folders side by side, each with one inside', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 200 }, (_, at) => [
        [`customer-${at}/a.txt`, 'x\n'],
        [`customer-${at}/notes/b.txt`, 'x\n'],
      ]).flat(),
    );
    const at = folder(files);
    expect(await press(at)).toMatchObject({ state: 'none' });
    expectSnapshot(at, Object.keys(files).sort());
    expect(await firstDiff(at)).toBe('');
  }, 60_000);

  test.skipIf(windows)(
    'a pipe is nothing to save, and stops nothing',
    async () => {
      const at = folder({ 'a.txt': '1' });
      execFileSync('mkfifo', [join(at, 'pipe')], { windowsHide: true });
      expect(await press(at)).toMatchObject({ state: 'none' });
      expectSnapshot(at, ['a.txt']);
    },
  );
});

describe('cut short', () => {
  const FILES = Object.fromEntries(
    Array.from({ length: 400 }, (_, at) => [`d${at % 9}/${at}.txt`, `${at}`]),
  );
  /** The child holds at the named step until killed, even on fast disks. */
  async function endAt(at: string, home: string, step: string) {
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        fileURLToPath(new URL('./fixtures/start-tracking.ts', import.meta.url)),
        at,
        home,
        step,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true },
    );
    const ended = new Promise((resolve) => child.once('exit', resolve));
    let printed = '';
    for await (const data of child.stdout) {
      printed += data;
      if (!printed.split(/\r?\n/).includes(`held at ${step}`)) continue;
      expect(child.kill('SIGKILL')).toBe(true);
      break;
    }
    await ended;
    expect(printed.split(/\r?\n/)).toContain(`held at ${step}`);
  }

  test.each([
    ['before anything', 'room'],
    ['in an empty room', 'init'],
    ['after init, before the ignore rules', 'initialized'],
    ['before the files are read', 'add'],
    ['after adding files, before checking the index', 'indexed'],
    ['before the commit', 'commit'],
    ['after writing the commit, before updating the branch', 'commit-object'],
    ['before it gets its place', 'place'],
    ['with the place taken', 'take'],
  ] as const)(
    '%s: nothing has happened, and the same press does it all',
    async (_case, step) => {
      const at = folder(FILES);
      const home = temp('station-home-');
      await endAt(at, home, step);
      // Nobody takes it for a history, and nothing of it is saved.
      const again = station({ home });
      expect(await shown(at, again)).toEqual({
        state: 'offer',
        files: 400,
        leavesOut: [],
      });
      expect(await press(at, again)).toMatchObject({
        state: 'none',
        undo: true,
      });
      expectSnapshot(at, Object.keys(FILES).sort());
      // What was left is gone, by its exact name.
      expect(own(at)).toEqual(['.git']);
    },
    60_000,
  );

  test('only what this Station left is cleared', async () => {
    const at = folder({ 'a.txt': '1' });
    await endAt(at, temp('station-home-'), 'add');
    const [theirs = ''] = own(at);
    expect(theirs).toMatch(/^\.station-history-new-/);
    // Another Station's: it stays, and it is not saved.
    expect(await press(at)).toMatchObject({ state: 'none' });
    expect(own(at)).toEqual(['.git', theirs]);
    expect(saved(at)).toEqual(['a.txt']);
  }, 60_000);

  test.each([
    ['commit', { code: 'ENOSPC' }, 'no-room'],
    ['take', { code: 'EIO' }, 'failed'],
  ])(
    'a failure at “%s” says why, leaves nothing, and the button is there again',
    async (when, about, failed) => {
      let broken = true;
      const changes = station({
        onStep: (step) => {
          if (broken && step === when)
            throw Object.assign(new Error('write'), about);
        },
      });
      const at = folder({ 'a.txt': '1' });
      expect(await press(at, changes)).toMatchObject({
        state: 'offer',
        failed,
      });
      expect(own(at)).toEqual([]);
      broken = false;
      expect(await press(at, changes)).toMatchObject({ state: 'none' });
      expectSnapshot(at, ['a.txt']);
    },
  );
});

describe('beside others', () => {
  test('two presses make one snapshot, and whoever looks meanwhile sees that it runs', async () => {
    const at = folder({ 'a.txt': '1' });
    const steps: string[] = [];
    const changes = station({
      onStep: async (step) => {
        steps.push(step);
        await pause(20);
      },
    });
    const [first, second] = await Promise.all([
      changes.press(at),
      changes.press(at),
    ]);
    expect([first, second]).toEqual([{ state: 'saving' }, { state: 'saving' }]);
    expect(await changes.offer(at)).toEqual({ state: 'saving' });
    await press(at, changes);
    expect(steps.filter((step) => step === 'init')).toHaveLength(1);
    expectSnapshot(at, ['a.txt']);
  });

  test.each([
    ['somebody', { state: 'busy' }],
    ['unknown', { state: 'busy', unknown: true }],
  ] as const)(
    'an agent at work there: nothing is written (%s)',
    async (work, answer) => {
      const at = folder({ 'a.txt': '1' });
      expect(await station({ work }).press(at)).toEqual(answer);
      expect(own(at)).toEqual([]);
    },
  );

  test.each(['room', 'add', 'commit', 'place', ...(windows ? [] : ['take'])])(
    'an agent that makes its own history at the same moment keeps all of it: %s',
    async (when) => {
      const at = folder({ 'a.txt': '1', 'b.txt': '1' });
      let theirs = '';
      const all = () =>
        ['config', 'HEAD', 'index', 'info/exclude']
          .map((name) => join(at, '.git', name))
          .map((path) =>
            existsSync(path)
              ? `${statSync(path).mtimeMs} ${readFileSync(path, 'hex')}`
              : 'none',
          )
          .join('\n');
      const changes = station({
        onStep: (step) => {
          if (step !== when) return;
          git(at, 'init', '-q');
          git(at, 'add', 'a.txt');
          git(at, ...AGENT, 'commit', '-qm', 'Theirs');
          git(at, 'add', 'b.txt');
          theirs = all();
        },
      });
      expect(await press(at, changes)).toEqual({ state: 'none' });
      // Not a byte of it is Station's, and what they staged stays staged.
      expect(all()).toBe(theirs);
      expect(git(at, 'log', '--format=%an|%s').trim()).toBe('Agent|Theirs');
      expect(git(at, 'diff', '--cached', '--name-only').trim()).toBe('b.txt');
      expect(own(at)).toEqual(['.git']);
    },
  );

  test('anything called .git is left alone: an empty history, an empty folder, a file, a link', async () => {
    const elsewhere = temp('elsewhere-');
    writeFileSync(join(elsewhere, 'keep.txt'), 'keep');
    const cases: ((at: string) => void)[] = [
      (at) => git(at, 'init', '-q'),
      (at) => mkdirSync(join(at, '.git')),
      (at) => writeFileSync(join(at, '.git'), 'gitdir: nowhere\n'),
      ...(windows
        ? []
        : [
            (at: string) => symlinkSync(elsewhere, join(at, '.git')),
            (at: string) => symlinkSync(join(at, 'nowhere'), join(at, '.git')),
          ]),
    ];
    for (const make of cases) {
      const at = folder({ 'a.txt': '1' });
      const { fingerprint } = (await station().offer(at)) as {
        fingerprint: string;
      };
      make(at);
      const before = lstatSync(join(at, '.git'));
      expect(await station().offer(at)).toEqual({ state: 'none' });
      expect(await station().press(at, fingerprint)).toEqual({
        state: 'look-again',
        offer: { state: 'none' },
      });
      expect(await station().back(at)).toEqual({ state: 'not-possible' });
      const after = lstatSync(join(at, '.git'));
      expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
      expect(own(at)).toEqual(['.git']);
    }
    expect(readdirSync(elsewhere)).toEqual(['keep.txt']);
  });

  test.each([1, 2])(
    'a person who may no longer, or a Project that moved: nothing has happened (question %i)',
    async (no) => {
      const at = folder({ 'a.txt': '1' });
      let asked = 0;
      const changes = station({
        allowed: async () => {
          asked += 1;
          return asked !== no;
        },
      });
      expect(await press(at, changes)).toMatchObject({
        state: 'offer',
        failed: 'not-allowed',
      });
      expect(asked).toBe(no);
      expect(own(at)).toEqual([]);
    },
  );

  test('without Git it offers to get it, and starts nothing', async () => {
    const at = folder({ 'a.txt': '1' });
    const changes = station({ ready: false });
    expect(await changes.offer(at)).toEqual({
      state: 'offer',
      install: { how: 'copy', command: 'install git' },
      leavesOut: [],
    });
    expect(await changes.press(at)).toMatchObject({ state: 'look-again' });
    expect(own(at)).toEqual([]);
  });
});

describe('the way back', () => {
  test('moves the history aside while the first snapshot is all there is', async () => {
    const at = folder({ 'a.txt': '1' });
    const changes = station();
    await press(at, changes);
    put(at, { 'a.txt': 'edited', 'new.txt': '1' });
    const answer = await changes.back(at);
    if (answer.state !== 'undone') throw new Error(answer.state);
    expect(answer.kept).toMatch(/^\.station-history-\d{4}-\d\d-\d\dT\d{6}$/);
    expect(own(at)).toEqual([answer.kept]);
    expect(readFileSync(join(at, 'a.txt'), 'utf8')).toBe('edited');
    // Nothing is lost: it is a whole history, only under another name.
    expect(
      git(at, `--git-dir=${answer.kept}`, 'log', '--format=%s').trim(),
    ).toBe('Starting point');
    // And it can start again; the kept one is no part of it.
    expect(await press(at, changes)).toMatchObject({
      state: 'none',
      undo: true,
    });
    expect(saved(at)).toEqual(['a.txt', 'new.txt']);
    expect(git(at, 'status', '--porcelain')).toBe('');
  });

  const commit = (at: string, ...more: string[]) =>
    git(at, ...AGENT, 'commit', '--allow-empty', '-qm', 'Next', ...more);
  test.each<[string, (at: string) => void]>([
    ['a commit', (at) => commit(at)],
    [
      'a commit on another branch',
      (at) => {
        git(at, 'checkout', '-q', '-b', 'other');
        commit(at);
        git(at, 'checkout', '-q', '-');
      },
    ],
    [
      'a commit that was taken back',
      (at) => {
        commit(at);
        git(at, 'reset', '-q', '--hard', 'HEAD~1');
      },
    ],
    ['another branch', (at) => git(at, 'branch', 'other')],
    ['a tag', (at) => git(at, 'tag', 'v1')],
    [
      'a remote',
      (at) => git(at, 'remote', 'add', 'origin', 'https://example.test/a.git'),
    ],
    [
      'something staged',
      (at) => {
        put(at, { 'b.txt': '1' });
        git(at, 'add', 'b.txt');
      },
    ],
    [
      'a stash',
      (at) => {
        put(at, { 'a.txt': '2' });
        git(at, ...AGENT, 'stash', '-q');
      },
    ],
    [
      'another history in its place',
      (at) => {
        rmSync(join(at, '.git'), { recursive: true, force: true });
        git(at, 'init', '-q');
        commit(at);
      },
    ],
  ])('not after %s: that history stays', async (_case, make) => {
    const at = folder({ 'a.txt': '1' });
    const changes = station();
    expect(await press(at, changes)).toMatchObject({ undo: true });
    make(at);
    expect(await changes.offer(at)).toEqual({ state: 'none' });
    expect(await changes.back(at)).toEqual({ state: 'not-possible' });
    expect(own(at)).toEqual(['.git']);
  });

  test('not while an agent works there, nor by who may not, nor by another Station', async () => {
    const at = folder({ 'a.txt': '1' });
    const home = temp('station-home-');
    await press(at, station({ home }));
    expect(await station({ home, work: 'somebody' }).back(at)).toEqual({
      state: 'busy',
    });
    expect(
      await station({ home, allowed: async () => false }).back(at),
    ).toEqual({ state: 'not-possible' });
    expect(await station().back(at)).toEqual({ state: 'not-possible' });
    expect(own(at)).toEqual(['.git']);
  });
});

test.each([
  [{ code: 'ENOSPC', message: '' }, 'no-room'],
  [{ message: 'fatal: write error: No space left on device' }, 'no-room'],
  [{ code: 'EROFS', message: '' }, 'read-only'],
  [{ message: 'error: open("a"): Permission denied' }, 'read-only'],
  [{ message: 'x', killed: true }, 'too-slow'],
  [{ message: 'x' }, 'failed'],
])('reads the cause of %j', (error, reason) => {
  expect(failureOf(error)).toBe(reason);
});
