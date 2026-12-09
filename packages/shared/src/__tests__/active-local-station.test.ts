import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  activeLocalApiBase,
  activeLocalStationPath,
  publishActiveLocalStation,
  readActiveLocalStation,
  removeOwnedActiveLocalStation,
} from '../active-local-station.js';

const roots: string[] = [];

function freshRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function record(value: unknown, mode = 0o600): string {
  const root = freshRoot('station-active-local-');
  const path = join(root, 'active-local.json');
  writeFileSync(path, JSON.stringify(value), { mode });
  chmodSync(path, mode);
  return path;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('active local Station record', () => {
  test('publishes a secured record and removes only the exact owner', () => {
    const root = freshRoot('station-active-local-home-');
    const owned = {
      apiBase: 'http://127.0.0.1:56050',
      ownerPid: process.pid,
    };

    publishActiveLocalStation(owned, root);
    const path = activeLocalStationPath(root);
    expect(readActiveLocalStation({ path })).toBe(owned.apiBase);

    removeOwnedActiveLocalStation(
      { ...owned, ownerPid: process.pid + 1 },
      root,
    );
    expect(readActiveLocalStation({ path })).toBe(owned.apiBase);

    removeOwnedActiveLocalStation(owned, root);
    expect(readActiveLocalStation({ path })).toBeUndefined();
  });

  test('restores a replacement that lands after cleanup opens the owned record', () => {
    const root = freshRoot('station-active-local-race-');
    const owned = {
      apiBase: 'http://127.0.0.1:56050',
      ownerPid: process.pid,
    };
    publishActiveLocalStation(owned, root);
    const replacement = {
      schemaVersion: 1,
      apiBase: 'http://127.0.0.2:56051',
      ownerPid: process.pid + 1,
    };

    expect(() =>
      removeOwnedActiveLocalStation(owned, root, {
        afterOpened: (path) =>
          writeFileSync(path, JSON.stringify(replacement), { mode: 0o600 }),
      }),
    ).toThrow(/changed during removal/);

    expect(
      JSON.parse(readFileSync(activeLocalStationPath(root), 'utf8')),
    ).toEqual(replacement);
  });

  test('replaces any record by default, as station start always has', () => {
    const root = freshRoot('station-active-local-replace-');
    publishActiveLocalStation(
      { apiBase: 'http://127.0.0.1:56050', ownerPid: process.pid },
      root,
    );
    expect(
      publishActiveLocalStation(
        { apiBase: 'http://127.0.0.1:56051', ownerPid: process.pid + 1 },
        root,
        { isProcessAlive: () => true },
      ),
    ).toBe('published');
    expect(
      readActiveLocalStation({
        path: activeLocalStationPath(root),
        isProcessAlive: () => true,
      }),
    ).toBe('http://127.0.0.1:56051');
  });

  test('preserveLiveOwner keeps a different live owner and replaces a dead or same one', () => {
    const root = freshRoot('station-active-local-preserve-');
    const path = activeLocalStationPath(root);
    publishActiveLocalStation(
      { apiBase: 'http://127.0.0.1:56050', ownerPid: 4242 },
      root,
    );
    const sidecar = { apiBase: 'http://127.0.0.1:56051', ownerPid: 4343 };

    expect(
      publishActiveLocalStation(sidecar, root, {
        preserveLiveOwner: true,
        isProcessAlive: () => true,
      }),
    ).toBe('preserved');
    expect(readActiveLocalStation({ path, isProcessAlive: () => true })).toBe(
      'http://127.0.0.1:56050',
    );

    expect(
      publishActiveLocalStation(sidecar, root, {
        preserveLiveOwner: true,
        isProcessAlive: (pid) => pid !== 4242,
      }),
    ).toBe('published');
    expect(readActiveLocalStation({ path, isProcessAlive: () => true })).toBe(
      sidecar.apiBase,
    );

    expect(
      publishActiveLocalStation(
        { ...sidecar, apiBase: 'http://127.0.0.1:56052' },
        root,
        { preserveLiveOwner: true, isProcessAlive: () => true },
      ),
    ).toBe('published');
  });

  test.each([
    ['127.0.0.1', 'http://127.0.0.1:43141'],
    ['127.0.0.2', 'http://127.0.0.2:43141'],
    ['0.0.0.0', 'http://127.0.0.1:43141'],
    ['::', 'http://[::1]:43141'],
    ['::1', 'http://[::1]:43141'],
    ['192.168.1.20', 'http://127.0.0.1:43141'],
  ])('records a %s listener as %s', (host, apiBase) => {
    expect(activeLocalApiBase(host, 43141)).toBe(apiBase);
  });

  test('accepts an owner-safe live loopback origin', () => {
    const path = record({
      schemaVersion: 1,
      apiBase: 'http://127.0.0.1:56050',
      ownerPid: 123,
    });

    expect(readActiveLocalStation({ path, isProcessAlive: () => true })).toBe(
      'http://127.0.0.1:56050',
    );
  });

  test.each([
    'https://127.0.0.1:56050',
    'http://station.example.test:56050',
    'http://127.0.0.1:56050/path',
    'http://127.attacker.test:56050',
    'http://127.0.0.1.evil.test:56050',
    'http://user@127.0.0.1:56050',
    'not-a-url',
  ])('rejects unsafe origin %s', (apiBase) => {
    const path = record({ schemaVersion: 1, apiBase, ownerPid: 123 });
    expect(
      readActiveLocalStation({ path, isProcessAlive: () => true }),
    ).toBeUndefined();
  });

  test('rejects a stale owner process', () => {
    const path = record({
      schemaVersion: 1,
      apiBase: 'http://127.0.0.1:56050',
      ownerPid: 123,
    });
    expect(
      readActiveLocalStation({ path, isProcessAlive: () => false }),
    ).toBeUndefined();
  });

  test('rejects malformed, group-readable, and symlink records', () => {
    const malformed = record('{');
    expect(
      readActiveLocalStation({
        path: malformed,
        isProcessAlive: () => true,
      }),
    ).toBeUndefined();

    const readable = record(
      {
        schemaVersion: 1,
        apiBase: 'http://127.0.0.1:56050',
        ownerPid: 123,
      },
      0o644,
    );
    expect(
      readActiveLocalStation({
        path: readable,
        isProcessAlive: () => true,
      }),
    ).toBeUndefined();

    const root = freshRoot('station-active-local-link-');
    const target = record({
      schemaVersion: 1,
      apiBase: 'http://127.0.0.1:56050',
      ownerPid: 123,
    });
    const link = join(root, 'active-local.json');
    symlinkSync(target, link);
    expect(
      readActiveLocalStation({ path: link, isProcessAlive: () => true }),
    ).toBeUndefined();
  });
});
