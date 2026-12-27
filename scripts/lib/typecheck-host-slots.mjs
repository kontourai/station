/**
 * Host-wide typecheck slots: at most N `tsc` programs run at once on this
 * machine, across EVERY worktree and every caller (the `typecheck` aggregate,
 * the pre-push hook, `ci:fast`, and ad-hoc `npm run typecheck:*`).
 *
 * Why this exists: each `npm run typecheck` starts 13 cold `tsc` programs, the
 * largest at ~3 GB RSS, and `npm-lane-aggregate` bounds concurrency only
 * within ONE invocation. Several agent sessions typechecking their own
 * worktrees at once ran 7-12 compilers together on a 48 GB host, pushed load
 * to ~88 and filled swap. A per-invocation cap cannot see the other
 * invocations; a slot shared through the filesystem can.
 *
 * ## Protocol
 *
 * A slot is the file `<dir>/slot-<i>.lock`, for i in [0, N). Acquiring writes
 * the holder record to a private temp file and publishes it with `link(2)`,
 * which fails with EEXIST when the slot is taken: the claim is atomic and a
 * reader never sees a half-written record. The record names the holder's pid
 * and, where it is cheap to read, its process birth fingerprint
 * (`packages/shared/src/process-identity.mjs`), so a recycled pid is not
 * mistaken for the original holder.
 *
 * On POSIX, `scripts/tsc-slot.mjs` replaces itself with the native compiler;
 * the next waiter reclaims its record after any exit. On Windows, the holder
 * owns a Job that kills its compiler when the holder dies; a normal settled
 * exit releases the slot, and a dead holder's record is reclaimed.
 *
 * ## What it does not guarantee
 *
 * This is a LOAD cap, not a mutual-exclusion lock guarding shared data. One
 * interleaving can briefly admit N+1: two waiters both judge the same dead
 * holder stale, the first reclaims and re-claims the slot, the second's
 * reclaim rename then moves the FIRST's fresh record, and a third process
 * claims the empty slot before the second can put it back. The second
 * detects this (the moved record is not the stale one it observed), restores
 * the record when the slot is still empty, and otherwise reports the
 * over-admission on stderr. It needs a crashed holder plus a three-way race
 * inside a few microseconds; it cannot deadlock and cannot leak a slot.
 *
 * On Windows the birth fingerprint costs a PowerShell start (seconds), so
 * records there carry no fingerprint. A live pid with no fingerprint is
 * trusted as the holder until the record is older than
 * `UNVERIFIED_HOLDER_STALE_MS`, far longer than any compile, which bounds how
 * long a recycled pid can pin a slot.
 */
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { tmpdir as osTmpdir, totalmem as osTotalmem } from 'node:os';
import { join } from 'node:path';
import { lookupProcessBirthFingerprint } from '../../packages/shared/src/process-identity.mjs';

const SLOT_DIR_ENV = 'STATION_TYPECHECK_SLOT_DIR';
const SLOT_COUNT_ENV = 'STATION_TYPECHECK_SLOTS';
const SLOT_WAIT_ENV = 'STATION_TYPECHECK_SLOT_WAIT_MS';
/**
 * Set on the holder's own environment. A nested acquisition in the same
 * process tree (a slot holder that starts another slotted program) would
 * otherwise wait on its own ancestor's slot; with N=1 that is a deadlock.
 */
export const SLOT_HELD_ENV = 'STATION_TYPECHECK_SLOT_HELD';

/**
 * How a pool names itself in messages, and which variables mark a held slot
 * and override it. `heavy-check-slots.mjs` reuses this protocol as a second
 * pool with its own directory, count and descriptor.
 *
 * @typedef {{ tag: string, noun: string, heldEnv: string, countEnv: string, waitEnv: string, dirEnv: string }} SlotPool
 */
/** @type {SlotPool} */
const TYPECHECK_POOL = Object.freeze({
  tag: 'typecheck-slots',
  noun: 'host typecheck slot',
  heldEnv: SLOT_HELD_ENV,
  countEnv: SLOT_COUNT_ENV,
  waitEnv: SLOT_WAIT_ENV,
  dirEnv: SLOT_DIR_ENV,
});

