/**
 * One shared connection attempt per tool server.
 *
 * Agents share tool servers, and a server may answer in milliseconds, in
 * twenty seconds, or never. Starting Station and saving a setting both build
 * every Agent, so neither may wait for a server to decide. A caller waits only
 * until `TOOL_SERVER_WAIT_MS` after the attempt began, however many Agents or
 * reloads join it; the attempt itself carries on, and its owner is told when
 * the server answers so the Agents that went without can be given its tools.
 *
 * A server that has answered keeps its connection across reloads, and a tool
 * that is running keeps the connection it began on. Changing,
 * turning off or deleting a server retires its claims through
 * `MCPLocalConnectionCustody`, so nothing here outlives that decision.
 */
import type { ToolDef } from '@kontourai/station-contracts/tool';
import {
  type MCPLocalClaim,
  type MCPLocalConnectionCustody,
  MCPLocalCustodyError,
} from '@kontourai/station-shared/mcp';
import type { ConfigLoader } from '../../domain/config-loader.js';
import type { IntegrationSecretResolver } from '../../services/secrets/secret-binding-administration.js';
import { withinDeadline } from '../../utils/bounded-async.js';
import { sameMCPConnectionDefinition } from './mcp-definition-currentness.js';
import { toolCallRunningMs, toolCallsEnded } from './tool-calls-under-way.js';

export interface ToolServerLimits {
  /** How long a start or a reload waits, counted from the attempt. */
  waitMs: number;
  /** Past the SDK's own 60 s request limit, for a transport that has none. */
  attemptMs: number;
  /** A connected server that does not answer this check is connected again. */
  checkMs: number;
  /**
   * A server running a tool may answer nothing else, so it is not checked for
   * this long. After that it is, and one that does not answer is replaced for
   * new calls only.
   */
  busyMs: number;
  /** Past this a server is taken to be silent, and no message waits for it. */
  firstAnswerMs: number;
  retryDelaysMs: readonly number[];
}

const LIMITS: ToolServerLimits = {
  waitMs: 2_000,
  attemptMs: 75_000,
  checkMs: 1_000,
  busyMs: 10 * 60_000,
  firstAnswerMs: 10_000,
  retryDelaysMs: [15_000, 60_000, 300_000],
};

/** What an Agent's health shows for one of its tool servers. */
export interface ToolServerConnectionStatus {
  connected: boolean;
  /** No answer yet, and Station is still trying. */
  connecting?: true;
  error?: string;
}

/** The server has not answered yet; the attempt goes on without this caller. */
export class ToolServerConnectingError extends Error {
  constructor(readonly toolId: string) {
    super(`Integration '${toolId}' is still connecting.`);
    this.name = 'ToolServerConnectingError';
  }
}

class ToolServerAttemptTimeoutError extends Error {
  constructor(toolId: string) {
    super(`Integration '${toolId}' timed out.`);
    this.name = 'ToolServerAttemptTimeoutError';
  }
}

export interface ToolServerOpener<C> {
  /** Connect and read the catalog with `claim`, which this module owns. */
  open(claim: MCPLocalClaim): Promise<C>;
  /**
   * Whether an established connection still answers, bringing its catalog up
   * to date. Absent when the connection cannot be asked. `whileBusy` asks it
   * during a tool call too.
   */
  check?(
    connection: C,
    timeoutMs: number,
    whileBusy: boolean,
  ): Promise<boolean>;
  /** Whether a later attempt could succeed with nothing changed. */
  retryable(error: unknown): boolean;
  /** `begin` again from the saved settings, or not at all if they changed. */
  reopen(): Promise<void>;
}

/**
 * The claim a loader read the definition under. A new attempt takes it over,
 * so nothing can change between that read and the connection.
 */
export interface OfferedClaim {
  claim: MCPLocalClaim;
  taken(): void;
}

