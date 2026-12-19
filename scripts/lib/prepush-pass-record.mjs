/**
 * The pre-push hook's pass record (#6676): a push whose checks already passed
 * is not made to pass them again when it is repeated unchanged.
 *
 * Why this exists: git opens the connection to the remote BEFORE it runs
 * `pre-push`, because the hook is handed the remote's refs. Every second the
 * hook spends queued for the host heavy-check slot, or running its checks, is
 * idle time on that connection. GitHub closes an SSH session left idle for
 * about six minutes (measured 2026-12-18: 361 s on an idle `git-receive-pack`
 * session with no keepalive), and git reports the hangup only after the hook
 * has passed. `--no-verify` is not allowed, so the retry used to queue and run
 * everything again, on a connection that could be dropped the same way.
 *
 * A client keepalive does prevent the hangup (measured the same day: sessions
 * with `ServerAliveInterval` 20 and 30 were still open after 1500 s), but the
 * hook cannot add one. The connection is already open when the hook starts,
 * and the only repository-scoped setting that would add a keepalive, a local
 * `core.sshCommand`, replaces a person's own ssh command and is a key Station
 * itself refuses to read a repository with
 * (`src-server/services/projects/git-repository-config.ts`). So the hook
 * makes the retry cheap instead. `--begin` runs before the first check and
 * `--record` after the last one.
 *
 * A record is reused only for the same push in the same state:
 *
 * - the same remote name and address, and the same ref lines git handed the
 *   hook (local ref and commit, remote ref and the commit the remote holds);
 * - the same HEAD, with no uncommitted change and no untracked file, so HEAD
 *   names every file a check read (the hook and its scripts included);
 * - the same commit behind the base ref the scoped checks compare against;
 * - the same Node version, platform and architecture;
 * - written less than `PASS_RECORD_MAX_AGE_MS` ago, which bounds what none of
 *   the above names (installed dependencies, ignored build output).
 *
 * A push that lands moves the remote ref, so its record never matches again.
 * Anything that cannot be established (a git failure, an unreadable or
 * malformed record, a changed tree) means "no record": every check runs.
 * Only a hook that reached its last line writes one.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSyncBounded } from './bounded-capture.mjs';
import { invokedDirectly } from './module-entry.mjs';

const RECORD_VERSION = 1;
const RECORD_FILE = 'station-prepush-pass.json';
/** What `--begin` prints, instead of a key, when the hook may stop. */
const PASS_REUSED = 'reused';
/**
 * A record is for repeating a push that just failed to land, not a cache of
 * old verdicts.
 */
export const PASS_RECORD_MAX_AGE_MS = 60 * 60_000;
/**
 * A hook that ran this long has probably outlived its SSH connection: GitHub
 * hung up at 361 s, and git opened the connection before the hook started.
 */
export const SSH_IDLE_WARNING_SECONDS = 300;

