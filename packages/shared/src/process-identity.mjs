import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readFile as readFileAsync } from 'node:fs/promises';
import { dirname, join, win32 } from 'node:path';
import {
  windowsPowerShell7Path,
  windowsSystemUtilityPath,
} from './windows-system-utility.mjs';

// Keep this small and plain-JS so the verification scripts can use the exact
// same probe when they are launched by node rather than tsx.

/**
 * #6019 S3: the server keeps its boot credentials in its own environment,
 * and no probe this module starts (`ps`, `sysctl`, the bundled birth helpers,
 * PowerShell) needs them. These are the names the server reserves for them
 * (`withoutStationCredentials` in `child-workload.ts`, which this plain
 * JavaScript file does not import; `process-identity.test.ts` keeps the two
 * in step). Compared in upper case, because on Windows a variable's name is
 * case-insensitive.
 */
const PROBE_WITHHELD_ENV_NAMES = new Set([
  'STATION_INTERNAL_API_TOKEN',
  'STATION_UI_BOOTSTRAP_TOKEN',
  'STATION_CONTROL_CALLER_TOKEN',
  'STATION_INTERNAL_TENANT',
  'STATION_OTEL_API_KEY',
  'STATION_TELEMETRY_API_KEY',
  'STATION_PRODUCT_TELEMETRY_KEY',
  'STATION_USAGE_TELEMETRY_KEY',
]);

/** This process's environment without its credentials, then `overrides`. */
function probeEnvironment(overrides = {}) {
  const env = {};
  for (const [name, value] of Object.entries(process.env))
    if (!PROBE_WITHHELD_ENV_NAMES.has(name.toUpperCase())) env[name] = value;
  return { ...env, ...overrides };
}
// Deliberately short and not cold-start sized (#2315 inventory): this bound
// covers probes of ARBITRARY pids on liveness/reclaim paths, some on the
// server's event loop, and every timeout already fails closed (null birth ->
// `unavailable`, never proof of reuse). Only the coordinator's own identity,
// which must publish, gets the long first/retry budgets below.
export const PROCESS_BIRTH_FINGERPRINT_TIMEOUT_MS = 1_500;
export const WINDOWS_OWN_PROCESS_BIRTH_FIRST_TIMEOUT_MS = 10_000;
/** @deprecated Use WINDOWS_OWN_PROCESS_BIRTH_FIRST_TIMEOUT_MS. */
export const WINDOWS_OWN_PROCESS_BIRTH_TIMEOUT_MS =
  WINDOWS_OWN_PROCESS_BIRTH_FIRST_TIMEOUT_MS;
export const WINDOWS_OWN_PROCESS_BIRTH_RETRY_TIMEOUT_MS = 20_000;
export const WINDOWS_OWN_PROCESS_BIRTH_RETRY_DELAY_MS = 250;
export const WINDOWS_OWN_PROCESS_BIRTH_DEADLINE_MS =
  WINDOWS_OWN_PROCESS_BIRTH_FIRST_TIMEOUT_MS +
  WINDOWS_OWN_PROCESS_BIRTH_RETRY_DELAY_MS +
  WINDOWS_OWN_PROCESS_BIRTH_RETRY_TIMEOUT_MS;
// Off Windows the own-process probe is macOS `ps` (or a Linux procfs read).
// Our own pid is certainly alive, so a null there is a `ps` that hit its
// timeout under load. A slow computer is no reason to refuse a start, and a
// process asks this once in its life: each try waits longer than the last.
const POSIX_OWN_PROCESS_BIRTH_TIMEOUTS_MS = [
  PROCESS_BIRTH_FINGERPRINT_TIMEOUT_MS,
  10_000,
  30_000,
];
const POSIX_OWN_PROCESS_BIRTH_RETRY_DELAY_MS = 100;

// The Windows Job guard derives this exact representation from GetProcessTimes.
// Keep the process-identity authority equally strict and normalize the same
// 100ns FILETIME ticks to microsecond precision before comparison.
const WINDOWS_ROUND_TRIP_UTC_ISO =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{7}Z$/;

export function isWindowsRoundTripUtcIso(value) {
  const match = WINDOWS_ROUND_TRIP_UTC_ISO.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return day <= daysInMonth[month - 1];
}

// The one PowerShell rendering of a Windows process birth: the birth probe
// below and `lookupWindowsProcessImageIdentity` both run these statements, so
// a birth either one records reads the same.
function windowsBirthStatements(pid) {
  // System.Diagnostics.Process.StartTime reads the process handle directly;
  // unlike Win32_Process through CIM, it does not depend on an eventually
  // visible management projection for the coordinator's newly started PID.
  // The guard truncates GetProcessTimes FILETIME to microseconds, so do the
  // identical tick normalization here before emitting its canonical format.
  // Stop on the first error (#3563): without it a denied StartTime read is
  // non-terminating, `$created` stays unset, and the script prints
  // DateTime.MinValue and exits 0 as if it had read a birth.
  return [
    "$ErrorActionPreference = 'Stop'",
    `$process = [System.Diagnostics.Process]::GetProcessById(${pid})`,
    'try { $created = $process.StartTime.ToUniversalTime() } finally { $process.Dispose() }',
    '$ticks = $created.Ticks - ($created.Ticks % 10)',
    '$normalized = [datetime]::new([long]$ticks, [System.DateTimeKind]::Utc)',
    "$normalized.ToString('yyyy-MM-ddTHH:mm:ss.fffffffZ', [System.Globalization.CultureInfo]::InvariantCulture)",
  ];
}

