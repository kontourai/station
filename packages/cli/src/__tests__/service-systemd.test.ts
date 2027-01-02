import * as fs from 'node:fs';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  admitStationRuntimeHome,
  spawnedStationRoot,
} from '@kontourai/station-shared/runtime-path-resolver';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { inspectServiceSchedulingPolicy } from '../commands/service-scheduling.js';
import {
  installSystemd,
  renderSystemdUnit,
  startSystemd,
  stopSystemd,
  systemdStatus,
  uninstallSystemd,
} from '../commands/service-systemd.js';

const makeTempDir = trackTempDirs();
let originalHome: string | undefined;

beforeEach(() => {
  originalHome = process.env.HOME;
});

afterEach(() => {
  process.env.HOME = originalHome;
});

/**
 * Reads the unit back the way systemd hands it to the process, so the
 * assertion is about what the service actually boots with rather than about
 * the string we generated.
 */
function unitEnvironment(unit: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const line of unit.split('\n')) {
    const match = /^Environment=(?:"(.*)"|(.*))$/.exec(line.trim());
    if (!match) continue;
    const assignment = match[1] ?? match[2] ?? '';
    const equals = assignment.indexOf('=');
    if (equals > 0)
      env[assignment.slice(0, equals)] = assignment.slice(equals + 1);
  }
  return env;
}

const lifecycle = (baseDir: string) => ({
  baseDir,
  homeSource: '--base' as const,
  host: '127.0.0.1',
  instanceName: 'agent',
  serverPort: 3242,
  uiPort: 5274,
});

// These unit paths must be ABSENT for the assertions below to mean anything
// (a repeatable uninstall, an unknown status). Naming them directly in the
// shared system temp directory made that absence a property of the whole host
// rather than of this test: any process creating `<tmpdir>/station-agent.service`
// turned them red (#1790 -- reproduced with a probe). A leaf inside a directory
// this file owns is absent by construction.
const TEST_TEMP_ROOT = mkdtempSync(
  join(tmpdir(), 'station-systemd-unit-test-'),
);
const ABSENT_UNIT_PATH = join(TEST_TEMP_ROOT, 'absent-station-agent.service');
const KNOWN_UNIT_PATH = join(TEST_TEMP_ROOT, 'station-agent.service');

afterAll(() => {
  rmSync(TEST_TEMP_ROOT, { force: true, recursive: true });
});

