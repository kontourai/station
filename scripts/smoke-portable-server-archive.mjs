#!/usr/bin/env node
// Proves a portable server archive runs on a host with no Node.js on PATH:
// extract it, run its launcher with a scrubbed environment, check the
// launcher's --version comes from the bundled runtime, then `station start`
// through the archive's own CLI on an isolated home and OS-chosen ports,
// probe the API (authenticated) and the UI origin, and `station stop`.
//
// The archive runs read-only, as the installer leaves a version directory
// (#2675 B1): `chmod -R a-w` on POSIX, and on every platform its file listing
// must be unchanged afterwards. A second extraction stands in for the next
// version of the same channel: it must see the instance the first one
// started (same instance id, same lifecycle state outside both) and stop it.
//
//   node scripts/smoke-portable-server-archive.mjs --archive <path> \
//     [--work-dir <dir>] [--long-path] [--keep] [--require-telemetry-companion]
//
// --long-path extracts beneath a deliberately long directory so the deepest
// node_modules file crosses Windows' 260-character MAX_PATH (#2484).
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { spawnSyncBounded } from './lib/bounded-capture.mjs';
import {
  highestSymbolVersion,
  symbolVersionFloor,
} from './lib/elf-symbol-floor.mjs';
import {
  archiveTool,
  PORTABLE_ARCHIVE_ROOT,
  readPortableNodeRuntime,
} from './lib/portable-server-archive.mjs';
import {
  describeCommandFailure,
  redact,
  stationLogReport,
} from './lib/portable-smoke-diagnostics.mjs';
import { choosePortableSmokePorts } from './lib/portable-smoke-ports.mjs';
import { parseStopHint } from './lib/station-stop-hint.mjs';
import { verifyTelemetryCompanion } from './package-telemetry-companion.mjs';

const WINDOWS = process.platform === 'win32';
const MAX_PATH = 260;
// `station start` itself waits up to its own readiness budget.
const START_TIMEOUT_MS = 300_000;
const STOP_TIMEOUT_MS = 20_000;
const POLL_MS = 250;
// Ports the owner's own Stations use; a smoke must never answer on them.
const RESERVED_PORTS = new Set([3000, 3141, 18141, 28141, 38141, 38000]);

const { values } = parseArgs({
  options: {
    archive: { type: 'string' },
    'work-dir': { type: 'string' },
    'long-path': { type: 'boolean', default: false },
    keep: { type: 'boolean', default: false },
    'require-telemetry-companion': { type: 'boolean', default: false },
  },
  strict: true,
});

function fail(message) {
  throw new Error(message);
}

// Where a failed smoke looks for Station's logs (#2805): the throwaway HOME,
// and every Station home a launcher announced (a POSIX --temp-home lives in
// the OS temporary directory, outside HOME).
const diagnosticRoots = new Set();