const GIB = 1024 ** 3;
/**
 * One slot per 8 GiB of RAM, ROUNDED, between 1 and 4. The largest project
 * (`tsconfig.tests.json`) peaks at ~3 GB RSS, so 4 slots on the 48 GB
 * development host bound typecheck memory near 12 GB. Rounding rather than
 * flooring matters on hosted CI: a "16 GB" runner reports ~15.6 GiB, which
 * floors to 1 and serialized the whole typecheck lane (fast-checks went from
 * 4m29s to 7m42s); rounded it gets 2.
 */
const BYTES_PER_SLOT = 8 * GIB;
const MAX_DEFAULT_SLOTS = 4;
const MAX_CONFIGURED_SLOTS = 64;
/** A full aggregate on a contended host legitimately queues for minutes. */
const DEFAULT_WAIT_MS = 45 * 60_000;
/**
 * How long a live pid with no birth fingerprint (Windows) is trusted as the
 * holder. Far longer than any single compile (the largest takes about a
 * minute), yet close to DEFAULT_WAIT_MS (45 minutes), so a recycled pid
 * pinning a slot clears within about one wait instead of outlasting several.
 */
export const UNVERIFIED_HOLDER_STALE_MS = 60 * 60_000;
/** A record that cannot be parsed is durable corruption once this old. */
export const CORRUPT_RECORD_STALE_MS = 60_000;
const BIRTH_RECHECK_MS = 30_000;
const PROGRESS_LOG_MS = 60_000;

export function resolveSlotCount({
  env = process.env,
  totalmem = osTotalmem(),
} = {}) {
  const raw = env[SLOT_COUNT_ENV];
  if (raw !== undefined && raw !== '') {
    const parsed = Number(raw);
    if (
      !Number.isInteger(parsed) ||
      parsed < 1 ||
      parsed > MAX_CONFIGURED_SLOTS
    ) {
      throw new Error(
        `${SLOT_COUNT_ENV}=${JSON.stringify(raw)} is not an integer between 1 and ${MAX_CONFIGURED_SLOTS}`,
      );
    }
    return parsed;
  }
  return Math.max(
    1,
    Math.min(MAX_DEFAULT_SLOTS, Math.round(totalmem / BYTES_PER_SLOT)),
  );
}

/**
 * The ONE directory every caller on this host must agree on: a second
 * directory is a second pool, and the cap silently becomes N per pool.
 *
 * On POSIX that is a fixed, uid-scoped path under `/tmp`, deliberately NOT
 * `os.tmpdir()`: `TMPDIR` differs between a login shell, sudo, a sandboxed
 * agent (Codex), and each would otherwise form its own pool within the same
 * mount namespace. A systemd PrivateTmp mount still creates a separate pool;
 * callers across namespaces need an explicitly shared directory. Windows has
 * no shared `/tmp`; its per-user `os.tmpdir()` is
 * the stable choice there. `STATION_TYPECHECK_SLOT_DIR` overrides both, and a
 * caller who sets it must set the same value everywhere.
 *
 * @param {{ env?: NodeJS.ProcessEnv, platform?: string, uid?: number, tmpdir?: string }} [options]
 */
export function resolveSlotDirectory({
  env = process.env,
  platform = process.platform,
  uid = typeof process.getuid === 'function' ? process.getuid() : -1,
  tmpdir = osTmpdir(),
} = {}) {
  const override = env[SLOT_DIR_ENV];
  if (override) return override;
  if (platform === 'win32') return join(tmpdir, 'station-typecheck-slots');
  return `/tmp/station-typecheck-slots-${uid}`;
}

/**
 * Create the slot directory private to this user, and refuse one that is a
 * symlink or owned by someone else: another user able to write it could
 * forge holder records and starve (or over-admit) this user's compilers.
 *
 * @param {string} dir
 * @param {{ platform?: string, uid?: number }} [options]
 */