/** What a loader needs to open a connection, whichever engine it serves. */
export interface ToolServerConnectionSources {
  configLoader: Pick<ConfigLoader, 'getProjectHomeDir' | 'loadIntegration'>;
  serverPort: number;
  integrationSecretResolver: IntegrationSecretResolver | undefined;
  custody: MCPLocalConnectionCustody;
  logger: any;
}

/** `ToolServerOpener.reopen`, from the settings as they are now. */
export async function reopenToolServer(
  toolId: string,
  toolDef: ToolDef,
  sources: ToolServerConnectionSources,
  opener: (
    toolId: string,
    toolDef: ToolDef,
    sources: ToolServerConnectionSources,
  ) => ToolServerOpener<unknown>,
): Promise<void> {
  const current = await sources.configLoader
    .loadIntegration(toolId)
    .catch(() => undefined);
  if (
    !current ||
    current.enabled === false ||
    !sameMCPConnectionDefinition(toolDef, current)
  )
    return;
  await toolServerConnectionsFor(sources.custody).begin(
    toolId,
    current,
    opener(toolId, current, sources),
  );
}

/** The runtime that publishes connections to its Agents. */
export interface ToolServerConnectionsOwner {
  /** A server answered after a caller had gone on without it. */
  connected(toolId: string): void;
  /** A server gave up after a caller had gone on without it. */
  failed(toolId: string, error: unknown): void;
  /** Whether a published Agent uses `connection`, so its owner closes it. */
  inUse(connection: unknown): boolean;
}

interface Attempt {
  definition: ToolDef;
  claim: MCPLocalClaim;
  startedAt: number;
  connection?: unknown;
  connected: boolean;
  /** A caller went on without it. */
  late: boolean;
  settled: Promise<unknown>;
  checkedAt: number;
  checking?: Promise<boolean>;
  /** A check waits for the tool this server is running. */
  checkDue?: boolean;
}

const pools = new WeakMap<MCPLocalConnectionCustody, ToolServerConnections>();

/** The connections `custody` owns: both tool loaders of a runtime share them. */
export function toolServerConnectionsFor(
  custody: MCPLocalConnectionCustody,
  limits?: ToolServerLimits,
): ToolServerConnections {
  let pool = pools.get(custody);
  if (!pool) {
    pool = new ToolServerConnections(custody, limits);
    pools.set(custody, pool);
  }
  return pool;
}

export class ToolServerConnections {
  private readonly attempts = new Map<string, Attempt>();
  private readonly failures = new Map<string, number>();
  private readonly retries = new Map<string, ReturnType<typeof setTimeout>>();
  private owner: ToolServerConnectionsOwner | undefined;
  private stopped = false;

  constructor(
    private readonly custody: MCPLocalConnectionCustody,
    private readonly limits: ToolServerLimits = LIMITS,
  ) {}

  ownedBy(owner: ToolServerConnectionsOwner): void {
    this.owner = owner;
  }

  /**
   * Start connecting without waiting for the answer. Beginning every server of
   * a start or a reload together is what gives them one wait between them.
   */
  async begin<C>(
    toolId: string,
    definition: ToolDef,
    opener: ToolServerOpener<C>,
  ): Promise<void> {
    await this.attemptFor(toolId, definition, opener);
  }

  /**
   * The server's connection: the established one, the attempt already under
   * way, or a new one. Rejects with `ToolServerConnectingError` when this
   * caller has waited long enough.
   */
  async connect<C>(
    toolId: string,
    definition: ToolDef,
    opener: ToolServerOpener<C>,
    offered?: OfferedClaim,
  ): Promise<C> {
    const attempt = await this.attemptFor(toolId, definition, opener, offered);
    if (!attempt.connected)
      await withinDeadline(attempt.settled, this.waitLeft(attempt), () => {
        attempt.late = true;
        throw new ToolServerConnectingError(toolId);
      });
    return (await attempt.settled) as C;
  }

