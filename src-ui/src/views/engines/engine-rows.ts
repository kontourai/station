/**
 * Checking engines stay where a successful answer would put them. An engine
 * that stays silent moves to Needs attention and can reconnect without a send.
 */

import { STATION_AGENT_ID } from '@kontourai/station-contracts/agent-identity';
import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import type { ExternalEngineReadinessProjection } from '@kontourai/station-contracts/system-status';
import type {
  AgentConnectionView,
  ConnectionConfig,
} from '@kontourai/station-contracts/tool';
import { deriveFeatures } from '../../components/acp-connections/EngineCapabilitySummary';
import { ACP_SLOW_LABEL } from '../../components/acp-connections/utils';
import { selectChatReadyAgents } from '../../components/agent-selection-policy';
import {
  engineSignInVerified,
  foundEngineAddTarget,
} from '../../components/home/found-engines';
import { connectionEngineId } from '../../utils/execution';
import { joinNames } from '../../utils/joinNames';
import { modelRouteFailureLabel } from '../../utils/modelRouteFailure';
import {
  type ConnectionHealth,
  deriveConnectionHealth,
  engineHealthInput,
  modelHealthInput,
  UNCLEAR_ANSWER,
} from '../connections-hub/connection-health';
import type { ProviderConnection } from '../provider-settings/types';
import { engineRepair } from './engine-repair';

export type EngineGroupId =
  | 'running'
  | 'attention'
  | 'unchecked'
  | 'setup'
  | 'off'
  | 'found';

/** The groups in the order the page lists them. */
export const ENGINE_GROUP_ORDER: readonly EngineGroupId[] = [
  'running',
  'attention',
  'unchecked',
  'setup',
  'off',
  'found',
];

type PillTone = 'positive' | 'caution' | 'negative' | 'neutral';

/** Where an engine's chats run: the sign-in, the proxy or the providers. */
export type RunsThrough =
  /** Claude Code, Codex or Muse Code signed in with the person's own account. */
  | { kind: 'subscription'; engine: 'claude' | 'codex' | 'muse' }
  /** An engine set to connect through a saved provider's key. */
  | { kind: 'proxy'; name: string }
  /** Station's own engine: the providers that passed and those that failed. */
  | { kind: 'providers'; ready: string[]; failing: string[] }
  /** An engine that keeps its own provider setup. */
  | { kind: 'own' };

export interface EngineRowModel {
  group: EngineGroupId;
  /** The connection id; the registry entry id for a found engine. */
  id: string;
  name: string;
  builtIn: boolean;
  status: { label: string; tone: PillTone };
  /** A saved engine that only waits for its sign-in. */
  signInNeeded?: boolean;
  /** Why an engine needs attention, in words. */
  reason?: string;
  /**
   * What the repair and "See why" actions do; only attention rows, and one
   * whose answer was unclear. A
   * row whose fix is somewhere else (Station's own engine, fixed on
   * Providers) names that place and offers no repair.
   */
  attention?: {
    /** `check` sends the engine a message; the others only connect to it. */
    retry: 'acp' | 'connection' | 'check' | null;
    /** The engine only stayed silent, so asking it again sends no message. */
    silent?: true;
    fix?: { label: string; to: string };
  };
  /** The machine's policy does not allow this engine (an Off row). */
  policy: boolean;
  features?: { have: number; total: number };
  /** Models the engine lists now; null when it lists none (off, or not reported). */
  models: number | null;
  runsThrough?: RunsThrough;
  /** Whether Station's last answer is turned off, for the model count's words. */
  off: boolean;
  /** A saved connection (absent for a found engine). */
  connection?: AgentConnectionView;
  registryEntryId?: string;
  /** The engine's account engine, when it has accounts and a readable allowance. */
  allowanceEngine?: 'claude' | 'codex';
  /** When the last check ran, for "Last tried …". */
  lastTriedAt?: string;
}

/** A saved engine whose first add never connected (listed for repair). */
export interface NotConnectedRow {
  id: string;
  name: string;
  slow: boolean;
  /** Its first contact ended at its sign-in. */
  signInNeeded?: boolean;
  /** The saved Enabled switch; an engine that is turned off is not a problem. */
  enabled?: boolean;
  /** The registry entry it was added from, when it was added from one. */
  registryId?: string;
}

const VERDICT_TONE: Record<ConnectionHealth['verdict'], PillTone> = {
  ready: 'positive',
  degraded: 'caution',
  failing: 'negative',
  setup: 'caution',
  waiting: 'neutral',
  off: 'neutral',
};