describe('systemd service backend', () => {
  test('records what the unit runs in the manifest it returns (#2675 slice C)', () => {
    const root = makeTempDir('station-systemd-test-');
    process.env.HOME = root;
    const run = vi.fn((command: string, args: string[]) => {
      if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
      if (args.includes('is-active') || args.includes('is-enabled'))
        return { status: 4, stdout: 'not-found\n' };
      return { status: 0, stdout: '' };
    });
    const installRoot = '/home/u/.station/installs/stable';
    const manifest = installSystemd('agent', {
      fs,
      kind: 'archive',
      installRoot,
      lifecycle: lifecycle(join(root, '.station')),
      nodePath: `${installRoot}/current/runtime/bin/node`,
      repoPath: `${installRoot}/current`,
      run,
      servicePath: `${installRoot}/current/runtime/bin:/usr/bin:/bin`,
    });
    expect(manifest).toMatchObject({
      kind: 'archive',
      installRoot,
      nodePath: `${installRoot}/current/runtime/bin/node`,
      repoPath: `${installRoot}/current`,
    });
    expect(readFileSync(manifest.unitPath, 'utf8')).toContain(
      // #2675 D: through the fixed launcher, which runs the active version.
      `ExecStart="${installRoot}/current/runtime/bin/node" "${installRoot}/runtime/station-launcher.mjs" "service" "run"`,
    );
    // A caller that predates slice C installs from source.
    const source = installSystemd('agent', {
      fs,
      lifecycle: lifecycle(join(root, '.station')),
      nodePath: '/opt/node24/bin/node',
      repoPath: '/opt/station',
      run,
      servicePath: '/opt/node24/bin:/usr/bin:/bin',
    });
    expect(source.kind).toBe('source');
    expect(source).not.toHaveProperty('installRoot');
  });

  test('installs a first-time not-found unit and renders a systemd-safe working directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-systemd-test-'));
    process.env.HOME = root;
    const logDir = join(root, '.station', 'logs');
    mkdirSync(logDir, { recursive: true, mode: 0o777 });
    chmodSync(logDir, 0o777);
    const calls: Array<[string, string[]]> = [];
    const run = vi.fn((command: string, args: string[]) => {
      calls.push([command, args]);
      if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
      if (args.includes('is-active'))
        return { status: 4, stdout: 'not-found\n' };
      if (args.includes('is-enabled'))
        return { status: 4, stdout: 'not-found\n' };
      return { status: 0, stdout: '' };
    });

    const manifest = installSystemd('agent', {
      fs,
      lifecycle: lifecycle(join(root, '.station')),
      nodePath: '/opt/node24/bin/node',
      repoPath: '/opt/station',
      run,
      servicePath: '/opt/node24/bin:/usr/bin:/bin',
    });
    const unit = readFileSync(manifest.unitPath, 'utf8');

    expect(manifest.unitName).toBe('station-agent.service');
    expect(manifest.unitName).not.toContain('dogfood');
    expect(unit).toContain('Restart=always');
    expect(unit).toContain('RestartSec=5');
    expect(unit).toContain('TimeoutStopSec=165');
    expect(unit).toContain('KillMode=mixed');
    expect(unit).toContain('NoNewPrivileges=true');
    expect(unit).toContain('PrivateTmp=false');
    expect(unit).toContain('Environment=STATION_SERVICE_MANAGED=1');
    const assignments = unit
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'))
      .map((line) => line.split('=', 1)[0]);
    const schedulingDirectives = [
      'Nice',
      'CPUWeight',
      'StartupCPUWeight',
      'CPUQuota',
      'CPUQuotaPeriodSec',
      'CPUAffinity',
      'CPUSchedulingPolicy',
      'CPUSchedulingPriority',
      'CPUSchedulingResetOnFork',
      'IOSchedulingClass',
      'IOSchedulingPriority',
      'IOWeight',
      'StartupIOWeight',
      'Slice',
    ];
    expect(
      assignments.filter((assignment) =>
        schedulingDirectives.includes(assignment),
      ),
    ).toEqual([]);
    expect(unit).toContain('WorkingDirectory=/opt/station');
    expect(unit).not.toContain('WorkingDirectory="/opt/station"');
    expect(statSync(logDir).mode & 0o777).toBe(0o700);
    expect(calls.map(([command, args]) => [command, ...args])).toEqual([
      ['systemctl', '--user', 'show-environment'],
      [
        'loginctl',
        'show-user',
        expect.stringMatching(/^\d+$/),
        '-p',
        'Linger',
        '--value',
      ],
      ['systemctl', '--user', 'is-active', 'station-agent.service'],
      ['systemctl', '--user', 'is-enabled', 'station-agent.service'],
      [
        'loginctl',
        'show-user',
        expect.stringMatching(/^\d+$/),
        '-p',
        'Linger',
        '--value',
      ],
      ['systemctl', '--user', 'daemon-reload'],
      ['systemctl', '--user', 'enable', '--now', 'station-agent.service'],
    ]);
  });

  test('fails with guidance when no user manager exists', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-systemd-test-'));
    process.env.HOME = root;
    expect(() =>
      installSystemd('agent', {
        fs,
        lifecycle: lifecycle(join(root, '.station')),
        nodePath: '/node',
        repoPath: '/repo',
        run: () => ({ status: 1 }),
        servicePath: '/usr/bin',
      }),
    ).toThrow('systemd user manager is unavailable');
  });

  test('enables and verifies linger before installing, then reports all layers', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-systemd-test-'));
    process.env.HOME = root;
    let lingerChecks = 0;
    const run = vi.fn((command: string, args: string[]) => {
      if (command === 'systemctl' && args.includes('is-active'))
        return { status: 3, stdout: 'inactive\n' };
      if (command === 'systemctl' && args.includes('is-enabled'))
        return { status: 1, stdout: 'disabled\n' };
      if (command !== 'loginctl') return { status: 0, stdout: '' };
      if (args[0] === 'enable-linger') return { status: 0, stdout: '' };
      lingerChecks += 1;
      return { status: 0, stdout: lingerChecks === 1 ? 'no\n' : 'yes\n' };
    });
    installSystemd('agent', {
      fs,
      lifecycle: lifecycle(join(root, '.station')),
      nodePath: '/node',
      repoPath: '/repo',
      run,
      servicePath: '/usr/bin',
    });
    expect(run).toHaveBeenCalledWith('loginctl', [
      'enable-linger',
      expect.stringMatching(/^\d+$/),
    ]);

    const status = systemdStatus(
      {
        platform: 'linux',
        unitName: 'station-agent.service',
        unitPath: '/unit',
      },
      {
        fs,
        run: (command, args) => {
          if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
          if (args.includes('is-active'))
            return { status: 0, stdout: 'active\n' };
          return { status: 0, stdout: 'enabled\n' };
        },
      },
    );
    expect(status).toMatchObject({ active: true, enabled: true, linger: true });
  });

  test('fails clearly when linger cannot be established', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-systemd-test-'));
    process.env.HOME = root;
    expect(() =>
      installSystemd('agent', {
        fs,
        lifecycle: lifecycle(join(root, '.station')),
        nodePath: '/node',
        repoPath: '/repo',
        run: (command, args) => {
          if (command === 'systemctl' && args.includes('is-active'))
            return { status: 3, stdout: 'inactive\n' };
          if (command === 'systemctl' && args.includes('is-enabled'))
            return { status: 1, stdout: 'disabled\n' };
          if (command === 'systemctl') return { status: 0 };
          if (args[0] === 'enable-linger') {
            return { status: 1, stderr: 'permission denied' };
          }
          return { status: 0, stdout: 'no\n' };
        },
        servicePath: '/usr/bin',
      }),
    ).toThrow('loginctl enable-linger');
  });

  test('uninstall is repeatable', () => {
    const run = vi.fn((command: string, args: string[]) => {
      if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
      if (args.includes('is-active'))
        return { status: 3, stdout: 'inactive\n' };
      if (args.includes('is-enabled'))
        return { status: 1, stdout: 'disabled\n' };
      return { status: 1 };
    });
    const manifest = {
      host: '127.0.0.1',
      installedAt: '',
      instanceId: 'agent',
      nodePath: '/node',
      platform: 'linux' as const,
      repoPath: '/repo',
      serverPort: 1,
      uiPort: 2,
      unitName: 'station-agent.service',
      unitPath: ABSENT_UNIT_PATH,
    };
    expect(() => uninstallSystemd(manifest, { fs, run })).not.toThrow();
    expect(() => uninstallSystemd(manifest, { fs, run })).not.toThrow();
  });

  test('propagates disable failures and reports what remains', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-systemd-test-'));
    const unitPath = join(root, 'station-agent.service');
    fs.writeFileSync(unitPath, '[Unit]\n');
    const run = vi.fn((command: string, args: string[]) => {
      if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
      if (args.includes('disable')) {
        return { status: 1, stderr: 'access denied' };
      }
      if (args.includes('is-active')) return { status: 0, stdout: 'active\n' };
      if (args.includes('is-enabled'))
        return { status: 0, stdout: 'enabled\n' };
      return { status: 0 };
    });
    expect(() =>
      uninstallSystemd(
        {
          platform: 'linux',
          unitName: 'station-agent.service',
          unitPath,
        },
        { fs, run },
      ),
    ).toThrow(/disable --now failed.*unit remains/u);
    expect(fs.existsSync(unitPath)).toBe(true);
  });

  test('restores a running enabled prior unit when replacement activation fails', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-systemd-test-'));
    process.env.HOME = root;
    const unitPath = join(
      root,
      '.config',
      'systemd',
      'user',
      'station-agent.service',
    );
    const priorUnit = '[Service]\nExecStart=/prior\n';
    mkdirSync(dirname(unitPath), { recursive: true });
    fs.writeFileSync(unitPath, priorUnit);
    let active = true;
    let enabled = true;
    let replacementEnableAttempted = false;
    const run = vi.fn((command: string, args: string[]) => {
      if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
      if (args.includes('show-environment')) return { status: 0 };
      if (args.includes('is-active'))
        return {
          status: active ? 0 : 3,
          stdout: active ? 'active\n' : 'inactive\n',
        };
      if (args.includes('is-enabled'))
        return {
          status: enabled ? 0 : 1,
          stdout: enabled ? 'enabled\n' : 'disabled\n',
        };
      if (args.includes('disable')) {
        active = false;
        enabled = false;
        return { status: 0 };
      }
      if (args.includes('stop')) {
        active = false;
        return { status: 0 };
      }
      if (args.includes('enable') && args.includes('--now')) {
        replacementEnableAttempted = true;
        return { status: 1, stderr: 'replacement rejected' };
      }
      if (args.includes('enable')) {
        enabled = true;
        return { status: 0 };
      }
      if (args.includes('restart')) {
        active = true;
        return { status: 0 };
      }
      return { status: 0 };
    });

    expect(() =>
      installSystemd('agent', {
        fs,
        lifecycle: lifecycle(join(root, '.station')),
        nodePath: '/node',
        repoPath: '/repo',
        run,
        servicePath: '/usr/bin',
      }),
    ).toThrow('systemctl --user enable --now failed: replacement rejected');
    expect(replacementEnableAttempted).toBe(true);
    expect(readFileSync(unitPath, 'utf8')).toBe(priorUnit);
    expect({ active, enabled }).toEqual({ active: true, enabled: true });
    const stopIndex = run.mock.calls.findIndex(([, args]) =>
      args.includes('stop'),
    );
    const replacementIndex = run.mock.calls.findIndex(
      ([, args]) => args.includes('enable') && args.includes('--now'),
    );
    expect(stopIndex).toBeGreaterThanOrEqual(0);
    expect(replacementIndex).toBeGreaterThanOrEqual(0);
    expect(run.mock.invocationCallOrder[stopIndex]).toBeLessThan(
      run.mock.invocationCallOrder[replacementIndex],
    );
  });

  test('replaces a running enabled prior unit successfully', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-systemd-test-'));
    process.env.HOME = root;
    const unitPath = join(
      root,
      '.config',
      'systemd',
      'user',
      'station-agent.service',
    );
    mkdirSync(dirname(unitPath), { recursive: true });
    fs.writeFileSync(unitPath, '[Service]\nExecStart=/prior\n');
    let active = true;
    let enabled = true;
    const run = vi.fn((command: string, args: string[]) => {
      if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
      if (args.includes('show-environment')) return { status: 0 };
      if (args.includes('is-active')) {
        return {
          status: active ? 0 : 3,
          stdout: active ? 'active\n' : 'inactive\n',
        };
      }
      if (args.includes('is-enabled')) {
        return {
          status: enabled ? 0 : 1,
          stdout: enabled ? 'enabled\n' : 'disabled\n',
        };
      }
      if (args.includes('stop')) {
        active = false;
        return { status: 0 };
      }
      if (args.includes('enable') && args.includes('--now')) {
        active = true;
        enabled = true;
        return { status: 0 };
      }
      return { status: 0 };
    });

    const manifest = installSystemd('agent', {
      fs,
      lifecycle: lifecycle(join(root, '.station')),
      nodePath: '/node',
      repoPath: '/repo',
      run,
      servicePath: '/usr/bin',
    });

    expect(manifest.unitPath).toBe(unitPath);
    expect(readFileSync(unitPath, 'utf8')).toContain('WorkingDirectory=/repo');
    expect({ active, enabled }).toEqual({ active: true, enabled: true });
    expect(run).toHaveBeenCalledWith('systemctl', [
      '--user',
      'stop',
      'station-agent.service',
    ]);
    expect(run).toHaveBeenCalledWith('systemctl', [
      '--user',
      'enable',
      '--now',
      'station-agent.service',
    ]);
  });

  test('refuses replacement before touching a prior unit when systemd state is unknown', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-systemd-test-'));
    process.env.HOME = root;
    const unitPath = join(
      root,
      '.config',
      'systemd',
      'user',
      'station-agent.service',
    );
    mkdirSync(dirname(unitPath), { recursive: true });
    const priorUnit = '[Service]\nExecStart=/prior\n';
    fs.writeFileSync(unitPath, priorUnit);
    const run = vi.fn((command: string, args: string[]) => {
      if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
      if (args.includes('show-environment')) return { status: 0 };
      if (args.includes('is-active'))
        return { status: 4, stderr: 'access denied' };
      if (args.includes('is-enabled'))
        return { status: 1, stdout: 'disabled\n' };
      return { status: 0 };
    });

    expect(() =>
      installSystemd('agent', {
        fs,
        lifecycle: lifecycle(join(root, '.station')),
        nodePath: '/node',
        repoPath: '/repo',
        run,
        servicePath: '/usr/bin',
      }),
    ).toThrow('Cannot snapshot Station systemd service before replacement');
    expect(readFileSync(unitPath, 'utf8')).toBe(priorUnit);
    expect(
      run.mock.calls.some(([, args]) => args.includes('daemon-reload')),
    ).toBe(false);
  });

  test('fails closed for ambiguous status-4 service state', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-systemd-test-'));
    process.env.HOME = root;
    const unitPath = join(
      root,
      '.config',
      'systemd',
      'user',
      'station-agent.service',
    );
    mkdirSync(dirname(unitPath), { recursive: true });
    const priorUnit = '[Service]\nExecStart=/prior\n';
    fs.writeFileSync(unitPath, priorUnit);
    const run = vi.fn((command: string, args: string[]) => {
      if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
      if (args.includes('show-environment')) return { status: 0 };
      if (args.includes('is-active'))
        return { status: 4, stderr: 'Failed to connect to bus' };
      if (args.includes('is-enabled'))
        return { status: 1, stdout: 'disabled\n' };
      return { status: 0 };
    });

    expect(() =>
      installSystemd('agent', {
        fs,
        lifecycle: lifecycle(join(root, '.station')),
        nodePath: '/node',
        repoPath: '/repo',
        run,
        servicePath: '/usr/bin',
      }),
    ).toThrow(
      /Cannot snapshot Station systemd service before replacement.*exited 4/u,
    );
    expect(readFileSync(unitPath, 'utf8')).toBe(priorUnit);
    expect(run).not.toHaveBeenCalledWith('systemctl', [
      '--user',
      'daemon-reload',
    ]);
  });

  test('treats command execution failures as unknown and refuses uninstall', () => {
    const registration = {
      platform: 'linux' as const,
      unitName: 'station-agent.service',
      unitPath: ABSENT_UNIT_PATH,
    };
    const run = vi.fn(() => ({
      error: new Error('backend unavailable'),
      status: null,
    }));

    expect(systemdStatus(registration, { fs, run })).toMatchObject({
      active: null,
      enabled: null,
      error: expect.stringContaining('backend unavailable'),
      linger: null,
    });
    expect(() => uninstallSystemd(registration, { fs, run })).toThrow(
      /status is unknown.*backend unavailable/u,
    );
  });

  test.each([
    ['active', 'is-active'],
    ['enabled', 'is-enabled'],
  ])(
    'treats not-found with stderr from the %s probe as unknown',
    (_probe, commandName) => {
      const registration = {
        platform: 'linux' as const,
        unitName: 'station-agent.service',
        unitPath: ABSENT_UNIT_PATH,
      };
      const status = systemdStatus(registration, {
        fs,
        run: (command, args) => {
          if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
          if (args.includes(commandName)) {
            return {
              status: 4,
              stderr: 'Failed to connect to bus',
              stdout: 'not-found\n',
            };
          }
          return args.includes('is-active')
            ? { status: 3, stdout: 'inactive\n' }
            : { status: 1, stdout: 'disabled\n' };
        },
      });

      expect(status).toMatchObject({
        active: commandName === 'is-active' ? null : false,
        enabled: commandName === 'is-enabled' ? null : false,
        error: expect.stringContaining(`systemctl ${commandName} exited 4`),
      });
    },
  );

  test('treats contradictory active and enabled probes as unknown', () => {
    const registration = {
      platform: 'linux' as const,
      unitName: 'station-agent.service',
      unitPath: ABSENT_UNIT_PATH,
    };
    const status = systemdStatus(registration, {
      fs,
      run: (command, args) => {
        if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
        if (args.includes('is-active')) {
          return { status: 4, stdout: 'not-found\n' };
        }
        return { status: 1, stdout: 'disabled\n' };
      },
    });

    expect(status).toMatchObject({
      active: null,
      enabled: null,
      error: expect.stringContaining('disagree about whether the unit exists'),
    });
  });

  test('refuses a contradictory first-install probe before writing a unit', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-systemd-test-'));
    process.env.HOME = root;
    const run = vi.fn((command: string, args: string[]) => {
      if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
      if (args.includes('show-environment')) return { status: 0 };
      if (args.includes('is-active'))
        return { status: 4, stdout: 'not-found\n' };
      if (args.includes('is-enabled'))
        return { status: 1, stdout: 'disabled\n' };
      return { status: 0 };
    });

    expect(() =>
      installSystemd('agent', {
        fs,
        lifecycle: lifecycle(join(root, '.station')),
        nodePath: '/node',
        repoPath: '/repo',
        run,
        servicePath: '/usr/bin',
      }),
    ).toThrow(
      /Cannot snapshot Station systemd service before replacement.*disagree/u,
    );
    expect(run).not.toHaveBeenCalledWith('systemctl', [
      '--user',
      'daemon-reload',
    ]);
  });

  test('emits raw spaces in WorkingDirectory without quoting the path', () => {
    const unit = renderSystemdUnit({
      instanceId: 'agent',
      lifecycle: lifecycle('/tmp/station home'),
      nodePath: '/node path/node',
      repoPath: '/repo path',
      servicePath: '/usr/bin',
    });
    expect(unit).toContain('WorkingDirectory=/repo path');
    expect(unit).not.toContain('WorkingDirectory=/repo\\x20path');
    expect(unit).not.toContain('WorkingDirectory="/repo path"');
    expect(unit).toContain('ExecStart="/node path/node"');
  });

  test.each([
    ['relative', 'repo'],
    ['percent specifier', '/repo%I'],
    ['control character', '/repo\npath'],
    ['trailing backslash', '/repo\\'],
    ['trailing space', '/repo '],
  ])('rejects invalid WorkingDirectory %s values', (_label, repoPath) => {
    expect(() =>
      renderSystemdUnit({
        instanceId: 'agent',
        lifecycle: lifecycle('/tmp/station'),
        nodePath: '/node',
        repoPath,
        servicePath: '/usr/bin',
      }),
    ).toThrow(/WorkingDirectory/u);
  });

  test.each([
    ['base', { baseDir: '/tmp/station\nhijack' }],
    ['host', { host: '127.0.0.1%I' }],
  ])('rejects unsafe %s values', (_label, override) => {
    expect(() =>
      renderSystemdUnit({
        instanceId: 'agent',
        lifecycle: { ...lifecycle('/tmp/station'), ...override },
        nodePath: '/node',
        repoPath: '/repo',
        servicePath: '/usr/bin',
      }),
    ).toThrow('control characters or % specifiers');
  });

  test('reports a scheduling drop-in as an operator override, not Station drift', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-systemd-scheduling-'));
    const unitPath = join(root, 'station-agent.service');
    const overridePath = '/etc/systemd/user/station-.service.d/priority.conf';
    const run = vi.fn(() => ({
      status: 0,
      stdout: `# ${unitPath}\n[Service]\nExecStart=/station\n# ${overridePath}\n[Service]\nNice=10\n`,
    }));

    expect(
      inspectServiceSchedulingPolicy({ platform: 'linux', unitPath }, { run }),
    ).toEqual({
      expected: 'systemd defaults',
      observed: `Nice=10 (from ${overridePath})`,
      status: 'operator-override',
    });
    expect(run).toHaveBeenCalledWith('systemctl', [
      '--user',
      'cat',
      'station-agent.service',
    ]);
  });

  test.each([
    ['empty query', ''],
    [
      'malformed systemctl output',
      '# /tmp/station-agent.service\nthis is not a unit\n',
    ],
  ])('reports a %s as unknown scheduling policy', (_description, output) => {
    const root = mkdtempSync(join(tmpdir(), 'station-systemd-scheduling-'));
    const unitPath = join(root, 'station-agent.service');

    expect(
      inspectServiceSchedulingPolicy(
        { platform: 'linux', unitPath },
        { run: vi.fn(() => ({ status: 0, stdout: output })) },
      ),
    ).toMatchObject({ expected: 'systemd defaults', status: 'unknown' });
  });

  test('reports a clean main unit without drop-ins as current', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-systemd-scheduling-'));
    const unitPath = join(root, 'station-agent.service');

    expect(
      inspectServiceSchedulingPolicy(
        { platform: 'linux', unitPath },
        {
          run: vi.fn(() => ({
            status: 0,
            stdout: `# ${unitPath}\n[Unit]\nDescription=Station\n[Service]\nExecStart=/station\n`,
          })),
        },
      ),
    ).toEqual({
      expected: 'systemd defaults',
      observed: 'systemd defaults',
      status: 'current',
    });
  });

  test('reads systemd-selected hierarchy drop-ins and multiline directives', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-systemd-scheduling-'));
    const unitPath = join(root, 'station-agent.service');
    const overridePath = '/etc/systemd/user/service.d/priority.conf';

    expect(
      inspectServiceSchedulingPolicy(
        { platform: 'linux', unitPath },
        {
          run: vi.fn(() => ({
            status: 0,
            stdout: [
              `# ${unitPath}`,
              '[Service]',
              'ExecStart=/station \\',
              '  service run',
              `# ${overridePath}`,
              '[Service]',
              'Nice=10',
              '',
            ].join('\n'),
          })),
        },
      ),
    ).toEqual({
      expected: 'systemd defaults',
      observed: `Nice=10 (from ${overridePath})`,
      status: 'operator-override',
    });
  });

  test('starts and stops a known user unit without acting on an inactive stop', () => {
    const registration = {
      platform: 'linux' as const,
      unitName: 'station-agent.service',
      unitPath: KNOWN_UNIT_PATH,
    };
    const active = vi.fn((command: string, args: string[]) => {
      if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
      if (args.includes('is-active')) return { status: 0, stdout: 'active\n' };
      return { status: 0, stdout: 'enabled\n' };
    });
    startSystemd(registration, { fs, run: active });
    stopSystemd(registration, { fs, run: active });
    expect(active).toHaveBeenCalledWith('systemctl', [
      '--user',
      'start',
      'station-agent.service',
    ]);
    expect(active).toHaveBeenCalledWith('systemctl', [
      '--user',
      'stop',
      'station-agent.service',
    ]);

    const inactive = vi.fn((command: string, args: string[]) => {
      if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
      if (args.includes('is-active'))
        return { status: 3, stdout: 'inactive\n' };
      return { status: 0, stdout: 'enabled\n' };
    });
    stopSystemd(registration, { fs, run: inactive });
    expect(inactive).not.toHaveBeenCalledWith('systemctl', [
      '--user',
      'stop',
      'station-agent.service',
    ]);
  });
});

