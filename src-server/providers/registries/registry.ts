import type {
  PluginProviderReadView,
  PluginProviderVisibility,
} from '../plugin-provider-visibility.js';

export type {
  PluginProviderReadView,
  PluginProviderVisibility,
} from '../plugin-provider-visibility.js';

/**
 * Provider registry — generic workspace-scoped store with backward-compat wrappers
 */

import type { EngineId } from '@kontourai/station-contracts/provider';
import {
  managedToolServerCatalogDenial,
  registryLocationAllowedByManagedPolicy,
} from '../../security/managed-capability-limits.js';
import { managedEnginePin } from '../../security/managed-engine-limits.js';
import { adapterRegistration } from '../../telemetry/metrics.js';
import {
  awaitSettlementWithin,
  raceWithSignal,
} from '../../utils/bounded-async.js';
import { errorMessage } from '../../utils/error-message.js';
import { createLogger } from '../../utils/logger.js';
import {
  type ProviderAdapterShape,
  setProviderAdapterRegistrationProvenance,
} from '../adapter-shape.js';
import {
  BuiltinIntegrationRegistryProvider,
  DefaultAgentRegistryProvider,
  DefaultAuthProvider,
  DefaultBrandingProvider,
  DefaultUserDirectoryProvider,
  DefaultUserIdentityProvider,
} from '../llm/defaults.js';
import type {
  IACPConnectionRegistryProvider,
  IAgentRegistryProvider,
  IAuthProvider,
  IBrandingProvider,
  IIntegrationRegistryProvider,
  INotificationProvider,
  IPluginRegistryProvider,
  IProviderAdapterRegistry,
  IPullRequestProvider,
  ISkillRegistryProvider,
  IUserDirectoryProvider,
  IUserIdentityProvider,
} from '../provider-interfaces.js';
import { PROVIDER_TYPE_META } from '../provider-interfaces.js';
import {
  type AgentCatalogOwnership,
  agentCatalogOwnership,
  assertAgentOwnershipFor,
  createAgentRegistryProvider,
} from './agent-registry-provider.js';
import { createIntegrationRegistryProvider } from './integration-registry-provider.js';
import { mcpSubregistryIntegrationProviders } from './mcp-subregistry-provider.js';

const logger = createLogger({ name: 'provider-registry' });

// ── Generic Store ──────────────────────────────────────

interface ProviderEntry {
  visibility?: PluginProviderVisibility;
  publicHandle?: any;
  identity?: string;
  viewHandles?: WeakMap<PluginProviderReadView, any>;
  provider: any;
  source: string;
  builtin: boolean;
}

export interface PreparedPluginProviderRegistration {
  visibility?: PluginProviderVisibility;
  type: string;
  provider: any;
  source: string;
  layout?: string;
}

const PREPARED_ADAPTER_CLEANUP_TIMEOUT_MS = 2_000;
/**
 * Prepared adapters can start processes before registry publication. Keep a
 * failed disposal bound to the plugin source that prepared it so that source's
 * winning grant reconciliation can settle the exact debt before reporting
 * completion. Shutdown may still drain every source by omitting the filter.
 */
interface PreparedAdapterCleanupAttempt {
  sources: Set<string>;
  cleanup: Promise<void>;
  state: 'pending' | 'rejected';
}

const retainedPreparedAdapterCleanup = new Map<
  ProviderAdapterShape,
  PreparedAdapterCleanupAttempt
>();

function preparedAdapterCleanup(
  sources: ReadonlySet<string>,
  adapter: ProviderAdapterShape,
): Promise<void> {
  const retained = retainedPreparedAdapterCleanup.get(adapter);
  if (retained?.state === 'pending') {
    for (const source of sources) retained.sources.add(source);
    return retained.cleanup;
  }

  // Publish ownership before invoking plugin code. A deadline only bounds the
  // waiter, never the teardown itself: every retry joins this exact promise
  // until it settles. Only a terminal rejection authorizes another attempt.
  const attempt: PreparedAdapterCleanupAttempt = {
    sources: new Set([...(retained?.sources ?? []), ...sources]),
    cleanup: Promise.resolve().then(() => adapter.stopAll()),
    state: 'pending',
  };
  retainedPreparedAdapterCleanup.set(adapter, attempt);
  void attempt.cleanup.then(
    () => {
      if (retainedPreparedAdapterCleanup.get(adapter) === attempt) {
        retainedPreparedAdapterCleanup.delete(adapter);
      }
    },
    () => {
      if (retainedPreparedAdapterCleanup.get(adapter) === attempt) {
        attempt.state = 'rejected';
      }
    },
  );
  return attempt.cleanup;
}
let pluginProviderMutationQueue = Promise.resolve();
const pluginProviderSourceGenerations = new Map<string, number>();

let pluginProviderGeneration = 0;

export function pluginProviderRegistryGeneration(): number {
  return pluginProviderGeneration;
}

function advancePluginProviderSourceGeneration(source: string): void {
  pluginProviderGeneration += 1;
  pluginProviderSourceGenerations.set(
    source,
    (pluginProviderSourceGenerations.get(source) ?? 0) + 1,
  );
}