  /** Still waiting for the first answer since the server was last well. */
  isFirstAttempt(toolId: string): boolean {
    const attempt = this.attempts.get(toolId);
    return (
      !!attempt &&
      !attempt.connected &&
      attempt.claim.isCurrent() &&
      !this.failures.has(toolId) &&
      Date.now() - attempt.startedAt < this.limits.firstAnswerMs
    );
  }

  /** Settles when the attempt under way does, whatever its outcome. */
  async settled(toolId: string): Promise<void> {
    await this.attempts.get(toolId)?.settled.catch(() => undefined);
  }

  /**
   * Connect again the next time the Agents are built: somebody asked to, or
   * what the server was given at its start has changed. Agents in use keep the
   * connection they have until then.
   */
  renew(toolId: string): void {
    const attempt = this.attempts.get(toolId);
    if (!attempt) return;
    this.attempts.delete(toolId);
    this.discard(attempt);
  }

  /** Give up servers no Agent uses any more. */
  retain(toolIds: ReadonlySet<string>): void {
    for (const [toolId, attempt] of this.attempts) {
      if (toolIds.has(toolId)) continue;
      this.attempts.delete(toolId);
      this.discard(attempt);
    }
    for (const toolId of [...this.retries.keys()]) {
      if (!toolIds.has(toolId)) this.cancelRetry(toolId);
    }
    for (const toolId of [...this.failures.keys()]) {
      if (!toolIds.has(toolId)) this.failures.delete(toolId);
    }
  }

  /** No later retry or report. Custody closes the connections themselves. */
  stop(): void {
    this.stopped = true;
    this.owner = undefined;
    for (const toolId of [...this.retries.keys()]) this.cancelRetry(toolId);
  }

  private waitLeft(attempt: Attempt): number {
    return Math.max(0, attempt.startedAt + this.limits.waitMs - Date.now());
  }

  private async attemptFor<C>(
    toolId: string,
    definition: ToolDef,
    opener: ToolServerOpener<C>,
    offered?: OfferedClaim,
  ): Promise<Attempt> {
    const attempt = this.usableAttempt(toolId, definition);
    if (!attempt) return this.start(toolId, definition, opener, offered);
    if (
      !attempt.connected ||
      (await this.stillAnswers(toolId, attempt, opener))
    )
      return attempt;
    // Whoever published it retires it when the replacement is published.
    if (this.attempts.get(toolId) === attempt) {
      this.attempts.delete(toolId);
      this.discard(attempt);
    }
    return (
      this.usableAttempt(toolId, definition) ??
      this.start(toolId, definition, opener, offered)
    );
  }

  private usableAttempt(
    toolId: string,
    definition: ToolDef,
  ): Attempt | undefined {
    const attempt = this.attempts.get(toolId);
    if (!attempt) return undefined;
    if (
      attempt.claim.isCurrent() &&
      sameMCPConnectionDefinition(attempt.definition, definition)
    )
      return attempt;
    this.attempts.delete(toolId);
    this.discard(attempt);
    return undefined;
  }

  private start<C>(
    toolId: string,
    definition: ToolDef,
    opener: ToolServerOpener<C>,
    offered?: OfferedClaim,
  ): Attempt {
    if (this.stopped) throw new MCPLocalCustodyError('stale');
    this.cancelRetry(toolId);
    const claim = offered?.claim ?? this.custody.acquire(toolId, 'managed');
    offered?.taken();
    const attempt: Attempt = {
      definition,
      claim,
      startedAt: Date.now(),
      connected: false,
      late: false,
      settled: Promise.resolve(),
      checkedAt: 0,
    };
    attempt.settled = withinDeadline(
      Promise.resolve().then(() => opener.open(claim)),
      this.limits.attemptMs,
      () => {
        throw new ToolServerAttemptTimeoutError(toolId);
      },
      { unref: true },
    ).then(
      (connection) => {
        attempt.connection = connection;
        attempt.connected = true;
        attempt.checkedAt = Date.now();
        this.failures.delete(toolId);
        if (this.attempts.get(toolId) !== attempt) {
          this.release(claim);
          throw new MCPLocalCustodyError('stale');
        }
        if (attempt.late) this.owner?.connected(toolId);
        return connection;
      },
      async (error: unknown) => {
        const latest = this.attempts.get(toolId) === attempt;
        if (latest) this.attempts.delete(toolId);
        // A claim retired by a change to the server is not a server that failed.
        const superseded = !latest || !claim.isCurrent();
        await this.custody.release(claim).catch(() => undefined);
        if (!superseded) {
          if (attempt.late) this.owner?.failed(toolId, error);
          if (
            error instanceof ToolServerAttemptTimeoutError ||
            opener.retryable(error)
          )
            this.retryLater(toolId, opener);
        }
        throw error;
      },
    );
    // Every caller may already have gone on.
    attempt.settled.catch(() => undefined);
    this.attempts.set(toolId, attempt);
    return attempt;
  }