function noteAnnouncedHome(output) {
  const announced = /Station home: (.+) \(/.exec(output ?? '')?.[1];
  if (announced) diagnosticRoots.add(announced);
}

/** Runs the launcher once, recording any Station home it announces. */
function spawnLauncherSync(launcher, args, env, cwd, timeout) {
  const { command, args: argv, options } = launcherInvocation(launcher, args);
  const result = spawnSyncBounded(command, argv, {
    ...options,
    cwd,
    env,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
  noteAnnouncedHome(result.stdout);
  return result;
}

function log(message) {
  console.log(`[portable-smoke] ${message}`);
}

const WINDOWS_SYSTEM_VARIABLES = [
  'ALLUSERSPROFILE',
  'CommonProgramFiles',
  'CommonProgramFiles(x86)',
  'CommonProgramW6432',
  'COMPUTERNAME',
  'NUMBER_OF_PROCESSORS',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_IDENTIFIER',
  'PROCESSOR_LEVEL',
  'PROCESSOR_REVISION',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
  'PUBLIC',
  'SystemDrive',
  'USERDOMAIN',
  'USERNAME',
];

/**
 * The environment of a host that never installed Node.js: only the base OS
 * directories on PATH and a throwaway HOME. Only machine-level system
 * variables are inherited.
 */
function scrubbedEnvironment(home) {
  if (!WINDOWS) return { HOME: home, PATH: '/usr/bin:/bin' };
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
  // Machine-level variables every Windows session and service has, so the
  // smoke models a real host rather than one missing them. PATH stays
  // minimal, so the archive still proves it needs no Node or PowerShell on
  // PATH.
  const system = Object.fromEntries(
    WINDOWS_SYSTEM_VARIABLES.filter((name) => process.env[name]).map((name) => [
      name,
      process.env[name],
    ]),
  );
  return {
    ...system,
    SystemRoot: systemRoot,
    windir: systemRoot,
    ComSpec: join(systemRoot, 'System32', 'cmd.exe'),
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    PATH: `${join(systemRoot, 'System32')};${systemRoot}`,
    USERPROFILE: home,
    HOME: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    TEMP: join(home, 'Temp'),
    TMP: join(home, 'Temp'),
  };
}

function assertNoNodeOnPath(env) {
  const probe = WINDOWS
    ? spawnSync(join(env.SystemRoot, 'System32', 'where.exe'), ['node'], {
        env,
        encoding: 'utf8',
        windowsHide: true,
      })
    : spawnSync('/bin/sh', ['-c', 'command -v node'], {
        env,
        encoding: 'utf8',
        windowsHide: true,
      });
  if (probe.error) fail(`could not probe PATH for node: ${probe.error}`);
  if (probe.status === 0) {
    fail(
      `a node is resolvable on the scrubbed PATH (${probe.stdout.trim()}); this host cannot prove the archive runs without one`,
    );
  }
  log(`no node on PATH=${env.PATH} (probe exit ${probe.status})`);
}

function launcherInvocation(launcher, args) {
  // Node refuses to spawn a .cmd directly; run it through cmd.exe exactly as
  // a user's shell would.
  return WINDOWS
    ? {
        command: join(
          process.env.SystemRoot ?? 'C:\\Windows',
          'System32',
          'cmd.exe',
        ),
        // `/s` strips exactly one outer pair of quotes, so wrap the quoted
        // launcher path and its arguments in one more, as Node's own
        // `shell: true` does.
        args: ['/d', '/s', '/c', `""${launcher}" ${args.join(' ')}"`],
        options: { windowsVerbatimArguments: true },
      }
    : { command: launcher, args, options: {} };
}

function runLauncher(launcher, args, env, cwd, timeout = 30_000) {
  const result = spawnLauncherSync(launcher, args, env, cwd, timeout);
  const shown = args.map((arg) => arg.replace(cwd, '<home>')).join(' ');
  if (result.error || result.status !== 0) {
    fail(describeCommandFailure(shown, result, timeout));
  }
  log(
    `$ station ${shown} -> exit ${result.status}:\n${redact(result.stdout.trim())}`,
  );
  return result.stdout.trim();
}

/** Runs a command that must fail, and returns what it printed. */
function runLauncherExpectingFailure(launcher, args, env, cwd) {
  const timeout = 60_000;
  const result = spawnLauncherSync(launcher, args, env, cwd, timeout);
  const shown = args.map((arg) => arg.replace(cwd, '<home>')).join(' ');
  if (result.error) fail(describeCommandFailure(shown, result, timeout));
  const output = `${result.stdout}${result.stderr}`.trim();
  log(`$ station ${shown} -> exit ${result.status}:\n${redact(output)}`);
  if (result.status === 0) fail(`station ${shown} was expected to refuse`);
  return output;
}

/** A directory whose deepest archive member lands past MAX_PATH. */
function longExtractionRoot(base, longestMember) {
  const launcherTail = `${sep}${PORTABLE_ARCHIVE_ROOT}${sep}runtime${sep}node.exe`;
  // Leave the runtime itself launchable: only node_modules must cross.
  const ceiling = MAX_PATH - launcherTail.length - 16;
  const wanted = MAX_PATH + 10 - longestMember;
  const length = Math.min(Math.max(wanted, base.length + 20), ceiling);
  let root = base;
  let index = 0;
  while (root.length < length) {
    root = join(root, `long-install-root-segment-${index}`);
    index += 1;
  }
  return root;
}

function archiveMembers(archive) {
  const listing = spawnSync(archiveTool(), ['-tf', archive], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
  if (listing.status !== 0) fail(`cannot list ${archive}: ${listing.stderr}`);
  return listing.stdout.split(/\r?\n/).filter(Boolean);
}

function extract(archive, destination) {
  mkdirSync(destination, { recursive: true });
  const result = spawnSync(archiveTool(), ['-xf', archive, '-C', destination], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) {
    fail(`extracting into ${destination} failed: ${result.stderr}`);
  }
}

/** Every path under `root`, so the smoke can prove nothing was written there. */
function treeListing(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name).slice(root.length + 1);
      return entry.isDirectory() ? `${path}${sep}` : path;
    })
    .sort();
}

function diffListing(before, after) {
  const was = new Set(before);
  const now = new Set(after);
  return [
    ...after.filter((path) => !was.has(path)).map((path) => `+${path}`),
    ...before.filter((path) => !now.has(path)).map((path) => `-${path}`),
  ];
}

/**
 * Leaves `root` as the installer will leave a version directory: nothing in
 * it writable (`chmod -R a-w`). Returns the undo, for cleanup. Windows is
 * skipped: its read-only attribute does not stop creating entries in a
 * directory, so only an ACL deny could enforce this, and how the installer
 * protects a version directory there belongs to the Windows installer slice.
 * Root ignores mode bits, so it is skipped too. The unchanged-listing check
 * runs everywhere regardless.
 */
function makeReadOnly(root) {
  if (WINDOWS) {
    log(
      'read-only archive: skipped on Windows (the read-only attribute does not stop creating entries in a directory); the unchanged-listing check still runs',
    );
    return () => {};
  }
  if (process.getuid?.() === 0) {
    log(
      'read-only archive: skipped as root, which ignores mode bits; the unchanged-listing check still runs',
    );
    return () => {};
  }
  const paths = [root, ...treeListing(root).map((path) => join(root, path))];
  const modes = new Map();
  // Children before parents: a directory stays writable until its entries
  // are done. Symlinks (node_modules/.bin) are left alone; chmod follows them.
  for (const path of paths.reverse()) {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) continue;
    modes.set(path, info.mode & 0o7777);
    chmodSync(path, info.mode & 0o7555);
  }
  log(`read-only archive: removed write permission from ${modes.size} entries`);
  return () => {
    for (const [path, mode] of [...modes].reverse()) chmodSync(path, mode);
  };
}

