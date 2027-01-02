import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { Prerequisite } from '@kontourai/station-contracts/tool';
import { execFileChildWorkload as execFile } from '@kontourai/station-shared/child-workload';
import { windowsSystemUtilityPath } from '@kontourai/station-shared/windows-system-utility';
import { allowedEnvironment } from '../../services/engines/installer-environment.js';
import { ensureEngineSpawnTmpDir } from '../../services/infra/engine-spawn-tmpdir.js';
import { stationToolFolders } from '../../services/setup/station-tools.js';
import {
  defaultTerminalShell,
  terminalShellInstalled,
} from '../../services/terminal/terminal-shells.js';
import { throwIfAborted } from '../../utils/bounded-async.js';
import { scrubBootInternalSecrets } from '../../utils/child-process-environment.js';
import { expandTilde } from '../../utils/paths.js';
import { currentNpmPrefix, npmPrefixBinDirectory } from './npm-prefix.js';
import { shareCliProbe } from './shared-cli-probe.js';
import { cliInvocation } from './windows-cli-invocation.js';

const CLI_PROBE_TIMEOUT_MS = 10_000;
/**
 * How long an engine's program may take to say that it is there. Each reader
 * has its own, shorter patience; the program goes on meanwhile, so a slow one
 * counts once it answers instead of being stopped and asked anew for ever.
 */
const READINESS_PROBE_TIMEOUT_MS = 30_000;
const LOGIN_PATH_RESOLVE_TIMEOUT_MS = 5_000;

export type CliAuthState = 'authenticated' | 'unauthenticated' | 'unknown';
/** `silent`: the program said nothing in its time, so it may be asked again. */
type CliAuthAnswer = CliAuthState | 'silent';

export interface CliCommandResult {
  stdout: string;
  stderr: string;
  code: number | null;
  /** Set only when the probe was killed at its deadline; `stdout` is then partial. */
  timedOut?: true;
  /** Set only when output passed the `maxBuffer` bound and the child was killed; `stdout` is then partial. */
  outputTruncated?: true;
}

// archive#977: Station may run as a launchd/systemd service, which starts
// with a MINIMAL PATH -- not the users interactive-shell PATH. Tools like
// mise/nvm/asdf/direnv export PATH from .zshrc/.bashrc, which a shell only
// sources when INTERACTIVE (-i), not merely a login shell (-l) -- so an
// engine CLI the user installed and can run interactively (e.g. codex at
// /run/current-system/sw/bin/codex, a nix-darwin path, or a mise shim
// activated in .zshrc) then reports "missing" even though codex --version
// works fine in their shell.
//
// Set this to "1" to disable the login-shell/well-known-dir fallback and
// search only process.env.PATH (for hardened/pinned deployments that want
// exactly todays behavior).
const STATION_DISABLE_LOGIN_PATH_RESOLVE_ENV =
  'STATION_DISABLE_LOGIN_PATH_RESOLVE';

function isLoginPathResolveDisabled(): boolean {
  return process.env[STATION_DISABLE_LOGIN_PATH_RESOLVE_ENV] === '1';
}

function isWindows(): boolean {
  return platform() === 'win32';
}

function pathDelimiter(): string {
  return isWindows() ? ';' : ':';
}

function splitPath(pathValue: string): string[] {
  return pathValue.split(pathDelimiter()).filter(Boolean);
}

function dedupe(dirs: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    result.push(dir);
  }
  return result;
}

// Directories a users login shell commonly adds that a service-managed
// launch will not have -- only included when they actually exist, so a
// dead entry never bloats every PATH search. POSIX-only (mirrors the
// login-shell resolve itself; Windows keeps todays behavior unchanged).
//
// Exported unfiltered (#2663) so a test that needs "this CLI is nowhere" can
// check exactly the directories the search reads, not a hand-kept copy.
export function wellKnownInstallDirCandidates(): string[] {
  const prefix = currentNpmPrefix();
  const prefixBin = prefix
    ? [npmPrefixBinDirectory(prefix, process.platform)]
    : [];
  if (isWindows()) {
    // A native Claude Code lands in `%USERPROFILE%\.local\bin` and its
    // installer never adds that folder to Path; Node.js and npm's global
    // folder are where Get Node.js and `npm install -g` put theirs. The
    // process PATH is fixed when Station starts, so these are looked in
    // whether or not it names them.
    const profile = process.env.USERPROFILE ?? homedir();
    return [
      join(profile, '.local', 'bin'),
      ...(process.env.ProgramFiles
        ? [join(process.env.ProgramFiles, 'nodejs')]
        : []),
      ...(process.env.APPDATA ? [join(process.env.APPDATA, 'npm')] : []),
      ...prefixBin,
      ...stationToolFolders(),
    ];
  }
  const home = homedir();
  return [
    '/run/current-system/sw/bin',
    '/opt/homebrew/bin',
    '/usr/local/bin',
    `${home}/.local/bin`,
    `${home}/.opencode/bin`,
    `${home}/.kilo/bin`,
    `${home}/.nix-profile/bin`,
    `${home}/.local/share/mise/shims`,
    ...prefixBin,
    ...stationToolFolders(),
  ];
}

