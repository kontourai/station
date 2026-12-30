import type { EngineConnectionId } from '@kontourai/station-contracts/agent-identity';
import type { AppConfig } from '@kontourai/station-contracts/config';
import {
  type ControlPlaneObservation,
  engineControlPlaneCapability,
  resolveEngineCapabilityMatrix,
} from '@kontourai/station-contracts/engine-capability-matrix';

interface CheckedEngineConnection {
  id: EngineConnectionId;
  type: string;
  enabled: boolean;
  engineId?: string;
  capabilities: string[];
  controlPlaneObservation?: ControlPlaneObservation;
  /** Its readiness check did not answer; it is neither ready nor missing. */
  unverified: boolean;
}

/**
 * Whether an engine that did not answer its check could still change which
 * engine runs the built-in Agent. While it could, nothing is adopted: naming
 * the engine that did answer would let a timeout choose for the person. A
 * choice already made waits for no answer; it stays, ready or not.
 */
export function builtinEngineAwaitsCheck(
  explicitConnectionId: AppConfig['builtinAgentEngineConnectionId'],
  stationChatReady: boolean,
  connections: readonly CheckedEngineConnection[],
): boolean {
  if (explicitConnectionId !== undefined || stationChatReady) return false;
  return connections.some((connection) => {
    if (
      !connection.enabled ||
      !connection.unverified ||
      !connection.capabilities.includes('agent-runtime')
    )
      return false;
    const matrix = resolveEngineCapabilityMatrix(connection.id, {
      type: connection.type,
      engineId: connection.engineId,
    });
    return (
      matrix.engineId !== 'station' &&
      engineControlPlaneCapability(
        matrix,
        connection.controlPlaneObservation,
      ) !== 'chat-only'
    );
  });
}

const RECHECK_DELAYS_MS = [5_000, 15_000, 30_000, 60_000] as const;

/**
 * Finds the engine the built-in Agent runs on when nobody has chosen one, and
 * reloads that Agent once it has an answer. Startup asks no engine: Station
 * opens, `begin` looks for the first time, and an engine that stays silent is
 * asked again later. So it is picked up without a restart.
 */
export class BuiltinEngineRecheck {
  private wanted = false;
  private attempt = 0;
  private timer: NodeJS.Timeout | undefined;
  private looking: Promise<void> | undefined;
  private isOpen = false;
  private open!: () => void;
  private readonly opened = new Promise<void>((resolve) => {
    this.open = resolve;
  });

  constructor(
    private readonly deps: {
      awaitsCheck(): Promise<boolean>;
      reload(): Promise<void>;
      stopped(): boolean;
      onError(error: unknown): void;
      /** Runtime timers, cleared at shutdown. */
      timers(): NodeJS.Timeout[];
      delaysMs?: readonly number[];
    },
  ) {}

  /** Whether an engine may still be found, so today's one is a stopgap. */
  get undecided(): boolean {
    return this.wanted || this.looking !== undefined;
  }

  /** The Agents are published: a look may reload one from now on. */
  begin(): void {
    this.isOpen = true;
    this.open();
    if (this.wanted) void this.look();
  }

  /** Every resolution of the binding reports whether it still waits. */
  update(awaitsCheck: boolean): void {
    this.wanted = awaitsCheck;
    if (!awaitsCheck) {
      this.attempt = 0;
      this.clear();
    } else if (!this.looking) this.schedule();
  }

  /** Looks now, or joins the look that is running. Nothing to find: returns. */
  async settle(): Promise<void> {
    if (this.undecided) await this.look();
  }

  private clear(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    const timers = this.deps.timers();
    const index = timers.indexOf(this.timer);
    if (index >= 0) timers.splice(index, 1);
    this.timer = undefined;
  }

  private schedule(): void {
    if (this.timer || !this.isOpen || this.deps.stopped()) return;
    const delays = this.deps.delaysMs ?? RECHECK_DELAYS_MS;
    this.timer = setTimeout(
      () => {
        this.attempt += 1;
        void this.look();
      },
      delays[Math.min(this.attempt, delays.length - 1)],
    );
    this.timer.unref?.();
    this.deps.timers().push(this.timer);
  }

  private look(): Promise<void> {
    this.clear();
    this.looking ??= this.run().finally(() => {
      this.looking = undefined;
      if (this.wanted) this.schedule();
    });
    return this.looking;
  }

  private async run(): Promise<void> {
    await this.opened;
    if (this.deps.stopped()) return;
    try {
      if (!(await this.deps.awaitsCheck())) {
        this.wanted = false;
        if (!this.deps.stopped()) await this.deps.reload();
      }
    } catch (error) {
      this.wanted = true;
      this.deps.onError(error);
    }
  }
}
