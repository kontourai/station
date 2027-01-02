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
/** Its models and its commands, each with `ENGINE_DISCOVERY_LIMIT_MS`. */
const OFFER_MS = 45_000;
const ACP_LOOK_MS = 250;
/** Station's own engine needs any one provider, so it waits for no slow one. */
const OWN_ENGINE_CHECK_MS = 5_000;

/**
 * How every engine connection stands, without waiting for any.
 *
 * For showing only. Whoever starts an engine asks it then, and never relies on
 * what is remembered here.
 */
export class EngineReadiness {
  private readonly answers: LastKnownAnswers<AgentConnectionView>;
  /** Models and commands, apart: they take longer than whether it is ready. */
  private readonly offers: LastKnownAnswers<AgentConnectionView>;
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
    const rows = {
      saved: () => this.saved(),
      version: (row: AgentConnectionView) =>
        savedFacts(row, this.accounts.get(row.id)),
      stand: (row: AgentConnectionView) =>
        row.readinessEvidence?.smoke?.testedAt ?? '',
      changed,
      freshMs: FRESH_MS,
      retryDelaysMs: RETRY_DELAYS_MS,
    };
    this.answers = new LastKnownAnswers({
      ...rows,
      check: (row, signal) => this.check(row, signal),
      limitMs: NO_ANSWER_AFTER_MS,
      attemptMs: ATTEMPT_MS,
    });
    this.offers = new LastKnownAnswers({
      ...rows,
      check: async (row, signal) =>
        listsModels(row) ? this.ask(row, signal, true) : row,
      limitMs: OFFER_MS,
      attemptMs: ATTEMPT_MS,
    });
    // Nobody may see "Ready" for what was just changed, signed out or removed.
    this.stopListening = [
      onCliProbesForgotten(() => this.forget(() => true)),
      onEngineAccountChanged((id) => this.forget((row) => row.id === id)),
      onProvidersChanged(() => this.forget(usesProviders)),
    ];
  }

  /** Whether each engine can be used. */
  async read(): Promise<AgentConnectionView[]> {
    const known = await this.answers.read();
    return known.map(({ row, readiness }) =>
      readiness && needsAnswer(row) ? { ...row, readiness } : row,
    );
  }

  /** The same with all that an engine can tell, its models and commands too. */
  async list(): Promise<AgentConnectionView[]> {
    const saved = this.saved();
    const [known, offered] = await Promise.all([
      this.answers.read(saved),
      this.offers.read(saved),
    ]);
    const offers = new Map(offered.map((offer) => [offer.row.id, offer]));
    return known.map(({ row, readiness }) => {
      if (readiness)
        return row.config.signInRefused === true
          ? row
          : unanswered(row, needsAnswer(row) ? readiness : undefined);
      const offer = offers.get(row.id);
      if (!offer || !listsModels(row) || offer.readiness === 'no-answer')
        return row;
      if (!offer.readiness && offer.row.status === row.status) return offer.row;
      const { runtimeCatalog: _none, ...ready } = row;
      return offer.row.runtimeCatalog && !offer.readiness
        ? { ...ready, runtimeCatalog: offer.row.runtimeCatalog }
        : ready;
    });
  }

  /** A person asks about this one again. */
  async askAgain(id: string): Promise<void> {
    this.offers.forget((row) => row.id === id);
    await this.answers.askAgain(id);
  }

  dispose(): void {
    for (const stop of this.stopListening) stop();
    this.answers.dispose();
    this.offers.dispose();
  }

  private forget(about: (row: AgentConnectionView) => boolean): void {
    this.answers.forget(about);
    this.offers.forget(about);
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
    if (row.type === 'acp' && needsAnswer(row))
      await this.handshake(row.id, signal);
    const answered = await this.ask(row, signal, false);
    if (answered.config.inspectionPartial === true)
      throw new Error(`Engine connection '${row.id}' gave no answer.`);
    return answered;
  }

  /** One that is off is only looked for on this computer, and never started. */
  private async ask(
    row: AgentConnectionView,
    signal: AbortSignal,
    withOffer: boolean,
  ): Promise<AgentConnectionView> {
    const own = isOwnEngine(row);
    const [answered] = await this.connections.listRuntimeConnections({
      only: row.id,
      // One that is off tells why it lists no models.
      includeModelCatalog: withOffer || !row.enabled,
      includeCommands: withOffer,
      // No other engine depends on what a provider says.
      includeModelConnections: own,
      checkTimeoutMs: own ? OWN_ENGINE_CHECK_MS : ATTEMPT_MS,
      signal,
    });
    if (!answered) throw new Error(`Engine connection '${row.id}' is gone.`);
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

/** Its own, or the ones an engine is routed through. */
function usesProviders(row: AgentConnectionView): boolean {
  return isOwnEngine(row) || row.config.proxyConnectionId !== undefined;
}

/** A connected command tells its models in the handshake already. */
function listsModels(row: AgentConnectionView): boolean {
  return row.enabled && row.type !== 'acp';
}

/** What is saved, without what reads as an answer only because nobody asked. */
function unanswered(
  row: AgentConnectionView,
  readiness: UnconfirmedReadiness | undefined,
): AgentConnectionView {
  const {
    runtimeCatalog: _models,
    readinessEvidence: _evidence,
    ...saved
  } = row;
  const {
    readinessReason: _reason,
    readinessState: _state,
    ...config
  } = saved.config;
  return {
    ...saved,
    config,
    prerequisites: [],
    setup: {
      state: row.setup.configured ? 'configured' : 'available',
      detected: false,
      configured: row.setup.configured,
    },
    ...(readiness ? { status: 'degraded', readiness } : {}),
  };
}

export function handshakeEnded(status: unknown): boolean {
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
    row.routeFailures,
    account,
    settings,
    handshakeEnded(acpProbeStatus) ? acpProbeStatus : 'open',
    signInRefused,
    signInWorkingSince,
  ]);
}