export function prepareSlotDirectory(
  dir,
  {
    platform = process.platform,
    uid = typeof process.getuid === 'function' ? process.getuid() : -1,
    pool = TYPECHECK_POOL,
  } = {},
) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (platform === 'win32' || uid < 0) return;
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error(
      `FAIL: ${pool.noun} directory ${dir} is not a real directory; remove it or set ${pool.dirEnv}.`,
    );
  if (stat.uid !== uid)
    throw new Error(
      `FAIL: ${pool.noun} directory ${dir} is owned by uid ${stat.uid}, not ${uid}; remove it or set ${pool.dirEnv}.`,
    );
  if ((stat.mode & 0o077) !== 0) chmodSync(dir, 0o700);
}

/**
 * Where the slot count came from, for the aggregate's one-line log.
 *
 * @param {{ env?: NodeJS.ProcessEnv, totalmem?: number }} [options]
 */
export function describeSlotSource({
  env = process.env,
  totalmem = osTotalmem(),
} = {}) {
  if (env[SLOT_COUNT_ENV]) return `${SLOT_COUNT_ENV}=${env[SLOT_COUNT_ENV]}`;
  return `${(totalmem / GIB).toFixed(1)} GiB RAM, one per 8 GiB rounded, max ${MAX_DEFAULT_SLOTS}`;
}

function resolveWaitMs({ env = process.env } = {}) {
  const raw = env[SLOT_WAIT_ENV];
  if (raw === undefined || raw === '') return DEFAULT_WAIT_MS;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(
      `${SLOT_WAIT_ENV}=${JSON.stringify(raw)} is not a non-negative integer (milliseconds)`,
    );
  }
  return parsed;
}

export function slotPath(dir, index) {
  return join(dir, `slot-${index}.lock`);
}

/** Only ESRCH proves a pid is gone; EPERM and anything else is "maybe alive". */
function defaultPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
}

/**
 * The fingerprint this process records for itself. Windows returns null by
 * design (see the module comment): the PowerShell probe would add seconds to
 * every compile.
 */
export function ownBirthFingerprint({
  platform = process.platform,
  pid = process.pid,
  lookup = lookupProcessBirthFingerprint,
} = {}) {
  if (platform === 'win32') return null;
  return lookup(pid) ?? null;
}

/**
 * @returns {{ record: any, corrupt: boolean, missing: boolean, busy?: boolean, mtimeMs: number | null }}
 */
/**
 * Windows reports a file that another process is renaming, deleting or
 * scanning (antivirus) as EPERM/EBUSY/EACCES. There that is contention, so
 * the slot is skipped for this pass; on POSIX the same codes are a real
 * permission problem and propagate.
 */
export function isTransientContention(error, platform = process.platform) {
  return (
    platform === 'win32' &&
    ['EPERM', 'EBUSY', 'EACCES'].includes(String(error?.code))
  );
}

function readSlotRecord(path) {
  let text;
  let mtimeMs = null;
  try {
    mtimeMs = statSync(path).mtimeMs;
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT')
      return { record: null, corrupt: false, missing: true, mtimeMs };
    if (isTransientContention(error))
      return {
        record: null,
        corrupt: false,
        missing: false,
        busy: true,
        mtimeMs,
      };
    throw error;
  }
  try {
    const record = JSON.parse(text);
    if (record && typeof record === 'object' && Number.isInteger(record.pid))
      return { record, corrupt: false, missing: false, mtimeMs };
  } catch {
    // fall through
  }
  return { record: null, corrupt: true, missing: false, mtimeMs };
}

/**
 * Is the recorded holder still running? Fail-safe: anything short of proof
 * of death (dead pid, or a live pid whose birth differs from the record)
 * keeps the slot held.
 *
 * @param {any} record
 * @param {{ now?: number, pidAlive?: (pid: number) => boolean, lookupBirth?: (pid: number) => string | null, birthCache?: Map<string, number> }} [options]
 */
export function holderIsLive(
  record,
  {
    now = Date.now(),
    pidAlive = defaultPidAlive,
    lookupBirth = (pid) => lookupProcessBirthFingerprint(pid),
    birthCache,
  } = {},
) {
  if (!record || !Number.isInteger(record.pid) || record.pid < 1) return false;
  if (!pidAlive(record.pid)) return false;
  if (typeof record.start === 'string' && record.start) {
    const key = `${record.pid}:${record.start}`;
    const verifiedAt = birthCache?.get(key);
    if (verifiedAt !== undefined && now - verifiedAt < BIRTH_RECHECK_MS)
      return true;
    const observed = lookupBirth(record.pid);
    // An unreadable birth is not evidence the pid was recycled.
    if (observed == null) return true;
    if (observed !== record.start) return false;
    birthCache?.set(key, now);
    return true;
  }
  const acquiredAt = Number(record.acquiredAt);
  if (!Number.isFinite(acquiredAt)) return true;
  return now - acquiredAt <= UNVERIFIED_HOLDER_STALE_MS;
}

