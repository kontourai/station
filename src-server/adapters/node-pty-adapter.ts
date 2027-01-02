import {
  type ChildProcess,
  type ExecFileException,
  execFile,
} from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, readlinkSync } from 'node:fs';
import { Socket } from 'node:net';
import { dirname, join } from 'node:path';
import {
  closeChildWorkload,
  prepareChildWorkload,
  trackChildWorkload,
} from '@kontourai/station-shared/child-workload';
import {
  describeTerminalPtyLoadFailure,
  type TerminalCapability,
  terminalPtyUnavailableReason,
} from '@kontourai/station-shared/terminal-capability';
import { windowsSystemUtilityPath } from '@kontourai/station-shared/windows-system-utility';
import {
  type IPtyAdapter,
  type IPtyProcess,
  PtyUnavailableError,
} from '../domain/pty-adapter.js';
import { createLogger } from '../utils/logger.js';
import {
  isPtyTreeGone,
  terminatePtyProcessGroups,
} from './pty-process-groups.js';

const logger = createLogger({ name: 'node-pty-adapter' });

type TaskkillFailure = Error &
  Pick<ExecFileException, 'code' | 'signal' | 'killed'>;

let nodePtyPromise: Promise<typeof import('node-pty')> | null = null;
let didFixSpawnHelper = false;

function ensureSpawnHelper(): void {
  if (didFixSpawnHelper || process.platform === 'win32') return;
  didFixSpawnHelper = true;
  try {
    // Resolve node-pty package directory via require.resolve
    const pkgPath = require.resolve('node-pty/package.json');
    const pkgDir = dirname(pkgPath);
    const candidates = [
      join(
        pkgDir,
        'prebuilds',
        `${process.platform}-${process.arch}`,
        'spawn-helper',
      ),
      join(pkgDir, 'build', 'Release', 'spawn-helper'),
    ];
    for (const p of candidates) {
      if (existsSync(p)) {
        try {
          chmodSync(p, 0o755);
        } catch (e) {
          logger.debug('Failed to chmod spawn-helper', { path: p, error: e });
        }
      }
    }
  } catch (e) {
    logger.debug('Failed to fix node-pty spawn-helper permissions', {
      error: e,
    });
  }
}

function getNodePty(): Promise<typeof import('node-pty')> {
  if (!nodePtyPromise) {
    ensureSpawnHelper();
    // The rejection stays cached deliberately: a native module that failed
    // to load does not heal without a rebuild and a process restart, and a
    // sticky failure keeps every later probe and spawn reporting the same
    // reason instead of re-running a doomed import (#1244).
    nodePtyPromise = import('node-pty');
  }
  return nodePtyPromise;
}

/** The pinned Windows backend publishes its PID at this private seam. */
function waitForPendingPtyPid(pty: import('node-pty').IPty): Promise<void> {
  const socket = '_socket' in pty ? pty._socket : undefined;
  if (!(socket instanceof EventEmitter)) {
    throw new Error('PTY startup did not expose its readiness signal');
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let exitSubscription: { dispose(): void } | undefined;
    const finish = (error?: Error, pipeClosed = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off('ready_datapipe', ready);
      socket.off('close', closed);
      exitSubscription?.dispose();
      if (error) {
        // Keep the pipe owned through cleanup, including node-pty's own error dispatch.
        if (pipeClosed) socket.off('error', failed);
        else socket.once('close', () => socket.off('error', failed));
        reject(error);
      } else {
        socket.off('error', failed);
        resolve();
      }
    };
    const ready = () => {
      // Let all ready listeners finish before admitting a launch that may fail there.
      queueMicrotask(() =>
        finish(
          Number.isSafeInteger(pty.pid) && pty.pid > 0
            ? undefined
            : new Error('PTY startup did not report a positive process ID'),
        ),
      );
    };
    const failed = (error: unknown) =>
      finish(
        error instanceof Error
          ? error
          : new Error('PTY output pipe failed during startup'),
      );
    const closed = () =>
      finish(
        new Error('PTY output pipe closed before startup completed'),
        true,
      );
    socket.once('ready_datapipe', ready);
    socket.on('error', failed);
    socket.once('close', closed);
    exitSubscription = pty.onExit(() =>
      finish(new Error('PTY exited before startup completed')),
    );
    timer = setTimeout(
      () => finish(new Error('PTY startup readiness timed out')),
      5_000,
    );
  });
}

