/**
 * What each Providers row says, derived once from what Station recorded.
 *
 * Two kinds of provider, never mixed. A subscription is a sign-in the engine
 * owns: Station reads what is left on each account and shows one bar per
 * account. A key or local model is something Station keeps: one key or one
 * address each. Nothing here sums accounts, and nothing invents an account
 * under a key.
 */

import type {
  EngineAccountEngine,
  EngineAccountUsage,
} from '@kontourai/station-contracts/engine-accounts';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { engineSignInVerified } from '../../components/home/found-engines';
import type { ConnectionHealth } from '../connections-hub/connection-health';
import type { ProviderConnection } from '../provider-settings/types';

export interface AccountAllowance {
  /** Percent of the account's tightest window still left, 0 to 100. */
  left: number;
  /** The provider's own name for that window ("Weekly limit"). */
  windowLabel: string;
  resetsAt?: string;
}

/**
 * One account's allowance: the provider-reported window with the least left.
 * The tightest window is the one that stops the account first, so it is the
 * honest single number for it. Accounts are read one at a time and never
 * combined: two accounts are two allowances, not one larger one.
 */
export function accountAllowance(
  usage: EngineAccountUsage | undefined,
): AccountAllowance | undefined {
  if (usage?.status !== 'ok' || usage.windows.length === 0) return undefined;
  const tightest = usage.windows.reduce((worst, window) =>
    window.usedPercent > worst.usedPercent ? window : worst,
  );
  return {
    left: Math.min(100, Math.max(0, Math.round(100 - tightest.usedPercent))),
    windowLabel: tightest.label,
    ...(tightest.resetsAt ? { resetsAt: tightest.resetsAt } : {}),
  };
}

/** "resets 3:40 PM" within a day, "resets Thu" beyond it. */
export function resetWords(
  resetsAt: string | undefined,
  now: number,
): string | undefined {
  if (!resetsAt) return undefined;
  const at = Date.parse(resetsAt);
  if (!Number.isFinite(at) || at <= now) return undefined;
  const date = new Date(at);
  return at - now < 24 * 60 * 60 * 1000
    ? `resets ${date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`
    : `resets ${date.toLocaleDateString(undefined, { weekday: 'short' })}`;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function addressHost(config: ProviderConnection['config']): string | undefined {
  const url = config.baseUrl;
  if (typeof url !== 'string' || !url.trim()) return undefined;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

function onThisComputer(provider: ProviderConnection): boolean {
  const host = addressHost(provider.config);
  return host !== undefined && LOOPBACK_HOSTS.has(host);
}

/** Whether Station holds a key for it, as the server reports it. */
function holdsKey(provider: ProviderConnection): boolean {
  return provider.config.apiKeyConfigured === true;
}

type ProviderTag = 'Proxy' | 'Local';

/**
 * Ollama runs on a computer you control, so it is Local. A provider is a
 * Proxy when an engine is set to connect through it: that choice is the only
 * place Station records one.
 */
export function providerTag(
  provider: ProviderConnection,
  routedEngineNames: readonly string[],
): ProviderTag | null {
  if (provider.type === 'ollama') return 'Local';
  if (routedEngineNames.length > 0) return 'Proxy';
  return null;
}

/** "1 key", "localhost · 1 key", "This computer · no key needed". */
export function keyFacts(provider: ProviderConnection): string {
  const local = onThisComputer(provider);
  if (provider.type === 'ollama') {
    const host = addressHost(provider.config);
    return `${local || !host ? 'This computer' : host} · no key needed`;
  }
  if (provider.type === 'bedrock') {
    return provider.config.authMode === 'api-key' && holdsKey(provider)
      ? '1 key'
      : 'AWS credentials';
  }
  const key = holdsKey(provider) ? '1 key' : 'No key saved';
  return local ? `localhost · ${key}` : key;
}

/**
 * How many models it offers, from the catalogue the last check read. A
 * provider that has not answered yet has none to count, and says so in words
 * about what unlocks them.
 */
export function modelsText(
  provider: ProviderConnection,
  health: Pick<ConnectionHealth, 'verdict'>,
): string {
  const options = provider.config.modelOptions;
  const count = Array.isArray(options) ? options.length : 0;
  if (count > 0) return `${count} ${count === 1 ? 'model' : 'models'}`;
  if (health.verdict === 'ready' || health.verdict === 'degraded')
    return 'No model list';
  return holdsKey(provider)
    ? 'Unknown until the key works'
    : 'Unknown until it connects';
}

/** "Station", "Station · Claude Code", "Station · Knowledge". */
export function usedByWords(
  routedEngineNames: readonly string[],
  searchesWithIt: boolean,
): string {
  return [
    'Station',
    ...routedEngineNames,
    ...(searchesWithIt ? ['Knowledge'] : []),
  ].join(' · ');
}

/**
 * The fix the row offers as its one primary action, in the words of the page
 * it opens. A key the provider refused is replaced, so that reads "Update
 * key"; every other failure keeps the resolver's own label.
 */
export function providerFixLabel(
  provider: ProviderConnection,
  fix: { label: string },
  health: Pick<ConnectionHealth, 'label'>,
): string {
  return health.label === 'Check failed' && holdsKey(provider)
    ? 'Update key'
    : fix.label;
}

export interface SubscriptionProvider {
  /** The engine connection that owns the sign-in. */
  id: string;
  engine: EngineAccountEngine;
  /** "Claude subscription". */
  name: string;
  /** The engine's own name: "Claude Code". */
  through: string;
  /** What the engine uses now: nothing while it is off or goes through a proxy. */
  usedBy: string;
}

const SUBSCRIPTION_NAMES: Record<EngineAccountEngine, string> = {
  claude: 'Claude subscription',
  codex: 'ChatGPT subscription',
  muse: 'Muse subscription',
};

function accountEngine(type: string): EngineAccountEngine | undefined {
  return type === 'claude' || type === 'codex' || type === 'muse'
    ? type
    : undefined;
}

/**
 * The engines Station verified a sign-in for, and only those with accounts to
 * read: Claude Code, Codex and Muse Code. A sign-in Station could not check is
 * not listed here, so a row never claims "signed in" on a guess.
 */
export function subscriptionProviders(
  engines: readonly AgentConnectionView[],
): SubscriptionProvider[] {
  return engines.flatMap((engine) => {
    const kind = accountEngine(engine.type);
    if (!kind || engine.setup?.state === 'available') return [];
    if (!engineSignInVerified(engine)) return [];
    const proxied = typeof engine.config.proxyConnectionId === 'string';
    return [
      {
        id: engine.id,
        engine: kind,
        name: SUBSCRIPTION_NAMES[kind],
        through: engine.name,
        usedBy: !engine.enabled
          ? `Nothing while ${engine.name} is off`
          : proxied
            ? `Nothing, ${engine.name} connects through a proxy`
            : engine.name,
      },
    ];
  });
}

/** The engines set to connect through this provider, by name. */
export function enginesRoutedThrough(
  engines: readonly AgentConnectionView[],
  providerId: string,
): string[] {
  return engines
    .filter(
      (engine) =>
        engine.enabled && engine.config.proxyConnectionId === providerId,
    )
    .map((engine) => engine.name);
}

/** What the Customize list counts beside Providers: both groups, one each. */
export function providerCount(
  engines: readonly AgentConnectionView[],
  models: readonly ProviderConnection[],
): number {
  return subscriptionProviders(engines).length + models.length;
}
