#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { npmBuildInvocation } from './lib/desktop-build-command.mjs';
import { isolatedRunnerEnv } from './lib/e2e-host-engines.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const root = resolve(import.meta.dirname, '..');

export function tauriShellBinaryCandidates(
  projectRoot,
  platform = process.platform,
  packaged = false,
) {
  const target = join(projectRoot, 'src-desktop', 'target', 'debug');
  if (platform === 'darwin') {
    return [
      join(
        target,
        'bundle',
        'macos',
        'Station Tauri Shell E2E.app',
        'Contents',
        'MacOS',
        'station',
      ),
      join(
        target,
        'bundle',
        'macos',
        'Station Tauri Shell E2E.app',
        'Contents',
        'MacOS',
        'Station Tauri Shell E2E',
      ),
      ...(packaged ? [] : [join(target, 'station')]),
    ];
  }
  if (packaged) return [];
  if (platform === 'win32') return [join(target, 'station.exe')];
  return [join(target, 'station')];
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    env: options.env ?? isolatedRunnerEnv(),
    stdio: 'inherit',
    shell: false,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function npmRun(args) {
  const invocation = npmBuildInvocation(args, {
    npmExecPath: process.env.npm_execpath,
  });
  // rustup needs the installed toolchain, never the host Cargo credentials.
  run(invocation.command, invocation.args, {
    env: {
      ...isolatedRunnerEnv([
        'SDKROOT',
        'DEVELOPER_DIR',
        'CARGO_PROFILE_DEV_DEBUG',
        'CARGO_INCREMENTAL',
      ]),
      RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(homedir(), '.rustup'),
    },
  });
}

function buildHarness(laneName) {
  const bundleArgs =
    process.platform === 'darwin' ? ['--bundles', 'app'] : ['--no-bundle'];
  const config =
    laneName === 'native-relay-grant-lifecycle' ||
    laneName === 'native-relay-diagnostic-echo' ||
    laneName === 'native-project-proof'
      ? 'tauri.webdriver.relay-grant.conf.json'
      : 'tauri.webdriver.conf.json';
  npmRun([
    'run',
    'build:desktop',
    '--',
    '--debug',
    '--no-sign',
    '--features',
    'webdriver',
    '--config',
    config,
    ...bundleArgs,
  ]);
}

export const SHELL_E2E_LANES = [
  {
    // The packaged app reads its files from its own bundle: Home, the pages
    // that load late, and one opened while Station does not answer.
    name: 'packaged-start',
    spec: 'tests/tauri-shell/packaged-start.e2e.ts',
    inputs: ['STATION_TAURI_E2E_OLDER_BINARY'],
    manual: true,
    packaged: true,
  },
  {
    name: 'native-shell-previews',
    spec: 'tests/tauri-shell/native-shell-previews.e2e.ts',
    manual: true,
  },
  {
    name: 'native-local-service',
    spec: 'tests/tauri-shell/native-local-service.e2e.ts',
    manual: true,
  },
  {
    name: 'native-sidecar-cutover',
    spec: 'tests/tauri-shell/native-sidecar-cutover.e2e.ts',
    manual: true,
  },
  {
    name: 'native-nearby-discovery',
    spec: 'tests/tauri-shell/native-nearby-discovery.e2e.ts',
    manual: true,
    inputs: [
      'STATION_NEARBY_INTERFACE',
      'STATION_NEARBY_REMOTE_ORIGIN',
      'STATION_NEARBY_REMOTE_PROJECT',
      'STATION_NEARBY_REMOTE_SSH',
      'STATION_NEARBY_REMOTE_TRAFFIC',
    ],
  },
  {
    name: 'native-chat-dispatch',
    spec: 'tests/tauri-shell/native-chat-dispatch.e2e.ts',
    manual: true,
  },
  {
    name: 'plugin-host-security',
    spec: 'tests/tauri-shell/plugin-host-security.e2e.ts',
  },
  {
    // #1969: the Device pane against a real Station route and a fixture
    // device helper. Deliberately a named lane rather than a PR-smoke
    // addition — it needs a built shell binary and boots the whole app.
    name: 'device-pane',
    spec: 'tests/tauri-shell/device-pane.e2e.ts',
  },
  {
    name: 'native-relay-key-prepare',
    keychain: true,
    spec: 'tests/tauri-shell/native-relay-key-approval.e2e.ts',
    manual: true,
    packaged: true,
  },
  {
    // Explicit macOS/keyring lane: uses an isolated real Keychain account,
    // loopback broker and Station signer, with exact owned cleanup.
    name: 'native-relay-key-approval',
    keychain: true,
    spec: 'tests/tauri-shell/native-relay-candidate-approval.e2e.ts',
    manual: true,
  },
  {
    // Explicit v2 grant custody lane: the real main WebView redeems, reads,
    // revokes and retries cleanup against a free loopback broker using exact
    // fixture-owned Keychain identities. It never mounts app data ingress.
    name: 'native-relay-grant-lifecycle',
    keychain: true,
    spec: 'tests/tauri-shell/native-relay-grant-lifecycle.e2e.ts',
    manual: true,
  },
  {
    // Explicit macOS proof-before-SDP and diagnosticEcho lane. It reuses the
    // real grant lifecycle journey, then runs the actual connect client inside
    // the main WebView against loopback broker, coturn and Pion fixtures.
    name: 'native-relay-diagnostic-echo',
    keychain: true,
    spec: 'tests/tauri-shell/native-relay-grant-lifecycle.e2e.ts',
    manual: true,
    env: { STATION_TAURI_E2E_NATIVE_DIAGNOSTIC_ECHO: '1' },
  },
  {
    // Explicit macOS native application acceptance: real local-account
    // StationRuntime/Pion ingress, native pairing, Device proof and account
    // continuation through the main WebView and protected Project routes.
    name: 'native-project-proof',
    keychain: true,
    spec: 'tests/tauri-shell/native-project-acceptance.e2e.ts',
    manual: true,
  },
];

function resolveShellBinary(requested, build) {
  const packaged = SHELL_E2E_LANES.some(
    (lane) => lane.name === requested && lane.packaged,
  );
  const candidates = tauriShellBinaryCandidates(
    root,
    process.platform,
    packaged,
  );
  const explicit = process.env.STATION_TAURI_E2E_BINARY;
  if (
    packaged &&
    (candidates.length === 0 ||
      (explicit && !candidates.includes(resolve(explicit))))
  ) {
    throw new Error(
      'This lane requires this worktree’s packaged macOS WebDriver app.',
    );
  }
  if (build) buildHarness(requested);
  const binary =
    explicit ?? candidates.find((candidate) => existsSync(candidate));
  if (!binary || !existsSync(binary)) {
    throw new Error(
      `Tauri shell E2E binary not found. Run npm run test:tauri-shell:build. Checked: ${candidates.join(', ')}`,
    );
  }
  return binary;
}

export function tauriShellLaneEnv(lane) {
  return isolatedRunnerEnv([
    ...(lane.inputs ?? []),
    'STATION_TAURI_E2E_SITE_ORIGIN',
    'STATION_TAURI_E2E_INJECT_ECHO_CLEANUP_FAILURE',
    'STATION_TAURI_E2E_INJECT_ECHO_JOURNEY_FAILURE',
  ]);
}

function main() {
  const requested = process.argv
    .slice(2)
    .find((argument) => argument.startsWith('--lane='))
    ?.slice('--lane='.length);
  const build = process.argv.slice(2).includes('--build');
  const binary = resolveShellBinary(requested, build);
  const realRoot = realpathSync(root);
  const safeArgs = [
    '-c',
    `safe.directory=${root}`,
    ...(realRoot !== root ? ['-c', `safe.directory=${realRoot}`] : []),
  ];
  const revision = spawnSync('git', [...safeArgs, 'rev-parse', 'HEAD'], {
    cwd: root,
    env: isolatedRunnerEnv(),
    encoding: 'utf8',
    windowsHide: true,
  });
  if (revision.status !== 0)
    throw new Error('Could not resolve the Tauri E2E source revision.');
  // Named lanes, each a separate process so one lane's app fixture cannot
  // outlive it into the next. `--lane=<name>` runs one; the default runs all.
  //
  // "All" became TWO with #1969's Device lane, and they run SERIALLY, so a
  // bare `npm run test:tauri-shell` now costs the sum of both (#2091). Each
  // lane boots the whole shell, waits on a real WebView and tears a fixture
  // home down, so that is minutes rather than seconds.
  //
  // And `run` exits the process on a non-zero lane, so the FIRST failure ends
  // the sweep: a red `plugin-host-security` means `device-pane` did not run at
  // all rather than passing. Use `--lane=<name>` to reach a later lane while an
  // earlier one is red, and to iterate on one without paying for the other.
  const lanes = requested
    ? SHELL_E2E_LANES.filter((lane) => lane.name === requested)
    : SHELL_E2E_LANES.filter((lane) => !lane.manual);
  if (lanes.length === 0) {
    throw new Error(
      `Unknown Tauri shell lane '${requested}'. Known lanes: ${SHELL_E2E_LANES.map((lane) => lane.name).join(', ')}.`,
    );
  }
  for (const lane of lanes) {
    const [command, ...args] = [
      ...(lane.keychain && process.platform === 'darwin'
        ? ['/bin/bash', join(root, 'scripts/with-test-keychain.sh')]
        : []),
      process.execPath,
      '--import',
      'tsx',
      lane.spec,
    ];
    run(command, args, {
      env: {
        ...tauriShellLaneEnv(lane),
        MISE_DATA_DIR:
          process.env.MISE_DATA_DIR ?? join(homedir(), '.local/share/mise'),
        ...lane.env,
        STATION_TAURI_E2E_BINARY: binary,
        STATION_TAURI_E2E_SOURCE_SHA: revision.stdout.trim(),
      },
    });
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(
      `tauri-shell-e2e: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