function windowsCreationDateCommand(pid) {
  return windowsBirthStatements(pid).join('; ');
}

/**
 * The precompiled Windows Job guard (scripts/windows-owned-guard.cs) a Windows
 * archive stages beside its bundled `runtime\node.exe` (#2805). Its
 * `--identity <pid>` reads GetProcessTimes and prints the same canonical
 * birth as the PowerShell probe, without PowerShell's cold start. The digest
 * file the archive builder writes beside it names the exact bytes it staged.
 */
export const WINDOWS_BIRTH_HELPER_FILENAME = 'station-windows-owned-guard.exe';
export const WINDOWS_BIRTH_HELPER_DIGEST_FILENAME = `${WINDOWS_BIRTH_HELPER_FILENAME}.sha256`;
// The markers of the two trees that carry a bundled runtime: the archive
// itself, and the install root its service launcher copies `runtime\` into.
const WINDOWS_BIRTH_HELPER_ROOT_MARKERS = [
  '.station-prebuilt-archive',
  '.station-portable-install-root',
];

let verifiedBirthHelper = null;

/**
 * The staged birth helper this process may run, or null to use PowerShell.
 * Only the directory of the running Node.js is consulted, and only when that
 * is a Station archive runtime or packaged desktop: never PATH, the
 * environment or the working directory. The helper's SHA-256 must equal the
 * staged digest; a missing, partial or replaced helper is not run.
 */
export function resolveWindowsBirthHelper(dependencies = {}) {
  const execPath = dependencies.execPath ?? process.execPath;
  const executableDir = win32.dirname(execPath);
  const exists = dependencies.fileExists ?? existsSync;
  let runtimeDir;
  if (win32.basename(execPath).toLowerCase() === 'station-node.exe') {
    runtimeDir = win32.join(
      executableDir,
      'dist-server',
      'third-party',
      'windows',
    );
  } else {
    if (win32.basename(executableDir).toLowerCase() !== 'runtime') return null;
    const root = win32.dirname(executableDir);
    if (
      !WINDOWS_BIRTH_HELPER_ROOT_MARKERS.some((marker) =>
        exists(win32.join(root, marker)),
      )
    ) {
      return null;
    }
    runtimeDir = executableDir;
  }
  const helper = win32.join(runtimeDir, WINDOWS_BIRTH_HELPER_FILENAME);
  try {
    const stats = statSync(helper);
    if (!stats.isFile()) return null;
    const key = `${helper}|${stats.size}|${stats.mtimeMs}`;
    if (verifiedBirthHelper?.key === key) return verifiedBirthHelper.path;
    const expected = readFileSync(
      win32.join(runtimeDir, WINDOWS_BIRTH_HELPER_DIGEST_FILENAME),
      'utf8',
    ).trim();
    const actual = createHash('sha256')
      .update(readFileSync(helper))
      .digest('hex');
    if (!/^[0-9a-f]{64}$/.test(expected) || actual !== expected) return null;
    verifiedBirthHelper = { key, path: helper };
    return helper;
  } catch {
    return null;
  }
}

function windowsBirthHelperProbe(pid, timeoutMs, dependencies) {
  const helper = resolveWindowsBirthHelper(dependencies);
  if (!helper) return null;
  return {
    command: helper,
    args: ['--identity', String(pid)],
    options: {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: timeoutMs ?? PROCESS_BIRTH_FINGERPRINT_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      env: probeEnvironment(),
    },
  };
}

/** A helper that could not be started at all, as opposed to one that ran. */
function helperDidNotStart(error) {
  return typeof error?.code === 'string' && error.code !== 'ETIMEDOUT';
}

// The retry shell's logical name in `ownProcessBirthProbeSchedule`. The probe
// resolves it to PowerShell 7's standard install path when present (#2805).
const WINDOWS_POWERSHELL_7 = 'pwsh.exe';

function windowsProbeShell(shell, env, fileExists) {
  if (shell === undefined) return windowsSystemUtilityPath('powershell', env);
  if (shell === WINDOWS_POWERSHELL_7) {
    return windowsPowerShell7Path(env ?? process.env, fileExists);
  }
  return shell;
}

// Windows PowerShell ships at a fixed System32 location that a minimal or
// service-manager PATH does not include, so the default probe never relies
// on PATH lookup (#2675). PowerShell 7 is looked for at its standard
// %ProgramFiles% location before PATH (#2805): on a minimal PATH a bare
// `pwsh.exe` is ENOENT, which wasted the retry when Windows PowerShell's cold
// start timed out.
function windowsCreationDateProbe(
  pid,
  timeoutMs = PROCESS_BIRTH_FINGERPRINT_TIMEOUT_MS,
  shell,
  env,
  fileExists,
) {
  return {
    command: windowsProbeShell(shell, env, fileExists),
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      windowsCreationDateCommand(pid),
    ],
    options: {
      encoding: 'utf8',
      // stderr is piped (not ignored) only so a failed probe can say why;
      // success reads stdout alone.
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      env: probeEnvironment(),
    },
  };
}

// FILETIME, the source of every Windows process creation time, starts in 1601.
// Anything earlier (DateTime.MinValue in particular) is a failed read that
// printed a default value, never a birth (#3563).
const WINDOWS_FILETIME_EPOCH_YEAR = 1601;

