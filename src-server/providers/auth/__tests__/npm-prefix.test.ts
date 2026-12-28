/**
 * The npm `prefix` Station carries into an installer, read without running
 * anything, and the places a program is searched for afterwards.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { findCliBinary, setPersistedPathReaderForTest } from '../cli-auth.js';
import { npmPrefixBinDirectory, readNpmPrefix } from '../npm-prefix.js';

// Test runs keep Station's search to the PATH; here the rest of it is the point.
vi.stubEnv('STATION_DISABLE_LOGIN_PATH_RESOLVE', '0');

const temp = trackTempDirs();
const windows = process.platform === 'win32';
const HOME = windows ? 'C:\\Users\\fixture' : '/home/fixture';
const ABS = windows ? 'C:\\tools\\npm-global' : '/opt/npm-global';

function prefixOf(
  files: Record<string, string>,
  env: NodeJS.ProcessEnv = {},
  platform: NodeJS.Platform = process.platform,
) {
  return readNpmPrefix({
    env,
    platform,
    home: HOME,
    nodeExecutable: windows ? 'C:\\node\\node.exe' : '/usr/local/bin/node',
    readFile: (path) => files[path],
  });
}
const USER = join(HOME, '.npmrc');

describe('readNpmPrefix', () => {
  test('takes the environment variable first, then the user config, then the global one', () => {
    const global = windows ? 'C:\\node\\etc\\npmrc' : '/usr/local/etc/npmrc';
    expect(
      prefixOf(
        { [USER]: `prefix=${ABS}-user\n`, [global]: `prefix=${ABS}-global` },
        { npm_config_prefix: `${ABS}-env` },
      ),
    ).toBe(`${ABS}-env`);
    expect(
      prefixOf({
        [USER]: `prefix=${ABS}-user\n`,
        [global]: `prefix=${ABS}-global`,
      }),
    ).toBe(`${ABS}-user`);
    expect(prefixOf({ [global]: `prefix = ${ABS}-global\n` })).toBe(
      `${ABS}-global`,
    );
  });

  test('the last prefix line wins, as in npm, and quotes and comments are read', () => {
    expect(
      prefixOf({
        [USER]: `; a comment\nprefix=/ignored\nprefix = ${JSON.stringify(ABS)}\n# another\n`,
      }),
    ).toBe(ABS);
  });

  // An inline comment is not part of the folder (npm's own reader drops it).
  test.each([
    [
      'a ; comment after spaces',
      `prefix=${ABS} ; personal global install folder`,
    ],
    [
      'a # comment after spaces',
      `prefix=${ABS}   # personal global install folder`,
    ],
    ['a ; comment with no space', `prefix=${ABS};personal`],
    ['a # comment with no space', `prefix=${ABS}#personal`],
    ['spaces around the equals sign and the value', `prefix  =   ${ABS}   `],
    ['double quotes', `prefix=${JSON.stringify(ABS)}`],
    ['single quotes', `prefix='${ABS}'`],
    [
      'double quotes followed by a comment line',
      `prefix=${JSON.stringify(ABS)}\n; the folder above`,
    ],
    ['a comment line, then the value', `# prefix=/not/this\nprefix=${ABS}`],
  ])('reads %s as just the folder', (_label, text) => {
    expect(prefixOf({ [USER]: `${text}\n` })).toBe(ABS);
  });

  test('an escaped ; or # stays part of the folder name', () => {
    expect(prefixOf({ [USER]: 'prefix=/opt/semi\\;colon # note\n' })).toBe(
      '/opt/semi;colon',
    );
  });

  // A key under a [section] header is that section's, not npm's own setting.
  test('a prefix inside a named section is not the top-level prefix', () => {
    expect(
      prefixOf({
        [USER]: `prefix=${ABS} ; the setting\n[fixture]\nprefix=${ABS}-section ; ignored\n`,
      }),
    ).toBe(ABS);
    expect(
      prefixOf({ [USER]: `[fixture]\nprefix=${ABS}-section\n` }),
    ).toBeUndefined();
    // A section header after a comment line still starts the section.
    expect(
      prefixOf({
        [USER]: `; top\n# also top\n[ fixture ]\nprefix=${ABS}-section\n`,
      }),
    ).toBeUndefined();
  });

  test('an unclosed quote is not a folder', () => {
    expect(prefixOf({ [USER]: 'prefix="/opt/never-closed\n' })).toBeUndefined();
  });

  test.each([
    ['a relative path', 'prefix=relative/dir'],
    ['a variable reference', 'prefix=${HOME}/.npm-global'],
    ['a control character', 'prefix=/opt/x\u0007y'],
  ])('ignores %s', (_label, line) => {
    expect(prefixOf({ [USER]: `${line}\n` })).toBeUndefined();
  });

  test('reads nothing but the prefix: a token and a registry in the same file are not returned', () => {
    const result = prefixOf({
      [USER]: `//registry.npmjs.org/:_authToken=SECRET\nregistry=https://mirror.invalid/\nprefix=${ABS}\n`,
    });
    expect(result).toBe(ABS);
    expect(JSON.stringify(result)).not.toMatch(/SECRET|mirror/);
  });

  test('expands ~ to the person’s home', () => {
    expect(prefixOf({ [USER]: 'prefix=~/.npm-global\n' })).toBe(
      join(HOME, '.npm-global'),
    );
  });

  test('Windows reads the environment variable’s name without regard to case', () => {
    expect(prefixOf({}, { NPM_CONFIG_PREFIX: 'C:\\tools\\npm' }, 'win32')).toBe(
      'C:\\tools\\npm',
    );
  });

  test('a Windows target is read by the Windows path rules on any host', () => {
    // Spelled out, not taken from `process.platform`: this runs the `win32`
    // branch on macOS and Linux too, where the host's own path module would
    // call `C:\tools\npm` relative.
    const winHome = 'C:\\Users\\fixture';
    const read = (prefix: string) =>
      readNpmPrefix({
        env: { npm_config_prefix: prefix },
        platform: 'win32',
        home: winHome,
        nodeExecutable: 'C:\\node\\node.exe',
        readFile: () => undefined,
      });
    expect(read('C:\\tools\\npm')).toBe('C:\\tools\\npm');
    expect(read('~\\.npm-global')).toBe('C:\\Users\\fixture\\.npm-global');
    expect(read('tools\\npm')).toBeUndefined();
    expect(read('C:tools')).toBeUndefined();
  });

  test('the launcher folder is bin on macOS and Linux and the prefix itself on Windows', () => {
    expect(npmPrefixBinDirectory('/opt/p', 'linux')).toBe(
      join('/opt/p', 'bin'),
    );
    expect(npmPrefixBinDirectory('C:\\p', 'win32')).toBe('C:\\p');
  });
});

describe('searching for a program the install put in the person’s prefix', () => {
  const saved = process.env.npm_config_prefix;
  afterEach(() => {
    if (saved === undefined) delete process.env.npm_config_prefix;
    else process.env.npm_config_prefix = saved;
  });

  test('finds it in that prefix’s launcher folder, and not when the prefix is not theirs', () => {
    const prefix = temp('npm-prefix-search-');
    const bin = windows ? prefix : join(prefix, 'bin');
    mkdirSync(bin, { recursive: true });
    const launcher = join(
      bin,
      windows ? 'prefixed-fixture.cmd' : 'prefixed-fixture',
    );
    writeFileSync(launcher, windows ? '@echo off\r\n' : '#!/bin/sh\n');
    if (!windows) chmodSync(launcher, 0o755);
    delete process.env.npm_config_prefix;
    expect(findCliBinary('prefixed-fixture')).toBeNull();
    process.env.npm_config_prefix = prefix;
    expect(findCliBinary('prefixed-fixture')).not.toBeNull();
  });
});

describe.skipIf(!windows)('Windows folders the install lands in', () => {
  const saved = process.env.USERPROFILE;
  afterEach(() => {
    if (saved === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = saved;
  });

  test('a native Claude Code in %USERPROFILE%\\.local\\bin is found though Path never names it', () => {
    const profile = temp('windows-profile-');
    const bin = join(profile, '.local', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'native-claude-fixture.exe'), '');
    delete process.env.npm_config_prefix;
    process.env.USERPROFILE = profile;
    expect(findCliBinary('native-claude-fixture')).not.toBeNull();
    process.env.USERPROFILE = temp('windows-profile-empty-');
    expect(findCliBinary('native-claude-fixture')).toBeNull();
  });

  test('a re-check reads the persisted Path, so Node.js installed after Station started is found', async () => {
    const dir = temp('windows-persisted-path-');
    writeFileSync(join(dir, 'persisted-fixture.cmd'), '@echo off\r\n');
    const { recaptureLoginShellPath } = await import('../cli-auth.js');
    expect(findCliBinary('persisted-fixture')).toBeNull();
    const restore = setPersistedPathReaderForTest(async () => dir);
    try {
      await recaptureLoginShellPath(Date.now() + 60_000);
      expect(findCliBinary('persisted-fixture')).not.toBeNull();
    } finally {
      restore();
    }
  });

  test('a fresh re-check reads the persisted Path again at once, so an install a moment ago is found; an ordinary recapture keeps its interval', async () => {
    const unrelated = temp('windows-persisted-unrelated-');
    const installed = temp('windows-persisted-installed-');
    const { recaptureLoginShellPath } = await import('../cli-auth.js');
    let persisted = unrelated;
    let reads = 0;
    const restore = setPersistedPathReaderForTest(async () => {
      reads += 1;
      return persisted;
    });
    try {
      // The first look misses: the program is not installed yet.
      await recaptureLoginShellPath(Date.now() + 60_000, { fresh: true });
      expect(reads).toBe(1);
      expect(findCliBinary('fresh-recheck-fixture')).toBeNull();

      // The install lands, and the person checks again straight away.
      writeFileSync(
        join(installed, 'fresh-recheck-fixture.cmd'),
        '@echo off\r\n',
      );
      persisted = `${unrelated};${installed}`;

      await recaptureLoginShellPath();
      expect(reads).toBe(1);
      expect(findCliBinary('fresh-recheck-fixture')).toBeNull();

      await recaptureLoginShellPath(undefined, { fresh: true });
      expect(reads).toBe(2);
      expect(findCliBinary('fresh-recheck-fixture')).not.toBeNull();
    } finally {
      restore();
    }
  });

  test('a fresh re-check whose Path read comes back empty or fails says so and keeps the Path it held, so no miss can be read from it', async () => {
    const held = temp('windows-persisted-held-');
    writeFileSync(join(held, 'kept-path-fixture.cmd'), '@echo off\r\n');
    const { recaptureLoginShellPath } = await import('../cli-auth.js');
    let answer: 'path' | 'empty' | 'throws' = 'path';
    const restore = setPersistedPathReaderForTest(async () => {
      if (answer === 'throws') throw new Error('registry unreadable');
      return answer === 'empty' ? '' : held;
    });
    try {
      expect(await recaptureLoginShellPath(undefined, { fresh: true })).toBe(
        true,
      );
      expect(findCliBinary('kept-path-fixture')).not.toBeNull();

      answer = 'empty';
      expect(await recaptureLoginShellPath(undefined, { fresh: true })).toBe(
        false,
      );
      answer = 'throws';
      expect(await recaptureLoginShellPath(undefined, { fresh: true })).toBe(
        false,
      );
      // The Path held from before still serves every other search.
      expect(findCliBinary('kept-path-fixture')).not.toBeNull();
    } finally {
      restore();
    }
  });

  test('a fresh re-check asked while another read runs waits for it and reads the Path itself afterwards, so it sees an install the earlier read missed', async () => {
    const unrelated = temp('windows-persisted-overlap-unrelated-');
    const installed = temp('windows-persisted-overlap-installed-');
    const { recaptureLoginShellPath } = await import('../cli-auth.js');
    let persisted = unrelated;
    let reads = 0;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let firstSampled: () => void = () => {};
    const firstHasSampled = new Promise<void>((resolve) => {
      firstSampled = resolve;
    });
    const restore = setPersistedPathReaderForTest(async () => {
      reads += 1;
      const sample = persisted;
      if (reads === 1) {
        // The first read has sampled the old Path and is held.
        firstSampled();
        await held;
      }
      return sample;
    });
    try {
      const earlier = recaptureLoginShellPath(undefined, { fresh: true });
      await firstHasSampled;

      // The install lands, then the person checks again while the first read
      // is still running.
      writeFileSync(
        join(installed, 'overlap-recheck-fixture.cmd'),
        '@echo off\r\n',
      );
      persisted = `${unrelated};${installed}`;
      const later = recaptureLoginShellPath(undefined, { fresh: true });
      await new Promise((resolve) => setImmediate(resolve));
      expect(reads).toBe(1);

      release();
      await earlier;
      // The earlier read answered for the old Path only.
      expect(await later).toBe(true);
      expect(reads).toBe(2);
      expect(findCliBinary('overlap-recheck-fixture')).not.toBeNull();
    } finally {
      restore();
    }
  });
});

/**
 * The same files read by npm itself, read-only: `npm config get prefix` with
 * the file as its user config. Nothing is installed and no package is
 * fetched. Skipped when this Node.js has no npm beside it.
 */
