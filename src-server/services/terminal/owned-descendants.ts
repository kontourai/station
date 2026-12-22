/**
 * The processes a POSIX command started, wherever they went. A process group
 * reaches only what stayed in it: a program that calls `setsid` (a daemon, a
 * background job of another shell) leaves it, and is no longer signaled with
 * it. Three independent facts tie such a process to the command:
 *
 * - its parent is one of the command's processes, or it shares a process
 *   group with one. The command leads its own session, so every member of a
 *   session one of its processes made is its descendant too;
 * - its starting environment holds this command's random mark;
 * - it holds open the file this command was started with.
 *
 * The first is seen by looking while the command runs, and is lost if a
 * process leaves its parent between two looks. The other two are inherited,
 * so they are still there afterwards. A process with none of the three is
 * never signaled, and a pid is only ever used together with its start time.
 *
 * What none of this finds: a process that left its parent between two looks
 * and also dropped both marks, and one that a service outside the command
 * (launchd, cron, a container engine) started on its request.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lookupProcessBirthFingerprint } from '@kontourai/station-shared/process-identity';
import {
  forgetOwnedProcess,
  recordOwnedProcess,
  resolveOwnedProcessOwner,
} from '../infra/process-utils.js';

/** How often a running command's processes are looked at. */
const LOOK_MS = 1_000;
/** The first looks come sooner: most programs detach as they start. */
const FIRST_LOOKS_MS = [50, 150, 300, 500];
/** One read of the process table may take this long. */
const READ_TIMEOUT_MS = 3_000;
const MARK_NAME = 'STATION_OWNED_COMMAND';

export interface PosixProcess {
  pid: number;
  ppid: number;
  pgid: number;
  /** Compared for order and equality: jiffies on Linux, ms on macOS. */
  start: number;
  /** Exited, and only waiting to be reaped. */
  zombie: boolean;
}

/** One process from `/proc/<pid>/stat`; null when it is not one. */
export function parseLinuxStat(text: string): PosixProcess | null {
  // The name is in parentheses and may itself hold spaces and parentheses.
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const pid = Number(text.slice(0, open));
  // From field 3: state ppid pgrp session … ; starttime is field 22.
  const rest = text
    .slice(close + 1)
    .trim()
    .split(/\s+/);
  const [ppid, pgid, start] = [rest[1], rest[2], rest[19]].map(Number);
  if (![pid, ppid, pgid, start].every(Number.isInteger)) return null;
  return {
    pid,
    ppid: ppid!,
    pgid: pgid!,
    start: start!,
    zombie: rest[0] === 'Z' || rest[0] === 'X',
  };
}

const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S.*\S)\s*$/;

/**
 * `ps -A -o pid=,ppid=,pgid=,stat=,lstart=`. Null when any line is not
 * one: a partial table is never read as a complete one. `ps` prints the time
 * in its own `TZ`, which `run` sets to UTC: the computer's zone need not be
 * Station's, and an hour repeated in autumn names two times.
 */
export function parsePsTable(stdout: string): PosixProcess[] | null {
  const table: PosixProcess[] = [];
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    const match = PS_LINE.exec(line);
    const start = match ? Date.parse(`${match[5]!} UTC`) : Number.NaN;
    if (!match || !Number.isFinite(start)) return null;
    table.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      pgid: Number(match[3]),
      start,
      zombie: match[4]!.startsWith('Z'),
    });
  }
  return table.length ? table : null;
}

/**
 * Adds to `owned` (pid to start time) every process of `table` tied to one
 * already in it. An owned pid now naming a process with another start time
 * is dropped first, so a reused number is never followed. A child is never
 * older than its parent: one that is was handed over, as to a debugger, and
 * is not the command's.
 */
export function followDescendants(
  owned: Map<number, number>,
  table: readonly PosixProcess[],
): void {
  const byPid = new Map(table.map((entry) => [entry.pid, entry]));
  for (const [pid, start] of owned)
    if (byPid.get(pid)?.start !== start) owned.delete(pid);
  for (let grew = true; grew; ) {
    grew = false;
    const groups = new Set(
      [...owned.keys()].map((pid) => byPid.get(pid)!.pgid),
    );
    for (const entry of table) {
      if (owned.has(entry.pid) || entry.pid === process.pid) continue;
      const parentStart = owned.get(entry.ppid);
      if (
        (parentStart !== undefined && entry.start >= parentStart) ||
        groups.has(entry.pgid)
      ) {
        owned.set(entry.pid, entry.start);
        grew = true;
      }
    }
  }
}

/** The output, or null when it failed; `partial` keeps what an exit 1 printed. */
function run(
  command: string,
  args: string[],
  partial = false,
): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: READ_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        maxBuffer: 32 * 1024 * 1024,
        env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C', TZ: 'UTC' },
      },
      (error, stdout) =>
        resolve(
          error && !(partial && typeof error.code === 'number') ? null : stdout,
        ),
    );
  });
}

