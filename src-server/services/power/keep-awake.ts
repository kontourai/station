import type { AppConfig } from '@kontourai/station-contracts/config';
import type {
  KeepAwakeStatus,
  KeepAwakeWork,
} from '@kontourai/station-contracts/system-status';
import type { Logger } from '../../utils/logger.js';
import {
  type AwakeCommand,
  type AwakeHold,
  awakeCommand,
  holdAwake,
} from './awake-hold.js';
import { type Battery, readBattery } from './battery.js';

/** At or below this charge, on battery, the computer may sleep. */
const BATTERY_FLOOR_PERCENT = 20;
const CHECK_MS = 5_000;
/** Bridges the pause between two steps of the same work. */
const RELEASE_AFTER_MS = 30_000;
const BATTERY_EVERY_MS = 30_000;
const PROVEN_MS = 10_000;
const RETRY_FIRST_MS = 5_000;
const RETRY_MAX_MS = 5 * 60_000;

/** Counts one kind of running work; read every few seconds, so from memory. */
export type RunningWork = () => number;

export interface KeepAwakeOptions {
  logger?: Pick<Logger, 'info' | 'warn'>;
  platform?: NodeJS.Platform;
  command?: AwakeCommand | undefined;
  hold?: typeof holdAwake;
  battery?: () => Promise<Battery | undefined>;
  now?: () => number;
}

/**
 * Keeps the Station computer awake while this Station runs something.
 *
 * The server owns this, not the desktop app: both ways of running Station
 * start the same server, so one Station never asks twice. Each source counts
 * only work this Station itself runs. Work it asked another Station for keeps
 * that Station's computer awake, not this one.
 */
export class KeepAwake {
  private readonly sources = new Map<keyof KeepAwakeWork, Set<RunningWork>>();
  private readonly platform: NodeJS.Platform;
  private readonly command: AwakeCommand | undefined;
  private readonly hold: typeof holdAwake;
  private readonly readBattery: () => Promise<Battery | undefined>;
  private readonly now: () => number;
  private readonly logger: KeepAwakeOptions['logger'];

  private enabled = true;
  private timer: ReturnType<typeof setInterval> | undefined;
  private current: AwakeHold | undefined;
  private heldSince: number | undefined;
  private lastWorkAt: number | undefined;
  private battery: Battery | undefined;
  private batteryReadAt: number | undefined;
  private batteryRead: Promise<void> | undefined;
  private retryAt = 0;
  private retryMs = RETRY_FIRST_MS;
  private failed = false;

  constructor(options: KeepAwakeOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.command =
      'command' in options
        ? options.command
        : awakeCommand(this.platform, process.pid);
    this.hold = options.hold ?? holdAwake;
    this.readBattery = options.battery ?? (() => readBattery(this.platform));
    this.now = options.now ?? Date.now;
    this.logger = options.logger;
  }

  /** Adds a kind of running work. Returns its removal. */
  watch(kind: keyof KeepAwakeWork, count: RunningWork): () => void {
    const counts = this.sources.get(kind) ?? new Set();
    this.sources.set(kind, counts.add(count));
    return () => void counts.delete(count);
  }

  configure(config: Pick<AppConfig, 'keepAwakeWhileAgentsWork'>): void {
    this.enabled = config.keepAwakeWhileAgentsWork !== false;
    if (this.timer) this.check();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.check(), CHECK_MS);
    this.timer.unref?.();
    this.check();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.release();
  }

  status(): KeepAwakeStatus {
    const work = this.countWork();
    return {
      state: this.state(work),
      work,
      batteryFloorPercent: BATTERY_FLOOR_PERCENT,
      ...(this.battery ? { battery: this.battery } : {}),
      platform: this.platform,
    };
  }

  private state(work: KeepAwakeWork): KeepAwakeStatus['state'] {
    if (!this.enabled) return 'off';
    if (this.heldSince !== undefined) return 'awake';
    if (!running(work)) return 'idle';
    if (this.batteryLow()) return 'battery';
    return this.failed || !this.command ? 'unavailable' : 'starting';
  }

  private countWork(): KeepAwakeWork {
    const total = (kind: keyof KeepAwakeWork) => {
      let count = 0;
      for (const source of this.sources.get(kind) ?? []) {
        try {
          count += source();
        } catch (error) {
          // One broken count must not hide the others or stop the check.
          this.logger?.warn('Keep awake could not count running work', {
            kind,
            error,
          });
        }
      }
      return count;
    };
    return {
      chats: total('chats'),
      automations: total('automations'),
      jobs: total('jobs'),
    };
  }

  private batteryLow(): boolean {
    return (
      this.battery?.discharging === true &&
      this.battery.percent <= BATTERY_FLOOR_PERCENT
    );
  }

  private check(): void {
    const now = this.now();
    if (running(this.countWork())) this.lastWorkAt = now;
    const wanted =
      this.enabled &&
      this.lastWorkAt !== undefined &&
      now - this.lastWorkAt < RELEASE_AFTER_MS;
    if (!wanted) {
      this.release();
      return;
    }
    this.refreshBattery(now);
    // The first reading decides whether to start at all, so wait for it.
    if (this.batteryReadAt === undefined) return;
    if (this.batteryLow()) {
      this.release();
      return;
    }
    if (!this.current && now >= this.retryAt) this.acquire();
    // A program that starts and ends at once has not worked, so the pause
    // between tries keeps growing until one has lasted.
    if (this.heldSince !== undefined && now - this.heldSince >= PROVEN_MS) {
      this.failed = false;
      this.retryMs = RETRY_FIRST_MS;
    }
  }

  private acquire(): void {
    if (!this.command) return;
    this.current = this.hold(this.command, {
      onHeld: () => {
        this.heldSince = this.now();
      },
      onEnd: (detail) => {
        this.current = undefined;
        this.heldSince = undefined;
        this.retryAt = this.now() + this.retryMs;
        this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
        // Said once until it works again, not at every retry.
        if (!this.failed)
          this.logger?.warn('Could not keep this computer awake', { detail });
        this.failed = true;
      },
    });
  }

  private release(): void {
    const current = this.current;
    this.current = undefined;
    this.heldSince = undefined;
    current?.release();
  }

  private refreshBattery(now: number): void {
    if (this.batteryRead) return;
    if (
      this.batteryReadAt !== undefined &&
      now - this.batteryReadAt < BATTERY_EVERY_MS
    )
      return;
    this.batteryRead = this.readBattery()
      .then(
        (battery) => void (this.battery = battery),
        () => void (this.battery = undefined),
      )
      .finally(() => {
        this.batteryReadAt = this.now();
        this.batteryRead = undefined;
        if (this.timer) this.check();
      });
  }
}

function running(work: KeepAwakeWork): boolean {
  return work.chats + work.automations + work.jobs > 0;
}