async function fetchChecked(url, headers = {}) {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) fail(`${url} answered HTTP ${response.status}`);
  return response;
}

async function getJson(url, headers = {}) {
  return (await fetchChecked(url, headers)).json();
}

async function refusesConnections(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`, {
      signal: AbortSignal.timeout(2_000),
    });
    return false;
  } catch {
    return true;
  }
}

/**
 * An OS-chosen server block (the server takes port..port+3: HTTP, terminal,
 * voice, consent) and a UI port outside it, none of them the owner's.
 */
async function choosePorts() {
  const { serverPort, uiPort } = await choosePortableSmokePorts();
  for (const port of [0, 1, 2, 3].map((n) => serverPort + n).concat(uiPort)) {
    if (RESERVED_PORTS.has(port)) fail(`refusing reserved port ${port}`);
  }
  return { serverPort, uiPort };
}

/**
 * Boots through the archive's own CLI exactly as a user would: a plain
 * `station start`, with no channel, instance or home given. The launcher
 * takes the channel from the archive, so the CLI picks that channel's home
 * under the (throwaway) HOME and serves the archive's prebuilt dist-server/
 * and dist-ui/, building nothing. Only the ports are explicit (flags and
 * environment): an unset port falls back to a channel default the owner's
 * own Station uses.
 */
async function bootAndProbe({
  root,
  launcher,
  nextLauncher,
  env,
  home,
  release,
}) {
  // The home a release of this channel owns (runtime-path-resolver's
  // runtimeInstancePath); a development checkout would pick instances/dev/<id>.
  const stationHome = join(home, '.station', 'instances', release.channel);
  // Where every version of this channel keeps its lifecycle state (#2675 B1):
  // <STATION_ROOT>/state/<channel>, STATION_ROOT defaulting to ~/.station.
  const stateDir = join(home, '.station', 'state', release.channel);
  const { serverPort, uiPort } = await choosePorts();
  const lifecycleEnv = {
    ...env,
    STATION_SERVER_PORT: String(serverPort),
    STATION_UI_PORT: String(uiPort),
  };
  let failure;
  try {
    const refused = runLauncherExpectingFailure(
      launcher,
      ['build'],
      lifecycleEnv,
      home,
    );
    if (!refused.includes('prebuilt Station archive')) {
      fail(`station build did not refuse as a prebuilt archive:\n${refused}`);
    }
    // An ephemeral instance first: stopping a --temp-home instance removes
    // the build it owned, and the archive's build is owned by none of them.
    // The plain start below proves it survived.
    const ephemeral = runLauncher(
      launcher,
      ['start', '--temp-home', `--port=${serverPort}`, `--ui-port=${uiPort}`],
      lifecycleEnv,
      home,
      START_TIMEOUT_MS,
    );
    // An archive keeps a --temp-home instance's record inside that home
    // (#2675), so the printed stop command names it.
    // Parsed, not split on spaces: the home is quoted for the platform's
    // shell, and parseStopHint refuses the other platform's quoting (#2805).
    const stopEphemeral = parseStopHint(ephemeral);
    if (!stopEphemeral) {
      fail('station start --temp-home named no stop command with its home');
    }
    runLauncher(
      launcher,
      [
        'stop',
        // The launcher runs through cmd.exe on Windows, which passes a
        // double-quoted argument through intact; POSIX spawns it directly.
        WINDOWS
          ? `--home="${stopEphemeral.home}"`
          : `--home=${stopEphemeral.home}`,
        `--instance=${stopEphemeral.instanceId}`,
      ],
      lifecycleEnv,
      home,
    );
    await waitUntilClosed([serverPort, uiPort]);
    // `stop` leaves the temporary home itself behind; the smoke owns it.
    const temporaryHome = /Station home: (.+) \(--temp-home\)/.exec(
      ephemeral,
    )?.[1];
    if (!temporaryHome) {
      fail('station start --temp-home did not announce its temporary home');
    }
    // A recursive delete driven by parsed output: only ever the shape the
    // lifecycle creates (<tmp>/station/dev-home-*), never anything else.
    // Its lifecycle state lived in the temporary home, which is its own
    // Station root, and stop removed the record.
    const temporaryState = join(
      temporaryHome,
      'state',
      release.channel,
      'instances',
    );
    if (!existsSync(temporaryState)) {
      fail(`no lifecycle state in the temporary home: ${temporaryState}`);
    }
    if (readdirSync(temporaryState).some((entry) => entry.endsWith('.json'))) {
      fail(`stop left a lifecycle record in ${temporaryState}`);
    }
    const ownedHome = realpathSync(temporaryHome);
    if (
      !basename(ownedHome).startsWith('dev-home-') ||
      basename(dirname(ownedHome)) !== 'station'
    ) {
      fail(`refusing to remove an unexpected temporary home: ${ownedHome}`);
    }
    rmSync(ownedHome, { recursive: true, force: true });
    const started = runLauncher(
      launcher,
      ['start', `--port=${serverPort}`, `--ui-port=${uiPort}`],
      lifecycleEnv,
      home,
      START_TIMEOUT_MS,
    );
    const announced = /Station home: (.+) \(/.exec(started)?.[1];
    if (
      !announced ||
      !existsSync(stationHome) ||
      realpathSync(announced) !== realpathSync(stationHome)
    ) {
      fail(
        `station start chose home ${announced}; a ${release.channel} archive owns ${stationHome}`,
      );
    }
    log(`home is the ${release.channel} channel's: ${stationHome}`);
    const live = await getJson(
      `http://127.0.0.1:${serverPort}/api/system/liveness`,
    );
    if (live?.live !== true)
      fail(`server liveness answered ${JSON.stringify(live)}`);
    log(`server live on http://127.0.0.1:${serverPort}`);
    const { credential } = JSON.parse(
      readFileSync(join(stationHome, 'security', 'environment.json'), 'utf8'),
    );
    if (typeof credential !== 'string') {
      fail('server did not persist an operator credential');
    }
    const authorization = { Authorization: `Bearer ${credential}` };
    const status = await getJson(
      `http://127.0.0.1:${serverPort}/api/system/status`,
      authorization,
    );
    log(`/api/system/status 200 (${Object.keys(status).length} fields)`);
    const catalog = await getJson(
      `http://127.0.0.1:${serverPort}/api/registry/plugins`,
      authorization,
    );
    const example = catalog.data?.find(
      (entry) => entry.catalog?.itemId === 'minimal-layout',
    );
    if (
      example?.catalogSourceName !== 'Station' ||
      !example.tags?.includes('example')
    )
      fail('Fresh archive did not expose its bundled Station example');
    const source = realpathSync(example.source);
    if (!source.startsWith(`${realpathSync(root)}${sep}`))
      fail('Bundled catalog resolved a build-host path outside this archive');
    if (!existsSync(join(source, 'plugin.json')))
      fail('Bundled example has no portable plugin manifest');
    const official = catalog.data.filter(
      (entry) => entry.catalogSourceName === 'Kontour AI',
    );
    const pins = JSON.parse(
      readFileSync(
        new URL('../examples/registry/optional-packages.json', import.meta.url),
        'utf8',
      ),
    );
    const remote = official.filter(
      (entry) => !pins.some((pin) => pin.id === entry.catalog?.itemId),
    );
    if (
      remote.length !== 5 ||
      !remote.every(
        (entry) =>
          entry.showcase &&
          entry.source.startsWith('https://github.com/kontourai/') &&
          entry.source.endsWith(`v${entry.version}`),
      )
    )
      fail('Fresh archive is missing versioned Kontour AI listings or covers');
    for (const pin of pins) {
      const item = official.find((entry) => entry.catalog?.itemId === pin.id);
      if (
        !item?.showcase ||
        item.installed !== false ||
        item.version !== pin.version ||
        realpathSync(item.source) !==
          realpathSync(join(root, 'examples/registry/packages', pin.id))
      )
        fail(
          `Expected ${pin.id} to be available locally and await installation`,
        );
      const manifest = JSON.parse(
        readFileSync(join(item.source, 'plugin.json'), 'utf8'),
      );
      if (
        manifest.name !== pin.id ||
        manifest.version !== pin.version ||
        !existsSync(join(item.source, pin.entrypoint)) ||
        !existsSync(
          join(item.source, pin.entrypoint.replace(/\.js$/, '.css')),
        ) ||
        !existsSync(join(item.source, 'layout.json'))
      )
        fail(`Incomplete or mismatched local package for ${pin.id}`);
    }
    log('Fresh archive exposes local examples and optional Kontour AI apps');
    const identity = await getJson(
      `http://127.0.0.1:${serverPort}/api/system/instance`,
      authorization,
    );
    const observed = {
      buildSha: identity.buildSha,
      shaSource: identity.shaSource,
      channel: identity.channel,
    };
    log(`/api/system/instance ${JSON.stringify(observed)}`);
    // The served bundle must be the one this archive's provenance names.
    if (observed.buildSha !== release.sha) {
      fail(`status buildSha ${observed.buildSha} is not ${release.sha}`);
    }
    if (observed.shaSource !== 'build-stamp') {
      fail(`status shaSource is ${observed.shaSource}, not build-stamp`);
    }
    if (observed.channel !== release.channel) {
      fail(`status channel ${observed.channel} is not ${release.channel}`);
    }
    // The UI origin must serve the archive's built UI, not the API's own
    // landing page, and proxy the API behind it.
    const page = await (
      await fetchChecked(`http://127.0.0.1:${uiPort}/`)
    ).text();
    if (!page.includes('<div id="root"')) {
      fail(
        `UI port ${uiPort} did not serve dist-ui's index.html:\n${page.slice(0, 400)}`,
      );
    }
    log(
      `UI http://127.0.0.1:${uiPort}/ serves dist-ui index.html (<div id="root">)`,
    );
    const proxied = await getJson(
      `http://127.0.0.1:${uiPort}/api/system/liveness`,
    );
    if (proxied?.live !== true) fail('UI origin does not proxy the API');
    log('UI origin proxies /api/system/liveness to the server');
    await proveArchiveLifecycle({
      launcher,
      nextLauncher,
      lifecycleEnv,
      home,
      started,
      stateDir,
      serverPort,
      uiPort,
    });
  } catch (error) {
    failure = error;
  }
  // Stop even after a failed probe, so a smoke never leaves a server behind.
  try {
    runLauncher(launcher, ['stop'], lifecycleEnv, home);
  } catch (error) {
    failure ??= error;
  }
  if (failure) throw failure;
  await waitUntilClosed([serverPort, uiPort]);
}