export function pluginProviderSourceGeneration(source: string): number {
  return pluginProviderSourceGenerations.get(source) ?? 0;
}

function serializePluginProviderMutation<T>(
  operation: () => Promise<T>,
): Promise<T> {
  const result = pluginProviderMutationQueue.then(operation, operation);
  pluginProviderMutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function splitPreparedPluginProviders(
  registrations: PreparedPluginProviderRegistration[],
): {
  active: PreparedPluginProviderRegistration[];
  displaced: PreparedPluginProviderRegistration[];
} {
  const lastAdapterIndex = new Map<string, number>();
  registrations.forEach((registration, index) => {
    if (registration.type === 'providerAdapter') {
      lastAdapterIndex.set(
        `${registration.source}:${(registration.provider as ProviderAdapterShape).provider}`,
        index,
      );
    }
  });
  const active = registrations.filter(
    (registration, index) =>
      registration.type !== 'providerAdapter' ||
      lastAdapterIndex.get(
        `${registration.source}:${(registration.provider as ProviderAdapterShape).provider}`,
      ) === index,
  );
  const activeAdapters = new Set(
    active
      .filter((registration) => registration.type === 'providerAdapter')
      .map((registration) => registration.provider),
  );
  return {
    active,
    displaced: registrations.filter(
      (registration, index) =>
        registration.type === 'providerAdapter' &&
        lastAdapterIndex.get(
          `${registration.source}:${(registration.provider as ProviderAdapterShape).provider}`,
        ) !== index &&
        !activeAdapters.has(registration.provider),
    ),
  };
}

export async function disposePreparedPluginProviders(
  registrations: PreparedPluginProviderRegistration[],
): Promise<void> {
  const adapters = new Map<ProviderAdapterShape, Set<string>>();
  for (const registration of registrations) {
    if (registration.type !== 'providerAdapter') continue;
    const adapter = registration.provider as ProviderAdapterShape;
    const sources = adapters.get(adapter) ?? new Set<string>();
    sources.add(registration.source);
    adapters.set(adapter, sources);
  }
  const results = await Promise.allSettled(
    [...adapters].map(async ([adapter, sources]) => {
      // Deduplicate the teardown, not its owners. All sources must be retained
      // before plugin cleanup runs so any source-specific drain joins the debt.
      const cleanup = preparedAdapterCleanup(sources, adapter);
      const settled = await awaitSettlementWithin(
        cleanup,
        PREPARED_ADAPTER_CLEANUP_TIMEOUT_MS,
      );
      if (!settled) {
        throw new Error('Prepared plugin provider cleanup timed out.');
      }
      await cleanup;
    }),
  );
  const failures = results
    .filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    )
    .map((result) => result.reason);
  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      'Prepared plugin provider cleanup failed.',
    );
  }
}

export async function disposeRetainedPreparedPluginProviders(
  source?: string,
): Promise<void> {
  await disposePreparedPluginProviders(
    [...retainedPreparedAdapterCleanup].flatMap(([provider, attempt]) =>
      [...attempt.sources]
        .filter((retainedSource) =>
          source === undefined ? true : retainedSource === source,
        )
        .map((retainedSource) => ({
          type: 'providerAdapter' as const,
          provider,
          source: retainedSource,
        })),
    ),
  );
}

// type -> workspace -> entry  (workspace '*' = global)
const store = new Map<string, Map<string, ProviderEntry>>();
const pluginStore = new Map<string, Map<string, ProviderEntry>>();

// additive types store arrays
const additiveStore = new Map<string, ProviderEntry[]>();
const pluginAdditiveStore = new Map<string, ProviderEntry[]>();
let providerAdapterLaunchabilityRevision = 0;
const providerAdapterLaunchabilityListeners = new Set<
  (revision: number) => void
>();

function commitProviderAdapterLaunchabilityRevision(): void {
  providerAdapterLaunchabilityRevision += 1;
  for (const listener of providerAdapterLaunchabilityListeners) {
    try {
      listener(providerAdapterLaunchabilityRevision);
    } catch {
      logger.debug('Provider adapter launchability listener failed.');
    }
  }
}

export const providerAdapterLaunchabilitySource = {
  getLaunchabilityRevision(): number {
    return providerAdapterLaunchabilityRevision;
  },
  onLaunchabilityChange(listener: (revision: number) => void): () => void {
    providerAdapterLaunchabilityListeners.add(listener);
    return () => providerAdapterLaunchabilityListeners.delete(listener);
  },
};

export function registerProvider(
  type: string,
  provider: any,
  opts?: {
    layout?: string;
    source?: string;
    builtin?: boolean;
    plugin?: boolean;
  },
): void {
  const ws = opts?.layout ?? '*';
  const source = opts?.source ?? 'unknown';
  const builtin = opts?.builtin ?? false;
  const targetStore = opts?.plugin ? pluginStore : store;
  const targetAdditiveStore = opts?.plugin
    ? pluginAdditiveStore
    : additiveStore;
  if (opts?.plugin) advancePluginProviderSourceGeneration(source);
  // For additive types, push to array.
  if (PROVIDER_TYPE_META[type] === 'additive') {
    if (!targetAdditiveStore.has(type)) targetAdditiveStore.set(type, []);
    targetAdditiveStore.get(type)!.push({ provider, source, builtin });
    return;
  }
  // Singleton types
  if (!targetStore.has(type)) targetStore.set(type, new Map());
  targetStore.get(type)!.set(ws, { provider, source, builtin });
}