async function readTable(): Promise<PosixProcess[] | null> {
  if (process.platform !== 'linux') {
    const stdout = await run('ps', [
      '-A',
      '-o',
      'pid=,ppid=,pgid=,stat=,lstart=',
    ]);
    return stdout === null ? null : parsePsTable(stdout);
  }
  try {
    const names = (await readdir('/proc')).filter((name) => /^\d+$/.test(name));
    const table = await Promise.all(
      names.map(async (name) => {
        try {
          return parseLinuxStat(await readFile(`/proc/${name}/stat`, 'utf8'));
        } catch {
          return null; // It exited while being read.
        }
      }),
    );
    return table.filter((entry) => entry !== null);
  } catch {
    return null;
  }
}

/** What the tracker reads and does outside itself (a test's fake table). */
export interface DescendantsIo {
  readTable(): Promise<PosixProcess[] | null>;
  kill(pid: number, signal: NodeJS.Signals): void;
  /** A process's birth as the owned-process registry records it. */
  birth(pid: number): string | null;
  register(pid: number, birth: string, label: string): void;
  unregister(pid: number): void;
}

const systemIo: DescendantsIo = {
  readTable,
  kill: (pid, signal) => void process.kill(pid, signal),
  birth: lookupProcessBirthFingerprint,
  register: (pid, birth, label) =>
    void recordOwnedProcess(pid, resolveOwnedProcessOwner(), label, { birth }),
  unregister: (pid) => forgetOwnedProcess(pid),
};

/** Tracks one command's processes, from just after it started. */
export class OwnedDescendants {
  private readonly owned = new Map<number, number>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private looks = 0;
  private looking: Promise<boolean> | undefined;
  private stopped = false;
  /** No process of the command is older than this; spares reading others. */
  private readonly notBefore: number;
  /** Its processes that lead a group of their own, in the owned registry. */
  private readonly registered = new Set<number>();

  constructor(
    private readonly root: number,
    private readonly mark: Pick<
      CommandMark,
      'createdMs' | 'holders' | 'remove'
    >,
    /** Whether `root` still names the command: Node has not reaped it. */
    private readonly rootIsOurs: () => boolean,
    private readonly label = 'station command',
    private readonly io: DescendantsIo = systemIo,
  ) {
    this.notBefore =
      process.platform === 'linux'
        ? this.linuxStart(root)
        : // `ps` reports whole seconds.
          Math.floor(mark.createdMs / 1_000) * 1_000;
    this.schedule();
  }