/**
 * The live holder of claim `nonce` on slot `index` in `dir`, or null: the
 * record must still carry that nonce and its process must still be alive. A
 * record that is momentarily unreadable (Windows contention) is read again a
 * few times; one that stays unreadable counts as no claim, so the caller
 * queues (and its bounded wait reports) rather than running outside the cap.
 *
 * @param {string} dir
 * @param {number} index
 * @param {string} nonce
 * @param {Parameters<typeof holderIsLive>[1]} [liveness]
 */
export function liveSlotClaim(dir, index, nonce, liveness) {
  let observed = readSlotRecord(slotPath(dir, index));
  for (let retry = 0; observed.busy && retry < CLAIM_READ_RETRIES; retry += 1) {
    Atomics.wait(CLAIM_READ_PAUSE, 0, 0, CLAIM_READ_PAUSE_MS);
    observed = readSlotRecord(slotPath(dir, index));
  }
  if (observed.record?.nonce !== nonce) return null;
  return holderIsLive(observed.record, liveness) ? observed.record : null;
}

const CLAIM_READ_RETRIES = 10;
const CLAIM_READ_PAUSE_MS = 50;
const CLAIM_READ_PAUSE = new Int32Array(new SharedArrayBuffer(4));

function writePrivateFile(path, text) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

function unlinkQuietly(path) {
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
}

/**
 * Claim slot `index` if it is free. Returns false on EEXIST; any other error
 * is a real problem (unwritable directory) and propagates.
 */
function tryClaimSlot(dir, index, record) {
  const target = slotPath(dir, index);
  const staging = join(dir, `.staging-${randomUUID()}`);
  writePrivateFile(staging, `${JSON.stringify(record)}\n`);
  try {
    linkSync(staging, target);
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST' || isTransientContention(error)) return false;
    throw error;
  } finally {
    unlinkQuietly(staging);
  }
}

/**
 * Remove a slot record judged stale, but only the one that was judged:
 * `observedNonce` is the nonce read before the verdict (null for a corrupt
 * record). The record is first moved aside atomically so no other process
 * can be half-way through the same removal; if what was moved is NOT the
 * judged record, another process has already reclaimed and re-claimed the
 * slot, and its record is put back.
 *
 * @returns {'reclaimed' | 'gone' | 'busy' | 'restored' | 'overadmitted'}
 */
export function reclaimStaleSlot(
  dir,
  index,
  observedNonce,
  { warn = (message) => process.stderr.write(`${message}\n`) } = {},
) {
  const target = slotPath(dir, index);
  const aside = join(dir, `.reclaim-${randomUUID()}`);
  try {
    renameSync(target, aside);
  } catch (error) {
    if (error?.code === 'ENOENT') return 'gone';
    if (isTransientContention(error)) return 'busy';
    throw error;
  }
  const moved = readSlotRecord(aside);
  const movedNonce = moved.record?.nonce ?? null;
  // A moved record that cannot be read is put back rather than deleted.
  if (!moved.busy && movedNonce === observedNonce) {
    unlinkQuietly(aside);
    return 'reclaimed';
  }
  try {
    linkSync(aside, target);
    unlinkQuietly(aside);
    return 'restored';
  } catch (error) {
    unlinkQuietly(aside);
    if (error?.code !== 'EEXIST') throw error;
    warn(
      `[typecheck-slots] slot ${index} was reclaimed concurrently; pid ${moved.record?.pid ?? '?'} keeps running outside the cap until it exits.`,
    );
    return 'overadmitted';
  }
}

function describeHolders(holders) {
  return holders
    .map(
      (holder) =>
        `pid ${holder.pid}${holder.label ? ` (${holder.label})` : ''}${
          holder.cwd ? ` in ${holder.cwd}` : ''
        }`,
    )
    .join('; ');
}