/** The managed patch makes public Windows kill immediate; own both pipes too. */
function releaseNativePty(pty: import('node-pty').IPty): void {
  if ('_agent' in pty) {
    const agent = pty._agent;
    if (
      typeof agent === 'object' &&
      agent !== null &&
      'kill' in agent &&
      typeof agent.kill === 'function'
    ) {
      // A closed or cancelled console needs no delayed PID census (#3994).
      if (
        '_getConsoleProcessList' in agent &&
        typeof agent._getConsoleProcessList === 'function'
      )
        agent._getConsoleProcessList = () => Promise.resolve([]);
      try {
        pty.kill();
      } finally {
        const output = '_socket' in pty ? pty._socket : undefined;
        const input = 'inSocket' in agent ? agent.inSocket : undefined;
        if (output instanceof Socket) output.destroy();
        if (input instanceof Socket) input.destroy();
      }
      return;
    }
  }
  pty.kill();
}

class NodePtyProcess implements IPtyProcess {
  private exited = false;
  private conptyReleased = false;
  private termination?: Promise<void>;
  private readonly controllingTty: string | undefined;
  readonly terminate?: () => Promise<void>;
  private paused = false;
  private pauseEpoch = 0;
  private outputIncomplete = false;
  private pauseWatch?: ReturnType<typeof setTimeout>;
  private taskkillReceipt?: {
    command: string;
    helper?: ChildProcess;
    spawned: boolean;
    exited: boolean;
    closed: boolean;
    stdout: string;
    stderr: string;
  };
  /**
   * When each step of an ending happened (ms since the epoch), so a cleanup
   * that misses its deadline can say which step it was still waiting on.
   */
  private readonly trace: {
    taskkill?: number;
    taskkillDone?: number;
    taskkillResult?: string;
    exit?: number;
    output?: number;
  } = {};

  private exitEvent?: { exitCode: number; signal?: number };

