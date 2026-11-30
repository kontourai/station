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

  test('readEnv reads by the host comparison', () => {
    const env = { git_config_count: '2' };
    expect(readEnv(env, 'GIT_CONFIG_COUNT', 'win32')).toBe('2');
    expect(readEnv(env, 'GIT_CONFIG_COUNT', 'linux')).toBeUndefined();
  });
});
