import { createServer } from 'node:net';
import { join } from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { findPreferredPortBlock } from '../lib/free-ports.mjs';

const fs = vi.hoisted(() => ({
  mkdirSync: vi.fn(),
  mkdtempSync: vi.fn(),
  realpathSync: vi.fn(),
  nativeRealpathSync: vi.fn(),
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    mkdirSync: fs.mkdirSync,
    mkdtempSync: fs.mkdtempSync,
    realpathSync: Object.assign(fs.realpathSync, {
      native: fs.nativeRealpathSync,
    }),
  };
});

import {
  allocateLiveStation,
  stationRootForLiveHome,
} from '../../tests/helpers/live-station-task';

describe('allocateLiveStation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fs.nativeRealpathSync.mockReturnValue('/canonical-live-station-root');
  });

  test('uses native realpath for a temporary home before it crosses the Station CLI boundary', async () => {
    const shortHome = 'C:\\WINDOWS\\SERVIC~1\\NETWOR~1\\Temp\\station-home-a';
    const canonicalHome =
      'C:\\Windows\\ServiceProfiles\\NetworkService\\AppData\\Local\\Temp\\station-home-a';
    fs.mkdtempSync.mockReturnValue(shortHome);
    fs.realpathSync.mockReturnValue('plain-realpath-must-not-be-used');
    fs.nativeRealpathSync.mockReturnValue(canonicalHome);

    const live = await allocateLiveStation('station-home-', 'test');
    const expectedHome = join(canonicalHome, 'instances', 'e2e');

    expect(fs.nativeRealpathSync).toHaveBeenCalledExactlyOnceWith(shortHome);
    expect(fs.realpathSync).not.toHaveBeenCalled();
    expect(fs.mkdirSync).toHaveBeenCalledExactlyOnceWith(expectedHome, {
      recursive: true,
      mode: 0o700,
    });
    expect(live.home).toBe(expectedHome);
    expect(stationRootForLiveHome(live.home)).toBe(canonicalHome);
  });

  test('avoids an occupied auxiliary port and allocates distinct blocks before either Station starts', async () => {
    const first = await allocateLiveStation('station-home-', 'test');
    const nextBlock = await findPreferredPortBlock(first.serverPort + 10, 5);
    const occupiedPort = nextBlock + 2;
    const otherListener = createServer();
    await new Promise<void>((resolve, reject) => {
      otherListener.once('error', reject);
      otherListener.listen(occupiedPort, '127.0.0.1', resolve);
    });
    try {
      const stations = await Promise.all([
        allocateLiveStation('station-home-', 'test'),
        allocateLiveStation('station-home-', 'test'),
      ]);
      const claimed = stations.flatMap(({ serverPort, uiPort }) => [
        serverPort,
        serverPort + 1,
        serverPort + 2,
        serverPort + 3,
        uiPort,
      ]);
      expect(first.serverPort).toBeLessThan(32768);
      expect(claimed).not.toContain(occupiedPort);
      expect(new Set(claimed).size).toBe(10);
    } finally {
      await new Promise<void>((resolve) =>
        otherListener.close(() => resolve()),
      );
    }
  });
});
