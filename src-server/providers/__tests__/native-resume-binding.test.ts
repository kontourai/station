import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { nativeResumeBindingKey } from '../adapters/native-resume-binding.js';

const realpathFault = vi.hoisted(() => ({
  code: undefined as string | undefined,
}));

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  const native = (...args: Parameters<typeof fs.realpathSync.native>) => {
    if (realpathFault.code) {
      throw Object.assign(new Error(`${realpathFault.code}: fault`), {
        code: realpathFault.code,
      });
    }
    return fs.realpathSync.native(...args);
  };
  return {
    ...fs,
    realpathSync: Object.assign(
      (...args: Parameters<typeof fs.realpathSync>) => fs.realpathSync(...args),
      { native },
    ),
  };
});

afterEach(() => {
  realpathFault.code = undefined;
});

describe('nativeResumeBindingKey configuration-home canonicalization (#5047)', () => {
  const makeTempDir = trackTempDirs({ lifetime: 'file' });

  test('a home with no existing ancestor, root included, fails with a bounded error instead of recursing', () => {
    // Every realpath is ENOENT, as for a home on an absent Windows drive:
    // the walk reaches the root, whose dirname is itself.
    realpathFault.code = 'ENOENT';
    const home = join('/', 'absent-drive', 'profile', '.claude');
    let thrown: unknown;
    try {
      nativeResumeBindingKey('claude', home, 'profile-a');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(RangeError);
    expect((thrown as Error).message).toMatch(/no existing ancestor/);
    // No configuration path leaves the adapter, even in the error.
    expect((thrown as Error).message).not.toContain('absent-drive');
  });

  test('a non-ENOENT realpath failure stays fail-closed and is not walked past', () => {
    realpathFault.code = 'EACCES';
    expect(() =>
      nativeResumeBindingKey('claude', join('/', 'some', 'home'), null),
    ).toThrow(/EACCES/);
  });

  test('a missing suffix below an existing ancestor canonicalizes, so equivalent spellings keep one binding', () => {
    const root = makeTempDir('native-resume-binding-');
    const real = join(root, 'real');
    mkdirSync(real);
    const link = join(root, 'link');
    symlinkSync(real, link, 'dir');
    const viaReal = nativeResumeBindingKey(
      'claude',
      join(real, 'missing', '.claude'),
      'profile-a',
    );
    expect(
      nativeResumeBindingKey(
        'claude',
        join(link, 'missing', '.claude'),
        'profile-a',
      ),
    ).toBe(viaReal);
    expect(
      nativeResumeBindingKey(
        'claude',
        join(real, 'missing', '..', 'missing', '.claude'),
        'profile-a',
      ),
    ).toBe(viaReal);
    // A different home or profile is a different binding.
    expect(
      nativeResumeBindingKey(
        'claude',
        join(real, 'other', '.claude'),
        'profile-a',
      ),
    ).not.toBe(viaReal);
    expect(
      nativeResumeBindingKey(
        'claude',
        join(real, 'missing', '.claude'),
        'profile-b',
      ),
    ).not.toBe(viaReal);
  });
});