function runGit(args) {
  const result = spawnSyncBounded('git', ['--no-optional-locks', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return result.status === 0 && !result.error ? result.stdout : null;
}

/** Git's four-field ref lines, as the hook re-emits them. */
function parseRefLines(text) {
  return String(text)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * @param {{ remoteName: string, remoteUrl: string, refLines: readonly string[] }} push
 * @param {{ git?: (args: string[]) => string | null, env?: NodeJS.ProcessEnv }} [seams]
 * @returns {{ eligible: true, key: string, head: string } | { eligible: false, reason: string }}
 */
function passIdentity(
  { remoteName, remoteUrl, refLines },
  { git = runGit, env = process.env } = {},
) {
  if (
    refLines.length === 0 ||
    refLines.some((line) => line.split(/\s+/).length !== 4)
  )
    return {
      eligible: false,
      reason: 'git did not hand the hook its usual ref lines',
    };
  const head = git(['rev-parse', '--verify', 'HEAD^{commit}'])?.trim();
  const status = git([
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
  ]);
  if (!head || status === null)
    return {
      eligible: false,
      reason: "git could not report this checkout's state",
    };
  if (status !== '')
    return {
      eligible: false,
      reason: 'the working tree has uncommitted or untracked changes',
    };
  const baseRef = env.STATION_BASE_REF ?? 'origin/main';
  const base =
    git(['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`])?.trim() ??
    '';
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        RECORD_VERSION,
        remoteName,
        remoteUrl,
        refLines,
        head,
        baseRef,
        base,
        process.version,
        process.platform,
        process.arch,
      ]),
    )
    .digest('hex');
  return { eligible: true, key, head };
}

function recordPath(git) {
  const path = git(['rev-parse', '--git-path', RECORD_FILE])?.trim();
  return path ? resolve(path) : null;
}

/**
 * How long ago `key` passed, in milliseconds, or null when no usable record
 * says it did.
 */
function passRecordAge(
  key,
  { git = runGit, now = Date.now, read = readFileSync } = {},
) {
  const path = recordPath(git);
  if (!path) return null;
  let record;
  try {
    record = JSON.parse(read(path, 'utf8'));
  } catch {
    return null;
  }
  if (
    record?.version !== RECORD_VERSION ||
    record.key !== key ||
    !Number.isFinite(record.recordedAt)
  )
    return null;
  const age = now() - record.recordedAt;
  return age >= 0 && age < PASS_RECORD_MAX_AGE_MS ? age : null;
}

/** Complete content or none: the record is published with one rename. */
function writePassRecord({ key, head }, { git = runGit, now = Date.now } = {}) {
  const path = recordPath(git);
  if (!path) throw new Error('git did not name a path for the record');
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(
      temporary,
      `${JSON.stringify({ version: RECORD_VERSION, key, head, recordedAt: now() })}\n`,
    );
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** `ssh://`, `git+ssh://`, `ssh+git://` and the scp form `[user@]host:path`. */
export function isSshRemote(url) {
  const text = String(url);
  if (/^(?:ssh|git\+ssh|ssh\+git):\/\//i.test(text)) return true;
  // A scheme, a local path, or a Windows drive is not the scp form.
  if (text.includes('://') || /^[A-Za-z]:[\\/]/.test(text)) return false;
  return /^[^/\\:]+:/.test(text);
}

function formatDuration(seconds) {
  const whole = Math.max(0, Math.round(Number(seconds) || 0));
  if (whole < 60) return `${whole}s`;
  const minutes = Math.floor(whole / 60);
  return `${minutes}m ${whole % 60}s`;
}

const PREFIX = '[station pre-push]';

/**
 * Before the first check. Returns what the hook reads from stdout: `reused`
 * when it may stop, otherwise the key to hand back to `--record` (empty when
 * this push cannot be recorded).
 */
function beginPush(push, { log, ...seams } = {}) {
  const identity = passIdentity(push, seams);
  if (!identity.eligible) return '';
  const age = passRecordAge(identity.key, seams);
  if (age === null) return identity.key;
  log(
    `${PREFIX} these exact refs passed every check ${formatDuration(age / 1000)} ago, from this same clean checkout of ${identity.head.slice(0, 12)}; not repeating them.`,
  );
  return PASS_REUSED;
}

/**
 * After the last check: the hook reached its end, so the push is allowed.
 * Records the pass when the state `--begin` keyed is still the state now, and
 * returns the one line that says what a repeated push will do.
 *
 * @param {{ key: string, elapsedSeconds: string | number, remoteName: string, remoteUrl: string, refLines: readonly string[] }} push
 * @param {{ git?: (args: string[]) => string | null, env?: NodeJS.ProcessEnv, now?: () => number }} [seams]
 */
export function recordPush({ key, elapsedSeconds, ...push }, seams = {}) {
  const passed = `${PREFIX} checks passed in ${formatDuration(elapsedSeconds)}`;
  const again = 'so pushing again repeats every check.';
  const identity = passIdentity(push, seams);
  if (!identity.eligible)
    return `${passed}. Not recorded: ${identity.reason}, ${again}`;
  if (!key || key !== identity.key)
    return `${passed}. Not recorded: HEAD, the working tree or the base ref changed while the checks ran, ${again}`;
  try {
    writePassRecord(identity, seams);
  } catch (error) {
    return `${passed}. Not recorded (${error?.message ?? error}), ${again}`;
  }
  const recorded = `${passed} and are recorded for these exact refs`;
  if (
    isSshRemote(push.remoteUrl) &&
    Number(elapsedSeconds) >= SSH_IDLE_WARNING_SECONDS
  )
    return `${recorded}. That is long enough for the remote to have closed this push's idle SSH connection (GitHub does after about 6 minutes): if git reports that next, push again and the checks are not repeated.`;
  return `${recorded}: pushing them again from this unchanged checkout does not repeat the checks.`;
}

function main(argv) {
  const [mode, ...rest] = argv;
  const refLines = parseRefLines(readFileSync(0, 'utf8'));
  if (mode === '--begin' && rest.length === 2) {
    const [remoteName, remoteUrl] = rest;
    process.stdout.write(
      `${beginPush(
        { remoteName, remoteUrl, refLines },
        { log: (line) => process.stderr.write(`${line}\n`) },
      )}\n`,
    );
    return;
  }
  if (mode === '--record' && rest.length === 4) {
    const [key, elapsedSeconds, remoteName, remoteUrl] = rest;
    process.stdout.write(
      `${recordPush({ key, elapsedSeconds, remoteName, remoteUrl, refLines })}\n`,
    );
    return;
  }
  process.stderr.write(
    'usage: prepush-pass-record.mjs --begin <remote> <url> | --record <key> <seconds> <remote> <url>  (ref lines on stdin)\n',
  );
  process.exitCode = 2;
}

if (invokedDirectly(import.meta.url)) main(process.argv.slice(2));