  constructor(
    private pty: import('node-pty').IPty,
    private startupReadPaused = false,
  ) {
    pty.onData(() => {
      this.trace.output = Date.now();
    });
    const tty = '_pty' in pty ? pty._pty : undefined;
    this.controllingTty =
      typeof tty === 'string' ? tty.replace(/^\/dev\//, '') : undefined;
    pty.onExit((event) => {
      this.trace.exit = Date.now();
      this.exitEvent = event;
      this.exited = true;
      if (this.paused || this.startupReadPaused) this.outputIncomplete = true;
      clearTimeout(this.pauseWatch);
      this.pauseEpoch++;
      if ('_agent' in pty) this.releaseConpty();
    });
    this.terminate =
      process.platform === 'win32'
        ? () => this.terminateTree()
        : () => this.terminateGroups();
  }

  /**
   * Windows, once the shell has exited (its exit event follows the output
   * socket's flush and close): node-pty releases a ConPTY, its
   * pseudoconsole and conout worker thread, only in `kill()`, so after a
   * natural or taskkill exit both stayed open, one thread and console host
   * per shell. `kill()` first lists the console's processes through a helper
   * that cannot attach to a console whose shell has gone, and five seconds
   * later signals the old shell pid, which Windows may have given to another
   * process (#3994). After the exit there is nothing to list, so that step is
   * answered empty for this terminal before `kill()` releases the rest.
   */
  releaseConpty(): void {
    if (this.conptyReleased) return;
    this.conptyReleased = true;
    try {
      releaseNativePty(this.pty);
    } catch (error) {
      logger.debug('ConPTY release after exit failed', { error });
    }
  }

  /**
   * Windows: closing a ConPTY ends only the processes attached to its
   * console, so a descendant with no console (one started detached) would
   * outlive the shell. End the shell's process tree with `taskkill /T /F`
   * while its parent links still hold, as the supervisor's workload host
   * does, then wait for its exit; the exit releases the ConPTY
   * ({@link releaseConpty}). node-pty's own `kill()` before the exit is only
   * the fallback for a tree taskkill could not end, which is reported, never
   * a clean close.
   */
  private terminateTree(): Promise<void> {
    this.termination ??= (async () => {
      if (this.exited) return;
      const exited = new Promise<void>((resolve) => {
        const subscription = this.pty.onExit(() => {
          subscription.dispose();
          resolve();
        });
      });
      this.trace.taskkill = Date.now();
      const receipt: NonNullable<typeof this.taskkillReceipt> = {
        command: 'unresolved taskkill',
        helper: undefined,
        spawned: false,
        exited: false,
        closed: false,
        stdout: '',
        stderr: '',
      };
      this.taskkillReceipt = receipt;
      const failure = await new Promise<TaskkillFailure | null>((resolve) => {
        receipt.command = windowsSystemUtilityPath('taskkill');
        const helper = execFile(
          receipt.command,
          ['/T', '/F', '/PID', String(this.pid)],
          { timeout: 5_000, windowsHide: true },
          (error) => resolve(error),
        );
        receipt.helper = helper;
        helper.once('spawn', () => {
          receipt.spawned = true;
        });
        helper.once('exit', () => {
          receipt.exited = true;
        });
        helper.prependOnceListener('close', () => {
          receipt.closed = true;
        });
        helper.stdout?.on('data', (chunk: Buffer) => {
          receipt.stdout = (receipt.stdout + chunk.toString('utf8')).slice(
            -2048,
          );
        });
        helper.stderr?.on('data', (chunk: Buffer) => {
          receipt.stderr = (receipt.stderr + chunk.toString('utf8')).slice(
            -2048,
          );
        });
      }).catch(
        (error: unknown): TaskkillFailure =>
          error instanceof Error ? error : new Error(String(error)),
      );
      this.trace.taskkillDone = Date.now();
      this.trace.taskkillResult = failure
        ? `failed (${failure.code ?? failure.message.slice(-2048)})`
        : 'exited 0';
      // 128: the shell had already ended, which leaves nothing to report.
      if (failure && failure.code !== 128) {
        const diagnostic = `Terminal process-tree cleanup failed: ${failure.message.slice(-2048)}; code=${failure.code ?? 'none'}; signal=${failure.signal ?? 'none'}; killed=${failure.killed ?? false}; ${this.describeTermination()}`;
        try {
          if (!this.exited) this.pty.kill();
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new Error(
            `${diagnostic}; native cleanup failed: ${detail.slice(-2048)}`,
          );
        }
        throw new Error(diagnostic);
      }
      await exited;
    })();
    return this.termination;
  }

  async isGone(): Promise<boolean> {
    // Windows keeps no trace of who belonged to a console that has gone.
    if (process.platform === 'win32' || !this.exited || !this.controllingTty)
      return false;
    return isPtyTreeGone(this.pid, this.controllingTty).catch(() => false);
  }

  private terminateGroups(): Promise<void> {
    this.termination ??= (async () => {
      try {
        await terminatePtyProcessGroups(
          this.pid,
          () => !this.exited,
          this.controllingTty,
        );
      } catch (error) {
        // The next one tries again, not what is known to have failed.
        this.termination = undefined;
        if (!this.exited) this.pty.kill('SIGKILL');
        throw error;
      }
    })();
    return this.termination;
  }

  get pid(): number {
    return this.pty.pid;
  }

  async getCwd(): Promise<string | null> {
    if (process.platform === 'linux') {
      try {
        return readlinkSync(`/proc/${this.pid}/cwd`);
      } catch {
        return null;
      }
    }
    if (process.platform !== 'darwin') return null;

    return new Promise((resolve) => {
      // `lsof` is the supported way to inspect another process's cwd on
      // macOS. execFile keeps the numeric pid out of shell interpolation.
      execFile(
        'lsof',
        ['-a', '-d', 'cwd', '-p', String(this.pid), '-Fn'],
        { timeout: 1_000 },
        (error, stdout) => {
          if (error) {
            resolve(null);
            return;
          }
          const cwd = stdout
            .split(/\r?\n/)
            .find((line) => line.startsWith('n'))
            ?.slice(1);
          resolve(cwd || null);
        },
      );
    });
  }

  /**
   * Where an ending stands now: the tree kill (Windows), the shell's exit
   * event (on Windows it follows node-pty's flush of ConPTY output, re-armed
   * by each chunk), the last output and whether output is paused.
   */
  describeTermination(): string {
    const now = Date.now();
    const { trace } = this;
    const ago = (at: number | undefined) =>
      at === undefined ? 'never' : `${now - at} ms ago`;
    const parts: string[] = [];
    if (trace.taskkill !== undefined)
      parts.push(
        trace.taskkillDone === undefined
          ? `taskkill running for ${now - trace.taskkill} ms`
          : `taskkill ${trace.taskkillResult} after ${trace.taskkillDone - trace.taskkill} ms`,
      );
    parts.push(
      trace.exit === undefined
        ? 'no exit event yet'
        : `exit event ${ago(trace.exit)}`,
      `last output ${ago(trace.output)}`,
    );
    if (this.paused) parts.push('output paused');
    const receipt = this.taskkillReceipt;
    if (receipt) {
      parts.push(
        `utility=${JSON.stringify(receipt.helper?.spawnfile || receipt.command)}`,
        `helper pid=${receipt.helper?.pid ?? 'unassigned'}`,
        `killed=${receipt.helper?.killed ?? false}`,
        `spawn=${receipt.spawned ? 'observed' : 'pending'}`,
        `exit=${receipt.exited ? 'observed' : 'pending'} (code=${receipt.helper?.exitCode ?? 'none'}, signal=${receipt.helper?.signalCode ?? 'none'})`,
        `close=${receipt.closed ? 'observed' : 'pending'}`,
        `stdout=${JSON.stringify(receipt.stdout)}`,
        `stderr=${JSON.stringify(receipt.stderr)}`,
      );
    }
    return parts.join('; ');
  }

  pause(): void {
    this.paused = true;
    this.pty.pause();
    if (process.platform === 'win32' || this.pauseWatch) return;
    // node-pty may destroy a paused socket 200 ms after child exit, before
    // publishing onExit. Check only the owned child; never signal a census PID.
    const epoch = ++this.pauseEpoch;
    let delay = 50;
    const check = () => {
      // kill(pid, 0) succeeds for zombies and macOS E (exiting) children.
      execFile(
        'ps',
        ['-p', String(this.pid), '-o', 'stat='],
        { timeout: 500, maxBuffer: 4096, windowsHide: true },
        (error, stdout, stderr) => {
          if (epoch !== this.pauseEpoch || !this.paused) return;
          // ps exits 1 with no output when the selected PID no longer exists.
          const gone =
            error?.code === 1 &&
            !error.killed &&
            !error.signal &&
            !stdout.trim() &&
            !stderr.trim();
          if (gone || (!error && /[ZE]/.test(stdout.trim()))) {
            this.outputIncomplete = true;
            this.resume();
            return;
          }
          // Failed observations are unknown, never permission to bypass pressure.
          delay = Math.min(delay * 2, 1000);
          this.pauseWatch = setTimeout(check, delay);
          this.pauseWatch.unref();
        },
      );
    };
    this.pauseWatch = setTimeout(check, delay);
    this.pauseWatch.unref();
  }
  resume(): void {
    this.pauseEpoch++;
    clearTimeout(this.pauseWatch);
    this.pauseWatch = undefined;
    this.paused = false;
    this.pty.resume();
  }

  write(data: string): void {
    this.pty.write(data);
  }

  resize(cols: number, rows: number): void {
    this.pty.resize(cols, rows);
  }

  kill(signal?: string): void {
    this.pty.kill(signal);
  }

  onData(cb: (data: string) => void): () => void {
    const disposable = this.pty.onData(cb);
    if (this.startupReadPaused) {
      this.startupReadPaused = false;
      if (!this.paused) this.pty.resume();
    }
    return () => disposable.dispose();
  }

  onExit(
    cb: (event: {
      exitCode: number;
      signal: number | null;
      outputIncomplete?: boolean;
    }) => void,
  ): () => void {
    if (this.exitEvent) {
      const event = this.exitEvent;
      let active = true;
      queueMicrotask(() => {
        if (active)
          cb({
            exitCode: event.exitCode,
            signal: event.signal ?? null,
            outputIncomplete: this.outputIncomplete,
          });
      });
      return () => {
        active = false;
      };
    }
    const disposable = this.pty.onExit(({ exitCode, signal }) =>
      cb({
        exitCode,
        signal: signal ?? null,
        outputIncomplete: this.outputIncomplete,
      }),
    );
    return () => disposable.dispose();
  }
}

export class NodePtyAdapter implements IPtyAdapter {
  /**
   * Test seam: production always uses the module-cached `getNodePty`, so one
   * failed native load degrades every adapter instance identically.
   */
  constructor(
    private readonly loadNodePty: () => Promise<
      typeof import('node-pty')
    > = getNodePty,
  ) {}