function canonicalWindowsCreationDate(output) {
  const value = typeof output === 'string' ? output.trim() : '';
  if (!isWindowsRoundTripUtcIso(value)) return null;
  return Number(value.slice(0, 4)) >= WINDOWS_FILETIME_EPOCH_YEAR
    ? value
    : null;
}

// Why recent birth probes returned nothing, so a caller that fails closed on
// a null birth can report it (#2675). Bounded: the last few failures only,
// each with a clipped stderr/output snippet. Success paths never read it.
const PROBE_FAILURE_HISTORY = 3;
const PROBE_FAILURE_SNIPPET_CHARS = 240;
const recentProbeFailures = [];

function clipSnippet(value) {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > PROBE_FAILURE_SNIPPET_CHARS
    ? `${text.slice(0, PROBE_FAILURE_SNIPPET_CHARS)}...`
    : text;
}

function describeProbeError(error, timeoutMs) {
  const code = error?.code;
  let reason;
  if (code === 'ETIMEDOUT' || (error?.killed && error?.signal)) {
    reason = `timed out after ${timeoutMs}ms`;
  } else if (typeof error?.status === 'number') {
    reason = `exited ${error.status}`;
  } else if (typeof code === 'number') {
    // callback execFile reports the exit status as a numeric `code`.
    reason = `exited ${code}`;
  } else if (typeof code === 'string') {
    reason = `spawn failed (${code})`;
  } else if (error?.signal) {
    reason = `killed by ${error.signal}`;
  } else {
    reason = clipSnippet(error?.message ?? error) || 'failed';
  }
  const stderr = clipSnippet(
    Buffer.isBuffer(error?.stderr)
      ? error.stderr.toString('utf8')
      : error?.stderr,
  );
  return stderr ? `${reason}; stderr: ${stderr}` : reason;
}

function recordProbeFailure(pid, command, detail) {
  recentProbeFailures.push({
    pid,
    text: `${win32Basename(command)} ${detail}`,
  });
  if (recentProbeFailures.length > PROBE_FAILURE_HISTORY) {
    recentProbeFailures.shift();
  }
}

function win32Basename(command) {
  return String(command).split(/[\\/]/).pop();
}

/**
 * Why the most recent Windows birth probes for `pid` produced nothing since
 * its last successful probe (oldest first), or '' when none is recorded.
 * Diagnostic text only.
 */
export function describeRecentProcessBirthProbeFailures(pid) {
  return recentProbeFailures
    .filter((failure) => failure.pid === pid)
    .map((failure) => failure.text)
    .join('; ');
}

function canonicalOrRecord(pid, command, output) {
  const birth = canonicalWindowsCreationDate(output);
  if (birth) {
    // Only failures since this pid's last success explain a null.
    for (let index = recentProbeFailures.length - 1; index >= 0; index -= 1) {
      if (recentProbeFailures[index].pid === pid)
        recentProbeFailures.splice(index, 1);
    }
  } else {
    const snippet = clipSnippet(output);
    recordProbeFailure(
      pid,
      command,
      snippet
        ? `printed no canonical start time: ${snippet}`
        : 'printed nothing',
    );
  }
  return birth;
}

function windowsCreationDateFingerprint(
  pid,
  exec,
  timeoutMs,
  shell,
  env,
  fileExists,
  dependencies = {},
) {
  // The default attempt runs the staged helper when one is verified; the
  // PowerShell 7 retry, and a helper that cannot start, keep PowerShell.
  const helper =
    shell === undefined
      ? windowsBirthHelperProbe(pid, timeoutMs, dependencies)
      : null;
  if (helper) {
    try {
      return canonicalOrRecord(
        pid,
        helper.command,
        exec(helper.command, helper.args, helper.options),
      );
    } catch (error) {
      recordProbeFailure(
        pid,
        helper.command,
        describeProbeError(error, helper.options.timeout),
      );
      if (!helperDidNotStart(error)) throw error;
    }
  }
  const { command, args, options } = windowsCreationDateProbe(
    pid,
    timeoutMs,
    shell,
    env,
    fileExists,
  );
  let output;
  try {
    output = exec(command, args, options);
  } catch (error) {
    recordProbeFailure(
      pid,
      command,
      describeProbeError(error, options.timeout),
    );
    throw error;
  }
  return canonicalOrRecord(pid, command, output);
}

async function windowsCreationDateFingerprintAsync(
  pid,
  exec,
  timeoutMs,
  shell,
  env,
  fileExists,
  dependencies = {},
) {
  const helper =
    shell === undefined
      ? windowsBirthHelperProbe(pid, timeoutMs, dependencies)
      : null;
  if (helper) {
    try {
      return canonicalOrRecord(
        pid,
        helper.command,
        await exec(helper.command, helper.args, helper.options),
      );
    } catch (error) {
      recordProbeFailure(
        pid,
        helper.command,
        describeProbeError(error, helper.options.timeout),
      );
      if (!helperDidNotStart(error)) throw error;
    }
  }
  const { command, args, options } = windowsCreationDateProbe(
    pid,
    timeoutMs,
    shell,
    env,
    fileExists,
  );
  let output;
  try {
    output = await exec(command, args, options);
  } catch (error) {
    recordProbeFailure(
      pid,
      command,
      describeProbeError(error, options.timeout),
    );
    throw error;
  }
  return canonicalOrRecord(pid, command, output);
}

/**
 * The bound for `lookupWindowsProcessImageIdentity`. Its callers are CLI
 * start and stop decisions, never the server's event loop, so it gets the
 * cold PowerShell start budget rather than the short arbitrary-pid one.
 */