export function registerPullRequestProvider(provider: IPullRequestProvider) {
  registerProvider('pullRequest', provider, { builtin: true });
}

function providerVisible(
  entry: ProviderEntry,
  view?: PluginProviderReadView,
): boolean {
  try {
    return (
      !entry.visibility ||
      (view ? entry.visibility.permits(view) : entry.visibility.ready())
    );
  } catch {
    return false;
  }
}

function providerHandle(
  entry: ProviderEntry,
  view?: PluginProviderReadView,
): any {
  if (
    !entry.visibility ||
    entry.provider === null ||
    (typeof entry.provider !== 'object' && typeof entry.provider !== 'function')
  )
    return entry.provider;
  const prior = view ? entry.viewHandles?.get(view) : entry.publicHandle;
  if (prior) return prior;
  const cleanup = new Set<PropertyKey>([
    'dispose',
    'stopAll',
    'stopSession',
    'interruptTurn',
  ]);
  const assertCurrent = () => {
    if (!providerVisible(entry, view))
      throw new Error('Plugin provider is unavailable.');
  };
  const handle: any = new Proxy(
    {},
    {
      get(_target, key) {
        if (key === 'provider' && entry.identity !== undefined)
          return entry.identity;
        const target = entry.provider;
        // Stable Adapter identity remains usable by the existing retirement owner.
        // Cleanup may drain authority already issued; it cannot start new work.
        if (!cleanup.has(key)) assertCurrent();
        const value = Reflect.get(target, key, target);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (!cleanup.has(key)) assertCurrent();
          const result = Reflect.apply(value, target, args);
          return result === target ? handle : result;
        };
      },
      has(_target, key) {
        assertCurrent();
        return key in entry.provider;
      },
      ownKeys() {
        assertCurrent();
        return Reflect.ownKeys(entry.provider);
      },
      getOwnPropertyDescriptor(_target, key) {
        assertCurrent();
        const descriptor = Reflect.getOwnPropertyDescriptor(
          entry.provider,
          key,
        );
        return descriptor
          ? {
              configurable: true,
              enumerable: descriptor.enumerable,
              get: () => handle[key],
            }
          : undefined;
      },
      set(_target, key, value) {
        assertCurrent();
        return Reflect.set(entry.provider, key, value);
      },
    },
  );
  if (typeof entry.provider?.provider === 'string')
    setProviderAdapterRegistrationProvenance(handle, 'plugin');
  if (view) {
    entry.viewHandles ??= new WeakMap();
    entry.viewHandles.set(view, handle);
  } else entry.publicHandle = handle;
  return handle;
}

export function getProvider<T>(
  type: string,
  layout?: string,
  view?: PluginProviderReadView,
): T | null {
  for (const region of layout ? [layout, '*'] : ['*']) {
    for (const entry of [
      pluginStore.get(type)?.get(region),
      store.get(type)?.get(region),
    ]) {
      if (entry && providerVisible(entry, view))
        return providerHandle(entry, view) as T;
    }
  }
  return null;
}

export function listProviders(
  type: string,
  view?: PluginProviderReadView,
): ProviderEntry[] {
  const expose = (entry: ProviderEntry): ProviderEntry => ({
    provider: providerHandle(entry, view),
    source: entry.source,
    builtin: entry.builtin,
  });
  const additive = [
    ...(additiveStore.get(type) ?? []),
    ...(pluginAdditiveStore.get(type) ?? []),
  ].filter((entry) => providerVisible(entry, view));
  if (additive.length > 0) return additive.map(expose);
  const typeMap = new Map(store.get(type));
  for (const [workspace, entry] of pluginStore.get(type) ?? []) {
    if (providerVisible(entry, view)) typeMap.set(workspace, entry);
  }
  return Array.from(typeMap.values())
    .filter((entry) => providerVisible(entry, view))
    .map(expose);
}

export function clearAll(): void {
  const hadProviderAdapters =
    (additiveStore.get('providerAdapter')?.length ?? 0) > 0 ||
    (pluginAdditiveStore.get('providerAdapter')?.length ?? 0) > 0;
  const pluginSources = new Set([
    ...[...pluginStore.values()].flatMap((entries) =>
      [...entries.values()].map((entry) => entry.source),
    ),
    ...[...pluginAdditiveStore.values()].flatMap((entries) =>
      entries.map((entry) => entry.source),
    ),
  ]);
  store.clear();
  pluginStore.clear();
  additiveStore.clear();
  pluginAdditiveStore.clear();
  for (const source of pluginSources)
    advancePluginProviderSourceGeneration(source);
  if (hadProviderAdapters) commitProviderAdapterLaunchabilityRevision();
}