function wellKnownInstallDirs(): string[] {
  return wellKnownInstallDirCandidates().filter((dir) => {
    try {
      return existsSync(dir);
    } catch {
      return false;
    }
  });
}

// A shell run with -l (login) but not -i (interactive) does NOT source
// .zshrc/.bashrc -- only .zprofile/.zlogin. That is exactly where
// mise/nvm/asdf/direnv usually export PATH (e.g. mise's own
// `eval "$(mise activate zsh)"` line), so a login-only capture misses the
// PATH this fix exists to find. -i makes the spawned shell interactive so
// those files are sourced too -- at the cost of possible banner/prompt/
// rc-file stdout noise, which the sentinel wrapper below strips out.
export const LOGIN_PATH_START_SENTINEL = '__STATION_LOGIN_PATH_START_7f3a9c__';
export const LOGIN_PATH_END_SENTINEL = '__STATION_LOGIN_PATH_END_7f3a9c__';

// Extracts the PATH value strictly between the two sentinels, discarding
// any banner/prompt/rc-file noise an interactive shell may have written to
// stdout before or after it. Returns '' if either sentinel is missing (a
// shell that failed to run our printf at all) -- callers degrade to
// process.env.PATH alone exactly as on any other failure.
function extractSentinelValue(output: string): string {
  const start = output.indexOf(LOGIN_PATH_START_SENTINEL);
  const end = output.indexOf(LOGIN_PATH_END_SENTINEL);
  if (start === -1 || end === -1 || end < start) return '';
  return output.slice(start + LOGIN_PATH_START_SENTINEL.length, end).trim();
}