function visibleModelCount(connection: AgentConnectionView): number | null {
  const catalog = connection.runtimeCatalog;
  const models =
    catalog?.source === 'live'
      ? (catalog.models ?? [])
      : [...(catalog?.models ?? []), ...(catalog?.builtInModels ?? [])];
  const options = connection.config.modelOptions;
  const count =
    models.length > 0
      ? models.length
      : Array.isArray(options)
        ? options.length
        : 0;
  return count > 0 ? count : null;
}

function featureCount(connection: AgentConnectionView) {
  const features = deriveFeatures(
    resolveEngineCapabilityMatrix(connection.id, connection),
  );
  return {
    have: features.filter((feature) => feature.supported).length,
    total: features.length,
  };
}

/**
 * The providers Station's own engine can use: those that passed their check
 * and those that did not. A provider that is saved but untested is neither,
 * so it never counts as something that can run.
 */
function stationProviders(providers: readonly ProviderConnection[]) {
  const ready: string[] = [];
  const failing: string[] = [];
  const unchecked: string[] = [];
  let waiting = false;
  for (const provider of providers) {
    const health = deriveConnectionHealth(modelHealthInput(provider));
    if (health.verdict === 'ready') ready.push(provider.name);
    else if (provider.readiness === 'checking') waiting = true;
    else if (health.needsAttention) failing.push(provider.name);
    else unchecked.push(provider.name);
  }
  return { ready, failing, unchecked, waiting };
}

/**
 * What to do when nothing can start a chat: the engines' own way forward, then
 * Station's own engine. Once a provider is added the engine is waiting on its
 * check, not on one more provider, so the sentence says that and the link goes
 * to Providers.
 */
export function nothingCanStartWords({
  everyEngineOff,
  providersAdded,
}: {
  everyEngineOff: boolean;
  providersAdded: boolean;
}): { sentence: string; providerLink: { label: string; to: string } } {
  const first = everyEngineOff ? 'Turn an engine on' : 'Sign in to an engine';
  return providersAdded
    ? {
        sentence: `${first}. Station's own engine runs once a provider passes its check.`,
        providerLink: { label: 'Open Providers', to: '/customize/providers' },
      }
    : {
        sentence: `${first}, or add a provider so Station's own engine can run.`,
        providerLink: {
          label: 'Add a provider',
          to: '/customize/providers/new',
        },
      };
}

function lastTried(connection: AgentConnectionView): string | undefined {
  return connection.readinessEvidence?.smoke.testedAt;
}

