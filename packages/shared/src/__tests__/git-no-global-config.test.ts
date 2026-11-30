import { describe, expect, test } from 'vitest';
import {
  foldEnvName,
  NO_GLOBAL_GIT_CONFIG_ENV,
  omitEnv,
  overlayEnv,
  readEnv,
} from '../git-no-global-config.js';

describe('NO_GLOBAL_GIT_CONFIG_ENV', () => {
  test('is the empty global file and no system file, never a path', () => {
    expect(NO_GLOBAL_GIT_CONFIG_ENV).toEqual({
      GIT_CONFIG_GLOBAL: '',
      GIT_CONFIG_NOSYSTEM: '1',
    });
  });
});

describe('environment names follow the host', () => {
  test('Windows folds case; every other platform keeps names exact', () => {
    expect(foldEnvName('git_config_global', 'win32')).toBe('GIT_CONFIG_GLOBAL');
    expect(foldEnvName('git_config_global', 'linux')).toBe('git_config_global');
    expect(foldEnvName('git_config_global', 'darwin')).toBe(
      'git_config_global',
    );
  });

  test('omitEnv drops every spelling of a name on Windows, one on POSIX', () => {
    const base = {
      git_config_parameters: "'a=b'",
      GIT_CONFIG_COUNT: '1',
      Git_Config_Key_0: 'a.b',
      git_config_value_0: 'c',
      PATH: '/bin',
    };
    const names = ['GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT'];
    const pairs = [/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/];
    expect(omitEnv(base, names, pairs, 'win32')).toEqual({ PATH: '/bin' });
    // POSIX git reads only the upper-case spelling, so only it is dropped.
    expect(omitEnv(base, names, pairs, 'linux')).toEqual({
      git_config_parameters: "'a=b'",
      Git_Config_Key_0: 'a.b',
      git_config_value_0: 'c',
      PATH: '/bin',
    });
  });

  test('overlayEnv leaves the explicit spelling as the only one', () => {
    const base = { git_config_global: 'C:/x/.gitconfig', Path: 'p' };
    const win = overlayEnv(base, { GIT_CONFIG_GLOBAL: '' }, 'win32');
    expect(win).toEqual({ Path: 'p', GIT_CONFIG_GLOBAL: '' });
    expect(
      Object.keys(win).filter((k) => /^git_config_global$/i.test(k)),
    ).toEqual(['GIT_CONFIG_GLOBAL']);
    expect(overlayEnv(base, { GIT_CONFIG_GLOBAL: '' }, 'linux')).toEqual({
      git_config_global: 'C:/x/.gitconfig',
      Path: 'p',
      GIT_CONFIG_GLOBAL: '',
    });
  });

  test('an undefined override removes the name in every spelling', () => {
    expect(
      overlayEnv(
        { git_ssh: 'x', GIT_SSH: 'y' },
        { GIT_SSH: undefined },
        'win32',
      ),
    ).toEqual({});
  });

  test('one layer that spells a name twice keeps one spelling: the last, which readEnv reports', () => {
    const layer = { Git_Dup: 'first', GIT_DUP: 'second', Other: 'x' };
    const win = overlayEnv({}, layer, 'win32');
    expect(win).toEqual({ GIT_DUP: 'second', Other: 'x' });
    expect(readEnv(win, 'GIT_DUP', 'win32')).toBe('second');
    // The same layer given in the other order resolves the other way, and
    // the reader still agrees with the object it reads.
    const reversed = overlayEnv(
      {},
      { GIT_DUP: 'second', Git_Dup: 'first' },
      'win32',
    );
    expect(reversed).toEqual({ Git_Dup: 'first' });
    expect(readEnv(reversed, 'GIT_DUP', 'win32')).toBe('first');
    // A later undefined removes every spelling.
    expect(
      overlayEnv({}, { GIT_DUP: 'a', git_dup: undefined }, 'win32'),
    ).toEqual({});
    // POSIX names are exact, so there is nothing to resolve.
    expect(overlayEnv({}, layer, 'linux')).toEqual(layer);
  });

  test('readEnv on an environment that already holds two spellings reports the last', () => {
    const env = { git_config_count: '1', GIT_CONFIG_COUNT: '2' };
    expect(readEnv(env, 'GIT_CONFIG_COUNT', 'win32')).toBe('2');
  });

  test('readEnv reads by the host comparison', () => {
    const env = { git_config_count: '2' };
    expect(readEnv(env, 'GIT_CONFIG_COUNT', 'win32')).toBe('2');
    expect(readEnv(env, 'GIT_CONFIG_COUNT', 'linux')).toBeUndefined();
  });
});