export const WINDOWS_PROCESS_IMAGE_IDENTITY_TIMEOUT_MS =
  WINDOWS_OWN_PROCESS_BIRTH_FIRST_TIMEOUT_MS;

function windowsImageIdentityCommand(pid) {
  // The birth is read before and after the image, each through a fresh
  // process object: a pid that exited and was reused between the reads has
  // another start time and fails, as the Linux fingerprint's two procfs
  // reads do. `Stop` makes a .NET exception end the script with a non-zero
  // exit instead of continuing to the next statement. The image is printed
  // as Base64 of its UTF-8 bytes: Windows PowerShell writes a pipe in the
  // OEM code page, so a non-ASCII path (C:\Users\José) would otherwise read
  // differently from callers whose console code pages differ.
  return [
    "$ErrorActionPreference = 'Stop'",
    `function Read-StationBirth { ${windowsBirthStatements(pid).join('; ')} }`,
    '$before = Read-StationBirth',
    `$p = [System.Diagnostics.Process]::GetProcessById(${pid}); try { $image = $p.MainModule.FileName } finally { $p.Dispose() }`,
    '$after = Read-StationBirth',
    'if ($before -ne $after) { exit 3 }',
    '$before',
    '[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($image))',
  ].join('; ');
}

/** Canonical Base64 of valid UTF-8 only; anything else is null. */
function decodeStrictBase64Utf8(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value))
    return null;
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) return null;
  try {
    // ignoreBOM keeps a leading BOM in the text, so it fails the path check
    // instead of being stripped into a second spelling of the same path.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    return null;
  }
}

/**
 * A Windows process's start time and executable image, read together: the
 * identity Station's lifecycle records for its server and UI children and
 * checks before it signals one (#2675). The start time has the same format
 * as `lookupProcessBirthFingerprint`'s Windows birth. Null on any failure
 * (no such process, access refused, timeout, unexpected output); callers
 * fail closed on null.
 */
export function lookupWindowsProcessImageIdentity(pid, dependencies = {}) {
  if (!Number.isInteger(pid) || pid < 1) return null;
  const exec = dependencies.exec ?? execFileSync;
  const timeoutMs =
    dependencies.timeoutMs ?? WINDOWS_PROCESS_IMAGE_IDENTITY_TIMEOUT_MS;
  let command;
  try {
    command = windowsSystemUtilityPath('powershell', dependencies.env);
  } catch {
    return null;
  }
  let output;
  try {
    output = exec(
      command,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        windowsImageIdentityCommand(pid),
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        env: probeEnvironment(),
      },
    );
  } catch (error) {
    recordProbeFailure(pid, command, describeProbeError(error, timeoutMs));
    return null;
  }
  const lines = String(output ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const [birth, encodedImage] = lines;
  const image = decodeStrictBase64Utf8(encodedImage);
  if (
    lines.length !== 2 ||
    !isWindowsRoundTripUtcIso(birth) ||
    image === null ||
    !win32.isAbsolute(image)
  ) {
    recordProbeFailure(
      pid,
      command,
      `printed no start time and image: ${clipSnippet(output)}`,
    );
    return null;
  }
  return { birth, image };
}

/**
 * Name the probe `lookupProcessBirthFingerprint` runs by default on this
 * platform, so a caller that must fail closed on a null birth can say which
 * lookup produced nothing (#2675) instead of only that one was required.
 */
export function describeProcessBirthProbe(
  platform = process.platform,
  env = process.env,
) {
  if (platform === 'win32') {
    try {
      return `Windows PowerShell probe (${windowsSystemUtilityPath('powershell', env)})`;
    } catch (error) {
      return `Windows PowerShell probe (${error?.message ?? error})`;
    }
  }
  if (platform === 'linux') return '/proc/<pid>/stat probe';
  if (bundledMacProcessBirthProbe(platform))
    return 'bundled macOS process birth probe';
  return '`ps -o lstart=` probe';
}

function bundledMacProcessBirthProbe(platform) {
  if (
    platform !== 'darwin' ||
    !process.execPath.endsWith('.app/Contents/MacOS/station-node')
  )
    return null;
  const path = join(dirname(process.execPath), 'station-process-birth');
  return existsSync(path) ? path : null;
}

function posixBirthInvocation(pid, platform) {
  const bundledProbe = bundledMacProcessBirthProbe(platform);
  return bundledProbe
    ? [bundledProbe, [String(pid)]]
    : ['ps', ['-o', 'lstart=', '-p', String(pid)]];
}

/**
 * Does a recorded birth fingerprint PROVE this pid was reused?
 *
 * The single comparison seam for every birth-aware liveness check. Fail-open
 * by construction: `lookupProcessBirthFingerprint` returns NULL on any
 * failure (probe error, timeout, empty output) — it never returns undefined —
 * so callers comparing against `undefined` were fail-CLOSED: a transient `ps`
 * timeout under load read a LIVE instance as pid-reused. Absence of proof of
 * reuse is not proof of reuse.
 */
export function birthProvesReuse(recordedBirth, pid, dependencies = {}) {
  if (typeof recordedBirth !== 'string' || recordedBirth.length === 0)
    return false;
  const observed = lookupProcessBirthFingerprint(pid, dependencies);
  if (observed == null) return false;
  return observed !== recordedBirth;
}

