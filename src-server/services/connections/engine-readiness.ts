import { ACPStatus } from '@kontourai/station-contracts/acp';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { onCliProbesForgotten } from '../../providers/auth/shared-cli-probe.js';
import { onEngineAccountChanged } from '../acp/engine-auth-status.js';
import type { ConnectionService } from './connection-service.js';
import {
  LastKnownAnswers,
  type UnconfirmedReadiness,
} from './last-known-answers.js';
import { NO_ENGINE_CHECKS } from './no-engine-checks.js';

/** As long as one check of all engines could take until now. */
const NO_ANSWER_AFTER_MS = 12_000;
/** An engine that starts slowly still counts when it answers. */
const ATTEMPT_MS = 60_000;
const FRESH_MS = 30_000;
const RETRY_DELAYS_MS = [15_000, 60_000, 300_000];
const ACP_LOOK_MS = 250;
/** Station's own engine needs any one provider, so it waits for no slow one. */
const OWN_ENGINE_CHECK_MS = 5_000;

export type EngineReadinessRow = AgentConnectionView & {
  /** Absent once the engine has answered; see `EnrichedAgent.readiness`. */
  readiness?: UnconfirmedReadiness;
};

/**
 * How every engine connection stands, without waiting for any.
 *
 * For showing only. Whoever starts an engine asks it then, and never relies on
 * what is remembered here.
 */
export class EngineReadiness {
  private readonly answers: LastKnownAnswers<AgentConnectionView>;
  private readonly stopListening: ReadonlyArray<() => void>;
  private accounts: ReadonlyMap<string, string | undefined> = new Map();

  constructor(
    private readonly connections: Pick<
      ConnectionService,
      'listRuntimeConnections' | 'accountsInUse'
    >,
    changed: () => void,
    onProvidersChanged: (changed: () => void) => () => void,
  ) {
    this.answers = new LastKnownAnswers({
      saved: () => this.saved(),
      version: (row) => savedFacts(row, this.accounts.get(row.id)),
      check: (row, signal) => this.check(row, signal),
      changed,
      limitMs: NO_ANSWER_AFTER_MS,
      attemptMs: ATTEMPT_MS,
      freshMs: FRESH_MS,
      retryDelaysMs: RETRY_DELAYS_MS,
    });
    // Nobody may see "Ready" for what was just changed, signed out or removed.
    this.stopListening = [
      onCliProbesForgotten(() => this.answers.forget()),
      onEngineAccountChanged((id) =>
        this.answers.forget((row) => row.id === id),
      ),
      onProvidersChanged(() => this.answers.forget(isOwnEngine)),
    ];
  }

  async read(): Promise<EngineReadinessRow[]> {
    const known = await this.answers.read();
    return known.map(({ row, readiness }) =>
      readiness && needsAnswer(row) ? { ...row, readiness } : row,
    );
  }

  dispose(): void {
    for (const stop of this.stopListening) stop();
    this.answers.dispose();
  }

  /** What the settings and Station's own records say, asking no engine. */
  private async saved(): Promise<AgentConnectionView[]> {
    const rows = await this.connections.listRuntimeConnections({
      ...NO_ENGINE_CHECKS,
      includeModelConnections: false,
    });
    this.accounts = await this.connections.accountsInUse(rows);
    return rows;
  }

  private async check(
    row: AgentConnectionView,
    signal: AbortSignal,
  ): Promise<AgentConnectionView> {
    if (!needsAnswer(row)) return row;
    if (row.type === 'acp') await this.handshake(row.id, signal);
    const [answered] = await this.connections.listRuntimeConnections({
      only: row.id,
      includeModelCatalog: false,
      includeCommands: false,
      checkTimeoutMs: isOwnEngine(row) ? OWN_ENGINE_CHECK_MS : ATTEMPT_MS,
      signal,
    });
    if (!answered || answered.config.inspectionPartial === true)
      throw new Error(`Engine connection '${row.id}' gave no answer.`);
    return answered;
  }

  /** Station connects to these by itself; this waits until that has ended. */
  private async handshake(id: string, signal: AbortSignal): Promise<void> {
    for (;;) {
      signal.throwIfAborted();
      const row = (await this.saved()).find((saved) => saved.id === id);
      if (!row || handshakeEnded(row.config.acpProbeStatus)) return;
      await new Promise((later) => setTimeout(later, ACP_LOOK_MS));
    }
  }
}

/**
 * An engine that is off needs none, and a refused sign-in is what the engine
 * itself said last, to a message.
 */
function needsAnswer(row: AgentConnectionView): boolean {
  return row.enabled && row.config.signInRefused !== true;
}

/** Station's own engine is ready when any provider is. */
function isOwnEngine(row: AgentConnectionView): boolean {
  return row.config.provider === 'station-agent';
}

function handshakeEnded(status: unknown): boolean {
  return status === ACPStatus.AVAILABLE || status === ACPStatus.UNAVAILABLE;
}

/** What makes an earlier answer worthless once it changes. */
function savedFacts(
  row: AgentConnectionView,
  account: string | undefined,
): string {
  const {
    acpProbeStatus,
    signInRefused,
    signInWorkingSince,
    readinessReason: _reason,
    readinessState: _state,
    inspectionPartial: _partial,
    ...settings
  } = row.config;
  return JSON.stringify([
    row.enabled,
    account,
    settings,
    handshakeEnded(acpProbeStatus) ? acpProbeStatus : 'open',
    signInRefused,
    signInWorkingSince,
    row.readinessEvidence?.smoke?.testedAt,
  ]);
}
