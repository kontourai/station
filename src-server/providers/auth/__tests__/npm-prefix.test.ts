/**
 * The npm `prefix` Station carries into an installer, read without running
 * anything, and the places a program is searched for afterwards.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { findCliBinary, setPersistedPathReaderForTest } from '../cli-auth.js';
import { npmPrefixBinDirectory, readNpmPrefix } from '../npm-prefix.js';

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
        [USER]: `; a comment\nprefix=/ignored\nprefix = "${ABS}"\n# another\n`,
      }),
    ).toBe(ABS);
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
});