/**
 * TTL for the pid → birth-fingerprint cache (#2646). Deliberately short: the
 * only way a cached fingerprint can be WRONG is a pid being recycled within
 * the TTL — which is the exact race the fingerprint exists to close, already
 * bounded on macOS by `ps -o lstart=`'s 1-second resolution (see the #1863
 * note above `lookupProcessBirthFingerprint`). The lock code additionally
 * re-probes with `fresh: true` before acting on any cached MISMATCH, so a
 * stale cache entry can only ever bias toward "owner still alive" (fail-safe:
 * no reclaim), never toward reclaiming a live owner's lock.
 */
export const PROCESS_BIRTH_FINGERPRINT_CACHE_TTL_MS = 2_000;

function aliveState(pid, kill = process.kill, platform = process.platform) {
  try {
    kill(pid, 0);
    return 'alive';
  } catch (error) {
    // Only ESRCH proves absence. On POSIX, EPERM proves the pid EXISTS but
    // belongs to another user, so it is alive for identity purposes: the
    // birth lookup still decides whether it is the recorded owner or a reused
    // pid (#3563). Windows reports EPERM for elevated, other-user and service
    // processes, where the birth read has not been proven by a real
    // non-elevated caller, so it stays ambiguous there. Every other probe
    // failure stays ambiguous, never authorization to reclaim an owner.
    if (error?.code === 'ESRCH') return 'dead';
    return error?.code === 'EPERM' && platform !== 'win32'
      ? 'alive'
      : 'unavailable';
  }
}

/**
 * Resolve a process birth fingerprint for reuse detection.
 *
 * station#1863 M5 disclosure (macOS): `ps -o lstart=` reports a start time
 * at 1-SECOND resolution. Two processes born in the same calendar second that
 * share a recycled pid produce an IDENTICAL fingerprint, so the reuse detector
 * cannot distinguish them. This is narrow (requires a pid recycle within the
 * same second) and not closable without a pidfd-equivalent on macOS, but it
 * means the fingerprint is a strong signal, not a cryptographic guarantee.
 * Linux (`/proc/<pid>/stat` field 22 + boot_id) does not have this limit.
 */
export function lookupProcessBirthFingerprint(pid, dependencies = {}) {
  const {
    platform = process.platform,
    exec = execFileSync,
    readFile = readFileSync,
    timeoutMs,
  } = dependencies;
  try {
    if (platform === 'win32') {
      return windowsCreationDateFingerprint(
        pid,
        exec,
        timeoutMs,
        dependencies.windowsShell,
        dependencies.env,
        dependencies.fileExists,
        dependencies,
      );
    }
    if (platform === 'linux') {
      return linuxBirthFingerprint(
        readFile(`/proc/${pid}/stat`, 'utf8'),
        readFile(LINUX_BOOT_ID_PATH, 'utf8'),
      );
    }
    const [command, args] = posixBirthInvocation(pid, platform);
    return (
      exec(command, args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        timeout: timeoutMs ?? PROCESS_BIRTH_FINGERPRINT_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        // LC_ALL=C + TZ=UTC: `lstart` output is locale-shaped AND
        // timezone-shaped ("Mon Aug 17 07:25" under TZ=local vs "13:25" under
        // TZ=UTC — both probed live on the same process). A writer and reader
        // under different env (terminal vs launchd vs container, routinely)
        // would mismatch the SAME live process and read it as pid reuse.
        // Both pinned; only with both is the fingerprint a property of the
        // process rather than of who asked. (Review caught that the first
        // version pinned locale, claimed the property, and left TZ — the
        // claim-without-derivation defect, inside the comment written to
        // close it.)
        env: probeEnvironment({ LC_ALL: 'C', TZ: 'UTC' }),
      }).trim() || null
    );
  } catch {
    return null;
  }
}

function defaultExecFileAsync(command, args, options) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(command, args, options, (error, stdout, stderr) => {
      if (error) {
        // callback execFile hands stderr separately; keep it for diagnostics.
        if (stderr && error.stderr === undefined) error.stderr = stderr;
        rejectPromise(error);
      } else resolvePromise(stdout);
    });
  });
}

const LINUX_BOOT_ID_PATH = '/proc/sys/kernel/random/boot_id';
let linuxBootId;

function linuxBirthFingerprint(stat, bootId) {
  const commandEnd = stat.lastIndexOf(')');
  if (commandEnd < 2) return null;
  const startTime = stat
    .slice(commandEnd + 1)
    .trim()
    .split(/\s+/)[19];
  const boot = bootId.trim();
  if (!/^\d+$/.test(startTime ?? '') || !boot) return null;
  return `linux:${boot}:${startTime}`;
}

function readLinuxBootId() {
  return (linuxBootId ??= readFileAsync(LINUX_BOOT_ID_PATH, 'utf8').catch(
    (error) => {
      linuxBootId = undefined;
      throw error;
    },
  ));
}

/**
 * Async twin of `lookupProcessBirthFingerprint` (#2646): identical platform
 * probes and identical null semantics, but the child-process probe uses the
 * callback `execFile` so a caller on the server's event loop is not blocked
 * for up to `PROCESS_BIRTH_FINGERPRINT_TIMEOUT_MS` per lookup. Linux reads
 * procfs asynchronously and reuses the boot ID for the life of the process.
 */
