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
 * the engine that did answer would let a timeout choose for the person.
 */
export function builtinEngineAwaitsCheck(
  explicitConnectionId: AppConfig['builtinAgentEngineConnectionId'],
  stationChatReady: boolean,
  connections: readonly CheckedEngineConnection[],
): boolean {
  if (explicitConnectionId === null) return false;
  const waiting = connections.filter(
    (connection) => connection.enabled && connection.unverified,
  );
  if (explicitConnectionId !== undefined)
    return waiting.some(({ id }) => id === explicitConnectionId);
  if (stationChatReady) return false;
  return waiting.some((connection) => {
    if (!connection.capabilities.includes('agent-runtime')) return false;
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
 * Asks again, in the background, about an engine the built-in Agent is waiting
 * for, and reloads that Agent once it has an answer. So an engine that was
 * silent at startup is picked up without a restart.
 */
export class BuiltinEngineRecheck {
  private wanted = false;
  private running = false;
  private attempt = 0;
  private timer: NodeJS.Timeout | undefined;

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

  /** Every resolution of the binding reports whether it still waits. */
  update(awaitsCheck: boolean): void {
    this.wanted = awaitsCheck;
    if (!awaitsCheck) {
      this.attempt = 0;
      this.clear();
    } else if (!this.running) this.schedule();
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
    if (this.timer || this.deps.stopped()) return;
    const delays = this.deps.delaysMs ?? RECHECK_DELAYS_MS;
    this.timer = setTimeout(
      () => void this.run(),
      delays[Math.min(this.attempt, delays.length - 1)],
    );
    this.timer.unref?.();
    this.deps.timers().push(this.timer);
  }

  private async run(): Promise<void> {
    this.clear();
    if (this.deps.stopped()) return;
    this.running = true;
    this.attempt += 1;
    try {
      if (!(await this.deps.awaitsCheck())) {
        this.wanted = false;
        if (!this.deps.stopped()) await this.deps.reload();
      }
    } catch (error) {
      this.wanted = true;
      this.deps.onError(error);
    } finally {
      this.running = false;
      if (this.wanted) this.schedule();
    }
  }
}