/**
 * #2675 B1, against the running instance: its record lives outside the
 * archive; `doctor` reports the bundled runtime; `upgrade` refuses precisely;
 * and the next version of the channel resolves the same instance (a repeated
 * start finds it running instead of launching another) and stops it.
 */
async function proveArchiveLifecycle({
  launcher,
  nextLauncher,
  lifecycleEnv,
  home,
  started,
  stateDir,
  serverPort,
  uiPort,
}) {
  const instanceId = /Instance: (\S+)/.exec(started)?.[1];
  if (!instanceId) fail('station start named no instance');
  const record = join(stateDir, 'instances', `${instanceId}.json`);
  if (!existsSync(record)) {
    fail(`instance ${instanceId} has no lifecycle record at ${record}`);
  }
  log(`lifecycle record outside the archive: ${record}`);

  const doctor = spawnLauncher(
    launcher,
    ['doctor', '--json'],
    lifecycleEnv,
    home,
  );
  const checks = JSON.parse(doctor.stdout).report?.checks ?? [];
  const node = checks.find((check) => check.label === 'Node.js');
  const archive = checks.find((check) => check.label === 'Prebuilt archive');
  if (!node?.detail.includes('(bundled: ') || !archive) {
    fail(`station doctor did not report the bundled runtime: ${doctor.stdout}`);
  }
  log(`doctor: Node.js — ${node.detail}; Prebuilt archive — ${archive.detail}`);

  const upgrade = runLauncherExpectingFailure(
    launcher,
    ['upgrade'],
    lifecycleEnv,
    home,
  );
  if (!upgrade.includes('cannot update a prebuilt Station archive in place')) {
    fail(`station upgrade did not refuse as a prebuilt archive:\n${upgrade}`);
  }

  const again = runLauncher(
    nextLauncher,
    ['start', `--port=${serverPort}`, `--ui-port=${uiPort}`],
    lifecycleEnv,
    home,
  );
  if (
    !again.includes('Already running') ||
    !again.includes(`station stop --instance=${instanceId}`)
  ) {
    fail(
      `the next version did not resolve the running instance ${instanceId}:\n${again}`,
    );
  }
  log(`the next version resolves the running instance as ${instanceId}`);
  runLauncher(
    nextLauncher,
    ['stop', `--instance=${instanceId}`],
    lifecycleEnv,
    home,
  );
  await waitUntilClosed([serverPort, uiPort]);
  if (existsSync(record)) fail(`stopping left its record behind: ${record}`);
  log('the next version stopped it');
}