function registerPreparedInto(
  targetStore: Map<string, Map<string, ProviderEntry>>,
  targetAdditiveStore: Map<string, ProviderEntry[]>,
  registration: PreparedPluginProviderRegistration,
): void {
  const entry = {
    provider: registration.provider,
    visibility: registration.visibility,
    identity:
      typeof registration.provider?.provider === 'string'
        ? registration.provider.provider
        : undefined,
    source: registration.source,
    builtin: false,
  };
  if (PROVIDER_TYPE_META[registration.type] === 'additive') {
    const entries = targetAdditiveStore.get(registration.type) ?? [];
    if (registration.type === 'providerAdapter') {
      const adapter = registration.provider as ProviderAdapterShape;
      setProviderAdapterRegistrationProvenance(adapter, 'plugin');
    }
    targetAdditiveStore.set(registration.type, [...entries, entry]);
    return;
  }
  const workspace = registration.layout ?? '*';
  const byWorkspace = targetStore.get(registration.type) ?? new Map();
  byWorkspace.set(workspace, entry);
  targetStore.set(registration.type, byWorkspace);
}

async function replacePluginProvidersForSourceInsideMutation(
  source: string,
  registrations: PreparedPluginProviderRegistration[],
  canCommit: () => boolean = () => true,
): Promise<'replaced' | 'superseded'> {
  if (registrations.some((registration) => registration.source !== source)) {
    throw new Error(
      'Plugin provider source replacement received mixed sources.',
    );
  }
  const { active, displaced } = splitPreparedPluginProviders(registrations);
  try {
    await disposePreparedPluginProviders(displaced);
  } catch (error) {
    const cleanupErrors: unknown[] = [error];
    try {
      await disposePreparedPluginProviders(active);
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError);
    }
    throw new AggregateError(
      cleanupErrors,
      'Plugin provider registration preparation failed.',
    );
  }
  if (!canCommit()) {
    await disposePreparedPluginProviders(active);
    return 'superseded';
  }
  const nextStore = new Map<string, Map<string, ProviderEntry>>();
  for (const [type, entries] of pluginStore) {
    const retained = new Map(
      [...entries].filter(([, entry]) => entry.source !== source),
    );
    if (retained.size > 0) nextStore.set(type, retained);
  }
  const nextAdditiveStore = new Map<string, ProviderEntry[]>();
  for (const [type, entries] of pluginAdditiveStore) {
    const retained = entries.filter((entry) => entry.source !== source);
    if (retained.length > 0) nextAdditiveStore.set(type, retained);
  }
  for (const registration of active) {
    registerPreparedInto(nextStore, nextAdditiveStore, registration);
  }

  const hadSourceAdapters = (
    pluginAdditiveStore.get('providerAdapter') ?? []
  ).some((entry) => entry.source === source);
  const hasSourceAdapters = active.some(
    (registration) => registration.type === 'providerAdapter',
  );
  pluginStore.clear();
  for (const [type, entries] of nextStore) pluginStore.set(type, entries);
  pluginAdditiveStore.clear();
  for (const [type, entries] of nextAdditiveStore) {
    pluginAdditiveStore.set(type, entries);
  }
  advancePluginProviderSourceGeneration(source);
  if (hadSourceAdapters || hasSourceAdapters) {
    commitProviderAdapterLaunchabilityRevision();
  }
  return 'replaced';
}

export async function replacePluginProvidersForSource(
  source: string,
  registrations: PreparedPluginProviderRegistration[],
): Promise<void> {
  await serializePluginProviderMutation(() =>
    replacePluginProvidersForSourceInsideMutation(source, registrations),
  );
}

/**
 * Publishes one prepared source only while both the provider source generation
 * and the caller's owning lifecycle generation remain current. The final
 * predicate runs after staged duplicate cleanup and immediately before the
 * synchronous store commit, so no newer revocation can be observed and then
 * overwritten by stale retained activation work.
 */
export async function replacePluginProvidersForSourceGeneration(
  source: string,
  expectedGeneration: number,
  registrations: PreparedPluginProviderRegistration[],
  isCurrent: () => boolean,
): Promise<'activated' | 'superseded'> {
  const current = () => {
    try {
      return (
        pluginProviderSourceGeneration(source) === expectedGeneration &&
        isCurrent() === true
      );
    } catch {
      return false;
    }
  };
  const result = await serializePluginProviderMutation(() =>
    replacePluginProvidersForSourceInsideMutation(
      source,
      registrations,
      current,
    ),
  );
  return result === 'replaced' ? 'activated' : 'superseded';
}

export async function retirePluginProvidersForSourceGeneration(
  source: string,
  expectedGeneration: number,
): Promise<'retired' | 'superseded'> {
  return serializePluginProviderMutation(async () => {
    if (pluginProviderSourceGeneration(source) !== expectedGeneration) {
      return 'superseded';
    }
    await replacePluginProvidersForSourceInsideMutation(source, []);
    return 'retired';
  });
}