function recordIsStale(observed, liveness) {
  if (observed.corrupt)
    return (
      observed.mtimeMs !== null &&
      liveness.now - observed.mtimeMs > CORRUPT_RECORD_STALE_MS
    );
  return !holderIsLive(observed.record, liveness);
}

/**
 * Try one slot. Returns `true` when claimed; otherwise the live holder's
 * record (or null when the slot changed hands mid-look).
 */
function claimOrObserve(dir, index, record, liveness) {
  if (tryClaimSlot(dir, index, record)) return true;
  const observed = readSlotRecord(slotPath(dir, index));
  // Released between our link and read: claim it on this pass.
  if (observed.missing) return tryClaimSlot(dir, index, record) || null;
  // Unreadable right now (Windows contention): neither free nor a holder.
  if (observed.busy) return null;
  if (!recordIsStale(observed, liveness)) return observed.record;
  const outcome = reclaimStaleSlot(dir, index, observed.record?.nonce ?? null, {
    warn: liveness.warn,
  });
  if (outcome !== 'reclaimed' && outcome !== 'gone') return null;
  return tryClaimSlot(dir, index, record) || null;
}

/**
 * One pass over every slot: claim the first free one, reclaiming stale
 * records on the way. Returns the claimed index, or the live holders seen.
 */
function scanSlots(dir, slots, record, liveness) {
  const holders = [];
  for (let index = 0; index < slots; index += 1) {
    const result = claimOrObserve(dir, index, record, liveness);
    if (result === true) return { index, holders };
    if (result) holders.push(result);
  }
  return { index: -1, holders };
}

// Serialize the timestamp and the slot claim across sibling pools. Reuse
// the same private, crash-reclaimable lock as a normal slot, holding it
// only for this synchronous attempt. Failed claims never consume a turn.
function pacedClaim(pacing, record, liveness, now, claim) {
  const { dir, gapMs } = pacing;
  prepareSlotDirectory(dir);
  const blocked = (reason) => ({ index: -1, holders: [], reason });
  if (claimOrObserve(dir, 0, record, liveness) !== true)
    return blocked('another check is claiming a start');
  const release = releaser(slotPath(dir, 0), record.nonce);
  const stamp = join(dir, 'last-start');
  try {
    let previous;
    try {
      previous = Number(readFileSync(stamp, 'utf8'));
      if (!Number.isSafeInteger(previous) || previous < 0)
        throw new Error('Invalid heavy-check start time');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    if (previous !== undefined && now() - previous < gapMs)
      return blocked(
        `waiting for the ${gapMs / 1000}s gap between host starts`,
      );
    const result = claim();
    if (result.index >= 0) {
      const staging = join(dir, `.start-${record.nonce}`);
      try {
        writePrivateFile(staging, String(now()));
        renameSync(staging, stamp);
      } catch (error) {
        releaser(slotPath(result.dir, result.index), record.nonce)();
        throw error;
      } finally {
        unlinkQuietly(staging);
      }
    }
    return result;
  } finally {
    release();
  }
}

function releaser(path, nonce) {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (readSlotRecord(path).record?.nonce === nonce) unlinkQuietly(path);
  };
}

function forLabel(label) {
  return label ? ` for ${label}` : '';
}

/**
 * Live slot holders, read without claiming or reclaiming anything: what a
 * queued waiter reports while it is not yet its turn.
 */
function observeHolders(dir, slots, liveness) {
  const holders = [];
  for (let index = 0; index < slots; index += 1) {
    const observed = readSlotRecord(slotPath(dir, index));
    if (observed.record && !recordIsStale(observed, liveness))
      holders.push(observed.record);
  }
  return holders;
}

/**
 * FIFO admission (opt-in). Without it, waiters poll at random intervals and
 * the fastest poller wins, so under sustained load one waiter can lose every
 * round until its bounded wait fails. With it, each waiter publishes a ticket
 * named for its arrival and only the earliest N live tickets may claim a slot.
 * A ticket whose waiter died is removed by whoever reads it. A caller may name
 * an earlier `arrival`; it moves the ticket only, never the bounded wait.
 */