type SystemdAnswer = { status: number; stdout: string; stderr?: string };
type UnitState =
  | 'absent'
  | 'stopped'
  | 'enabled'
  | 'running'
  | 'failed'
  | 'running, file deleted'
  | 'failed, file deleted';

/**
 * What `systemctl --user is-active` and `is-enabled` answered for a throwaway
 * unit, recorded 2026-12-22 on Ubuntu 26.04 and, for the older releases, from
 * Ubuntu's own systemd packages. 24.04 and 26.04 answered alike.
 */
const NO_UNIT_FILE = {
  status: 1,
  stdout: '',
  stderr:
    'Failed to get unit file state for station-agent.service: No such file or directory\n',
};
const OLD_SYSTEMD: Record<UnitState, [SystemdAnswer, SystemdAnswer]> = {
  absent: [{ status: 3, stdout: 'inactive\n' }, NO_UNIT_FILE],
  stopped: [
    { status: 3, stdout: 'inactive\n' },
    { status: 1, stdout: 'disabled\n' },
  ],
  enabled: [
    { status: 3, stdout: 'inactive\n' },
    { status: 0, stdout: 'enabled\n' },
  ],
  running: [
    { status: 0, stdout: 'active\n' },
    { status: 0, stdout: 'enabled\n' },
  ],
  failed: [
    { status: 3, stdout: 'failed\n' },
    { status: 1, stdout: 'disabled\n' },
  ],
  'running, file deleted': [{ status: 0, stdout: 'active\n' }, NO_UNIT_FILE],
  'failed, file deleted': [{ status: 3, stdout: 'failed\n' }, NO_UNIT_FILE],
};
const NEW_SYSTEMD: Record<UnitState, [SystemdAnswer, SystemdAnswer]> = {
  ...OLD_SYSTEMD,
  absent: [
    { status: 4, stdout: 'inactive\n' },
    { status: 4, stdout: 'not-found\n' },
  ],
  'running, file deleted': [
    { status: 0, stdout: 'active\n' },
    { status: 4, stdout: 'not-found\n' },
  ],
  'failed, file deleted': [
    { status: 4, stdout: 'failed\n' },
    { status: 4, stdout: 'not-found\n' },
  ],
};