  /** One check serves every Agent of a reload. */
  private stillAnswers<C>(
    toolId: string,
    attempt: Attempt,
    opener: ToolServerOpener<C>,
  ): Promise<boolean> {
    if (!opener.check) return Promise.resolve(true);
    if (attempt.checking) return attempt.checking;
    if (Date.now() - attempt.checkedAt < this.limits.waitMs)
      return Promise.resolve(true);
    const { checkMs, busyMs } = this.limits;
    const running = toolCallRunningMs(attempt.connection);
    if (running !== undefined && running < busyMs) {
      this.checkOnceIdle(toolId, attempt, opener);
      return Promise.resolve(true);
    }
    attempt.checking = withinDeadline(
      attempt.settled
        .then((connection) =>
          opener.check!(connection as C, checkMs, running !== undefined),
        )
        .catch(() => false),
      checkMs,
      () => false,
    ).finally(() => {
      attempt.checking = undefined;
      attempt.checkedAt = Date.now();
    });
    return attempt.checking;
  }

  /** The check a running tool held up, as soon as that tool has ended. */
  private checkOnceIdle<C>(
    toolId: string,
    attempt: Attempt,
    opener: ToolServerOpener<C>,
  ): void {
    if (attempt.checkDue) return;
    attempt.checkDue = true;
    void toolCallsEnded(attempt.connection)?.then(async () => {
      attempt.checkDue = false;
      if (this.stopped || this.attempts.get(toolId) !== attempt) return;
      if (await this.stillAnswers(toolId, attempt, opener)) return;
      if (this.attempts.get(toolId) === attempt) this.renew(toolId);
    });
  }

  private retryLater<C>(toolId: string, opener: ToolServerOpener<C>): void {
    if (this.stopped || this.retries.has(toolId)) return;
    const failures = this.failures.get(toolId) ?? 0;
    this.failures.set(toolId, failures + 1);
    const { retryDelaysMs } = this.limits;
    const timer = setTimeout(
      () => {
        this.retries.delete(toolId);
        void opener.reopen().then(
          () => {
            const attempt = this.attempts.get(toolId);
            // Nobody waits for a retry, so its answer is always a late one.
            if (attempt?.connected) this.owner?.connected(toolId);
            else if (attempt) attempt.late = true;
          },
          // Custody is still closing the last attempt.
          () => this.retryLater(toolId, opener),
        );
      },
      retryDelaysMs[Math.min(failures, retryDelaysMs.length - 1)],
    );
    timer.unref?.();
    this.retries.set(toolId, timer);
  }

  private cancelRetry(toolId: string): void {
    clearTimeout(this.retries.get(toolId));
    this.retries.delete(toolId);
  }

  private discard(attempt: Attempt): void {
    if (attempt.connected && this.owner?.inUse(attempt.connection)) return;
    const running = toolCallsEnded(attempt.connection);
    if (running) void running.then(() => this.release(attempt.claim));
    else this.release(attempt.claim);
  }

  private release(claim: MCPLocalClaim): void {
    void this.custody.release(claim).catch(() => undefined);
  }
}