function enqueue(dir, record, arrival) {
  const queueDir = join(dir, 'queue');
  mkdirSync(queueDir, { recursive: true, mode: 0o700 });
  const name = `${String(arrival).padStart(15, '0')}-${record.nonce}.json`;
  const path = join(queueDir, name);
  writePrivateFile(path, JSON.stringify(record));
  return { queueDir, name, path };
}

function waitersAhead(
  ticket,
  liveness,
  { ticketCache, limit = Infinity } = {},
) {
  const entries = readdirSync(ticket.queueDir).sort();
  if (ticketCache && ticketCache.size > 0) {
    const present = new Set(entries);
    for (const cachedName of ticketCache.keys()) {
      if (!present.has(cachedName)) ticketCache.delete(cachedName);
    }
  }
  let ahead = 0;
  for (const name of entries) {
    if (name >= ticket.name) break;
    const path = join(ticket.queueDir, name);
    let observed = ticketCache?.get(name);
    if (!observed) {
      observed = readSlotRecord(path);
      if (observed.missing) continue;
      if (ticketCache && observed.record && !observed.busy && !observed.corrupt)
        ticketCache.set(name, observed);
    }
    if (!observed.busy && recordIsStale(observed, liveness)) {
      ticketCache?.delete(name);
      unlinkQuietly(path);
      continue;
    }
    ahead += 1;
    if (ahead >= limit) break;
  }
  return ahead;
}

/**
 * Wait (bounded) for a host-wide slot in `pool` (typecheck by default).
 *
 * @param {{
 *   label?: string,
 *   env?: NodeJS.ProcessEnv,
 *   dir?: string,
 *   slots?: number,
 *   waitMs?: number,
 *   pid?: number,
 *   start?: string | null,
 *   pollMs?: number,
 *   pidAlive?: (pid: number) => boolean,
 *   lookupBirth?: (pid: number) => string | null,
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<void>,
 *   log?: (message: string) => void,
 *   pool?: SlotPool,
 *   fifo?: boolean,
 *   arrival?: number,
 *   observeAtLeast?: number,
 *   admissionBlock?: () => string | null,
 *   pacing?: { dir: string, gapMs: number },
 * }} [options]
 * @returns {Promise<{ index: number, dir: string, slots: number, nonce?: string, reentrant: boolean, release: () => void }>}
 */