export async function lookupProcessBirthFingerprintAsync(
  pid,
  dependencies = {},
) {
  const {
    platform = process.platform,
    exec = defaultExecFileAsync,
    readFile,
    timeoutMs,
  } = dependencies;
  try {
    if (platform === 'win32') {
      return await windowsCreationDateFingerprintAsync(
        pid,
        exec,
        timeoutMs,
        dependencies.windowsShell,
        dependencies.env,
        dependencies.fileExists,
        dependencies,
      );
    }
    if (platform === 'linux') {
      const [stat, bootId] = await Promise.all([
        (readFile ?? readFileAsync)(`/proc/${pid}/stat`, 'utf8'),
        readFile ? readFile(LINUX_BOOT_ID_PATH, 'utf8') : readLinuxBootId(),
      ]);
      return linuxBirthFingerprint(stat, bootId);
    }
    const [command, args] = posixBirthInvocation(pid, platform);
    const stdout = await exec(command, args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: timeoutMs ?? PROCESS_BIRTH_FINGERPRINT_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      // LC_ALL=C + TZ=UTC — same pinning as the sync path; see there.
      env: probeEnvironment({ LC_ALL: 'C', TZ: 'UTC' }),
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

// pid → { birth, expiresAt }. Shared by the sync and async cached lookups so
// a fingerprint resolved on either path serves both. Only NON-NULL results
// are cached: a null is ambiguous (dead pid vs. a `ps` deadline miss under
// load, #1057) and callers deliberately retry it.
const birthFingerprintCache = new Map();
// probe key (pid + budget + shell) → in-flight Promise, so N concurrent async
// probes for one pid spawn one child process instead of N. The budget is part
// of the key so an own-pid lookup on the long cold-start budget never joins a
// short arbitrary-pid probe and inherits its 1.5s timeout (#2675).
const birthFingerprintInFlight = new Map();
// This process's own birth, once observed (#2675). A running process's start
// time is immutable, so after one success the own-pid path never re-probes —
// not after the TTL, and not for `fresh` (fresh exists to re-confirm ANOTHER
// owner's mismatch; our own birth cannot have changed). This is what bounds
// the Windows cold-start schedule to one successful run per process.
let ownBirth = null;

/** Test seam: drop every cached fingerprint and in-flight probe. */
export function clearProcessBirthFingerprintCache() {
  birthFingerprintCache.clear();
  birthFingerprintInFlight.clear();
  ownBirth = null;
}

function readBirthCache(pid, now) {
  const hit = birthFingerprintCache.get(pid);
  if (hit && hit.expiresAt > now) return hit.birth;
  return undefined;
}

// Stamp with the time the probe FINISHED: a probe slower than the TTL (a cold
// Windows PowerShell start) stamped with its start time is cached expired.
function storeBirthCache(pid, birth, finishedAt, ttlMs) {
  if (birth) {
    birthFingerprintCache.set(pid, { birth, expiresAt: finishedAt + ttlMs });
    if (pid === process.pid) ownBirth = birth;
  } else birthFingerprintCache.delete(pid);
}

function inFlightKey(pid, dependencies) {
  return `${pid}|${dependencies.timeoutMs ?? ''}|${dependencies.windowsShell ?? ''}`;
}

/**
 * TTL-cached `lookupProcessBirthFingerprint` (#2646): a contested lock
 * acquisition performs several liveness checks per retry iteration per claim,
 * and each one used to spawn `ps`/PowerShell synchronously on the server's
 * event loop. Pass `fresh: true` to bypass (and refresh) the cache — the lock
 * code does this before treating a cached MISMATCH as a dead owner, so cache
 * staleness can never cause a live owner's lock to be reclaimed.
 *
 * Injection caveat: results land in the ONE module-global cache regardless of
 * which `dependencies` produced them — an injected `exec`/`platform` result
 * for a pid is served back to later callers using the real probes (and vice
 * versa) within the TTL, and for `process.pid` for the life of the process
 * (see `ownBirth`). Test seams must use disjoint pids or clear the cache.
 */
export function lookupProcessBirthFingerprintCached(pid, dependencies = {}) {
  if (pid === process.pid && ownBirth) return ownBirth;
  const clock = dependencies.now ?? Date.now;
  const ttlMs = dependencies.ttlMs ?? PROCESS_BIRTH_FINGERPRINT_CACHE_TTL_MS;
  if (!dependencies.fresh) {
    const cached = readBirthCache(pid, clock());
    if (cached !== undefined) return cached;
  }
  const birth = lookupProcessBirthFingerprint(pid, dependencies);
  storeBirthCache(pid, birth, clock(), ttlMs);
  return birth;
}

/** Async twin of `lookupProcessBirthFingerprintCached`; same cache, same TTL. */
export function lookupProcessBirthFingerprintCachedAsync(
  pid,
  dependencies = {},
) {
  if (pid === process.pid && ownBirth) return Promise.resolve(ownBirth);
  const now = (dependencies.now ?? Date.now)();
  const ttlMs = dependencies.ttlMs ?? PROCESS_BIRTH_FINGERPRINT_CACHE_TTL_MS;
  const key = inFlightKey(pid, dependencies);
  if (!dependencies.fresh) {
    const cached = readBirthCache(pid, now);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = birthFingerprintInFlight.get(key);
    if (pending) return pending;
  }
  const probe = lookupProcessBirthFingerprintAsync(pid, dependencies)
    .then((birth) => {
      storeBirthCache(pid, birth, (dependencies.now ?? Date.now)(), ttlMs);
      return birth;
    })
    .finally(() => {
      if (birthFingerprintInFlight.get(key) === probe) {
        birthFingerprintInFlight.delete(key);
      }
    });
  if (!dependencies.fresh) birthFingerprintInFlight.set(key, probe);
  return probe;
}

/**
 * A three-way exact process probe. In particular, a live Windows PID whose
 * round-trip UTC process creation time cannot be read is unavailable, never dead:
 * callers must retain the fence rather than reclaiming a possibly-live owner.
 * Off Windows, a pid that answers signal 0 with EPERM is still looked up:
 * `exact` with a different birth proves reuse, and only an unreadable birth
 * stays `unavailable` (#3563). On Windows EPERM stays `unavailable`. `exact`
 * is not permission to signal the pid.
 */
function probeExactProcessIdentityOnce(pid, dependencies) {
  if (!Number.isInteger(pid) || pid < 1) return { state: 'dead' };
  const alive =
    dependencies.alive ??
    ((candidate) =>
      aliveState(candidate, dependencies.kill, dependencies.platform));
  const liveness = alive(pid);
  if (liveness === 'dead') return { state: 'dead' };
  if (liveness !== 'alive') return { state: 'unavailable' };
  const lookup =
    dependencies.lookup ??
    dependencies.ownLookup ??
    lookupProcessBirthFingerprint;
  const birth = dependencies.lookup ? lookup(pid) : lookup(pid, dependencies);
  if (!birth) return { state: 'unavailable' };
  return { state: 'exact', identity: { pid, start: birth } };
}

/** True for an uninjected question a process asks about itself. */
function asksAboutItself(pid, dependencies) {
  return pid === process.pid && Object.keys(dependencies).length === 0;
}

/**
 * Observe an arbitrary process once. Claimant/reclaim decisions deliberately
 * do not retry: an unavailable birth must retain the existing fence rather
 * than spend more synchronous probe time while deciding whether to take it.
 * Once this process knows its own birth, a question about itself starts no
 * child process.
 */
export function probeExactProcessIdentity(pid, dependencies = {}) {
  if (ownBirth && asksAboutItself(pid, dependencies))
    return { state: 'exact', identity: { pid, start: ownBirth } };
  return probeExactProcessIdentityOnce(pid, dependencies);
}

/**
 * The own-process birth probe schedule (#2675): one attempt list shared by
 * `resolveOwnProcessIdentity` and the lifecycle lock's own-pid lookup, so both
 * give a cold Windows PowerShell start the same long budget. Arbitrary-pid
 * (claimant/reclaim) probes keep the short default timeout.
 *
 * Windows: a legacy PowerShell startup failure should not consume both
 * attempts on the same host, so the retry uses PowerShell 7, which reads the
 * identical direct handle and emits the same normalized timestamp. Attempt 0
 * uses the default absolute Windows PowerShell path; the retry's `pwsh.exe`
 * resolves to %ProgramFiles%\PowerShell\7 when installed there, else PATH. Off Windows, a null for
 * our own live pid is a `ps` that missed its fixed short timeout under load.
 */
export function ownProcessBirthProbeSchedule(platform = process.platform) {
  if (platform === 'win32') {
    return {
      retryDelayMs: WINDOWS_OWN_PROCESS_BIRTH_RETRY_DELAY_MS,
      attempts: [
        {
          timeoutMs: WINDOWS_OWN_PROCESS_BIRTH_FIRST_TIMEOUT_MS,
          windowsShell: undefined,
        },
        {
          timeoutMs: WINDOWS_OWN_PROCESS_BIRTH_RETRY_TIMEOUT_MS,
          windowsShell: WINDOWS_POWERSHELL_7,
        },
      ],
    };
  }
  return {
    retryDelayMs: POSIX_OWN_PROCESS_BIRTH_RETRY_DELAY_MS,
    attempts: POSIX_OWN_PROCESS_BIRTH_TIMEOUTS_MS.map((timeoutMs) => ({
      timeoutMs,
      windowsShell: undefined,
    })),
  };
}

/**
 * Resolve this coordinator's own process identity before it publishes a new
 * lease. The same direct handle authority is used for owner publication and
 * later claimant/reclaim comparison; no PID-only or timing fallback exists.
 */
export function resolveOwnProcessIdentity(pid, dependencies = {}) {
  const platform = dependencies.platform ?? process.platform;
  const schedule = ownProcessBirthProbeSchedule(platform);
  const attempts = schedule.attempts.length;
  const retryDelayMs = dependencies.retryDelayMs ?? schedule.retryDelayMs;
  const deadlineMs =
    dependencies.deadlineMs ??
    schedule.attempts.reduce(
      (sum, { timeoutMs }) => sum + timeoutMs,
      retryDelayMs * (attempts - 1),
    );
  // Found once, it is remembered for the life of this process.
  const lookup =
    dependencies.lookup || dependencies.exec || dependencies.platform
      ? undefined
      : lookupProcessBirthFingerprintCached;
  const now = dependencies.now ?? Date.now;
  const wait =
    dependencies.wait ??
    ((milliseconds) =>
      Atomics.wait(
        new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)),
        0,
        0,
        milliseconds,
      ));
  const startedAt = now();

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const remainingMs =
      attempt === 0 ? deadlineMs : deadlineMs - (now() - startedAt);
    if (remainingMs <= 0) break;
    const step = schedule.attempts[attempt];
    const scheduledTimeoutMs = dependencies.timeoutMs ?? step.timeoutMs;
    dependencies.onAttempt?.(attempt + 1);
    const probe = probeExactProcessIdentityOnce(pid, {
      ...dependencies,
      windowsShell: step.windowsShell,
      timeoutMs: Math.min(scheduledTimeoutMs, remainingMs),
      ownLookup: lookup,
    });
    if (probe.state !== 'unavailable' || attempt === attempts - 1) {
      return probe;
    }
    // This path observes only the coordinator's own still-running process.
    // Retrying the same direct process-handle authority survives a transient
    // PowerShell startup timeout without ever publishing PID-only ownership.
    const remainingAfterProbeMs = deadlineMs - (now() - startedAt);
    if (remainingAfterProbeMs <= 0) break;
    wait(Math.min(retryDelayMs, remainingAfterProbeMs));
  }

  return { state: 'unavailable' };
}