/**
 * Runs a non-registry side effect while the exact plugin provider generation
 * remains current. Provider replacement for this or any other source queues
 * behind the operation, so callers can make generation-qualified cleanup a
 * single CAS boundary instead of checking and then acting on stale state.
 * The callback must not call a serialized provider mutation recursively.
 */
export async function withPluginProviderSourceGeneration<T>(
  source: string,
  expectedGeneration: number,
  operation: () => Promise<T>,
): Promise<
  | { readonly kind: 'applied'; readonly value: T }
  | { readonly kind: 'superseded' }
> {
  return serializePluginProviderMutation(async () => {
    if (pluginProviderSourceGeneration(source) !== expectedGeneration) {
      return { kind: 'superseded' };
    }
    return { kind: 'applied', value: await operation() };
  });
}

/**
 * Replaces the providers of all apps at once. What belongs to one app counts
 * for that app alone: `unchanged` keeps what it has, and one whose files are
 * no longer the prepared ones is left out and named in the answer.
 */
export async function replacePluginProviders(
  registrations: PreparedPluginProviderRegistration[],
  options: {
    isCurrent?: () => boolean;
    isAppCurrent?: (source: string) => boolean;
    unchanged?: ReadonlySet<string>;
  } = {},
): Promise<ReadonlySet<string>> {
  const { isCurrent, isAppCurrent, unchanged = new Set<string>() } = options;
  return serializePluginProviderMutation(async () => {
    const priorSources = new Set([
      ...[...pluginStore.values()].flatMap((entries) =>
        [...entries.values()].map((entry) => entry.source),
      ),
      ...[...pluginAdditiveStore.values()].flatMap((entries) =>
        entries.map((entry) => entry.source),
      ),
    ]);
    const disposeForItself = async (
      unused: PreparedPluginProviderRegistration[],
    ) => {
      try {
        await disposePreparedPluginProviders(unused);
      } catch (error) {
        // The attempt stays with the app it belongs to; no other one waits.
        logger.error('A replaced plugin provider did not stop cleanly', {
          plugins: [...new Set(unused.map((entry) => entry.source))],
          error: errorMessage(error),
        });
      }
    };
    const { active, displaced } = splitPreparedPluginProviders(registrations);
    await disposeForItself(displaced);
    if (isCurrent && !isCurrent()) {
      await disposePreparedPluginProviders(active);
      throw new Error(
        'Plugin provider generation was superseded before publication.',
      );
    }
    const changed = new Set(
      [...new Set(active.map((entry) => entry.source))].filter(
        (source) => isAppCurrent?.(source) === false,
      ),
    );
    const accepted = active.filter((entry) => !changed.has(entry.source));
    const nextStore = new Map<string, Map<string, ProviderEntry>>();
    for (const [type, entries] of pluginStore) {
      const kept = [...entries].filter(([, entry]) =>
        unchanged.has(entry.source),
      );
      if (kept.length > 0) nextStore.set(type, new Map(kept));
    }
    const nextAdditiveStore = new Map<string, ProviderEntry[]>();
    for (const [type, entries] of pluginAdditiveStore) {
      const kept = entries.filter((entry) => unchanged.has(entry.source));
      if (kept.length > 0) nextAdditiveStore.set(type, kept);
    }
    for (const registration of accepted) {
      registerPreparedInto(nextStore, nextAdditiveStore, registration);
    }

    const hadPluginAdapters =
      (pluginAdditiveStore.get('providerAdapter')?.length ?? 0) > 0;
    const hasPluginAdapters =
      (nextAdditiveStore.get('providerAdapter')?.length ?? 0) > 0;
    pluginStore.clear();
    for (const [type, entries] of nextStore) pluginStore.set(type, entries);
    pluginAdditiveStore.clear();
    for (const [type, entries] of nextAdditiveStore) {
      pluginAdditiveStore.set(type, entries);
    }
    const nextSources = accepted.map((entry) => entry.source);
    for (const source of new Set([...priorSources, ...nextSources])) {
      if (!unchanged.has(source)) advancePluginProviderSourceGeneration(source);
    }
    if (hadPluginAdapters || hasPluginAdapters) {
      commitProviderAdapterLaunchabilityRevision();
    }
    const used = new Set(accepted.map((entry) => entry.provider));
    await disposeForItself(
      active.filter(
        (entry) => changed.has(entry.source) && !used.has(entry.provider),
      ),
    );
    return changed;
  });
}

// ── Provider Adapters ──────────────────────────────────

export function registerProviderAdapter(
  adapter: ProviderAdapterShape,
  options: { builtin?: boolean; source?: string; plugin?: boolean } = {},
): void {
  const builtin = options.builtin === true;
  const plugin = options.plugin ?? !builtin;
  setProviderAdapterRegistrationProvenance(
    adapter,
    builtin ? 'builtin' : 'plugin',
  );
  const targetStore = plugin ? pluginAdditiveStore : additiveStore;
  const existing = targetStore.get('providerAdapter') ?? [];
  const replacing = getProviderAdapters().some(
    (entry) => entry.provider === adapter.provider,
  );
  targetStore.set(
    'providerAdapter',
    existing.filter(
      (entry) =>
        (entry.provider as ProviderAdapterShape).provider !==
          adapter.provider || entry.builtin !== builtin,
    ),
  );
  registerProvider('providerAdapter', adapter, {
    source: options.source ?? adapter.provider,
    builtin,
    plugin,
  });
  adapterRegistration.add(1, {
    adapter_id: builtin ? adapter.provider : 'plugin',
    source: builtin ? 'builtin' : 'plugin',
    outcome: replacing ? 'replaced' : 'registered',
    reason: 'registerProviderAdapter',
  });
  commitProviderAdapterLaunchabilityRevision();
}