export async function acquireTypecheckSlot({
  label = '',
  env = process.env,
  dir = resolveSlotDirectory({ env }),
  slots = resolveSlotCount({ env }),
  waitMs = resolveWaitMs({ env }),
  pid = process.pid,
  start,
  pollMs = 500,
  pidAlive,
  lookupBirth,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = (message) => process.stderr.write(`${message}\n`),
  pool = TYPECHECK_POOL,
  fifo = false,
  arrival,
  observeAtLeast = slots,
  admissionBlock,
  pacing,
} = {}) {
  if (env[pool.heldEnv]) {
    return { index: -1, dir, slots, reentrant: true, release: () => {} };
  }
  prepareSlotDirectory(dir, { pool });
  const record = {
    pid,
    start: start === undefined ? ownBirthFingerprint({ pid }) : start,
    nonce: randomUUID(),
    acquiredAt: now(),
    // A running process can predate a worktree update. Record the actual
    // admission policy in its ticket and claim so operators can see rollout.
    ...(pacing && admissionBlock ? { startGapMs: pacing.gapMs } : {}),
    label,
    cwd: process.cwd(),
  };
  const birthCache = new Map();
  const ticketCache = new Map();
  const startedAt = now();
  // A lower cap must still count live holders in the previous range.
  // Their claim files stay untouched until their original owners release them.
  const observedSlots = Math.max(slots, observeAtLeast);
  const ticket = fifo ? enqueue(dir, record, arrival ?? startedAt) : null;
  let lastLogAt = null;
  let waitingOnPressure = false;
  try {
    for (;;) {
      const tickNow = now();
      const liveness = {
        now: tickNow,
        pidAlive,
        lookupBirth,
        birthCache,
        warn: log,
      };
      record.acquiredAt = liveness.now;
      const needFullStatus =
        lastLogAt === null ||
        tickNow - lastLogAt >= PROGRESS_LOG_MS ||
        tickNow - startedAt >= waitMs;
      const ahead = ticket
        ? waitersAhead(ticket, liveness, {
            ticketCache,
            limit: needFullStatus ? Infinity : slots,
          })
        : 0;
      // In arrival order, a waiter may claim only while fewer waiters are
      // ahead of it than there are free slots: otherwise a later, faster
      // poller could take a slot an earlier waiter is owed. When at least
      // `slots` earlier live waiters are ahead on a non-status tick, this
      // waiter cannot claim any slot yet, so skip reading slot lockfiles.
      const observed =
        ticket && (ahead < slots || needFullStatus)
          ? observeHolders(dir, observedSlots, liveness)
          : null;
      // Only a waiter owed a free slot samples the host. Keep its original
      // ticket and deadline while blocked, without occupying a slot.
      const eligible = !ticket || (observed && ahead < slots - observed.length);
      const blocked = eligible ? admissionBlock?.() : null;
      const claim = () => ({
        ...scanSlots(dir, slots, record, liveness),
        dir,
        reason: null,
      });
      const { index, holders, reason } =
        !eligible || blocked
          ? { index: -1, holders: observed ?? [], reason: blocked }
          : pacing
            ? pacedClaim(pacing, record, liveness, now, claim)
            : claim();
      const seconds = Math.round((now() - startedAt) / 1000);
      const queued = ahead > 0 ? `; ${ahead} earlier waiter(s) queued` : '';
      if (index >= 0) {
        if (lastLogAt !== null)
          log(
            `[${pool.tag}] acquired slot ${index + 1}/${slots} after ${seconds}s${forLabel(label)}.`,
          );
        const release = releaser(slotPath(dir, index), record.nonce);
        return {
          index,
          dir,
          slots,
          nonce: record.nonce,
          reentrant: false,
          release,
        };
      }
      if (now() - startedAt >= waitMs) {
        if (reason)
          throw new Error(
            `FAIL: waited ${seconds}s for a ${pool.noun}${forLabel(label)}; ${reason}. Wait for the host to recover before retrying.`,
          );
        const finalHolders =
          holders.length > 0 || !ticket
            ? holders
            : observeHolders(dir, observedSlots, liveness);
        const finalAhead =
          !needFullStatus && ticket
            ? waitersAhead(ticket, liveness, { ticketCache })
            : ahead;
        const finalQueued =
          finalAhead > 0 ? `; ${finalAhead} earlier waiter(s) queued` : '';
        throw new Error(
          `FAIL: waited ${seconds}s for a ${pool.noun}${forLabel(label)}; ${finalAhead > 0 ? `${finalHolders.length}/${slots}` : `all ${slots} are`} held: ${describeHolders(finalHolders)}${finalQueued}. ` +
            `Slots live in ${dir} (${pool.dirEnv}); raise ${pool.waitEnv} to wait longer, or ${pool.countEnv} if the host has capacity to spare.`,
        );
      }
      // Only a full-status tick counted every holder and waiter.
      if (reason && (!waitingOnPressure || needFullStatus)) {
        lastLogAt = now();
        log(
          `[${pool.tag}] waiting for a ${pool.noun}${forLabel(label)}: ${reason}. Keeping queue position.`,
        );
      } else if (!reason && needFullStatus) {
        lastLogAt = now();
        log(
          `[${pool.tag}] waiting for a ${pool.noun}${forLabel(label)}: ${holders.length}/${slots} held by ${describeHolders(holders)}${queued}. ` +
            `Bounded by ${pool.countEnv}=${slots} across every worktree on this host.`,
        );
      }
      waitingOnPressure = Boolean(reason);
      const backoff =
        ahead >= slots ? Math.min(4, 1 + Math.floor(ahead / slots)) : 1;
      // A backed-off wait never runs far past the wait limit.
      const effectivePollMs = Math.min(
        pollMs * backoff,
        Math.max(pollMs, waitMs - (now() - startedAt)),
      );
      await sleep(effectivePollMs / 2 + Math.random() * effectivePollMs);
    }
  } finally {
    if (ticket) unlinkQuietly(ticket.path);
  }
}