const npmCli = [
  join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  join(
    dirname(process.execPath),
    '..',
    'lib',
    'node_modules',
    'npm',
    'bin',
    'npm-cli.js',
  ),
].find((candidate) => existsSync(candidate));

function npmPrefixFor(directory: string, userconfig: string) {
  const globalconfig = join(directory, 'global.npmrc');
  writeFileSync(globalconfig, '');
  return execFileSync(
    process.execPath,
    [
      npmCli as string,
      'config',
      'get',
      'prefix',
      `--userconfig=${userconfig}`,
      `--globalconfig=${globalconfig}`,
    ],
    {
      encoding: 'utf8',
      windowsHide: true,
      env: {
        PATH: process.env.PATH ?? process.env.Path ?? '',
        ...(windows
          ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' }
          : { HOME: directory }),
        npm_config_update_notifier: 'false',
      },
    },
  ).trim();
}

describe.skipIf(!npmCli)('against npm’s own effective prefix', () => {
  test.each([
    [
      'after the setting',
      (top: string, other: string) =>
        `prefix=${top} ; effective prefix\n[fixture]\nprefix=${other} ; ignored section\n`,
    ],
    [
      'and nothing at the top',
      (_top: string, other: string) => `[fixture]\nprefix=${other}\n`,
    ],
  ])(
    'a prefix in a named section %s is read as npm reads it',
    (label, text) => {
      const directory = temp('npm-prefix-section-');
      const top = join(directory, 'top folder');
      const other = join(directory, 'wrong-folder');
      mkdirSync(top, { recursive: true });
      mkdirSync(other, { recursive: true });
      const inConfig = (value: string) =>
        windows ? value.replaceAll('\\', '\\\\') : value;
      const userconfig = join(directory, 'user.npmrc');
      writeFileSync(userconfig, text(inConfig(top), inConfig(other)));
      const fromNpm = npmPrefixFor(directory, userconfig);
      const fromStation = readNpmPrefix({
        env: {
          npm_config_userconfig: userconfig,
          npm_config_globalconfig: join(directory, 'global.npmrc'),
        },
        platform: process.platform,
        home: directory,
        nodeExecutable: process.execPath,
      });
      if (label === 'after the setting') {
        expect(resolve(fromNpm)).toBe(resolve(top));
        expect(fromStation && resolve(fromStation)).toBe(resolve(top));
      } else {
        // Nothing at the top: npm's own default, never the section's folder.
        expect(resolve(fromNpm)).not.toBe(resolve(other));
        expect(fromStation).toBeUndefined();
      }
    },
  );

  test.each([
    ['an inline ; comment', 'prefix=@ ; personal global install folder'],
    ['an inline # comment', 'prefix=@   # personal global install folder'],
    ['double quotes', 'prefix="@"'],
    ['spaces', 'prefix  =  @  '],
  ])('%s: Station and npm agree on the folder', (_label, line) => {
    const directory = temp('npm-prefix-config-');
    const folder = join(directory, 'global-folder');
    mkdirSync(folder, { recursive: true });
    const text = line.replace(
      '@',
      windows ? folder.replaceAll('\\', '\\\\') : folder,
    );
    const userconfig = join(directory, 'user.npmrc');
    const globalconfig = join(directory, 'global.npmrc');
    writeFileSync(userconfig, `${text}\n`);
    writeFileSync(globalconfig, '');
    const fromNpm = execFileSync(
      process.execPath,
      [
        npmCli as string,
        'config',
        'get',
        'prefix',
        `--userconfig=${userconfig}`,
        `--globalconfig=${globalconfig}`,
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        env: {
          PATH: process.env.PATH ?? process.env.Path ?? '',
          ...(windows
            ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' }
            : { HOME: directory }),
          npm_config_update_notifier: 'false',
        },
      },
    ).trim();
    const fromStation = readNpmPrefix({
      env: {
        npm_config_userconfig: userconfig,
        npm_config_globalconfig: globalconfig,
      },
      platform: process.platform,
      home: directory,
      nodeExecutable: process.execPath,
    });
    expect(resolve(fromNpm)).toBe(resolve(folder));
    expect(fromStation && resolve(fromStation)).toBe(resolve(folder));
  });
});
