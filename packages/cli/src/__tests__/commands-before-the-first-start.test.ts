import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireStationHomeMaintenanceLease } from '@kontourai/station-shared/station-home-lifecycle';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { PeerCredentialStore } from '../../../../src-server/services/peers/peer-credential-store.js';
import { EnvironmentSecurityService } from '../../../../src-server/services/ssh/environment-security-service.js';
import { runEnvironmentCommand } from '../commands/environment.js';
import { importConfig } from '../commands/import.js';

const makeTempDir = trackTempDirs();
const PEER = '00000000-0000-4000-8000-000000000001';

/** As the repository launcher runs it, on a computer where Station never ran. */
function newComputer() {
  const folder = makeTempDir('station-before-first-start-');
  const home = join(folder, 'home');
  const said = vi.fn();
  const environment = (...args: string[]) =>
    runEnvironmentCommand(args, {
      projectHome: home,
      createService: (homeDir) => new EnvironmentSecurityService({ homeDir }),
      createPeerCredentialStore: (homeDir) => new PeerCredentialStore(homeDir),
      stdout: said,
      stderr: vi.fn(),
    });
  return { folder, home, environment, said };
}

const addPeer = (environment: (...args: string[]) => Promise<void>) =>
  environment(
    'peers',
    'add',
    `--environment-id=${PEER}`,
    '--api-base=https://peer.example.test',
    `--credential=${'made-up-'.repeat(6)}`,
    '--scope=orchestration:read',
  );

describe('a command while a backup or restore has the home', () => {
  test.each(['import', 'environment peers add'])(
    '`%s` stops, and puts no new home in its place',
    async (command) => {
      const { folder, home, environment } = newComputer();
      const source = join(folder, 'mcp.json');
      writeFileSync(source, '{"mcpServers":{"made":{"command":"made-up"}}}');
      const maintenance = acquireStationHomeMaintenanceLease(home);
      try {
        await expect(
          command === 'import'
            ? importConfig(source, { projectHome: home })
            : addPeer(environment),
        ).rejects.toThrow('lifecycle journal lock is held by a live process');
        expect(existsSync(home)).toBe(false);
      } finally {
        maintenance.release();
      }
    },
  );
});

describe('a command before the first start', () => {
  test.each([
    ['environment peers list', ['peers', 'list']],
    ['environment peers remove', ['peers', 'remove', PEER]],
  ])('`%s` finds nothing, and creates nothing', async (_name, args) => {
    const { home, environment, said } = newComputer();
    await environment(...args);
    expect(said).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify(args[1] === 'list' ? { peers: [] } : { removed: false }),
    );
    expect(existsSync(home)).toBe(false);
  });

  test.each([
    ['environment credential rotate', ['credential', 'rotate', '--force']],
    ['environment reset', ['reset', '--force']],
  ])('`%s` has nothing to change, and creates nothing', async (_name, args) => {
    const { home, environment } = newComputer();
    await expect(environment(...args)).rejects.toThrow(
      'Environment security directory is missing',
    );
    expect(existsSync(home)).toBe(false);
  });

  test('`environment peers add` is still there after the first start', async () => {
    const { home, environment } = newComputer();
    await addPeer(environment);
    expect(() => ensureStationHomeSchemaSync(home)).not.toThrow();
    expect(new PeerCredentialStore(home).list()).toMatchObject([
      { environmentId: PEER },
    ]);
  });
});