/** A user manager that tracks one unit and gives a release's recorded answers. */
function recordedSystemd(
  answers: Record<UnitState, [SystemdAnswer, SystemdAnswer]>,
  unitPath: string,
  initial: 'stopped' | 'running' | 'failed' = 'stopped',
) {
  let state: string = initial;
  let enabled = initial === 'running';
  const calls: string[] = [];
  const unitState = (): UnitState => {
    const file = fs.existsSync(unitPath);
    if (state === 'running') return file ? 'running' : 'running, file deleted';
    if (state === 'failed') return file ? 'failed' : 'failed, file deleted';
    if (!file) return 'absent';
    return enabled ? 'enabled' : 'stopped';
  };
  const run = (command: string, args: string[]) => {
    if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
    const [, verb] = args;
    if (verb === 'is-active') return answers[unitState()][0];
    if (verb === 'is-enabled') return answers[unitState()][1];
    calls.push(args.slice(1).join(' '));
    if (verb === 'enable') enabled = true;
    if (verb === 'disable') enabled = false;
    if (verb === 'stop' || (verb === 'disable' && args.includes('--now')))
      if (state === 'running')
        // Stopping a unit that already failed leaves it failed.
        state = 'stopped';
    if (verb === 'start' || (verb === 'enable' && args.includes('--now')))
      state = 'running';
    return { status: 0, stdout: '' };
  };
  return { run, calls, unitState };
}