/** Runs the launcher and returns its result whatever its exit status. */
function spawnLauncher(launcher, args, env, cwd) {
  const timeout = 60_000;
  const result = spawnLauncherSync(launcher, args, env, cwd, timeout);
  if (result.error) {
    fail(describeCommandFailure(args.join(' '), result, timeout));
  }
  log(`$ station ${args.join(' ')} -> exit ${result.status}`);
  return result;
}

async function waitUntilClosed(ports) {
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const closed = await Promise.all(ports.map(refusesConnections));
    if (closed.every(Boolean)) {
      log(`stopped: ports ${ports.join(' and ')} refuse connections`);
      return;
    }
    await new Promise((settle) => setTimeout(settle, POLL_MS));
  }
  fail(`server or UI still answering ${STOP_TIMEOUT_MS}ms after station stop`);
}

function isElf(path) {
  const fd = openSync(path, 'r');
  try {
    const magic = Buffer.alloc(4);
    return (
      readSync(fd, magic, 0, 4, 0) === 4 &&
      magic.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
    );
  } finally {
    closeSync(fd);
  }
}

/**
 * Reports the oldest glibc/libstdc++ a Linux host needs to run every ELF
 * object in the archive: the bundled node and each native module. A report,
 * not a gate; the supported floor is a product decision.
 */