function savedEngineRow(
  connection: AgentConnectionView,
  health: ConnectionHealth,
  providers: readonly ProviderConnection[],
  policyDisallowed: boolean,
): EngineRowModel {
  const engineId = connectionEngineId(connection);
  const builtIn = engineId === 'station';
  const base = {
    id: connection.id,
    name: connection.name,
    builtIn,
    connection,
    models: visibleModelCount(connection),
    features: featureCount(connection),
    off: health.verdict === 'off',
    policy: policyDisallowed,
    ...(engineId === 'claude' || engineId === 'codex'
      ? { allowanceEngine: engineId }
      : {}),
  } satisfies Partial<EngineRowModel>;
  const proxyId = connection.config.proxyConnectionId;
  const proxy =
    typeof proxyId === 'string'
      ? providers.find((provider) => provider.id === proxyId)
      : undefined;

  if (health.verdict === 'off')
    return {
      ...base,
      group: 'off',
      status: {
        label: health.label === 'Disabled' ? 'Off' : health.label,
        tone: 'neutral',
      },
      ...(health.reason ? { reason: health.reason } : {}),
    };

  const status = { label: health.label, tone: VERDICT_TONE[health.verdict] };
  if (connection.readiness === 'no-answer' && health.verdict === 'waiting')
    return {
      ...base,
      group: 'attention',
      status,
      ...(health.reason ? { reason: health.reason } : {}),
      attention: {
        retry: connection.type === 'acp' ? 'acp' : 'connection',
        silent: true,
      },
    };

  // It answered, if not as asked: it stays where it can be used, marked.
  const unclear =
    health.label === UNCLEAR_ANSWER
      ? ({
          status: { label: UNCLEAR_ANSWER, tone: 'caution' },
          attention: { retry: 'check' },
        } as const)
      : undefined;

  if (builtIn) {
    const { ready, failing, unchecked, waiting } = stationProviders(providers);
    // It stands where it will be once it has answered, so nothing moves.
    if (health.verdict === 'waiting' || (waiting && ready.length === 0))
      return {
        ...base,
        group: 'running',
        status: { label: 'Checking…', tone: 'neutral' },
        runsThrough: { kind: 'providers', ready, failing },
      };
    if (health.verdict === 'ready' && ready.length > 0)
      return {
        ...base,
        group: 'running',
        status: { label: 'Ready', tone: 'positive' },
        runsThrough: { kind: 'providers', ready, failing },
        ...unclear,
      };
    // Station's own engine failed its own check: re-checking it is the fix.
    if (health.verdict !== 'ready')
      return {
        ...base,
        group: 'attention',
        status: {
          label: health.label,
          tone: failing.length > 0 ? 'negative' : 'caution',
        },
        ...(health.reason ? { reason: health.reason } : {}),
        attention: {
          retry:
            engineRepair(health.action) === 'check' ? 'check' : 'connection',
        },
        runsThrough: { kind: 'providers', ready, failing },
      };
    // Its own check passed but no provider did: the fix is on Providers, so
    // the row names it and offers no check that could not mend it.
    return {
      ...base,
      group: 'attention',
      status: {
        label: 'Needs a provider',
        tone: failing.length > 0 ? 'negative' : 'caution',
      },
      reason:
        failing.length > 0
          ? `${joinNames(failing)} ${failing.length === 1 ? 'failed its last check' : 'failed their last checks'}.`
          : unchecked.length > 0
            ? `${joinNames(unchecked)} ${unchecked.length === 1 ? "hasn't" : "haven't"} passed a check yet.`
            : "Add a provider so Station's own engine can run.",
      attention:
        failing.length > 0 || unchecked.length > 0
          ? {
              retry: null,
              fix: { label: 'Open Providers', to: '/customize/providers' },
            }
          : {
              retry: null,
              fix: {
                label: 'Add provider',
                to: '/customize/providers/new',
              },
            },
      runsThrough: { kind: 'providers', ready, failing },
    };
  }

  const runsThrough: RunsThrough = proxy
    ? { kind: 'proxy', name: proxy.name }
    : engineId === 'claude' || engineId === 'codex' || engineId === 'muse'
      ? { kind: 'subscription', engine: engineId }
      : { kind: 'own' };

  // Where a healthy one of its kind stands: only what is wrong moves later.
  if (health.verdict === 'waiting')
    return {
      ...base,
      group: runsThrough.kind === 'own' ? 'unchecked' : 'running',
      runsThrough,
      status,
    };

  if (health.verdict === 'ready') {
    // Signed in is a checked fact. A proxy route shares the engine's sign-in
    // cell, which then cannot say anyone signed in: that engine is ready
    // through its provider, and the row does not claim a sign-in.
    if (engineSignInVerified(connection))
      return {
        ...base,
        group: 'running',
        runsThrough,
        status: proxy
          ? { label: 'Ready', tone: 'positive' }
          : { label: 'Signed in', tone: 'positive' },
        ...unclear,
      };
    return {
      ...base,
      group: 'unchecked',
      runsThrough,
      status: { label: 'Not checked', tone: 'neutral' },
      ...unclear,
    };
  }

  if (health.verdict === 'setup' && !health.needsAttention)
    return {
      ...base,
      group: 'setup',
      status: { label: health.label, tone: VERDICT_TONE.setup },
      attention: {
        retry: null,
        ...(health.action
          ? {
              fix: {
                label: health.action.label,
                to: engineRoute(connection.id),
              },
            }
          : {}),
      },
    };

  return {
    ...base,
    group: 'attention',
    runsThrough,
    status,
    ...(health.reason ? { reason: health.reason } : {}),
    attention: {
      retry: engineRepair(health.action) === 'check' ? 'check' : null,
    },
    ...(lastTried(connection) ? { lastTriedAt: lastTried(connection) } : {}),
  };
}

export function engineRoute(id: string): string {
  return `/customize/engines/${encodeURIComponent(id)}`;
}

/**
 * One added engine as the Engines page lists it: its group, the status the row
 * and the engine's own page both show, and what it runs through. The engine's
 * page reads this too, so its status can never differ from its row.
 */
export function describeEngine(
  connection: AgentConnectionView,
  providers: readonly ProviderConnection[],
  policyDisallowed = false,
): EngineRowModel {
  const health = deriveConnectionHealth(engineHealthInput(connection), {
    policyDisallowed,
  });
  const row = savedEngineRow(connection, health, providers, policyDisallowed);
  const failure = connection.routeFailures?.at(-1);
  if (failure && health.verdict === 'ready') {
    row.reason = `${modelRouteFailureLabel(failure.reason)} · ${failure.model}`;
  }
  return row;
}