// Runs the users login shell INTERACTIVELY once to capture its real PATH
// (see the sentinel comment above for why -i, not just -l). Bounded by a
// timeout; NEVER throws -- any failure (missing shell, timeout, non-zero
// exit, sentinel not found) degrades to an empty string so callers fall
// back to process.env.PATH alone. POSIX-only: returns an empty string
// immediately on win32, where login-shell resolution is not meaningful and
// the existing PATH lookup stays untouched.
export async function resolveLoginShellPath(): Promise<string> {
  if (isWindows()) return '';
  const shell = defaultTerminalShell({
    platform: process.platform,
    env: { SHELL: process.env.SHELL },
    // A `SHELL` that is set is this person's choice, even a broken one.
    installed: (candidate) =>
      candidate === process.env.SHELL || terminalShellInstalled(candidate),
  })?.shell;
  if (!shell) return '';
  const script = `printf '${LOGIN_PATH_START_SENTINEL}%s${LOGIN_PATH_END_SENTINEL}' "$PATH"`;
  try {
    const { stdout } = await execFile(shell, ['-ic', script], {
      encoding: 'utf-8',
      timeout: LOGIN_PATH_RESOLVE_TIMEOUT_MS,
      // #2663: an INTERACTIVE shell ignores SIGTERM, Node's default kill
      // signal, so with it this timeout killed nothing and the capture
      // settled only when the shell chose to exit. Measured on macOS:
      // `zsh -ic` and `bash -ic` running an 8s command under a 1s timeout
      // settled at ~8s with SIGTERM and at ~1s with SIGKILL. Native-engine
      // adoption now awaits this capture, so the bound has to be real.
      //
      // Outside managed Linux service scopes, the deadline kills only the
      // shell; background work from its rc files can outlive it. The managed
      // launcher also reaps descendants after the shell exits.
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
    return extractSentinelValue(stdout);
  } catch {
    return '';
  }
}

// Resolved once per process lifetime on the hot path -- this is what makes an
// otherwise-expensive spawn-a-login-shell operation safe to call from
// findCliBinary. Only an explicit `recaptureLoginShellPath` refreshes it.
let cachedLoginPathPromise: Promise<string> | null = null;
let cachedLoginPathValue: string | null = null;
let lastLoginPathCaptureAt = 0;

function ensureLoginPathResolutionStarted(): Promise<string> {
  if (cachedLoginPathValue !== null) {
    return Promise.resolve(cachedLoginPathValue);
  }
  if (isLoginPathResolveDisabled()) {
    cachedLoginPathValue = '';
    return Promise.resolve(cachedLoginPathValue);
  }
  if (!cachedLoginPathPromise) {
    cachedLoginPathPromise = resolveLoginShellPath().then((resolved) => {
      cachedLoginPathValue = resolved;
      lastLoginPathCaptureAt = Date.now();
      return resolved;
    });
  }
  return cachedLoginPathPromise;
}

// The fewest milliseconds between two login-shell captures. An explicit
// re-check ("Check again" after installing an engine) can ask for a fresh
// capture, but each one runs the user's shell rc files, so a burst of
// requests shares one capture instead of spawning a shell per click.
const LOGIN_PATH_RECAPTURE_MIN_INTERVAL_MS = 10_000;
let recapturePromise: Promise<void> | null = null;

// Re-runs the login-shell PATH capture so a directory an installer added to
// the shell rc after Station started (e.g. ~/.opencode/bin) becomes
// searchable. Bounded by the capture's own timeout, rate-limited, joined while
// one is in flight, and never throws. A capture that fails or comes back empty
// keeps the PATH already held rather than dropping its directories.
//
// `now` is a test seam for the clock the rate limit compares against; it
// defaults to the time after any startup capture has settled.
//
// `fresh` is for the one caller whose answer is a "not installed" read taken
// against the PATH it just captured (the registry re-check). It reads the PATH
// again whatever the last capture's age, and says whether that read gave a
// usable PATH: `false` when the read failed, came back empty, or (on Windows)
// read only one of the machine and user Path, so the caller never certifies a
// miss from a PATH it only half saw or from the one it already held. A `signal`
// that has aborted by the time its turn comes stops the read before it starts.
// Each fresh call starts
// its own read after the one before it finishes, so none is answered by a
// sample taken before it arrived. Without `fresh` the minimum interval holds.
export function recaptureLoginShellPath(
  now?: number,
  options?: { fresh?: false },
): Promise<void>;
export function recaptureLoginShellPath(
  now: number | undefined,
  options: { fresh: true; signal?: AbortSignal },
): Promise<boolean>;
export function recaptureLoginShellPath(
  now?: number,
  options: { fresh?: boolean; signal?: AbortSignal } = {},
): Promise<unknown> {
  if (options.fresh) return recaptureFreshPath(now, options.signal);
  if (isLoginPathResolveDisabled()) return Promise.resolve();
  if (isWindows()) return recaptureWindowsPersistedPath(now);
  // Claimed synchronously, before any await, so every caller that arrives
  // while one is pending (including during the startup capture) joins it.
  if (recapturePromise) return recapturePromise;
  recapturePromise = (async () => {
    await ensureLoginPathResolutionStarted();
    const at = now ?? Date.now();
    if (at - lastLoginPathCaptureAt < LOGIN_PATH_RECAPTURE_MIN_INTERVAL_MS)
      return;
    const resolved = await resolveLoginShellPath();
    lastLoginPathCaptureAt = Math.max(at, Date.now());
    if (resolved) cachedLoginPathValue = resolved;
  })().finally(() => {
    recapturePromise = null;
  });
  return recapturePromise;
}

// The fresh reads in the order they were asked for. A caller that arrives
// while one runs waits for it and then starts a read of its own: that read may
// have begun before the caller's change, so it cannot answer for it.
let freshReads: Promise<unknown> = Promise.resolve();

function recaptureFreshPath(
  now?: number,
  signal?: AbortSignal,
): Promise<boolean> {
  // With login-path resolution switched off nothing reads a PATH to refresh,
  // and the PATH Station holds is the one it will use.
  if (isLoginPathResolveDisabled()) return Promise.resolve(true);
  const read = freshReads.then(async (): Promise<boolean> => {
    try {
      // The caller gave up while this read waited its turn: nobody will read
      // the answer, so no read starts.
      if (signal?.aborted) return false;
      // An ordinary capture that began earlier may hold a sample from before
      // the change; let it finish so it cannot overwrite this read.
      await recapturePromise;
      if (signal?.aborted) return false;
      if (!isWindows()) await ensureLoginPathResolutionStarted();
      if (signal?.aborted) return false;
      const resolved = isWindows()
        ? // A miss is certified from this read, so it must be the whole Path.
          await persistedPathReader({ complete: true })
        : await resolveLoginShellPath();
      // A read that names no directory (blank, or only separators) is not a
      // PATH Station could search, so a miss certified from it would be false.
      if (!hasUsablePathDirectory(resolved, isWindows() ? ';' : ':')) {
        return false;
      }
      lastLoginPathCaptureAt = Math.max(now ?? 0, Date.now());
      cachedLoginPathValue = resolved;
      return true;
    } catch {
      return false;
    }
  });
  freshReads = read;
  return read;
}

function hasUsablePathDirectory(
  value: string | null | undefined,
  separator: ';' | ':',
): boolean {
  return (value ?? '')
    .split(separator)
    .some((directory) => directory.trim() !== '');
}

// Windows fixes a process's PATH when it starts, so a program installed after
// Station started (Node.js from "Get Node.js", an npm global) is on the person's
// persisted Path but not on Station's. An explicit re-check reads the machine
// and user Path from the registry, the Windows twin of the login-shell capture
// above, and searches those folders too. Bounded, rate-limited, never throws.
type PersistedPathReader = (options?: {
  complete?: boolean;
}) => Promise<string>;
const REGISTRY_PATH_KEYS: readonly { key: string; user: boolean }[] = [
  {
    key: 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
    user: false,
  },
  { key: 'HKCU\\Environment', user: true },
];

/** The text `reg query` prints for a key and value, or throws as it failed. */
type RegistryQuery = (key: string) => Promise<string>;

const queryWindowsRegistry: RegistryQuery = async (key) => {
  // Windows' own, by its fixed place, with only what it needs to start.
  const reg = windowsSystemUtilityPath('reg', process.env);
  const { stdout } = await execFile(reg, ['query', key, '/v', 'Path'], {
    encoding: 'utf-8',
    env: allowedEnvironment('win32', process.env),
    timeout: LOGIN_PATH_RESOLVE_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    windowsHide: true,
  });
  return stdout;
};
let registryQuery: RegistryQuery = queryWindowsRegistry;

/** Test seam: what `reg query` answers for a key. Returns a restore function. */
export function setRegistryQueryForTest(query: RegistryQuery): () => void {
  const previous = registryQuery;
  registryQuery = query;
  return () => {
    registryQuery = previous;
  };
}

/** `reg query` says so when the key or its Path value simply is not there. */
function registryValueIsAbsent(error: unknown): boolean {
  const detail = error as { stderr?: unknown; message?: unknown } | null;
  return /unable to find the specified registry key or value/i.test(
    `${String(detail?.stderr ?? '')} ${String(detail?.message ?? '')}`,
  );
}

/**
 * The machine and user Path joined. A read that must be `complete` (a fresh
 * one, which certifies a miss) throws unless both were read: the machine Path
 * must be there, and the user Path is either read or genuinely absent. A
 * denied, timed-out or unparseable query is not an absent one. The ordinary
 * cached read stays best-effort: a key that cannot be read leaves the other
 * to speak.
 */
async function readWindowsPersistedPath(
  options: { complete?: boolean } = {},
): Promise<string> {
  const parts: string[] = [];
  let complete = true;
  for (const { key, user } of REGISTRY_PATH_KEYS) {
    try {
      const stdout = await registryQuery(key);
      // Blanks stay on their own line: a Path value with nothing after the
      // type must not read the next line as its value.
      const match =
        /^[ \t]*Path[ \t]+REG_(?:EXPAND_)?SZ(?:[ \t]+(.*))?$/im.exec(stdout);
      if (match) {
        const value = (match[1] ?? '').trim();
        const usable = hasUsablePathDirectory(value, ';');
        if (usable) parts.push(value);
        // A machine Path that names no directory is a failed read, never an
        // empty one; a user Path may be blank while the machine Path speaks.
        if (!user && !usable) complete = false;
      } else complete = false;
    } catch (error) {
      if (!(user && registryValueIsAbsent(error))) complete = false;
    }
  }
  if (options.complete && !complete) {
    throw new Error('The persisted Path could not be read in full.');
  }
  const joined = parts.join(';');
  return joined.replace(/%([^%]+)%/g, (whole, name: string) => {
    const found = Object.entries(process.env).find(
      ([key]) => key.toUpperCase() === name.toUpperCase(),
    );
    return found?.[1] ?? whole;
  });
}

let persistedPathReader: PersistedPathReader = readWindowsPersistedPath;

/** Test seam: what the registry's Path reads as. Returns a restore function. */
export function setPersistedPathReaderForTest(
  reader: PersistedPathReader,
): () => void {
  const previous = persistedPathReader;
  persistedPathReader = reader;
  return () => {
    persistedPathReader = previous;
  };
}

function recaptureWindowsPersistedPath(now?: number): Promise<void> {
  if (recapturePromise) return recapturePromise;
  recapturePromise = (async () => {
    const at = now ?? Date.now();
    if (
      lastLoginPathCaptureAt !== 0 &&
      at - lastLoginPathCaptureAt < LOGIN_PATH_RECAPTURE_MIN_INTERVAL_MS
    )
      return;
    const resolved = await persistedPathReader();
    lastLoginPathCaptureAt = Math.max(at, Date.now());
    if (resolved) cachedLoginPathValue = resolved;
  })().finally(() => {
    recapturePromise = null;
  });
  return recapturePromise;
}

// The combined search-PATH directories: process.env.PATH first (so a
// pinned/hardened deployments own PATH always wins -- never displaced),
// then the resolved login-shell PATH (once available), then the
// well-known install-dir backstop. Deduped. process.env.PATH and the
// well-known dirs are always read live (never cached) so a caller that
// mutates process.env.PATH at runtime, or a test that stubs it, is
// reflected immediately; only the expensive login-shell spawn itself is
// cached.
function combinedPathDirs(): string[] {
  const processDirs = splitPath(process.env.PATH ?? '');
  if (isLoginPathResolveDisabled()) return dedupe(processDirs);
  const loginDirs = splitPath(cachedLoginPathValue ?? '');
  return dedupe([...processDirs, ...loginDirs, ...wellKnownInstallDirs()]);
}

// Resolve the fully combined PATH (as a single delimited string), awaiting
// login-shell resolution if it has not completed yet. Use from async call
// sites (the CLI prerequisite probe, subprocess spawn env) so a
// still-in-flight login-shell resolve cannot cause a false "missing"
// report or a spawn with an incomplete PATH.
export async function resolveAugmentedPath(): Promise<string> {
  await ensureLoginPathResolutionStarted();
  return combinedPathDirs().join(pathDelimiter());
}

// The combined PATH as it stands NOW, without awaiting a login-shell capture
// that is still in flight (it is started if it has not been). For the
// synchronous engine spawns (`codex-adapter-transport`, `muse-adapter`),
// whose binary was just resolved by the sync `findCliBinary` from these same
// directories: giving the child this PATH is what lets a
// `#!/usr/bin/env node` launcher found through them find its `node` (#2663).
// Async call sites use `augmentedSpawnEnv`, which awaits the capture.
//
// Until that capture lands (the first call in a process, or within ~5s of
// it), this is only the process PATH plus the existing well-known install
// dirs -- the same view the sync `findCliBinary` has at that moment, so the
// binary and its PATH still agree, but an interpreter reachable only through
// the interactive shell's PATH is not on it yet.
export function resolveAugmentedPathSync(): string {
  void ensureLoginPathResolutionStarted();
  return combinedPathDirs().join(pathDelimiter());
}

// process.env layered with the fully-resolved augmented PATH -- for
// passing to execFile/spawn calls that need the spawned process itself
// (not just Stations own PATH search) to see the login-shell PATH.
export async function augmentedSpawnEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
): Promise<NodeJS.ProcessEnv> {
  const combined = await resolveAugmentedPath();
  // archive#1908: every caller of this helper spawns (or PATH-probes) an
  // external engine binary -- claude-adapter.ts's Claude Agent SDK spawn,
  // acp-process.ts's ACP-connected engines (OpenCode, Kiro, ...), and this
  // module's own `runCliCommand` auth/version probes. Handing the child a
  // Station-owned TMPDIR (instead of leaving it to inherit the service's
  // ambient, unreaped tmp) is what makes `reapEngineSpawnTmpDir` able to
  // reclaim its self-extracted working files on a schedule Station controls.
  return scrubBootInternalSecrets({
    ...baseEnv,
    PATH: combined,
    TMPDIR: ensureEngineSpawnTmpDir(),
  });
}

// #4774: `augmentedSpawnEnv` without its two derived keys, for a read that
// needs only the inherited variables (the confinement preflight's credential
// check) and must not act: the PATH augmentation may spawn a login shell, and
// the Station TMPDIR is created on the spot. Scrubbed the same way, so every
// key but PATH and TMPDIR (left as inherited) matches what that helper
// returns.
export function inheritedSpawnEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return scrubBootInternalSecrets({ ...baseEnv });
}

