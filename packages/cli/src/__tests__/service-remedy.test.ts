import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { parseLifecycleArgs } from '../cli.js';
import {
  renderServiceInstallRemedy,
  renderServiceStatusCommand,
  resolveInstalledUnitRemedy,
  resolveServiceInstallRemedy,
} from '../commands/service-remedy.js';

const makeTempDir = trackTempDirs();

const completeConfiguration = {
  allowedOrigins: ['https://station.example.test'],
  features: 'agent-mode,voice',
  host: '127.0.0.1',
  instanceId: 'service-test',
  serverPort: 4242,
  uiPort: 5275,
};

function parseRenderedInstallArguments(command: string): string[] {
  const prefix = 'station service install ';
  expect(command.startsWith(prefix)).toBe(true);
  const result = spawnSync(
    'sh',
    ['-c', `set -- ${command.slice(prefix.length)}; printf '%s\\0' "$@"`],
    { encoding: 'buffer' },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  return result.stdout
    .toString('utf8')
    .split('\0')
    .filter((argument) => argument.length > 0);
}

/**
 * Runs the rendered command in a real shell against a `station` function that
 * reports the STATION_ROOT it was given and its arguments, from a shell that
 * has no STATION_ROOT of its own.
 */
function runRenderedCommand(command: string): {
  stationRoot: string;
  args: string[];
} {
  const result = spawnSync(
    'sh',
    [
      '-c',
      `unset STATION_ROOT; station() { printf '%s\\0' "\${STATION_ROOT-<unset>}" "$@"; }; ${command}`,
    ],
    { encoding: 'buffer' },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  const [stationRoot, ...args] = result.stdout.toString('utf8').split('\0');
  return { stationRoot, args: args.filter((argument) => argument.length > 0) };
}

describe('service reinstall STATION_ROOT (#2663 review M1)', () => {
  test('prefixes a recorded root that a shell without STATION_ROOT would not derive', () => {
    const stationRoot = "/srv/Station team's root";
    const remedy = resolveServiceInstallRemedy({
      ...completeConfiguration,
      baseDir: '/srv/station-home',
      stationRoot,
    });
    expect(remedy.command).toBe(
      "STATION_ROOT='/srv/Station team'\"'\"'s root' station service install --instance=service-test --base=/srv/station-home --port=4242 --ui-port=5275 --host=127.0.0.1 --features=agent-mode,voice --allowed-origin=https://station.example.test",
    );
    const executed = runRenderedCommand(remedy.command!);
    expect(executed.stationRoot).toBe(stationRoot);
    expect(executed.args.slice(0, 2)).toEqual(['service', 'install']);
    expect(parseLifecycleArgs(executed.args.slice(2))).toMatchObject({
      baseDir: '/srv/station-home',
    });
  });

  test('adds no prefix when the recorded root is the one a bare reinstall derives', () => {
    const remedy = resolveServiceInstallRemedy({
      ...completeConfiguration,
      baseDir: '/srv/root/instances/blue',
      stationRoot: '/srv/root',
    });
    expect(remedy.command?.startsWith('station service install ')).toBe(true);
    expect(runRenderedCommand(remedy.command!).stationRoot).toBe('<unset>');
    expect(
      resolveServiceInstallRemedy({
        ...completeConfiguration,
        baseDir: '/srv/self-rooted',
      }).command?.startsWith('station service install '),
    ).toBe(true);
  });

  test('does not prefix a pre-#1102 self-rooted manifest whose root equals its home', () => {
    // Before #1102 install recorded STATION_ROOT === STATION_HOME for a raw
    // --base. Spelling that out is the configuration the runtime refuses to
    // boot; a bare reinstall derives the same root implicitly.
    for (const stationRoot of ['/srv/self-rooted', '/srv/self-rooted/']) {
      const remedy = resolveServiceInstallRemedy({
        ...completeConfiguration,
        baseDir: '/srv/self-rooted',
        stationRoot,
      });
      expect(
        remedy.command?.startsWith('station service install '),
        stationRoot,
      ).toBe(true);
      expect(runRenderedCommand(remedy.command!).stationRoot).toBe('<unset>');
    }
  });

  test('gives no command when a recorded absence would be filled in by a reinstall', () => {
    expect(
      resolveServiceInstallRemedy({
        ...completeConfiguration,
        baseDir: '/srv/root/instances/blue',
      }),
    ).toEqual({
      command: null,
      reason:
        'this registration carries no STATION_ROOT, but a reinstall of this home would set STATION_ROOT=/srv/root. Inspect its manifest before reinstalling.',
    });
    expect(
      renderServiceInstallRemedy({
        ...completeConfiguration,
        baseDir: '/srv/station-home',
        stationRoot: 42,
      }),
    ).toBeNull();
  });
});

describe('service remedy rendering', () => {
  test('refuses incomplete recorded service configuration', () => {
    expect(renderServiceInstallRemedy({ ...completeConfiguration })).toBeNull();
    expect(
      renderServiceInstallRemedy({
        ...completeConfiguration,
        baseDir: '/srv/station',
        allowedOrigins: ['https://station.example.test', 42],
      }),
    ).toBeNull();
  });

  test('uses the known home fallback when a legacy registration omitted it', () => {
    expect(
      renderServiceInstallRemedy(completeConfiguration, '/srv/station=blue'),
    ).toBe(
      'station service install --instance=service-test --base=/srv/station=blue --port=4242 --ui-port=5275 --host=127.0.0.1 --features=agent-mode,voice --allowed-origin=https://station.example.test',
    );
  });

  test('shell-escapes a hostile recorded home and round-trips it through the CLI parser', () => {
    const baseDir = "/srv/Station team's=blue";
    const command = renderServiceInstallRemedy({
      ...completeConfiguration,
      baseDir,
    });

    expect(command).toBe(
      "station service install --instance=service-test --base='/srv/Station team'\"'\"'s=blue' --port=4242 --ui-port=5275 --host=127.0.0.1 --features=agent-mode,voice --allowed-origin=https://station.example.test",
    );
    expect(
      parseLifecycleArgs(parseRenderedInstallArguments(command!)),
    ).toMatchObject({ baseDir });
  });

  // #3909: an install since writes no `features`; one before it recorded a
  // value or null. The command repeats a recorded value faithfully (the CLI
  // refuses it only for strands-runtime) and adds nothing otherwise.
  test('repeats a recorded --features value and treats an absent or null one as none', () => {
    const base = { ...completeConfiguration, baseDir: '/srv/station-home' };
    const plain =
      'station service install --instance=service-test --base=/srv/station-home --port=4242 --ui-port=5275 --host=127.0.0.1 --allowed-origin=https://station.example.test';
    expect(renderServiceInstallRemedy({ ...base, features: undefined })).toBe(
      plain,
    );
    expect(renderServiceInstallRemedy({ ...base, features: null })).toBe(plain);
    const strands = renderServiceInstallRemedy({
      ...base,
      features: 'strands-runtime',
    });
    expect(strands).toBe(
      plain.replace(
        '--host=127.0.0.1',
        '--host=127.0.0.1 --features=strands-runtime',
      ),
    );
    expect(() =>
      parseLifecycleArgs(parseRenderedInstallArguments(strands!)),
    ).toThrow(/no longer selects the Strands runtime/);
    expect(renderServiceInstallRemedy({ ...base, features: 42 })).toBeNull();
  });

  test('renders a read-only status command only for a known instance and home', () => {
    expect(
      renderServiceStatusCommand({
        instanceId: "service team's",
        baseDir: '/srv/Station team=blue',
      }),
    ).toBe(
      "station service status --instance='service team'\"'\"'s' --base='/srv/Station team=blue'",
    );
    expect(
      renderServiceStatusCommand({ instanceId: 'service-test' }),
    ).toBeNull();
  });
});

// #4238: `station` on PATH is usually another install's launcher (the stable
// channel's), which sets its own STATION_ROOT. A unit that runs a checkout or
// an archive copy no installer owns is reinstalled through that copy's own
// launcher, found from the unit, or not at all.
describe('the reinstall command for a unit no installer owns', () => {
  const runArguments = (base: string) => [
    'service',
    'run',
    '--instance=service-test',
    `--base=${base}`,
    '--port=4242',
    '--ui-port=5275',
    '--host=0.0.0.0',
    '--allowed-origin=https://station.example.test',
  ];

  /**
   * A copy at a path with a space and a quote, whose launcher at `launcher`
   * reports the STATION_ROOT it was given and its arguments.
   */
  function copyWithLauncher(launcher: string[]) {
    const root = join(makeTempDir('station-remedy-'), "Station team's copy");
    const launcherPath = join(root, ...launcher);
    mkdirSync(join(launcherPath, '..'), { recursive: true });
    writeFileSync(
      launcherPath,
      `#!/bin/sh\nprintf '%s\\0' "\${STATION_ROOT-<unset>}" "$0" "$@"\n`,
    );
    chmodSync(launcherPath, 0o755);
    return { root, launcherPath };
  }

  function runInShell(command: string) {
    const result = spawnSync('sh', ['-c', `unset STATION_ROOT; ${command}`], {
      encoding: 'buffer',
      windowsHide: true,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    const [stationRoot, program, ...args] = result.stdout
      .toString('utf8')
      .split('\0');
    return {
      stationRoot,
      program,
      args: args.filter((argument) => argument.length > 0),
    };
  }

  test.each([
    [
      'a source checkout runs its own ./station',
      ['station'],
      (root: string) => [
        join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
        join(root, 'scripts', 'station-cli.ts'),
      ],
    ],
    [
      'an archive copy runs its own bin/station',
      ['bin', 'station'],
      (root: string) => [join(root, 'bin', 'station.mjs')],
    ],
  ])(
    '%s, quoted for a path with a space and a quote',
    (_label, launcher, entries) => {
      const { root, launcherPath } = copyWithLauncher(launcher);
      const base = join(root, "home 'blue'");
      const remedy = resolveInstalledUnitRemedy({
        path: '/etc/systemd/user/station-service-test.service',
        argv: ['/usr/bin/node', ...entries(root), ...runArguments(base)],
        environment: { STATION_ROOT: '' },
      });

      expect(remedy.reason).toBeUndefined();
      expect(remedy.command).not.toMatch(/^station /u);
      const ran = runInShell(remedy.command as string);
      expect(ran.program).toBe(launcherPath);
      expect(ran.stationRoot).toBe('<unset>');
      expect(ran.args).toEqual([
        'service',
        'install',
        '--instance=service-test',
        `--base=${base}`,
        '--port=4242',
        '--ui-port=5275',
        '--host=0.0.0.0',
        '--allowed-origin=https://station.example.test',
      ]);
    },
  );

  test('a unit running anything else gets no command, and a reason naming the unit', () => {
    const remedy = resolveInstalledUnitRemedy({
      path: '/etc/systemd/user/station-service-test.service',
      argv: [
        '/usr/bin/node',
        '/opt/custom wrapper/run.mjs',
        ...runArguments('/srv/station-home'),
      ],
      environment: {},
    });

    expect(remedy.command).toBeNull();
    expect(remedy.reason).toBe(
      "the installed unit /etc/systemd/user/station-service-test.service runs '/opt/custom wrapper/run.mjs', which is not a Station launcher, checkout or archive this command knows how to reinstall. Inspect it before reinstalling.",
    );
  });
});
