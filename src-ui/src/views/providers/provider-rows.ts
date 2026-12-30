/**
 * What each Providers row says, derived once from what Station recorded.
 *
 * Two kinds of provider, never mixed. A subscription is a sign-in the engine
 * owns: Station reads what is left on each account and shows one bar per
 * account. A key or local model is something Station keeps: one key or one
 * address each. Nothing here sums accounts, and nothing invents an account
 * under a key.
 */
import { currentDeviceNoun } from '@kontourai/station-connect/current-device';

import type {
  EngineAccountEngine,
  EngineAccountUsage,
} from '@kontourai/station-contracts/engine-accounts';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { engineSignInVerified } from '../../components/home/found-engines';
import { percentLeft } from '../../lib/accountAllowance';
import type { ConnectionHealth } from '../connections-hub/connection-health';
import {
  modelCatalogInput,
  resolveProviderPresentation,
} from '../provider-settings/providerCatalog';
import type { ProviderConnection } from '../provider-settings/types';
import { savedKeyIsUsed } from '../provider-settings/utils';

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
  if (usage?.status !== 'ok') return undefined;
  const account = usage.windows.filter((window) => window.scope === 'account');
  if (!account.length) return undefined;
  const tightest = account.reduce((worst, window) =>
    window.usedPercent > worst.usedPercent ? window : worst,
  );
  return {
    left: percentLeft(tightest.usedPercent),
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

/** Whether Station holds a key the connection actually uses. */
function holdsKey(provider: ProviderConnection): boolean {
  return savedKeyIsUsed(provider);
}

/** The resolver's tone for a provider's pill: red has stopped working. */
export function providerPillTone(
  provider: ProviderConnection,
): 'positive' | 'caution' | 'negative' | 'neutral' {
  switch (resolveProviderPresentation(modelCatalogInput(provider)).tone) {
    case 'ready':
      return 'positive';
    case 'warn':
      return 'caution';
    case 'error':
      return 'negative';
    default:
      return 'neutral';
  }
}

/**
 * The brand mark a provider's service has, for the services Station ships a
 * mark for. Every other service keeps the neutral initials tile: a colour
 * made up for it would carry no meaning.
 */
export function providerBrand(type: string): 'claude' | 'gemini' | undefined {
  if (type === 'anthropic') return 'claude';
  if (type === 'google') return 'gemini';
  return undefined;
}

type ProviderTag = 'Proxy' | 'Local';

/**
 * Ollama runs on a computer you control, so it is Local. A provider is a
 * Proxy when it was added as one (Add provider stores the marker) or when an
 * engine is set to connect through it.
 */
export function providerTag(
  provider: ProviderConnection,
  routedEngineNames: readonly string[],
): ProviderTag | null {
  if (provider.type === 'ollama') return 'Local';
  if (provider.config.isProxy === true || routedEngineNames.length > 0)
    return 'Proxy';
  return null;
}

/** "localhost:8317": where an address answers, which tells two hubs apart. */
export function addressLabel(
  provider: Pick<ProviderConnection, 'config'>,
): string | undefined {
  const url = provider.config.baseUrl;
  if (typeof url !== 'string' || !url.trim()) return undefined;
  try {
    return new URL(url).host.toLowerCase() || undefined;
  } catch {
    return undefined;
  }
}

/** "1 key", "localhost:8317 · 1 key", "This computer · no key needed". */
export function keyFacts(provider: ProviderConnection): string {
  const local = onThisComputer(provider);
  if (provider.type === 'ollama') {
    const host = addressHost(provider.config);
    return `${local || !host ? currentDeviceNoun().stationComputerStart : host} · no key needed`;
  }
  if (provider.type === 'bedrock') {
    return provider.config.authMode === 'api-key' && holdsKey(provider)
      ? '1 key'
      : 'AWS credentials';
  }
  const key = holdsKey(provider) ? '1 key' : 'No key saved';
  const at = addedByAddress(provider) ? addressLabel(provider) : undefined;
  if (at) return `${at} · ${key}`;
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
  // Nothing moves on the row once it has answered; the pill says the state.
  if (health.verdict === 'waiting') return 'Models not known yet';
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

/** "Claude subscription": the provider an engine's own sign-in is. */
export function subscriptionName(engine: string): string {
  return (
    SUBSCRIPTION_NAMES[engine as EngineAccountEngine] ?? 'Your own sign-in'
  );
}

function accountEngine(type: string): EngineAccountEngine | undefined {
  return type === 'claude' || type === 'codex' || type === 'muse'
    ? type
    : undefined;
}

/** Engines whose sign-in Station verified, before any proxy route is weighed. */
function signedInEngines(
  engines: readonly AgentConnectionView[],
): Array<{ engine: AgentConnectionView; kind: EngineAccountEngine }> {
  return engines.flatMap((engine) => {
    const kind = accountEngine(engine.type);
    if (!kind || engine.setup?.state === 'available') return [];
    return engineSignInVerified(engine) ? [{ engine, kind }] : [];
  });
}

/** An engine set to connect through a saved provider's key. */
function isProxied(engine: AgentConnectionView): boolean {
  return typeof engine.config.proxyConnectionId === 'string';
}

/**
 * The engines whose sign-in readiness might come from a proxy route's key
 * instead of the engine's own login: the two share one `<engine>-auth` cell, so
 * for these the cell cannot say whether anyone signed in. Their accounts must
 * be read before the engine can be called a subscription.
 */
export function proxiedSignInCandidates(
  engines: readonly AgentConnectionView[],
): string[] {
  return signedInEngines(engines)
    .filter(({ engine }) => isProxied(engine))
    .map(({ engine }) => engine.id);
}

/** What Station learned about a proxied engine's own accounts. */
export type NativeSignIn =
  | 'signed-in'
  | 'not-signed-in'
  | 'pending'
  | 'unavailable';

/**
 * The engines Station verified a sign-in for, and only those with accounts to
 * read: Claude Code, Codex and Muse Code. A sign-in Station could not check is
 * not listed here, so a row never claims "signed in" on a guess. An engine that
 * goes through a proxy key is listed only when its own account read shows a
 * signed-in account; while that read is pending, or when it was refused or
 * found none, the engine is not a subscription. `models` names the proxy an
 * engine connects through, when Station knows it.
 */
export function subscriptionProviders(
  engines: readonly AgentConnectionView[],
  models: readonly Pick<ProviderConnection, 'id' | 'name'>[] = [],
  nativeSignIn: (engineId: string) => NativeSignIn = () => 'not-signed-in',
): SubscriptionProvider[] {
  return signedInEngines(engines).flatMap(({ engine, kind }) => {
    if (isProxied(engine) && nativeSignIn(engine.id) !== 'signed-in') return [];
    const proxyId = engine.config.proxyConnectionId;
    const proxy =
      typeof proxyId === 'string'
        ? models.find((model) => model.id === proxyId)
        : undefined;
    return [
      {
        id: engine.id,
        engine: kind,
        name: SUBSCRIPTION_NAMES[kind],
        through: engine.name,
        usedBy: !engine.enabled
          ? `None while ${engine.name} is off`
          : typeof proxyId === 'string'
            ? `None. ${engine.name} connects through ${proxy?.name ?? 'a proxy'}.`
            : engine.name,
      },
    ];
  });
}

/**
 * Why a subscription's accounts could not be read, in words. The row on the
 * Providers list and the subscription's own page say the same thing, quietly:
 * a read this person may not make is not an outage.
 */
export function accountsReadWords(error: unknown): string {
  const status =
    error instanceof Error ? (error as { status?: number }).status : undefined;
  return status === 401 || status === 403
    ? "You can't see these accounts. That needs permission to manage sign-ins."
    : 'Accounts could not be loaded.';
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

/** "10:42" today, "Nov 19, 16:05" before: when a check ran, in the reader's format. */
export function checkedWords(checkedAt: string | null | undefined): string {
  const at = checkedAt ? Date.parse(checkedAt) : Number.NaN;
  if (!Number.isFinite(at)) return 'Not checked';
  const date = new Date(at);
  const today = new Date();
  const time = date.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
  return date.toDateString() === today.toDateString()
    ? time
    : `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

/** Added by address (a proxy or a custom endpoint): its engines are listed by format. */
export function addedByAddress(
  provider: Pick<ProviderConnection, 'type' | 'config'>,
): boolean {
  return (
    provider.type === 'openai-compat' &&
    (provider.config.isProxy === true ||
      typeof provider.config.apiFormat === 'string')
  );
}
