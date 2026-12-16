import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  activeLocalStationPath,
  publishActiveLocalStation,
  readActiveLocalStation,
} from '@kontourai/station-shared/active-local-station';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { publishOwnActiveLocalStation } from '../active-local-publication.js';

const makeTempDir = trackTempDirs();

function logger() {
  return { info: vi.fn(), warn: vi.fn() };
}

function home(): string {
  return join(makeTempDir('station-active-local-publication-'), 'home');
}

describe('publishOwnActiveLocalStation', () => {
  test('publishes nothing unless the launcher asked for it', () => {
    const homeDir = home();
    const publication = publishOwnActiveLocalStation({
      env: {},
      homeDir,
      host: '127.0.0.1',
      port: 43141,
      logger: logger(),
    });
    expect(publication).toBeUndefined();
    expect(existsSync(activeLocalStationPath(homeDir))).toBe(false);
  });

  test('publishes this process as the owner and removes exactly that record', () => {
    const homeDir = home();
    const publication = publishOwnActiveLocalStation({
      env: { STATION_PUBLISH_ACTIVE_LOCAL: '1' },
      homeDir,
      host: '127.0.0.1',
      port: 43141,
      logger: logger(),
    });
    const path = activeLocalStationPath(homeDir);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      schemaVersion: 1,
      apiBase: 'http://127.0.0.1:43141',
      ownerPid: process.pid,
    });
    expect(readActiveLocalStation({ path })).toBe('http://127.0.0.1:43141');

    publication?.remove();
    expect(existsSync(path)).toBe(false);
    // A second shutdown path calling it again changes nothing.
    publication?.remove();
  });

  test('replaces a stale record whose pid now belongs to an unrelated live process', () => {
    const homeDir = home();
    const path = activeLocalStationPath(homeDir);
    // A sidecar force-killed on Windows (or by kill -9) never removed its
    // record, and the OS has since given its pid to another process. The
    // parent of this test worker is alive and is no Station.
    const stale = { apiBase: 'http://127.0.0.1:5000', ownerPid: process.ppid };
    publishActiveLocalStation(stale, homeDir);
    expect(readActiveLocalStation({ path })).toBe(stale.apiBase);

    const publication = publishOwnActiveLocalStation({
      env: { STATION_PUBLISH_ACTIVE_LOCAL: '1' },
      homeDir,
      host: '127.0.0.1',
      port: 43141,
      logger: logger(),
    });

    expect(publication).toBeDefined();
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      schemaVersion: 1,
      apiBase: 'http://127.0.0.1:43141',
      ownerPid: process.pid,
    });
    expect(readActiveLocalStation({ path })).toBe('http://127.0.0.1:43141');
    publication?.remove();
    expect(existsSync(path)).toBe(false);
  });

  test('replaces a record whose owner is gone', () => {
    const homeDir = home();
    publishActiveLocalStation(
      { apiBase: 'http://127.0.0.1:5000', ownerPid: 4242 },
      homeDir,
    );
    const publication = publishOwnActiveLocalStation({
      env: { STATION_PUBLISH_ACTIVE_LOCAL: '1' },
      homeDir,
      host: '0.0.0.0',
      port: 43141,
      logger: logger(),
    });
    expect(publication).toBeDefined();
    expect(
      readActiveLocalStation({ path: activeLocalStationPath(homeDir) }),
    ).toBe('http://127.0.0.1:43141');
    publication?.remove();
  });

  test('does not remove a record another process wrote after it', () => {
    const homeDir = home();
    const publication = publishOwnActiveLocalStation({
      env: { STATION_PUBLISH_ACTIVE_LOCAL: '1' },
      homeDir,
      host: '127.0.0.1',
      port: 43141,
      logger: logger(),
    });
    const later = { apiBase: 'http://127.0.0.1:5001', ownerPid: 4343 };
    publishActiveLocalStation(later, homeDir);

    publication?.remove();

    expect(
      readActiveLocalStation({
        path: activeLocalStationPath(homeDir),
        isProcessAlive: () => true,
      }),
    ).toBe(later.apiBase);
  });
});