/**
 * The identity a process records as the owner of its work. A question about
 * itself gets the patient schedule of `resolveOwnProcessIdentity`: one short
 * miss on a busy computer would otherwise leave that owner without a birth
 * until the next restart, and Station then refused every app installation.
 * Station's start lock asks first and Station does not start without an
 * answer, so inside a running Station this only reads the remembered one.
 */
export function exactProcessIdentity(pid, dependencies = {}) {
  const probe = asksAboutItself(pid, dependencies)
    ? resolveOwnProcessIdentity(pid)
    : probeExactProcessIdentity(pid, dependencies);
  return probe.state === 'exact' ? probe.identity : null;
}

/**
 * Async twin of `probeExactProcessIdentity` (station#3441 MEDIUM-2): identical
 * three-state result and identical `alive`-then-`birth` composition, but the
 * birth-fingerprint half runs through `lookupProcessBirthFingerprintAsync` so
 * a caller on the server's event loop is not blocked by the child-process
 * probe. The `alive` half stays a synchronous `kill(pid, 0)` either way — it
 * is a signal check, not a child process, and is not the blocking cost this
 * exists to remove.
 */
export async function probeExactProcessIdentityAsync(pid, dependencies = {}) {
  if (ownBirth && asksAboutItself(pid, dependencies))
    return { state: 'exact', identity: { pid, start: ownBirth } };
  if (!Number.isInteger(pid) || pid < 1) return { state: 'dead' };
  const alive =
    dependencies.alive ??
    ((candidate) =>
      aliveState(candidate, dependencies.kill, dependencies.platform));
  const liveness = alive(pid);
  if (liveness === 'dead') return { state: 'dead' };
  if (liveness !== 'alive') return { state: 'unavailable' };
  const birth = await (
    dependencies.lookup ?? lookupProcessBirthFingerprintAsync
  )(pid);
  if (!birth) return { state: 'unavailable' };
  return { state: 'exact', identity: { pid, start: birth } };
}

