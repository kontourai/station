/**
 * #6864: keeps this computer, and separately its screen, awake while agents
 * work. Both settings are off by default.
 *
 * macOS only: one `/usr/bin/caffeinate` child holds the power assertion.
 * `-w <Station's pid>` makes caffeinate exit when Station does, so a crash or
 * a kill releases it without Station's help. Other platforms are not
 * supported, and {@link keepAwakeSupported} says so to Settings.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { AppConfig } from '@kontourai/station-contracts/config';
import { childProcessEnvironment } from '../../utils/child-process-environment.js';
import type { Logger } from '../../utils/logger.js';

const CAFFEINATE = '/usr/bin/caffeinate';
/** How soon a start or finish of work, or a changed setting, is noticed. */
const CHECK_EVERY_MS = 5_000;

export function keepAwakeSupported(
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): boolean {
  return platform === 'darwin' && exists(CAFFEINATE);
}

/** caffeinate's arguments for the chosen settings; `undefined` holds nothing. */
function caffeinateArgs(
  config: Pick<AppConfig, 'keepComputerAwake' | 'keepScreenAwake'>,
  pid: number,
): string[] | undefined {
  const flags = [
    // `-i`: no idle system sleep. `-d`: no idle display sleep.
    ...(config.keepComputerAwake === true ? ['-i'] : []),
    ...(config.keepScreenAwake === true ? ['-d'] : []),
  ];
  return flags.length ? [...flags, '-w', String(pid)] : undefined;
}

export interface KeepAwakeDeps {
  readAppConfig: () => Pick<AppConfig, 'keepComputerAwake' | 'keepScreenAwake'>;
  /** Whether an agent is working now. Read only while a setting is on. */
  working: () => boolean;
  logger: Pick<Logger, 'info' | 'warn'>;
  supported?: boolean;
  /** Test seam: starts the holder. */
  start?: (args: string[]) => Pick<ChildProcess, 'kill' | 'once'>;
  pid?: number;
}

export class KeepAwake {
  private held:
    | { key: string; child: Pick<ChildProcess, 'kill' | 'once'> }
    | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private reportedFailure = false;

  constructor(private readonly deps: KeepAwakeDeps) {}

  start(): void {
    if (this.timer || !(this.deps.supported ?? keepAwakeSupported())) return;
    this.timer = setInterval(() => this.check(), CHECK_EVERY_MS);
    this.timer.unref?.();
    this.check();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.release();
  }

  /** Holds, changes or releases to match the settings and the work now. */
  check(): void {
    let args: string[] | undefined;
    try {
      args = caffeinateArgs(
        this.deps.readAppConfig(),
        this.deps.pid ?? process.pid,
      );
      if (args && !this.deps.working()) args = undefined;
    } catch (error) {
      // Unknown state never holds a computer awake.
      this.warnOnce(error);
      args = undefined;
    }
    const key = args?.join(' ');
    if (this.held?.key === key) return;
    this.release();
    if (args && key) this.hold(args, key);
  }

  private hold(args: string[], key: string): void {
    try {
      const child = (
        this.deps.start ??
        ((argv) =>
          spawn(CAFFEINATE, argv, {
            stdio: 'ignore',
            windowsHide: true,
            // Never the server's own credentials.
            env: childProcessEnvironment(),
          }))
      )(args);
      const held = { key, child };
      this.held = held;
      // Ended by someone else, or never started: the next check tries again.
      const gone = () => {
        if (this.held === held) this.held = undefined;
      };
      child.once('exit', gone);
      child.once('error', (error) => {
        gone();
        this.warnOnce(error);
      });
    } catch (error) {
      this.warnOnce(error);
    }
  }

  private release(): void {
    const held = this.held;
    this.held = undefined;
    held?.child.kill();
  }

  private warnOnce(error: unknown): void {
    if (this.reportedFailure) return;
    this.reportedFailure = true;
    this.deps.logger.warn('Station could not keep this computer awake', {
      error,
    });
  }
}