/**
 * Answers the absolute-path case only, so both twins can share one answer
 * without either of them paying for PATH resolution it does not need.
 *
 * `undefined` means "not an absolute command, keep searching" -- distinct from
 * `null`, which means "absolute, and it is not there". Collapsing those two
 * into `null` is what would send an absolute miss back down the PATH search to
 * be answered by a same-named binary somewhere else.
 *
 * archive#766: a fully qualified command names the binary directly. Joining it
 * onto each PATH dir builds `/usr/bin//abs/path`, which never exists, so an
 * absolute command reported "missing" while the ACP spawn launched that same
 * path successfully -- detection and launch disagreeing about one string.
 * archive#3155: a `~/…` command is an absolute path in the shell's spelling.
 * Unexpanded it is not `isAbsolute`, so it fell through to the PATH search and
 * came back as "~/bin/agent not found on PATH" -- true of PATH, false about
 * the binary. Expanding first lets the absolute branch handle it.
 */
function resolveAbsoluteCommand(command: string): string | null | undefined {
  const direct = expandTilde(command);
  if (!isAbsolute(direct)) return undefined;
  return isRunnableFile(direct) ? direct : null;
}

/**
 * What `which` accepted and a bare `existsSync` did not check (#2663): a
 * directory, or on POSIX a file without an execute bit, "exists" and then
 * fails to spawn with EACCES. Rejecting it here also lets the search go on
 * to a runnable same-named binary later on the PATH instead of stopping at
 * the dead one. Windows has no execute bit, so there it is a file check.
 */
