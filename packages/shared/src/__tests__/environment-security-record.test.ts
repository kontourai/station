import type { Stats } from 'node:fs';
import { linkSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';

const looks = vi.hoisted(() => ({
  /** Link counts the next looks report instead of the real one. */
  links: [] as number[],
  made: 0,
}));
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  return {
    ...real,
    lstatSync: (path: string) => {
      const status = real.lstatSync(path) as Stats;
      looks.made += 1;
      const links = looks.links.shift();
      if (links !== undefined) status.nlink = links;
      return status;
    },
  };
});

import { readEnvironmentSecurityRecord } from '../environment-security-record.js';

const makeHome = trackTempDirs();
const record = {
  schemaVersion: 1,
  environmentId: '33333333-3333-4333-8333-333333333333',
  credential: Buffer.alloc(32, 7).toString('base64url'),
};
function recordFile() {
  const directory = join(makeHome('station-record-links-'), 'security');
  mkdirSync(directory, { mode: 0o700 });
  const path = join(directory, 'environment.json');
  writeFileSync(path, JSON.stringify(record), { mode: 0o600 });
  looks.made = 0;
  return path;
}

describe('the names a security record has', () => {
  afterEach(() => {
    looks.links = [];
  });

  test('one: it is read at the first look', () => {
    expect(readEnvironmentSecurityRecord(recordFile())).toEqual(record);
    expect(looks.made).toBe(1);
  });

  test.each([1, 5])(
    'none in %i looks: it was replaced, so the next look counts',
    (times) => {
      const path = recordFile();
      looks.links = Array(times).fill(0);
      expect(readEnvironmentSecurityRecord(path)).toEqual(record);
      expect(looks.made).toBe(times + 1);
    },
  );

  test('none in every look: refused after six', () => {
    const path = recordFile();
    looks.links = Array(20).fill(0);
    expect(() => readEnvironmentSecurityRecord(path)).toThrow(
      'Unsafe environment security record type',
    );
    expect(looks.made).toBe(6);
  });

  test('two: a planted second name is refused at the first look', () => {
    const path = recordFile();
    linkSync(path, `${path}.planted`);
    expect(() => readEnvironmentSecurityRecord(path)).toThrow(
      'Unsafe environment security record type',
    );
    expect(looks.made).toBe(1);
  });

  test('two after none: replaced by a file with a planted name, refused', () => {
    const path = recordFile();
    linkSync(path, `${path}.planted`);
    looks.links = [0];
    expect(() => readEnvironmentSecurityRecord(path)).toThrow(
      'Unsafe environment security record type',
    );
    expect(looks.made).toBe(2);
  });
});
