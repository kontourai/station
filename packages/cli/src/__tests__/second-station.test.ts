import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { upsertInstance } from '@kontourai/station-shared/instance-registry';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import {
  describeHomeInUse,
  freeStationPorts,
} from '../commands/second-station.js';

const makeTempDir = trackTempDirs();

describe.skipIf(process.platform === 'win32')(
  'what a second start says',
  () => {
    test('the usual folder: three short lines, two commands', () => {
      const text = describeHomeInUse(
        join(homedir(), '.station'),
        true,
        'station',
      );
      expect(text.split('\n')[0]).toBe(
        'Station is already running with this data (~/.station).',
      );
      expect(text).toMatch(/^Open it: {12}station open( {2}\(http.*\))?$/m);
      expect(text).toMatch(
        /^Start another one: {2}STATION_HOME=~\/station-\d+ station start$/m,
      );
    });

    test('another folder: with its address, and quoted for a shell', () => {
      const home = join(makeTempDir('second-station-'), "Casey's data");
      mkdirSync(home, { mode: 0o700 });
      ensureStationHomeSchemaSync(home);
      upsertInstance(
        'default',
        {
          port: 40_101,
          uiPort: 40_111,
          type: 'inline',
          status: 'running',
          pid: 1,
        },
        home,
      );
      const open = describeHomeInUse(home, false, './station').split('\n')[1];
      expect(open).toContain("Casey'\\''s data' ./station open");
      expect(open).toContain('(http://localhost:40111)');
    });

    test('what a hard stop left behind gives no address', () => {
      const home = makeTempDir('second-station-gone-');
      ensureStationHomeSchemaSync(home);
      const { pid } = spawnSync(process.execPath, ['-e', '']);
      upsertInstance(
        'default',
        {
          port: 40_401,
          uiPort: 40_411,
          type: 'inline',
          status: 'running',
          pid,
        },
        home,
      );
      expect(describeHomeInUse(home, false, './station')).not.toContain(
        'localhost',
      );
    });

    test('Desktop holds it: no command, and no address of its own', () => {
      const home = makeTempDir('second-station-desktop-');
      ensureStationHomeSchemaSync(home);
      upsertInstance(
        'desktop',
        {
          port: 40_201,
          uiPort: 40_211,
          type: 'sidecar',
          status: 'running',
          pid: 1,
        },
        home,
      );
      expect(describeHomeInUse(home, false, './station').split('\n')[1]).toBe(
        'Open it:            the Station app',
      );
    });
  },
);

// macOS lets 127.0.0.1 be taken beside such a program, and takes its visitors.
test.each(['0.0.0.0', '::'])(
  'a port that another program serves on all addresses (%s) is not free',
  async (address) => {
    const other = createServer();
    const port = await new Promise<number>((resolve) =>
      other.listen(0, address, () =>
        resolve((other.address() as { port: number }).port),
      ),
    );
    try {
      const got = await freeStationPorts({
        serverPort: port,
        uiPort: port + 5,
      });
      expect(got.serverPort).toBeGreaterThan(port);
    } finally {
      other.close();
    }
  },
);

test('a second Station gets the next free ports, all of them', async () => {
  const taken = createServer();
  const port = await new Promise<number>((resolve) =>
    taken.listen(0, '127.0.0.1', () =>
      resolve((taken.address() as { port: number }).port),
    ),
  );
  try {
    // The consent port of the usual block is taken.
    const wanted = { serverPort: port - 3, uiPort: port + 5 };
    const got = await freeStationPorts(wanted);
    expect(got.serverPort).toBeGreaterThan(wanted.serverPort);
    expect((got.serverPort - wanted.serverPort) % 10).toBe(0);
    expect(got.uiPort - wanted.uiPort).toBe(got.serverPort - wanted.serverPort);
    expect(got.consentPort).toBe(got.serverPort + 3);
    // Nor one that a running Station has reserved and doesn't listen on yet.
    const next = await freeStationPorts(wanted, [got.uiPort]);
    expect(next.uiPort).toBeGreaterThan(got.uiPort);
  } finally {
    taken.close();
  }
});
