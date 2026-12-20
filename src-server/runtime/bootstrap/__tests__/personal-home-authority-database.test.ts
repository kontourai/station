import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  linkSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { prepareContinuityDirectory } from '../../../security/continuity-storage.js';
import { createPersonalHomeAuthorityDatabase } from '../personal-home-authority-database.js';

const makeTempDir = trackTempDirs();

function fixture() {
  const root = makeTempDir('station-authority-path-');
  const home = join(root, 'home');
  const external = join(root, 'external');
  prepareContinuityDirectory(home);
  prepareContinuityDirectory(external);
  return { root, home, external, path: join(external, 'authority.sqlite') };
}

test('unset configuration opens nothing', () => {
  expect(
    createPersonalHomeAuthorityDatabase('/not-read', undefined),
  ).toBeUndefined();
});

test('external store allows concurrent readers and retains durable WAL commits after reopen', () => {
  const f = fixture();
  const open = createPersonalHomeAuthorityDatabase(f.home, f.path)!;
  const first = open();
  try {
    first.exec(
      "CREATE TABLE evidence(value TEXT); INSERT INTO evidence VALUES('retained')",
    );
    expect(first.prepare('PRAGMA journal_mode').get()).toMatchObject({
      journal_mode: 'wal',
    });
    const reader = open();
    try {
      expect(reader.prepare('SELECT value FROM evidence').get()).toMatchObject({
        value: 'retained',
      });
    } finally {
      reader.close();
    }
  } finally {
    first.close();
  }
  const reopened = open();
  try {
    expect(reopened.prepare('SELECT value FROM evidence').get()).toMatchObject({
      value: 'retained',
    });
    expect(reopened.prepare('PRAGMA synchronous').get()).toMatchObject({
      synchronous: 2,
    });
  } finally {
    reopened.close();
  }
});

test('a portable home and its aliases cannot contain the authority database', () => {
  const f = fixture();
  const inside = join(f.home, 'state');
  prepareContinuityDirectory(inside);
  const alias = join(f.root, 'alias');
  symlinkSync(f.home, alias, process.platform === 'win32' ? 'junction' : 'dir');
  for (const path of [f.home, inside, alias, join(alias, 'state')]) {
    expect(() =>
      createPersonalHomeAuthorityDatabase(
        f.home,
        join(path, 'authority.sqlite'),
      ),
    ).toThrow();
  }
});

test('a replacement private directory cannot inherit the original controller binding', () => {
  const f = fixture();
  const open = createPersonalHomeAuthorityDatabase(f.home, f.path)!;
  open().close();
  renameSync(f.external, join(f.root, 'previous'));
  prepareContinuityDirectory(f.external);
  expect(open).toThrow();
});

test.skipIf(process.platform === 'win32')(
  'unsafe permissions or a substituted database link fail closed',
  () => {
    const f = fixture();
    const open = createPersonalHomeAuthorityDatabase(f.home, f.path)!;
    chmodSync(f.external, 0o755);
    expect(open).toThrow();
    chmodSync(f.external, 0o700);
    symlinkSync(join(f.home, 'copied.sqlite'), f.path);
    expect(open).toThrow();
  },
);

test.skipIf(process.platform === 'win32').each(['-wal', '-shm', '-journal'])(
  'dangling SQLite %s symlinks are refused before opening',
  (suffix) => {
    const f = fixture();
    const open = createPersonalHomeAuthorityDatabase(f.home, f.path)!;
    symlinkSync(join(f.home, 'copied-sidecar'), f.path + suffix);
    expect(open).toThrow();
  },
);

test.each(['', '-wal', '-shm', '-journal'])(
  'refuses a hard-linked authority.sqlite%s without modifying the other file',
  (suffix) => {
    const f = fixture();
    const open = createPersonalHomeAuthorityDatabase(f.home, f.path)!;
    open().close();
    const unrelated = join(f.home, 'unrelated');
    if (suffix) writeFileSync(f.path + suffix, '', { mode: 0o600 });
    linkSync(f.path + suffix, unrelated);
    const original = readFileSync(unrelated);
    expect(open).toThrow(/private and local/);
    expect(readFileSync(unrelated)).toEqual(original);
  },
);

test.runIf(process.platform === 'win32')(
  'refuses a junction to a private external directory, alternate streams and ambiguous names',
  () => {
    const f = fixture();
    const alias = join(f.root, 'junction');
    symlinkSync(f.external, alias, 'junction');
    for (const path of [
      join(alias, 'authority.sqlite'),
      `${f.path}:alternate`,
      `${f.path}.`,
      join(f.external, 'NUL.sqlite'),
    ]) {
      expect(() => createPersonalHomeAuthorityDatabase(f.home, path)).toThrow();
    }
  },
);

test
  .runIf(process.platform === 'win32')
  .each(['directory', 'database', 'sidecar'])(
  'refuses broader Windows %s access on the next open',
  (item) => {
    const f = fixture();
    const open = createPersonalHomeAuthorityDatabase(f.home, f.path)!;
    open().close();
    const path =
      item === 'directory'
        ? f.external
        : item === 'database'
          ? f.path
          : `${f.path}-wal`;
    if (item === 'sidecar') writeFileSync(path, '');
    execFileSync(
      join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe'),
      [path, '/grant', '*S-1-1-0:R'],
      { windowsHide: true, timeout: 15_000 },
    );
    expect(open).toThrow();
  },
);