export function registerProviderAdapters(
  adapters: ProviderAdapterShape[],
  options: { builtin?: boolean; source?: string } = {},
): void {
  for (const adapter of adapters) {
    registerProviderAdapter(adapter, options);
  }
}

export function getProviderAdapters(
  view?: PluginProviderReadView,
): ProviderAdapterShape[] {
  const active = new Map<string, ProviderEntry>();
  for (const entry of listProviders('providerAdapter', view)) {
    const adapter = entry.provider as ProviderAdapterShape;
    const current = active.get(adapter.provider);
    // #4520: a plugin adapter normally replaces the built-in one for its
    // engine. While the managed policy locks that engine's launch, the
    // built-in adapter is kept: a plugin runtime would not apply the pins.
    const preferBuiltin = managedEnginePin(adapter.provider)?.locked === true;
    if (!current || (preferBuiltin ? entry.builtin : !entry.builtin)) {
      active.set(adapter.provider, entry);
    }
  }
  return [...active.values()].map(
    (entry) => entry.provider as ProviderAdapterShape,
  );
}

export function getProviderAdapter(
  provider: EngineId,
  view?: PluginProviderReadView,
): ProviderAdapterShape | undefined {
  return getProviderAdapters(view).find(
    (adapter) => adapter.provider === provider,
  );
}

export function createProviderAdapterRegistry(
  view?: PluginProviderReadView,
): IProviderAdapterRegistry {
  return {
    register(adapter) {
      if (view)
        throw new Error('Plugin composition views cannot register providers.');
      registerProviderAdapter(adapter);
    },
    get(provider) {
      return getProviderAdapter(provider, view);
    },
    list() {
      return getProviderAdapters(view);
    },
    onChange(listener) {
      return providerAdapterLaunchabilitySource.onLaunchabilityChange(listener);
    },
  };
}

// ── Auth ───────────────────────────────────────────────

export function getAuthProvider(): IAuthProvider {
  return getProvider<IAuthProvider>('auth') ?? new DefaultAuthProvider();
}

/** The App that answers in place of Station's own default, by its id. */
export function authProviderSource(): string | undefined {
  return (pluginStore.get('auth')?.get('*') ?? store.get('auth')?.get('*'))
    ?.source;
}

// ── User Identity ──────────────────────────────────────

/** One for good, so that a caller can tell whether it is still the same. */
const ownUserIdentity = new DefaultUserIdentityProvider();

export function getUserIdentityProvider(): IUserIdentityProvider {
  return getProvider<IUserIdentityProvider>('userIdentity') ?? ownUserIdentity;
}

// ── User Directory ─────────────────────────────────────

export function getUserDirectoryProvider(): IUserDirectoryProvider {
  return (
    getProvider<IUserDirectoryProvider>('userDirectory') ??
    new DefaultUserDirectoryProvider()
  );
}

// ── Agent Registry ─────────────────────────────────────

export function registerAgentRegistryProvider(
  provider: IAgentRegistryProvider,
  source = 'Core',
) {
  registerProvider('agentRegistry', provider, { source });
}

/**
 * Refuses an acquisition of plain `id` whose agent catalog owner is ambiguous
 * or unknown, per {@link assertAgentOwnershipFor}. Every install path calls
 * this one function (the agent route directly, every package path through
 * `resolvePluginRegistryInstall`).
 */
export async function assertRegisteredAgentOwnership(
  id: string,
  face: 'agent' | 'package',
): Promise<void> {
  assertAgentOwnershipFor(await registeredAgentCatalogOwnership(id), face);
}

/** Which registered agent catalog owns a plain agent id (see the provider). */
export function registeredAgentCatalogOwnership(
  id: string,
): Promise<AgentCatalogOwnership> {
  return agentCatalogOwnership(
    listProviders('agentRegistry').map((entry) => ({
      provider: entry.provider as IAgentRegistryProvider,
      source: entry.source,
    })),
    id,
  );
}

/**
 * Every registered agent catalog, merged: the configured or bundled manifest
 * and any a plugin contributes. None is preferred by registration order; see
 * {@link createAgentRegistryProvider}.
 */
export function getAgentRegistryProvider(): IAgentRegistryProvider {
  const entries = listProviders('agentRegistry');
  if (entries.length === 0) return new DefaultAgentRegistryProvider();
  return createAgentRegistryProvider(
    entries.map((entry) => ({
      provider: entry.provider as IAgentRegistryProvider,
      source: entry.source,
    })),
  );
}

// ── Tool Registry ──────────────────────────────────────