function isRunnableFile(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    if (!isWindows()) accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findCliBinary(command: string): string | null {
  // archive#977: lazy, not module-load-eager -- kicking this off on first
  // use (fire-and-forget; the returned promise never rejects) instead of
  // at import means a vitest suite that never calls findCliBinary/
  // resolveAugmentedPath never spawns a real shell just by importing this
  // module, while a real caller still gets it started before the first
  // search. The tradeoff: the very first call after process start can read
  // a cold cache (process.env.PATH + well-known dirs only) and report a
  // false "missing" for a login-shell-only tool; it self-heals on the next
  // call once resolution lands. Acceptable -- see the degrade-then-
  // self-heal test in cli-auth-login-path.test.ts.
  void ensureLoginPathResolutionStarted();
  return findCliBinaryWithoutLoginShell(command);
}

/**
 * The same answer as {@link findCliBinary} from what is already known: the
 * process PATH, the well-known install folders and a login-shell capture that
 * has already landed. It starts no capture, so a detect-only readiness read of
 * a turned-off engine runs no child process; a relative command found only
 * through the login shell reads as missing until something else has captured.
 */
function findCliBinaryWithoutLoginShell(command: string): string | null {
  const direct = resolveAbsoluteCommand(command);
  if (direct !== undefined) return direct;
  const suffixes = isWindows() ? ['.cmd', '.exe', '.bat', ''] : [''];
  for (const dir of combinedPathDirs()) {
    for (const suffix of suffixes) {
      const candidate = `${dir}/${command}${suffix}`;
      if (isRunnableFile(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * What to start for an engine's program, without a shell. Windows looks a bare
 * name up as `.exe` only, so an engine npm installed (`codex.cmd`) is "not
 * found" by the name it is typed with: the program {@link findCliBinary} finds
 * is started, through its launcher, as a chat starts it. Elsewhere the child's
 * own PATH answers for a bare name, as before.
 */
export function cliProgramInvocation(
  command: string,
  args: readonly string[],
): { command: string; args: string[] } {
  const program = isWindows() ? (findCliBinary(command) ?? command) : command;
  return cliInvocation(program, args);
}

// Async twin of findCliBinary. The only thing it adds is AWAITING the
// augmented-PATH resolution (including the login-shell PATH) instead of
// racing it -- use it from async call sites so a slow-to-resolve login shell
// cannot make a probe report a false "missing". Resolution itself, absolute
// and `~/…` commands included, is findCliBinary's; keeping one implementation
// is what guarantees the two answer identically.
export async function findCliBinaryAsync(
  command: string,
): Promise<string | null> {
  // An absolute command needs no PATH at all, so it must not wait on
  // login-shell resolution -- that is a `$SHELL -ic` spawn bounded at 5s, and
  // the caller here is the ACP process spawn (acp-process.ts), which is the
  // very path a fully qualified engine command takes. Awaiting first would
  // spend up to half the probe's per-phase deadline resolving a PATH this
  // command will never be looked up in.
  const direct = resolveAbsoluteCommand(command);
  if (direct !== undefined) return direct;
  await ensureLoginPathResolutionStarted();
  return findCliBinary(command);
}

/**
 * The shared, bounded read-only CLI probe: augmented spawn env, a
 * {@link CLI_PROBE_TIMEOUT_MS} ceiling, `windowsHide`. Exported (#1551) so an
 * adapter that needs the SAME observation the readiness probe already makes —
 * Claude's `claude --version`, which now decides whether Station launches the
 * installed CLI or the one bundled with the Agent SDK — can memoize one call
 * and hand it back to `buildCliRuntimePrerequisites` through `runCommand`,
 * rather than spawning the launcher a second time.
 */
export async function runCliCommand(
  command: string,
  args: string[],
  signal?: AbortSignal,
  /**
   * Per-connection env (station#2072) layered over the augmented env, so a
   * readiness probe sees the variables the engine is launched with. An
   * empty-string value masks the inherited one; TMPDIR stays Station's.
   */
  envOverlay?: Record<string, string>,
  /**
   * A tighter deadline or capture bound than the shared defaults (#3303).
   * `killSignal: 'SIGKILL'` makes the deadline real for a child that ignores
   * SIGTERM. Outside managed Linux service scopes it kills the direct child
   * only; a grandchild of a wrapper launcher (mise/npx) can outlive it.
   */
  bounds?: {
    timeoutMs?: number;
    maxBuffer?: number;
    killSignal?: NodeJS.Signals;
    /** The folder to run in, for a CLI whose answer depends on it. */
    cwd?: string;
    /**
     * Inherited variables the child must not see at all (an overlay can only
     * mask one with an empty value), e.g. an ambient key a profile run drops.
     */
    omitEnv?: readonly string[];
    /** All the child sees, in place of the inherited variables. */
    onlyEnv?: Readonly<Record<string, string>>;
  },
): Promise<CliCommandResult | null> {
  try {
    const augmented = await augmentedSpawnEnv(bounds?.onlyEnv);
    const env = envOverlay
      ? scrubBootInternalSecrets({
          ...augmented,
          ...envOverlay,
          TMPDIR: augmented.TMPDIR,
        })
      : { ...augmented };
    for (const key of bounds?.omitEnv ?? []) delete env[key];
    const invocation = cliProgramInvocation(command, args);
    const { stdout, stderr } = await execFile(
      invocation.command,
      invocation.args,
      {
        encoding: 'utf-8',
        // User-managed launchers may resolve the real CLI through mise/npx.
        // Keep the probe bounded, but allow that indirection to finish on a
        // cold cache (observed at ~6s on the media-server dogfood host).
        timeout: bounds?.timeoutMs ?? CLI_PROBE_TIMEOUT_MS,
        ...(bounds?.maxBuffer ? { maxBuffer: bounds.maxBuffer } : {}),
        ...(bounds?.killSignal ? { killSignal: bounds.killSignal } : {}),
        ...(bounds?.cwd ? { cwd: bounds.cwd } : {}),
        windowsHide: true,
        signal,
        env,
      },
    );
    return {
      stdout,
      stderr,
      code: 0,
    };
  } catch (error) {
    throwIfAborted(signal);
    if (error && typeof error === 'object') {
      const result = error as {
        stdout?: string;
        stderr?: string;
        code?: number | string | null;
        killed?: boolean;
      };
      // `execFile` kills the child for two reasons, told apart by the error
      // code: the deadline (code null) and the `maxBuffer` bound.
      const overflowed = result.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
      return {
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        code: typeof result.code === 'number' ? result.code : 1,
        ...(overflowed
          ? { outputTruncated: true as const }
          : result.killed === true
            ? { timedOut: true as const }
            : {}),
      };
    }
    return null;
  }
}

/**
 * {@link runCliCommand} for a readiness check, with one run shared by the
 * readers that ask for it together.
 */
export function runReadinessProbe(
  command: string,
  args: string[],
  signal?: AbortSignal,
  envOverlay?: Record<string, string>,
): Promise<CliCommandResult | null> {
  return shareCliProbe(
    (program, given, stop, env) =>
      runCliCommand(program, given, stop, env, {
        timeoutMs: READINESS_PROBE_TIMEOUT_MS,
      }),
    command,
    args,
    signal,
    envOverlay,
  );
}

function extractAuthBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const extracted = extractAuthBoolean(item);
      if (extracted !== undefined) return extracted;
    }
    return undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  for (const key of ['auth', 'authenticated', 'loggedIn', 'logged_in']) {
    const candidate = extractAuthBoolean(
      (value as Record<string, unknown>)[key],
    );
    if (candidate !== undefined) return candidate;
  }
  for (const nested of Object.values(value as Record<string, unknown>)) {
    const candidate = extractAuthBoolean(nested);
    if (candidate !== undefined) return candidate;
  }
  return undefined;
}

export function parseCliAuthState(
  result: CliCommandResult,
  command: string,
): CliAuthState {
  const lowerOutput = `${result.stdout}\n${result.stderr}`.toLowerCase();
  if (
    lowerOutput.includes('not logged in') ||
    lowerOutput.includes('login required') ||
    lowerOutput.includes('authentication required') ||
    lowerOutput.includes(`run \`${command} login\``) ||
    lowerOutput.includes(`run ${command} login`)
  ) {
    return 'unauthenticated';
  }

  const trimmed = result.stdout.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      const auth = extractAuthBoolean(parsed);
      if (auth === true) return 'authenticated';
      if (auth === false) return 'unauthenticated';
    } catch {
      // Fall through to exit-code heuristics.
    }
  }

  if (result.code === 0) {
    return 'authenticated';
  }

  return 'unknown';
}

export function cliAuthAnswer(
  result: CliCommandResult,
  command: string,
): CliAuthAnswer {
  return result.timedOut ? 'silent' : parseCliAuthState(result, command);
}

export async function buildCliRuntimePrerequisites(input: {
  command: string;
  /** Effective absolute path when the engine has an explicit program choice. */
  binaryPath?: string;
  programSource?: 'managed' | 'connection' | 'auto';
  displayName: string;
  versionArgs: string[];
  /** Ignored when `detectAuthState` is given. */
  authArgs?: string[];
  installStep: string;
  authStep: string;
  runCommand?: (
    command: string,
    args: string[],
    signal?: AbortSignal,
  ) => Promise<CliCommandResult | null>;
  /**
   * Resolves the CLI's absolute path. Injectable so an adapter's own
   * readiness derivation (e.g. muse's credential-store observation) can be
   * tested for the INSTALLED branch on a host where the CLI is absent — the
   * `!binary` early return below otherwise short-circuits every derivation,
   * which makes a passing "unauthenticated" assertion prove nothing.
   */
  findBinary?: (command: string) => string | null;
  detectAuthState?: () => Promise<CliAuthAnswer>;
  /**
   * Set when the runtime has no sign-in check at all, so `unknown` is the
   * expected answer rather than a failed check. The login row then says
   * sign-in is unverified, and is optional so it never gates a chat.
   */
  unverifiedAuthDescription?: string;
  /**
   * `managed`: Station installs and runs this engine's runtime, so it is not
   * a CLI the person installs. Absent: a command-line program.
   */
  runtime?: 'managed';
  /**
   * `station`: Station keeps this engine's sign-in (its host-auth vault), so
   * the row names Station's sign-in, not the program's own login.
   */
  signIn?: 'station';
  /**
   * Detect only: report whether the program is found, and never run it. The
   * `--version` and sign-in commands are skipped, and `detectAuthState` is not
   * called (it may run the program). The sign-in row comes from
   * `detectAuthStateFromFiles` when the adapter can answer from files alone;
   * absent, it reads "could not be verified".
   */
  detectOnly?: boolean;
  /** Used only with `detectOnly`: a sign-in answer that reads files and starts nothing. */
  detectAuthStateFromFiles?: () => Promise<CliAuthState>;
  signal?: AbortSignal;
}): Promise<Prerequisite[]> {
  throwIfAborted(input.signal);
  const lookupCommand = input.binaryPath ?? input.command;
  const binary = lookupCommand
    ? (
        input.findBinary ??
        (input.detectOnly ? findCliBinaryWithoutLoginShell : findCliBinary)
      )(lookupCommand)
    : null;
  const installStatus = binary ? 'installed' : 'missing';
  const program =
    input.runtime === 'managed'
      ? `${input.displayName} runtime`
      : `${input.displayName} CLI`;
  const signedInDescription =
    input.signIn === 'station'
      ? `Station holds a sign-in for ${input.displayName}.`
      : `${input.displayName} CLI credentials are present on this Station.`;
  const signedOutDescription =
    input.signIn === 'station'
      ? `Sign in to ${input.displayName} from its sign-in panel in Customize › Engines.`
      : `${input.displayName} CLI is not authenticated.`;
  const configuredProgram = input.programSource === 'connection';
  const description = configuredProgram
    ? binary
      ? `Station launches ${binary}, the program set for this engine.`
      : input.binaryPath
        ? `The program set for this engine isn't at ${input.binaryPath}.`
        : 'The program set for this engine needs a valid absolute path.'
    : `Required to launch the ${input.displayName} engine.`;
  const installStep = configuredProgram
    ? 'Change the program path in Customize › Engines.'
    : input.installStep;

  const prerequisites: Prerequisite[] = [
    {
      id: `${input.command}-cli`,
      name: program,
      description,
      status: installStatus,
      ...(binary ? { found: true } : {}),
      ...(binary && input.programSource && input.programSource !== 'managed'
        ? { programPath: binary }
        : {}),
      ...(configuredProgram ? { source: 'connection-override' } : {}),
      category: 'required',
      installGuide: {
        steps: [installStep],
      },
    },
  ];

  if (!binary) {
    prerequisites.push({
      id: `${input.command}-auth`,
      name: `${input.displayName} login`,
      description: `${program} must be installed before authentication can be verified.`,
      status: 'missing',
      category: 'required',
      installGuide: {
        steps: [installStep, input.authStep],
      },
    });
    return prerequisites;
  }

  const execute = input.runCommand ?? runReadinessProbe;
  // Version and authentication are independent, read-only probes. Running
  // them concurrently keeps slow user-managed CLI launchers from doubling
  // connection inventory latency. Some runtimes use the version command as
  // their capability probe, so reuse identical requests instead of
  // spawning the same launcher twice.
  //
  // Detect only: found on the path is all that is read, so nothing is run.
  const versionProbe: Promise<CliCommandResult | null> = input.detectOnly
    ? Promise.resolve({ stdout: '', stderr: '', code: 0 })
    : execute(binary, input.versionArgs, input.signal);
  const authFromFiles = input.detectOnly
    ? (input.detectAuthStateFromFiles ?? (async () => 'unknown' as const))
    : undefined;
  const authDetector = authFromFiles ?? input.detectAuthState;
  const authProbe = authDetector
    ? authDetector()
    : !input.authArgs
      ? Promise.resolve(null)
      : JSON.stringify(input.authArgs) === JSON.stringify(input.versionArgs)
        ? versionProbe
        : execute(binary, input.authArgs, input.signal);
  const [versionResult, authResult] = await Promise.all([
    versionProbe,
    authProbe,
  ]);
  if (versionResult?.timedOut) {
    // Silence is not a program that fails, whoever chose it: ask again.
    prerequisites[0] = {
      ...prerequisites[0],
      description: `${program} did not answer in time.`,
      status: 'error',
      reason: 'timed_out',
    };
    return prerequisites;
  }
  if (configuredProgram && versionResult?.code !== 0) {
    prerequisites[0] = {
      ...prerequisites[0],
      description: 'The program set for this engine failed to run.',
      status: 'error',
    };
    return prerequisites;
  }
  if (!versionResult) {
    prerequisites.push({
      id: `${input.command}-auth`,
      name: `${input.displayName} login`,
      description: `${program} readiness could not be verified safely.`,
      status: 'error',
      category: 'required',
      installGuide: {
        steps: [input.authStep],
      },
    });
    return prerequisites;
  }
  if (versionResult.code !== 0) {
    // The process completed and told us the installed CLI is not runnable.
    // Keep that genuine observation on the CLI prerequisite itself. Abort and
    // timeout paths reject above instead, so callers can retain an earlier
    // observation only when this probe produced no information.
    prerequisites[0] = {
      ...prerequisites[0],
      description: `${program} is installed but failed to run cleanly.`,
      status: 'error',
      installGuide: {
        steps: [
          `Run the installed program on the Station computer. Fix any errors and check again.`,
        ],
      },
    };
    return prerequisites;
  }

  const authState = authDetector
    ? (authResult as CliAuthAnswer)
    : authResult
      ? cliAuthAnswer(authResult as CliCommandResult, input.command)
      : 'unknown';

  // Detect only and no sign-in answer from files: Station has not asked, which
  // is not a sign-in problem. The row is optional, so it blocks nothing and
  // adds no sign-in remedy; the full check, once the engine is turned on, owns
  // the required row.
  if (authState === 'unknown' && input.detectOnly) {
    prerequisites.push({
      id: `${input.command}-auth`,
      name: `${input.displayName} login`,
      description: `Station checks the ${input.displayName} sign-in once this engine is turned on.`,
      status: 'error',
      category: 'optional',
    });
    return prerequisites;
  }

  if (authState === 'unknown' && input.unverifiedAuthDescription) {
    prerequisites.push({
      id: `${input.command}-auth`,
      name: `${input.displayName} login`,
      description: input.unverifiedAuthDescription,
      status: 'error',
      category: 'optional',
      installGuide: {
        steps: [input.authStep],
      },
    });
    return prerequisites;
  }

  prerequisites.push({
    id: `${input.command}-auth`,
    name: `${input.displayName} login`,
    description:
      authState === 'authenticated'
        ? signedInDescription
        : authState === 'unauthenticated'
          ? signedOutDescription
          : authState === 'silent'
            ? `${program} did not say in time whether it is signed in.`
            : `${program} authentication could not be verified safely.`,
    status:
      authState === 'authenticated'
        ? 'installed'
        : authState === 'unauthenticated'
          ? 'missing'
          : 'error',
    ...(authState === 'silent' ? { reason: 'timed_out' as const } : {}),
    category: 'required',
    installGuide: {
      steps: [input.authStep],
    },
  });

  return prerequisites;
}