/**
 * Whether Station's own engine can run now: its Agent can start a chat and,
 * once the engine has a connection, the rule the Engines list places it by
 * (its own health is ready and at least one provider passed its check). The
 * Customize card, its ready banner and the list all read this one answer, so
 * they never disagree about it.
 */
export function stationEngineCanRun({
  engines,
  providers,
  agents,
  managedStateFor,
}: {
  engines: readonly AgentConnectionView[];
  providers: readonly ProviderConnection[];
  agents: Parameters<typeof selectChatReadyAgents>[0]['agents'];
  managedStateFor: (
    connection: AgentConnectionView,
  ) => { disallowed?: boolean } | null | undefined;
}): boolean {
  const station = engines.find(
    (engine) => connectionEngineId(engine) === 'station',
  );
  const agentReady =
    selectChatReadyAgents({
      agents: agents.filter((agent) => agent.slug === STATION_AGENT_ID),
      agentConnections: [...engines] as ConnectionConfig[],
    }).length > 0;
  return (
    agentReady &&
    (station === undefined ||
      describeEngine(
        station,
        providers,
        managedStateFor(station)?.disallowed === true,
      ).group === 'running')
  );
}

/**
 * Every row of the Engines page, grouped. Engines Station has added are placed
 * by their derived health; engines it only found on the computer are
 * suggestions until the person adds them.
 */
export function buildEngineRows({
  connections,
  detected,
  notConnected,
  providers,
  isDisallowed = () => false,
  isAcp = () => false,
}: {
  connections: readonly AgentConnectionView[];
  detected: readonly ExternalEngineReadinessProjection[];
  notConnected: readonly NotConnectedRow[];
  providers: readonly ProviderConnection[];
  /** The machine's policy does not allow this engine. */
  isDisallowed?: (connection: AgentConnectionView) => boolean;
  /** The connection is a saved ACP connection: its check is a reconnect. */
  isAcp?: (connection: AgentConnectionView) => boolean;
}): EngineRowModel[] {
  const rows: EngineRowModel[] = [];
  for (const connection of connections) {
    if (connection.setup?.state === 'available') continue;
    const row = describeEngine(connection, providers, isDisallowed(connection));
    if (
      row.group === 'attention' &&
      row.attention?.retry === null &&
      !row.attention.fix
    )
      row.attention.retry = isAcp(connection) ? 'acp' : 'connection';
    rows.push(row);
  }
  // One row per engine. The registered inventory and the unregistered list
  // are read separately, so for a moment both can name the engine that has
  // just registered: the registered row is the engine's, and the stale
  // unregistered one is dropped.
  const registered = new Set(rows.map((row) => row.id));
  for (const engine of notConnected) {
    if (registered.has(engine.id)) continue;
    // A saved engine that is turned off is resting, not failing: it keeps
    // its switch when it is placed.
    if (engine.enabled === false) {
      rows.push({
        group: 'off',
        id: engine.id,
        name: engine.name,
        builtIn: false,
        off: true,
        policy: false,
        models: null,
        status: { label: 'Off', tone: 'neutral' },
      });
      continue;
    }
    rows.push({
      group: 'attention',
      id: engine.id,
      name: engine.name,
      builtIn: false,
      off: false,
      policy: false,
      models: null,
      status: engine.slow
        ? { label: ACP_SLOW_LABEL, tone: 'caution' }
        : engine.signInNeeded
          ? { label: 'Sign in required', tone: 'caution' }
          : { label: 'Not connected', tone: 'caution' },
      reason: engine.slow
        ? 'Station will check again automatically.'
        : engine.signInNeeded
          ? 'It connects by itself once you sign in.'
          : 'It was saved but never connected.',
      attention: { retry: engine.signInNeeded ? null : 'acp' },
      ...(engine.signInNeeded ? { signInNeeded: true } : {}),
    });
  }
  const known = new Set(rows.map((row) => row.id));
  for (const engine of notConnected) {
    if (engine.registryId) known.add(engine.registryId);
  }
  for (const entry of detected) {
    const target = foundEngineAddTarget(entry, connections);
    if (!target || known.has(target.id)) continue;
    rows.push({
      ...target,
      group: 'found',
      name: entry.name,
      builtIn: false,
      off: false,
      policy: false,
      models: null,
      status: { label: 'Not added', tone: 'neutral' },
    });
    known.add(target.id);
  }
  return rows;
}

/** The rows of one group, in the order new chats use: by name. */
export function rowsInGroup(
  rows: readonly EngineRowModel[],
  group: EngineGroupId,
): EngineRowModel[] {
  return rows
    .filter((row) => row.group === group)
    .sort((a, b) => a.name.localeCompare(b.name));
}
