import type { ACPConnectionConfig } from '@kontourai/station-contracts/acp';
import { beforeEach, describe, expect, test, vi } from 'vitest';

// The lowest seam every readiness probe runs a program through: recording here
// catches any program an adapter starts, whichever helper starts it.
const started = vi.hoisted(() => [] as string[]);
vi.mock('@kontourai/station-shared/child-workload', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@kontourai/station-shared/child-workload')
  >()),
  execFileChildWorkload: vi.fn(async (command: string, args: string[]) => {
    started.push([command, ...args].join(' '));
    return { stdout: 'tool 1.0.0', stderr: '' };
  }),
}));

const { AcpAdapter } = await import('../adapters/acp-adapter.js');
const { forgetCliProbes } = await import('../auth/shared-cli-probe.js');

/**
 * A saved command engine that is turned off is listed from its path alone; one
 * that is turned on still runs its `--version`. The program is this test's own
 * runtime, which exists on every host, so the lookup is a real one.
 */
describe('AcpAdapter prerequisites for a turned-off command engine', () => {
  beforeEach(() => {
    started.length = 0;
    // A check answered for one test must not answer for the next.
    forgetCliProbes();
  });

  const connection = (enabled: boolean): ACPConnectionConfig => ({
    id: 'fixture-engine',
    name: 'Fixture Engine',
    command: process.execPath,
    args: [],
    enabled,
  });

  const adapterFor = (config: ACPConnectionConfig) =>
    new AcpAdapter({ getConnections: async () => [config] });

  test('starts nothing and reads the program as installed', async () => {
    const rows = await adapterFor(connection(false)).getPrerequisites();
    expect(started).toEqual([]);
    expect(rows.find((row) => row.id.endsWith('-cli'))).toMatchObject({
      status: 'installed',
    });
  });

  test('a caller that asks to detect only starts nothing for a turned-on engine', async () => {
    const rows = await adapterFor(connection(true)).getPrerequisites({
      detectOnly: true,
    });
    expect(started).toEqual([]);
    expect(rows.find((row) => row.id.endsWith('-cli'))).toMatchObject({
      status: 'installed',
    });
  });

  test('a turned-on connection the caller says is not added starts nothing', async () => {
    const rows = await adapterFor(connection(true)).getPrerequisites({
      mayStartConnection: (id) => id !== 'fixture-engine',
    });
    expect(started).toEqual([]);
    expect(rows.find((row) => row.id.endsWith('-cli'))).toMatchObject({
      status: 'installed',
    });
  });

  test('a connection the caller says is added and on is still asked for its version', async () => {
    await adapterFor(connection(true)).getPrerequisites({
      mayStartConnection: () => true,
    });
    expect(started.some((line) => line.endsWith('--version'))).toBe(true);
  });

  test('a turned-on engine is still asked for its version', async () => {
    await adapterFor(connection(true)).getPrerequisites();
    expect(started.some((line) => line.endsWith('--version'))).toBe(true);
  });
});