/** Integration catalogs that ship with Station (#4521: never policy-refused). */
const bundledIntegrationRegistries = new WeakSet<object>();

export function registerIntegrationRegistryProvider(
  provider: IIntegrationRegistryProvider,
  options: { bundled?: boolean } = {},
) {
  if (options.bundled) bundledIntegrationRegistries.add(provider);
  registerProvider('integrationRegistry', provider);
}

/**
 * #4521: registered integration catalogs with the ones `limits.registries`
 * refuses taken out before anything lists, installs from or syncs them, and
 * the sentence for the first refusal. A catalog with no location (no
 * `registryKey`) cannot be on the allow list, so it is refused under one.
 */
function managedIntegrationRegistryEntries(): {
  entries: ReturnType<typeof listProviders>;
  denial: string | undefined;
} {
  let denial: string | undefined;
  const entries = listProviders('integrationRegistry').filter((entry) => {
    const provider = entry.provider as IIntegrationRegistryProvider;
    const refused = managedToolServerCatalogDenial(
      provider.registryKey,
      bundledIntegrationRegistries.has(provider),
    );
    denial ??= refused;
    return refused === undefined;
  });
  return { entries, denial };
}

/**
 * #4521: the sentence for a tool-server install the managed policy may have
 * caused to fail, or undefined when the policy refuses no integration
 * catalog. The configured MCP subregistry reports its refusal the same way.
 */
export function integrationCatalogManagedDenial(): string | undefined {
  return (
    managedIntegrationRegistryEntries().denial ??
    mcpSubregistryIntegrationProviders().find(
      (provider) => provider.managedDenial !== undefined,
    )?.managedDenial
  );
}

export function registerACPConnectionRegistryProvider(
  provider: IACPConnectionRegistryProvider,
  source = provider.id ?? 'acpConnectionRegistry',
  builtin = false,
) {
  registerProvider('acpConnectionRegistry', provider, { source, builtin });
}

export function getIntegrationRegistryProvider(): IIntegrationRegistryProvider {
  const { entries } = managedIntegrationRegistryEntries();
  const providers = entries.map(
    (entry) => entry.provider as IIntegrationRegistryProvider,
  );
  if (entries.length === 0) {
    return createIntegrationRegistryProvider([
      new BuiltinIntegrationRegistryProvider(),
      ...mcpSubregistryIntegrationProviders(),
    ]);
  }
  providers.push(
    new BuiltinIntegrationRegistryProvider(),
    ...mcpSubregistryIntegrationProviders(),
  );
  return createIntegrationRegistryProvider(
    providers,
    undefined,
    new Map(
      entries.map((entry) => [
        entry.provider as IIntegrationRegistryProvider,
        entry.source,
      ]),
    ),
  );
}

// ── Skill Registry ─────────────────────────────────────

export function registerSkillRegistryProvider(
  provider: ISkillRegistryProvider,
) {
  registerProvider('skillRegistry', provider);
}

export function getSkillRegistryProviders(): {
  provider: ISkillRegistryProvider;
  source: string;
}[] {
  return listProviders('skillRegistry') as {
    provider: ISkillRegistryProvider;
    source: string;
  }[];
}

// ── Plugin Registry ────────────────────────────────────

export function registerPluginRegistryProvider(
  provider: IPluginRegistryProvider,
  source = 'Core',
): void {
  registerProvider('pluginRegistry', provider, { source });
}

/** The registration label of the plugin registry that ships with Station. */
export const BUNDLED_MANIFEST_REGISTRY_SOURCE = 'Bundled examples';

/**
 * #4521: whether `limits.registries.allowedUrls` lets a registered plugin
 * registry supply anything. The bundled examples ship with Station and are
 * never refused; a registry with no location cannot be listed, so it is
 * refused under an allow list.
 */
export function pluginRegistryAllowedByManagedPolicy(entry: {
  provider: Pick<IPluginRegistryProvider, 'registryKey'>;
  source: string;
}): boolean {
  return registryLocationAllowedByManagedPolicy(
    entry.provider.registryKey,
    entry.source === BUNDLED_MANIFEST_REGISTRY_SOURCE,
  );
}

/**
 * Every registered plugin registry, those the managed policy refuses
 * included. Only readers that must account for a refused registry without
 * contacting it use this: the marketplace source manager (it shows a refused
 * source as disabled) and the name resolver (it says why nothing matched).
 */
export function getRegisteredPluginRegistryProviders(): {
  provider: IPluginRegistryProvider;
  source: string;
}[] {
  return listProviders('pluginRegistry') as {
    provider: IPluginRegistryProvider;
    source: string;
  }[];
}

/**
 * The plugin registries Station may read: #4521 leaves out every one the
 * managed policy refuses, so update checks, dependency resolution, previews
 * and lifecycle lookups never contact a refused catalog.
 */
export function getPluginRegistryProviders(): {
  provider: IPluginRegistryProvider;
  source: string;
}[] {
  return getRegisteredPluginRegistryProviders().filter(
    pluginRegistryAllowedByManagedPolicy,
  );
}

