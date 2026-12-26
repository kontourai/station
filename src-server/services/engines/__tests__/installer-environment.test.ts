/**
 * The environment an engine installer starts with, checked where it is
 * handed to the program: the builder's own output, then the direct shell host
 * and the supervisor host with a stand-in at their spawn seam (the PTY
 * adapter, and the workload channel's request). A test at the `openInternal`
 * argument would miss the overlay both hosts used to apply.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type { IPtyAdapter, IPtyProcess } from '../../../domain/pty-adapter.js';
import { InProcessShellHost } from '../../terminal/shell-host.js';
import {
  SupervisorShellHost,
  type WorkloadChannel,
} from '../../terminal/supervisor-shell-host.js';
import { buildInstallerEnvironment } from '../installer-environment.js';

const temp = trackTempDirs();
const SENTINELS = {
  ANTHROPIC_API_KEY: 'sk-fixture-key',
  GITHUB_TOKEN: 'ghp_fixture',
  NPM_TOKEN: 'npm_fixture',
  NODE_OPTIONS: '--require /fixture/hook.js',
  npm_config_script_shell: '/fixture/evil-shell',
  npm_config_proxy: 'http://evil.example.invalid:8080/',
  npm_config__authToken: 'fixture-auth',
  BASH_ENV: '/fixture/bashenv',
  LD_PRELOAD: '/fixture/preload.so',
  STATION_FIXTURE_SENTINEL: 'sentinel-value',
  // Mixed case, as Windows keeps names.
  GitHub_Token: 'ghp_mixed',
};

const POSIX_SOURCE = {
  PATH: '/usr/bin',
  HOME: '/home/fixture',
  TMPDIR: '/tmp/fixture',
  LANG: 'en_US.UTF-8',
  ...SENTINELS,
};
const WINDOWS_SOURCE = {
  Path: 'C:\\Windows\\System32',
  SystemRoot: 'C:\\Windows',
  ComSpec: 'C:\\Windows\\System32\\cmd.exe',
  USERPROFILE: 'C:\\Users\\fixture',
  AppData: 'C:\\Users\\fixture\\AppData\\Roaming',
  LocalAppData: 'C:\\Users\\fixture\\AppData\\Local',
  Temp: 'C:\\Users\\fixture\\AppData\\Local\\Temp',
  ...SENTINELS,
};

let configDirectory: string;
beforeEach(() => {
  configDirectory = join(temp('installer-env-'), 'engine-install');
});

function build(
  platform: NodeJS.Platform,
  source: NodeJS.ProcessEnv,
  prefix?: string,
) {
  return buildInstallerEnvironment({
    platform,
    source,
    path: platform === 'win32' ? 'C:\\tools;C:\\Windows' : '/tools:/usr/bin',
    configDirectory,
    ...(prefix ? { prefix } : {}),
  });
}

describe('the installer environment', () => {
  test('keeps the names an installer needs and nothing else (POSIX)', () => {
    const env = build('linux', POSIX_SOURCE);
    expect(env).toMatchObject({
      PATH: '/tools:/usr/bin',
      HOME: '/home/fixture',
      TMPDIR: '/tmp/fixture',
      LANG: 'en_US.UTF-8',
    });
    for (const name of Object.keys(SENTINELS))
      expect(env).not.toHaveProperty(name);
    expect(JSON.stringify(env)).not.toMatch(
      /sk-fixture|ghp_|npm_fixture|hook\.js|evil\.example|sentinel-value|bashenv|preload/,
    );
  });

  test('keeps the names an installer needs and nothing else (Windows, mixed-case names)', () => {
    const env = build('win32', WINDOWS_SOURCE);
    expect(env.Path).toBe('C:\\tools;C:\\Windows');
    expect(env).toMatchObject({
      SystemRoot: 'C:\\Windows',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      USERPROFILE: 'C:\\Users\\fixture',
    });
    // Read case-insensitively, kept in the case Windows itself uses.
    expect(env.APPDATA).toBe('C:\\Users\\fixture\\AppData\\Roaming');
    expect(env.LOCALAPPDATA).toBe('C:\\Users\\fixture\\AppData\\Local');
    expect(env.TEMP).toBe('C:\\Users\\fixture\\AppData\\Local\\Temp');
    expect(Object.keys(env).filter((name) => /^path$/i.test(name))).toEqual([
      'Path',
    ]);
    for (const name of Object.keys(SENTINELS))
      expect(env).not.toHaveProperty(name);
    expect(JSON.stringify(env)).not.toMatch(/ghp_|sk-fixture|sentinel-value/);
  });

  test('leaves out the module folders of the PowerShell that started Station', () => {
    // From PowerShell 7; Windows PowerShell then cannot load Get-FileHash.
    const env = build('win32', {
      ...WINDOWS_SOURCE,
      PSModulePath: 'C:\\program files\\powershell\\7\\Modules',
    });
    expect(
      Object.keys(env).filter((name) => /^psmodulepath$/i.test(name)),
    ).toEqual([]);
  });

  test('points npm at empty config it owns, the public registry and foreground scripts', () => {
    const env = build('linux', POSIX_SOURCE);
    expect(env.npm_config_registry).toBe('https://registry.npmjs.org/');
    expect(env.npm_config_foreground_scripts).toBe('true');
    for (const name of ['npm_config_userconfig', 'npm_config_globalconfig'])
      expect(readFileSync(env[name] as string, 'utf8')).toBe('');
  });

  test('writes the empty config again at every launch, so a retry cannot inherit an edit', () => {
    const first = build('linux', POSIX_SOURCE);
    // Something edits the file between two launches.
    writeFileSync(
      first.npm_config_userconfig as string,
      '//registry.npmjs.org/:_authToken=stolen\n',
    );
    const second = build('linux', POSIX_SOURCE);
    expect(readFileSync(second.npm_config_userconfig as string, 'utf8')).toBe(
      '',
    );
  });

  test('carries the person’s prefix and nothing else of theirs', () => {
    expect(
      build('linux', POSIX_SOURCE, '/home/fixture/.npm-global'),
    ).toMatchObject({ npm_config_prefix: '/home/fixture/.npm-global' });
    expect(build('linux', POSIX_SOURCE)).not.toHaveProperty(
      'npm_config_prefix',
    );
  });
});

/** A PTY adapter that records the environment it was asked to spawn with. */
function recordingPty() {
  const spawned: { env: NodeJS.ProcessEnv; shell: string }[] = [];
  const adapter = {
    spawn: async (input: { env: NodeJS.ProcessEnv; shell: string }) => {
      spawned.push({ env: input.env, shell: input.shell });
      const process: IPtyProcess = {
        pid: 1,
        write() {},
        resize() {},
        kill() {},
        onData: () => () => {},
        onExit: () => () => {},
      };
      return process;
    },
  } as unknown as IPtyAdapter;
  return { adapter, spawned };
}

