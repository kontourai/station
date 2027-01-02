import {
  chmodSync,
  linkSync,
  mkdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { narrowPrivateHomeState } from '../private-home-state.js';

const makeTempDir = trackTempDirs();
const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);

function homeWith(files: Record<string, number>, folder = 0o755) {
  const home = makeTempDir('station-private-home-');
  for (const name of ['config', 'security', 'authentication']) {
    mkdirSync(join(home, name));
    chmodSync(join(home, name), folder);
  }
  for (const [name, rights] of Object.entries(files)) {
    writeFileSync(join(home, name), '{}');
    chmodSync(join(home, name), rights);
  }
  return home;
}

describe.skipIf(process.platform === 'win32')('private files of a home', () => {
  test('a home copied back from a backup is the owner’s alone again', () => {
    const home = homeWith({
      'config/account-sharing.json': 0o644,
      'config/app.json': 0o644,
      'security/paired-devices.json': 0o644,
      'security/personal-tokens.json': 0o600,
      'authentication/local-accounts.sqlite': 0o640,
    });
    expect(narrowPrivateHomeState(home).sort()).toEqual([
      'authentication',
      'authentication/local-accounts.sqlite',
      'config',
      'config/account-sharing.json',
      'security',
      'security/paired-devices.json',
    ]);
    expect(mode(join(home, 'security'))).toBe('700');
    expect(mode(join(home, 'security/paired-devices.json'))).toBe('600');
    // Not a private file: left as it is.
    expect(mode(join(home, 'config/app.json'))).toBe('644');
    expect(narrowPrivateHomeState(home)).toEqual([]);
  });

  test('what others may have written keeps its rights, so that it is refused', () => {
    const home = homeWith({ 'security/personal-tokens.json': 0o666 }, 0o777);
    // Only the folder Station makes without a mode, whose private files are
    // checked for themselves.
    expect(narrowPrivateHomeState(home)).toEqual(['config']);
    expect(mode(join(home, 'security'))).toBe('777');
    expect(mode(join(home, 'security/personal-tokens.json'))).toBe('666');
  });

  test('nothing is changed through a link or a second name', () => {
    const home = homeWith({}, 0o700);
    const outside = makeTempDir('station-private-outside-');
    for (const name of ['linked', 'twice']) {
      writeFileSync(join(outside, name), '{}');
      chmodSync(join(outside, name), 0o644);
    }
    symlinkSync(join(outside, 'linked'), join(home, 'security/linked'));
    linkSync(join(outside, 'twice'), join(home, 'security/twice'));
    const other = makeTempDir('station-private-other-');
    symlinkSync(outside, join(other, 'security'));
    expect(narrowPrivateHomeState(home)).toEqual([]);
    expect(narrowPrivateHomeState(other)).toEqual([]);
    for (const name of ['linked', 'twice'])
      expect(mode(join(outside, name))).toBe('644');
  });
});