// ── Cross-Provider Prerequisites ───────────────────────

export async function getAllPrerequisites(options?: {
  signal?: AbortSignal;
  /**
   * True for a provider that must be detected without being started (an
   * engine that is not added and turned on): it is asked for `detectOnly`
   * prerequisites.
   */
  detectOnly?: (provider: unknown) => boolean;
  /**
   * For a provider that runs several saved connections (ACP): whether one is
   * added and turned on. Handed to every provider's `getPrerequisites`.
   */
  connectionMayStart?: (connectionId: string) => boolean;
}): Promise<
  Array<
    import('@kontourai/station-contracts/tool').Prerequisite & {
      source: string;
      reason?: 'timed_out';
    }
  >
> {
  type SourcedPrerequisite =
    import('@kontourai/station-contracts/tool').Prerequisite & {
      source: string;
      reason?: 'timed_out';
    };
  const entries: Array<{
    provider?: {
      getPrerequisites?: () => Promise<
        import('@kontourai/station-contracts/tool').Prerequisite[]
      >;
    };
    source: string;
  }> = [];
  const collect = async (entry: {
    provider?: {
      getPrerequisites?: (options?: {
        signal?: AbortSignal;
        detectOnly?: boolean;
        mayStartConnection?: (connectionId: string) => boolean;
      }) => Promise<import('@kontourai/station-contracts/tool').Prerequisite[]>;
    };
    source: string;
  }): Promise<SourcedPrerequisite[]> => {
    if (typeof entry.provider?.getPrerequisites !== 'function') return [];
    try {
      const items = await raceWithSignal(
        entry.provider.getPrerequisites(
          // The signal goes to the provider itself, so the budget stops its
          // work; racing it alone only stopped this wait while a probe ran on.
          options?.detectOnly?.(entry.provider) ||
            options?.connectionMayStart ||
            options?.signal
            ? {
                ...(options.signal ? { signal: options.signal } : {}),
                ...(options.detectOnly?.(entry.provider)
                  ? { detectOnly: true }
                  : {}),
                ...(options.connectionMayStart
                  ? { mayStartConnection: options.connectionMayStart }
                  : {}),
              }
            : undefined,
        ),
        options?.signal,
      );
      return items.map((prerequisite) => ({
        ...prerequisite,
        source: entry.source,
      }));
    } catch (error) {
      const timedOut = options?.signal?.aborted === true;
      return [
        {
          id: `provider-prerequisites:${entry.source}`,
          name: `${entry.source} prerequisites`,
          description: timedOut
            ? 'Prerequisite discovery timed out.'
            : error instanceof Error
              ? error.message
              : 'Provider prerequisite discovery failed.',
          status: 'error',
          category: 'required',
          source: entry.source,
          ...(timedOut ? { reason: 'timed_out' as const } : {}),
        },
      ];
    }
  };

  // Collect the registry snapshot synchronously, then probe every provider in
  // parallel. Status discovery has one shared AbortSignal budget; a provider
  // that exceeds it becomes an explicit required error instead of extending
  // the status endpoint's latency.
  for (const providerStore of [store, pluginStore]) {
    for (const [, wsMap] of providerStore) {
      for (const [, entry] of wsMap) {
        entries.push(entry);
      }
    }
  }

  for (const providerStore of [additiveStore, pluginAdditiveStore]) {
    for (const [, registeredEntries] of providerStore) {
      for (const entry of registeredEntries) {
        entries.push(entry);
      }
    }
  }

  const collected = (await Promise.all(entries.map(collect))).flat();

  // Providers sharing one source (e.g. station-core's built-ins) each
  // synthesize an identical failure placeholder when discovery fails, which
  // would render as N duplicate rows. Collapse fully identical placeholders
  // into the first occurrence and record how many providers it represents.
  // Real provider-reported prerequisites are never collapsed.
  const deduped: SourcedPrerequisite[] = [];
  const placeholderCounts = new Map<
    string,
    { entry: SourcedPrerequisite; count: number }
  >();
  for (const item of collected) {
    if (!item.id.startsWith('provider-prerequisites:')) {
      deduped.push(item);
      continue;
    }
    const key = JSON.stringify([
      item.id,
      item.name,
      item.description,
      item.status,
      item.category,
      item.source,
    ]);
    const existing = placeholderCounts.get(key);
    if (existing) {
      existing.count += 1;
      continue;
    }
    placeholderCounts.set(key, { entry: item, count: 1 });
    deduped.push(item);
  }
  for (const { entry, count } of placeholderCounts.values()) {
    if (count > 1) {
      entry.description = `${entry.description} (${count} providers)`;
    }
  }
  return deduped;
}

// ── Branding ───────────────────────────────────────────

export function getBrandingProvider(): IBrandingProvider {
  return (
    getProvider<IBrandingProvider>('branding') ?? new DefaultBrandingProvider()
  );
}

// ── Notification ────────────────────────────────────────

export function getNotificationProviders(): {
  provider: INotificationProvider;
  source: string;
}[] {
  return listProviders('notification') as {
    provider: INotificationProvider;
    source: string;
  }[];
}