describe.each([
  ['Ubuntu 22.04, systemd 249', OLD_SYSTEMD],
  ['Ubuntu 24.04 and 26.04, systemd 255 and 259', NEW_SYSTEMD],
] as const)('a service on %s', (_release, answers) => {
  function host(initial?: 'stopped' | 'running' | 'failed', unit?: string) {
    const root = makeTempDir('station-systemd-release-');
    process.env.HOME = root;
    const unitPath = join(root, '.config/systemd/user/station-agent.service');
    if (unit !== undefined) {
      mkdirSync(dirname(unitPath), { recursive: true });
      fs.writeFileSync(unitPath, unit);
    }
    const registration = {
      platform: 'linux' as const,
      unitName: 'station-agent.service',
      unitPath,
    };
    const systemd = recordedSystemd(answers, unitPath, initial);
    const install = () =>
      installSystemd('agent', {
        fs,
        lifecycle: lifecycle(join(root, '.station')),
        nodePath: '/node',
        repoPath: '/repo',
        run: systemd.run,
        servicePath: '/usr/bin',
      });
    return { ...systemd, install, registration, unitPath };
  }
  const PRIOR = '[Service]\nExecStart=/prior\n';

  test('installs for the first time, upgrades in place and uninstalls', () => {
    const { calls, install, registration, run, unitState, unitPath } = host();
    expect(unitState()).toBe('absent');
    expect(systemdStatus(registration, { fs, run })).toMatchObject({
      active: false,
      enabled: false,
      error: null,
      present: false,
    });
    install();
    expect(unitState()).toBe('running');
    install();
    expect(calls).toContain('stop station-agent.service');
    expect(unitState()).toBe('running');
    uninstallSystemd(registration, { fs, run });
    expect(unitState()).toBe('absent');
    expect(fs.existsSync(unitPath)).toBe(false);
    // Repeating it on a host without the unit is not an error.
    expect(() => uninstallSystemd(registration, { fs, run })).not.toThrow();
  });

  test.each(['stopped', 'running', 'failed'] as const)(
    'reports, replaces and uninstalls a %s service',
    (initial) => {
      const status = host(initial, PRIOR);
      expect(
        systemdStatus(status.registration, { fs, run: status.run }),
      ).toMatchObject({
        active: initial === 'running',
        enabled: initial === 'running',
        error: null,
        present: true,
      });
      stopSystemd(status.registration, { fs, run: status.run });
      expect(status.calls).toEqual(
        initial === 'running' ? ['stop station-agent.service'] : [],
      );

      const replaced = host(initial, PRIOR);
      replaced.install();
      expect(replaced.unitState()).toBe('running');
      expect(readFileSync(replaced.unitPath, 'utf8')).not.toBe(PRIOR);

      const removed = host(initial, PRIOR);
      uninstallSystemd(removed.registration, { fs, run: removed.run });
      expect(fs.existsSync(removed.unitPath)).toBe(false);
      expect(removed.unitState()).toBe(
        initial === 'failed' ? 'failed, file deleted' : 'absent',
      );
    },
  );

  test('refuses to install over a running unit whose file is gone', () => {
    const { calls, install, unitPath } = host('running');
    expect(install).toThrow(/Cannot (snapshot|replace)/u);
    expect(calls).toEqual(['show-environment']);
    expect(fs.existsSync(unitPath)).toBe(false);
  });
});