  /**
   * Loads the native module or converts its rejection into the one specific,
   * actionable degraded-terminal error (#1244). A missing or unbuildable
   * node-pty must never surface as a generic spawn failure.
   */
  private async requireNodePty(): Promise<typeof import('node-pty')> {
    try {
      return await this.loadNodePty();
    } catch (error) {
      throw new PtyUnavailableError(
        terminalPtyUnavailableReason(describeTerminalPtyLoadFailure(error)),
      );
    }
  }

  async probeCapability(): Promise<TerminalCapability> {
    try {
      await this.requireNodePty();
      return { state: 'available' };
    } catch (error) {
      return {
        state: 'unavailable',
        reason:
          error instanceof PtyUnavailableError
            ? error.message
            : terminalPtyUnavailableReason(
                describeTerminalPtyLoadFailure(error),
              ),
      };
    }
  }

  async spawn(input: {
    shell: string;
    args?: string[];
    cwd: string;
    cols: number;
    rows: number;
    env: NodeJS.ProcessEnv;
  }): Promise<IPtyProcess> {
    const nodePty = await this.requireNodePty();
    const name =
      process.platform === 'win32' ? 'xterm-color' : 'xterm-256color';
    const launch = prepareChildWorkload(
      input.shell,
      input.args ?? [],
      input.env,
    );
    let pty: import('node-pty').IPty | undefined;
    let proc: NodePtyProcess | undefined;
    let exited = false;
    let startupExit: { dispose(): void } | undefined;
    try {
      pty = nodePty.spawn(
        launch?.command ?? input.shell,
        launch?.args ?? input.args ?? [],
        {
          name,
          cwd: input.cwd,
          cols: input.cols,
          rows: input.rows,
          env: (launch?.env ?? input.env) as Record<string, string>,
        },
      );
      startupExit = pty.onExit(() => {
        exited = true;
      });
      // Retain early output until the consumer has installed its data listener.
      const starting = process.platform === 'win32' && pty.pid <= 0;
      if (starting) pty.pause();
      if (pty.pid === 0) await waitForPendingPtyPid(pty);
      if (exited) throw new Error('PTY exited before startup completed');
      if (!Number.isSafeInteger(pty.pid) || pty.pid <= 0) {
        throw new Error('PTY startup did not report a positive process ID');
      }
      const result = new NodePtyProcess(pty, starting);
      proc = result;
      trackChildWorkload(launch, pty.pid);
      result.onExit(() => {
        void closeChildWorkload(result.pid).catch((error) =>
          logger.warn('Terminal workload cleanup failed', { error }),
        );
      });
      return result;
    } catch (error) {
      if (pty && (!exited || pty.pid > 0)) {
        try {
          if (proc) proc.releaseConpty();
          else releaseNativePty(pty);
        } catch (cleanupError) {
          logger.warn('Failed PTY launch cleanup failed', {
            error: cleanupError,
          });
        }
      }
      try {
        await launch?.close();
      } catch (cleanupError) {
        logger.warn('Failed terminal workload cleanup failed', {
          error: cleanupError,
        });
      }
      throw error;
    } finally {
      startupExit?.dispose();
    }
  }
}