  private linuxStart(pid: number): number {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      return parseLinuxStat(stat)?.start ?? 0;
    } catch {
      return 0;
    }
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(
      () => void this.look().finally(() => this.schedule()),
      FIRST_LOOKS_MS[this.looks] ?? LOOK_MS,
    );
    this.timer.unref();
    this.looks += 1;
  }

  /**
   * Brings `owned` up to date; false when the table could not be read. The
   * table is always read last, after every slower lookup, so a pid that was
   * reused meanwhile is dropped before anyone signals or records it.
   */
  private look(searchMarks = false): Promise<boolean> {
    const previous = this.looking ?? Promise.resolve(true);
    const next = previous.then(async () => {
      let table = await this.io.readTable();
      if (!table) return false;
      const root = table.find(({ pid }) => pid === this.root);
      // Asked after the read, so the row can only be the command's own.
      if (root && this.rootIsOurs()) this.owned.set(root.pid, root.start);
      followDescendants(this.owned, table);
      const candidates = searchMarks
        ? table.filter(
            (entry) =>
              entry.start >= this.notBefore &&
              entry.pid !== process.pid &&
              !entry.zombie &&
              !this.owned.has(entry.pid),
          )
        : [];
      if (candidates.length) {
        for (const entry of await this.mark.holders(candidates))
          this.owned.set(entry.pid, entry.start);
        table = await this.io.readTable();
        if (!table) return false;
        followDescendants(this.owned, table);
      }
      const births = this.newGroupBirths(table);
      if (births.size) {
        table = await this.io.readTable();
        if (!table) return false;
        followDescendants(this.owned, table);
      }
      this.registerGroups(births);
      if (!searchMarks) return true;
      for (const entry of table)
        if (entry.zombie && this.owned.get(entry.pid) === entry.start)
          this.owned.delete(entry.pid);
      return true;
    });
    this.looking = next.catch(() => false);
    return this.looking;
  }

  /** The births of its processes that newly lead a group of their own. */
  private newGroupBirths(
    table: readonly PosixProcess[],
  ): Map<number, { start: number; birth: string }> {
    const births = new Map<number, { start: number; birth: string }>();
    for (const { pid, pgid, start, zombie } of table) {
      if (pid !== pgid || pid === this.root || zombie) continue;
      if (!this.owned.has(pid) || this.registered.has(pid)) continue;
      const birth = this.io.birth(pid);
      if (birth) births.set(pid, { start, birth });
    }
    return births;
  }

  /**
   * Puts them in the owned-process registry, as the command itself is, so
   * that if Station dies the next start ends them too. A birth is recorded
   * only when the table, read after it, still names the same process.
   */
  private registerGroups(
    births: ReadonlyMap<number, { start: number; birth: string }>,
  ): void {
    for (const pid of this.registered)
      if (!this.owned.has(pid)) this.unregister(pid);
    for (const [pid, { start, birth }] of births) {
      if (this.owned.get(pid) !== start) continue;
      this.registered.add(pid);
      try {
        this.io.register(pid, birth, this.label);
      } catch {
        // Only the crash case is lost; `end` still answers for it.
      }
    }
  }

  private unregister(pid: number): void {
    this.registered.delete(pid);
    try {
      this.io.unregister(pid);
    } catch {
      // The next start's sweep checks the record again.
    }
  }

  /**
   * Ends every process of the command: SIGTERM once each, SIGKILL after
   * `graceMs`. Resolves true once a look that began after `rootGone`
   * answered yes finds none, and false at the deadline.
   */
  async end(
    rootGone: () => boolean,
    graceMs: number,
    deadlineMs: number,
  ): Promise<boolean> {
    this.stopped = true;
    clearTimeout(this.timer);
    const began = performance.now();
    const asked = new Set<string>();
    try {
      for (;;) {
        const settled = rootGone();
        const read = await this.look(true);
        if (read && settled && this.owned.size === 0) {
          for (const pid of this.registered) this.unregister(pid);
          return true;
        }
        const elapsed = performance.now() - began;
        if (elapsed >= deadlineMs) return false;
        const kill = elapsed >= graceMs;
        if (read)
          for (const [pid, start] of this.owned) {
            const key = `${pid}:${start}`;
            if (!kill && asked.has(key)) continue;
            asked.add(key);
            try {
              this.io.kill(pid, kill ? 'SIGKILL' : 'SIGTERM');
            } catch {
              // Gone, or not ours to signal: the next look says which.
            }
          }
        await new Promise((done) => setTimeout(done, 25));
      }
    } finally {
      this.mark.remove();
    }
  }
}

/** The two things every process of one command inherits. */
export class CommandMark {
  private readonly value = randomUUID();
  private readonly directory = mkdtempSync(join(tmpdir(), 'station-command-'));
  private readonly path = join(realpathSync(this.directory), 'owner');
  readonly env = { [MARK_NAME]: this.value };
  /** Passed to the command as an open file; closed here once it started. */
  readonly fd = openSync(this.path, 'wx', 0o600);
  readonly createdMs = Date.now();
  private open = true;

  started(): void {
    if (this.open) closeSync(this.fd);
    this.open = false;
  }

  remove(): void {
    this.started();
    rmSync(this.directory, { recursive: true, force: true });
  }

  /** Which of `candidates` hold either mark. */
  async holders(candidates: readonly PosixProcess[]): Promise<PosixProcess[]> {
    if (!candidates.length) return [];
    const mark = `${MARK_NAME}=${this.value}`;
    if (process.platform === 'linux') {
      const held = await Promise.all(
        candidates.map(async ({ pid }) => {
          const environment = await readFile(
            `/proc/${pid}/environ`,
            'utf8',
          ).catch(() => '');
          if (environment.split('\0').includes(mark)) return true;
          const files = await readdir(`/proc/${pid}/fd`).catch(() => []);
          const targets = await Promise.all(
            files.map((file) =>
              readlink(`/proc/${pid}/fd/${file}`).catch(() => ''),
            ),
          );
          return targets.includes(this.path);
        }),
      );
      return candidates.filter((_, index) => held[index]);
    }
    const pids = candidates.map(({ pid }) => pid).join(',');
    // macOS hides the environment of its own programs, and shows their files.
    const [environments, files] = await Promise.all([
      run('ps', ['-wwE', '-o', 'pid=,command=', '-p', pids], true),
      run('lsof', ['-nP', '-w', '-Fpn', '-a', '-p', pids], true),
    ]);
    const held = new Set<number>();
    for (const line of (environments ?? '').split('\n'))
      if (line.includes(mark)) held.add(Number.parseInt(line, 10));
    let pid = 0;
    for (const line of (files ?? '').split('\n'))
      if (line.startsWith('p')) pid = Number(line.slice(1));
      else if (line === `n${this.path}`) held.add(pid);
    return candidates.filter((entry) => held.has(entry.pid));
  }
}