function reportLinuxLibcFloor(root) {
  const objects = [];
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile() && isElf(path)) {
        objects.push({
          path: path.slice(root.length + 1),
          glibc: symbolVersionFloor(path, 'GLIBC'),
          glibcxx: symbolVersionFloor(path, 'GLIBCXX'),
        });
      }
    }
  }
  for (const object of objects) {
    log(
      `libc floor ${object.glibc ?? '-'} ${object.glibcxx ?? '-'} ${object.path}`,
    );
  }
  const floor = {
    elfObjects: objects.length,
    glibc: highestSymbolVersion(objects.map((object) => object.glibc)),
    glibcxx: highestSymbolVersion(objects.map((object) => object.glibcxx)),
  };
  log(`libc floor ${JSON.stringify(floor)}`);
  return floor;
}

async function main() {
  if (!values.archive) fail('--archive is required');
  const archive = resolve(values.archive);
  if (!existsSync(archive)) fail(`${archive} does not exist`);
  const runtime = readPortableNodeRuntime();
  const work = values['work-dir']
    ? resolve(values['work-dir'])
    : mkdtempSync(join(tmpdir(), 'station-portable-smoke-'));
  mkdirSync(work, { recursive: true });
  try {
    const members = archiveMembers(archive);
    const longestMember = Math.max(...members.map((member) => member.length));
    const hostMetadata = members.filter((member) =>
      /(?:^|\/)(?:\.DS_Store|\._[^/]*)$/.test(member),
    );
    if (hostMetadata.length > 0) {
      fail(`archive carries build-host metadata: ${hostMetadata.join(', ')}`);
    }
    const extractRoot = values['long-path']
      ? longExtractionRoot(join(work, 'x'), longestMember)
      : join(work, 'x');
    extract(archive, extractRoot);
    const root = realpathSync(join(extractRoot, PORTABLE_ARCHIVE_ROOT));
    log(
      `extracted ${members.length} entries to ${extractRoot} (${extractRoot.length} chars; deepest path ${extractRoot.length + 1 + longestMember} chars)`,
    );
    // The next version of the same channel, in its own directory, as an
    // upgrade would install it beside the running one. Its bytes are this
    // archive's: an instance's identity never depends on the release sha
    // (packages/cli/src/__tests__/prebuilt-archive.test.ts pins that).
    const nextRoot = join(work, 'next');
    extract(archive, nextRoot);
    const release = JSON.parse(
      readFileSync(join(root, '.station-release.json'), 'utf8'),
    );
    const companionRoot = join(root, 'telemetry-companion');
    if (values['require-telemetry-companion'] && !existsSync(companionRoot))
      fail('archive is missing its required telemetry companion payload');
    if (existsSync(companionRoot)) {
      const companion = await verifyTelemetryCompanion(companionRoot);
      if (companion.source !== release.sha)
        fail('companion payload source differs from the archive release');
      log(
        'companion payload integrity verified; build-only, not installation qualification',
      );
    }
    if (process.platform === 'linux') reportLinuxLibcFloor(root);
    if (
      readFileSync(join(root, 'lib', 'station-cli.mjs'), 'utf8').startsWith(
        '#!',
      )
    ) {
      fail(
        'lib/station-cli.mjs still names an interpreter; it is only imported',
      );
    }
    const launcherName = WINDOWS ? 'station.cmd' : 'station';
    const launcher = join(root, 'bin', launcherName);
    const nextLauncher = join(
      realpathSync(join(nextRoot, PORTABLE_ARCHIVE_ROOT)),
      'bin',
      launcherName,
    );
    const home = join(work, 'home');
    diagnosticRoots.add(home);
    const env = scrubbedEnvironment(home);
    mkdirSync(env.TEMP ?? home, { recursive: true });
    mkdirSync(env.APPDATA ?? home, { recursive: true });
    mkdirSync(env.LOCALAPPDATA ?? home, { recursive: true });
    assertNoNodeOnPath(env);

    runLauncher(launcher, ['--version'], env, home);
    const identity = JSON.parse(
      runLauncher(launcher, ['--version', '--json'], env, home),
    );
    if (identity.node !== `v${runtime.version}`) {
      fail(`launcher ran Node ${identity.node}, not v${runtime.version}`);
    }
    if (!realpathSync(identity.execPath).startsWith(`${root}${sep}`)) {
      fail(`launcher ran ${identity.execPath}, outside the archive ${root}`);
    }
    if (
      identity.ref !==
        (release.schemaVersion === 3 ? `v${release.version}` : release.ref) ||
      identity.sha !== release.sha
    ) {
      fail('launcher identity does not match .station-release.json');
    }
    if (identity.platform !== `${process.platform}-${process.arch}`) {
      fail(`archive reports ${identity.platform} on this host`);
    }
    const listing = treeListing(root);
    const restoreWritable = makeReadOnly(root);
    try {
      await bootAndProbe({ root, launcher, nextLauncher, env, home, release });
    } finally {
      restoreWritable();
    }
    const changed = diffListing(listing, treeListing(root));
    if (changed.length > 0) {
      fail(`running Station wrote into its archive: ${changed.join(', ')}`);
    }
    log(`archive unchanged: ${listing.length} entries`);
    log('PASS');
  } catch (error) {
    // Before cleanup removes them: the logs of every Station this smoke ran.
    console.error(
      `[portable-smoke] Station logs after the failure:\n${stationLogReport(diagnosticRoots)}`,
    );
    throw error;
  } finally {
    if (!values.keep) {
      try {
        rmSync(work, { recursive: true, force: true, maxRetries: 5 });
      } catch (error) {
        // Never let cleanup mask the smoke's own verdict.
        console.error(`[portable-smoke] could not remove ${work}: ${error}`);
      }
    }
  }
}

try {
  await main();
} catch (error) {
  console.error(
    `[portable-smoke] FAIL: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}