// `ps -o lstart=` under LC_ALL=C + TZ=UTC, e.g. "Sun Oct  4 20:41:31 2026".
const LSTART_BIRTH =
  /^(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) +([1-9]|[12]\d|3[01]) ([01]\d|2[0-3]):([0-5]\d):([0-5]\d) (\d{4})$/;
const LSTART_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
// `/proc/<pid>/stat` start time (clock ticks since boot) under a boot id.
const LINUX_BOOT_ID = /^[0-9a-f-]+$/;
const LINUX_BIRTH = /^linux:([0-9a-f-]+):(\d+)$/;

/**
 * Parse a POSIX birth fingerprint from `lookupProcessBirthFingerprint` into a
 * comparable instant: `{ boot, ticks }` on Linux (ticks only order within one
 * boot), `{ boot: null, epochMs }` from `ps -o lstart=` (1-second resolution).
 * Anything else, including the Windows format, is null.
 */
function parsePosixBirth(fingerprint) {
  if (typeof fingerprint !== 'string') return null;
  const linux = LINUX_BIRTH.exec(fingerprint);
  if (linux) return { boot: linux[1], ticks: BigInt(linux[2]) };
  const lstart = LSTART_BIRTH.exec(fingerprint);
  if (!lstart) return null;
  const epochMs = Date.UTC(
    Number(lstart[6]),
    LSTART_MONTHS.indexOf(lstart[1]),
    Number(lstart[2]),
    Number(lstart[3]),
    Number(lstart[4]),
    Number(lstart[5]),
  );
  return Number.isFinite(epochMs) ? { boot: null, epochMs } : null;
}

/**
 * Was the process with this birth fingerprint born before the host's current
 * boot? True means nothing it started can still be running. Linux compares
 * the fingerprint's boot id with `/proc/sys/kernel/random/boot_id`; the
 * `lstart` form compares against `sysctl -n kern.boottime` (whole seconds,
 * since `lstart` has no finer resolution). Null when the fingerprint or the
 * boot clock cannot be read: the caller must not treat that as either answer.
 */
export function processBirthPredatesCurrentBoot(
  fingerprint,
  dependencies = {},
) {
  const {
    platform = process.platform,
    exec = execFileSync,
    readFile = readFileSync,
  } = dependencies;
  const birth = parsePosixBirth(fingerprint);
  if (!birth || platform === 'win32') return null;
  try {
    if ('ticks' in birth) {
      if (platform !== 'linux') return null;
      const bootId = readFile('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      if (!LINUX_BOOT_ID.test(bootId)) return null;
      return birth.boot !== bootId;
    }
    if (platform === 'linux') return null;
    const output = exec('sysctl', ['-n', 'kern.boottime'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: PROCESS_BIRTH_FINGERPRINT_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      env: probeEnvironment({ LC_ALL: 'C' }),
    });
    const match = /^\{ sec = (\d+), usec = \d+ \}/.exec(String(output).trim());
    if (!match) return null;
    return birth.epochMs < Number(match[1]) * 1000;
  } catch {
    return null;
  }
}