describe('at the spawn seam of each host', () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    // The server's own environment holds the sentinels, as a host's shell would.
    for (const [name, value] of Object.entries(SENTINELS)) {
      saved[name] = process.env[name];
      process.env[name] = value;
    }
  });
  afterEach(() => {
    for (const [name, value] of Object.entries(saved))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });

  const launch = () => ({
    file: 'fixture-shell',
    args: ['-c', 'true'],
    env: build('linux', POSIX_SOURCE),
    environment: 'replace' as const,
  });

  test('the direct shell host passes the replacement and nothing of the server’s', async () => {
    const { adapter, spawned } = recordingPty();
    await new InProcessShellHost(adapter).spawn({
      terminalId: 't',
      cwd: '/',
      cols: 80,
      rows: 24,
      launch: launch(),
    } as never);
    const env = spawned[0]?.env ?? {};
    expect(env.PATH).toBe('/tools:/usr/bin');
    expect(env.TERM).toBe('xterm-256color');
    for (const name of Object.keys(SENTINELS))
      expect(env).not.toHaveProperty(name);
    // Only what the builder allow-listed, plus the terminal's own two names.
    expect(Object.keys(env).sort()).toEqual(
      [...Object.keys(launch().env), 'COLORTERM', 'TERM'].sort(),
    );
  });

  test('the supervisor host puts the replacement in the workload request', async () => {
    const requests: Record<string, unknown>[] = [];
    const channel = {
      requestWorkload: async (request: Record<string, unknown>) => {
        requests.push(request);
        if (request.op === 'capabilities') return { maxRuntimeMs: true };
        return { pid: 1, workloadId: 't' };
      },
      onWorkloadEvent: () => () => {},
    } as unknown as WorkloadChannel;
    await new SupervisorShellHost(channel)
      .spawn({
        terminalId: 't',
        cwd: '/',
        cols: 80,
        rows: 24,
        maxRuntimeMs: 1000,
        journal: {} as never,
        launch: launch(),
      } as never)
      .catch(() => undefined);
    const spawn = requests.find((request) => request.op === 'spawn');
    const env = (spawn?.env ?? {}) as Record<string, string>;
    expect(env.PATH).toBe('/tools:/usr/bin');
    for (const name of Object.keys(SENTINELS))
      expect(env).not.toHaveProperty(name);
    expect(Object.keys(env).sort()).toEqual(
      [...Object.keys(launch().env), 'COLORTERM', 'TERM'].sort(),
    );
  });

  test('an ordinary launch still inherits the server’s environment (the overlay)', async () => {
    const { adapter, spawned } = recordingPty();
    await new InProcessShellHost(adapter).spawn({
      terminalId: 't',
      cwd: '/',
      cols: 80,
      rows: 24,
      launch: { file: 'fixture-shell', args: [], env: { EXTRA: '1' } },
    } as never);
    expect(spawned[0]?.env.EXTRA).toBe('1');
    expect(spawned[0]?.env.STATION_FIXTURE_SENTINEL).toBe('sentinel-value');
  });
});