describe('a unit systemd says it does not have', () => {
  const absent = { status: 4, stdout: 'not-found\n' };
  function statusOf(active: SystemdAnswer, enabled: SystemdAnswer) {
    return systemdStatus(
      {
        platform: 'linux',
        unitName: 'station-agent.service',
        unitPath: ABSENT_UNIT_PATH,
      },
      {
        fs,
        run: (command, args) =>
          command === 'loginctl'
            ? { status: 0, stdout: 'yes\n' }
            : args.includes('is-active')
              ? active
              : enabled,
      },
    );
  }

  test.each(['inactive', 'unknown', 'not-found', 'failed'])(
    'is absent when is-active says %s and is-enabled says not-found',
    (word) => {
      expect(
        statusOf({ status: 4, stdout: `${word}\n` }, absent),
      ).toMatchObject({ active: false, enabled: false, error: null });
    },
  );

  test.each([
    // Its processes may still be ending.
    ['still stopping', { status: 4, stdout: 'deactivating\n' }, absent],
    ['still starting', { status: 4, stdout: 'activating\n' }, absent],
    [
      'reported with an error',
      { status: 4, stdout: 'inactive\n', stderr: 'Failed to connect to bus' },
      absent,
    ],
    [
      'known to is-enabled',
      { status: 4, stdout: 'inactive\n' },
      { status: 1, stdout: 'disabled\n' },
    ],
    [
      'not confirmed by is-enabled',
      { status: 4, stdout: 'inactive\n' },
      { status: 4, stdout: '', stderr: 'Failed to connect to bus' },
    ],
    ['running', { status: 0, stdout: 'active\n' }, absent],
  ])('is unknown, not absent, when it is %s', (_case, active, enabled) => {
    expect(statusOf(active, enabled)).toMatchObject({
      active: null,
      error: expect.stringMatching(/systemctl is-/u),
    });
  });

  test('is replaced when only its file is here, and put back if that fails', () => {
    // Systemd normally finds a new file by itself. It has not when, say, its
    // unit path differs from this one: nothing is running, so the file is safe
    // to replace, and the failed activation restores it.
    const root = makeTempDir('station-systemd-unread-');
    process.env.HOME = root;
    const unitPath = join(root, '.config/systemd/user/station-agent.service');
    mkdirSync(dirname(unitPath), { recursive: true });
    fs.writeFileSync(unitPath, '[Service]\nExecStart=/prior\n');
    const run = vi.fn((command: string, args: string[]) => {
      if (command === 'loginctl') return { status: 0, stdout: 'yes\n' };
      if (args.includes('is-active'))
        return { status: 4, stdout: 'inactive\n' };
      if (args.includes('is-enabled')) return absent;
      if (args.includes('enable') && args.includes('--now'))
        return {
          status: 1,
          stderr: 'Unit station-agent.service does not exist',
        };
      return { status: 0, stdout: '' };
    });
    expect(() =>
      installSystemd('agent', {
        fs,
        lifecycle: lifecycle(join(root, '.station')),
        nodePath: '/node',
        repoPath: '/repo',
        run,
        servicePath: '/usr/bin',
      }),
    ).toThrow(
      /^systemctl --user enable --now failed: Unit .* does not exist$/u,
    );
    expect(run).toHaveBeenCalledWith('systemctl', ['--user', 'daemon-reload']);
    expect(readFileSync(unitPath, 'utf8')).toBe(
      '[Service]\nExecStart=/prior\n',
    );
  });
});

describe('installed service boots with the home it was installed for', () => {
  test('a self-rooted --base does not install a root equal to its own home', () => {
    // Regression (#962): the installer stored the DERIVED root and the unit
    // spelled it out, so a raw `--base` produced STATION_ROOT === STATION_HOME
    // in the unit. Admission reads an explicit root equal to the home as a home
    // swallowing a root it does not own, so the installed service refused to
    // boot. The runtime derives the same root from STATION_HOME alone.
    const baseDir = mkdtempSync(join(tmpdir(), 'station-selfrooted-base-'));
    const stationRoot = spawnedStationRoot(baseDir, {} as NodeJS.ProcessEnv);
    expect(stationRoot).toBeUndefined();

    const unit = renderSystemdUnit({
      instanceId: 'agent',
      lifecycle: { ...lifecycle(baseDir), stationRoot },
      nodePath: '/usr/bin/node',
      repoPath: baseDir,
      servicePath: '/usr/bin',
    });

    const env = unitEnvironment(unit);
    expect(env.STATION_ROOT ?? '').toBe('');
    expect(() =>
      admitStationRuntimeHome(baseDir, {
        ...env,
        STATION_HOME: baseDir,
      } as NodeJS.ProcessEnv),
    ).not.toThrow();
  });
});
