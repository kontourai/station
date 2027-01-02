/**
 * Plugin Registry — Runtime plugin discovery and loading
 *
 * Fetches installed plugins from /api/plugins, loads pre-built IIFE bundles
 * via script injection, and registers workspace components.
 */

import type { LayoutCatalogContribution } from '@kontourai/station-contracts/layout';
import { parseWorkspacePaneDescriptor } from '@kontourai/station-contracts/workspace-pane';
import {
  authenticatedFetch,
  type LayoutComponent,
  type PluginActivationContext,
} from '@kontourai/station-sdk';
import { createElement } from 'react';
import { shellAdmitsPluginBundles } from '../app-shell/shellBootAdmission';
import { isolatedPluginLayout } from '../components/plugins/isolatedPluginLayout';
import type { PluginFrameHostProps } from '../components/plugins/PluginFrameHost';
import { nativePlatformPromise } from '../platform/native';
import {
  desktopPluginBundleUrl,
  isEnrolledPinnedOrigin,
  isPinnedLocalPluginOrigin,
} from '../platform/native/pluginBundleUrl';
import type { NativePlatformAdapter } from '../platform/native/types';
import { log } from '../utils/logger';
import { ensurePluginSharedRuntimeReady } from './pluginSharedRuntime';
import type { PluginTurnOff } from './pluginTurnOff';
import {
  isLoopbackPluginOrigin,
  remotePluginConsentRequired,
} from './remotePluginConsentPolicy';

type PluginDisposer = () => void;

/** Plugin discovery must never block the app shell indefinitely. */
export const PLUGIN_REGISTRY_INVENTORY_TIMEOUT_MS = 8_000;
/**
 * Inventory reads one load makes before it reports the registry unavailable.
 * Attempt `n` gets `n` times the inventory deadline.
 */
export const PLUGIN_REGISTRY_INVENTORY_ATTEMPTS = 3;
const PLUGIN_REGISTRY_INVENTORY_RETRY_DELAY_MS = 1_000;
const PLUGIN_REGISTRY_PREFETCHED_CSS_TIMEOUT_MS = 20_000;
/** Most healthy probes skipped between re-reads of an unavailable inventory. */
const HEALTHY_PROBE_BACKOFF_CEILING = 7;

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}
/** Marks the script preloads `prefetchBundles` adds, removed once the pass ends. */
const BUNDLE_PRELOAD_ATTRIBUTE = 'data-station-plugin-preload';

/** A stylesheet download started ahead of its plugin's turn. */
interface PrefetchedStylesheet {
  /** Its text, within the plugin's own deadline, which starts on this call. */
  read(): Promise<string>;
}

/**
 * Starts the download now, and its deadline only when the plugin's turn
 * reads it: when six connections are queued behind other bundles, a download
 * that began early does not give its plugin less time than it had when loads
 * waited in turn.
 */
function prefetchStylesheet(
  url: string,
  signal: AbortSignal,
): PrefetchedStylesheet {
  const controller = new AbortController();
  const stop = () => controller.abort(signal.reason);
  signal.addEventListener('abort', stop, { once: true });
  const text = authenticatedFetch(url, {
    signal: controller.signal,
    timeoutMs: null,
  })
    .then((res) => {
      if (!res.ok) throw new Error(`Couldn't load plugin CSS: ${url}`);
      return res.text();
    })
    .finally(() => signal.removeEventListener('abort', stop));
  // Awaited, and reported, by that plugin's own load.
  text.catch(() => {});
  return {
    read() {
      const deadline = AbortSignal.timeout(
        PLUGIN_REGISTRY_PREFETCHED_CSS_TIMEOUT_MS,
      );
      const expire = () => controller.abort(deadline.reason);
      deadline.addEventListener('abort', expire, { once: true });
      return text.finally(() => deadline.removeEventListener('abort', expire));
    },
  };
}

export type PluginRegistryLoadState =
  | 'loading'
  | 'ready'
  | 'degraded'
  | 'paused';
export type PluginRegistrySettledLoadState = Exclude<
  PluginRegistryLoadState,
  'loading'
>;

/** What a person is told when the `registry-unavailable` failure is the cause. */
export const PLUGIN_INVENTORY_UNAVAILABLE_MESSAGE =
  'Station could not read the installed plugin inventory.';

export type PluginRegistryFailure =
  | 'remote-isolation'
  | 'registry-unavailable'
  | 'bundle-load-failure';

export interface PluginRegistryLoadStatus {
  readonly state: PluginRegistryLoadState;
  readonly failedPluginNames: readonly string[];
  /** Why contributed extensions are unavailable while the shell remains usable. */
  readonly failure?: PluginRegistryFailure;
}

export interface PluginRegistryConnectionOptions {
  readonly allowRemoteBundles?: boolean;
  /** Saved/native profile not owned by this desktop's supervised service. */
  readonly remoteProfile?: boolean;
  /**
   * The profile holds a host-enrolled credential for a Station on this
   * computer (#6019), reached only through the desktop host's pinned
   * listener. Honoured only in the desktop shell and only for its
   * `https://127.0.0.1:<port>` enrolled origin.
   */
  readonly pinnedLocal?: boolean;
}

export interface PluginBundleExports {
  readonly components?: Record<string, LayoutComponent>;
  readonly default?: LayoutComponent;
  readonly activate?: (
    context: PluginActivationContext,
  ) => PluginDisposer | undefined;
}

declare global {
  interface Window {
    __station_ai_plugins?: Record<string, PluginBundleExports>;
    __station_ai_plugin_drafts?: Record<string, PluginBundleExports>;
  }
}

interface RegisteredPluginLayout {
  readonly component: LayoutComponent;
  readonly owner: PluginLayoutOwner;
  readonly isolated?: boolean;
  isolatedLayout?: LayoutComponent;
  experienceLayouts?: WeakMap<
    NonNullable<PluginFrameHostProps['skillExperience']>,
    LayoutComponent
  >;
  readonly companion?: PluginFrameHostProps['companion'];
  readonly connectionGeneration?: number;
  readonly plugin?: {
    readonly name: string;
    readonly declaredSlug: string;
    readonly granted?: readonly string[];
  };
}

export interface PluginLayoutOwner {
  readonly pluginId: string;
  readonly source: string;
  readonly version: string;
  /** Moves on with each registry pass the app keeps running through. */
  generation: number;
}

/** The sole authority predicate for mounting and isolated byte transfer. */
function authorizesPluginLayout(
  owner: PluginLayoutOwner,
  generation: number,
  contribution: LayoutCatalogContribution | undefined,
  isolated = false,
): boolean {
  // Every nested read is optional: this predicate runs over EVERY workspace
  // pane contribution during catalog resolution, and a contribution without
  // sourceIdentity/provenance is unauthorized, not a crash. Dereferencing them
  // eagerly threw during boot and blanked the whole app (no boundary above it).
  return Boolean(
    contribution &&
      owner.generation === generation &&
      contribution.version === owner.version &&
      (contribution.sourceIdentity?.kind === 'local' ||
        (isolated && contribution.sourceIdentity?.kind === 'remote')) &&
      contribution.sourceIdentity?.id === owner.pluginId &&
      contribution.sourceIdentity?.source === owner.source &&
      contribution.provenance?.origin === 'plugin' &&
      contribution.provenance?.pluginId === owner.pluginId,
  );
}

/** Whether the shell's `script-src 'self'` admits this bundle URL. */
function isSameOriginBundleUrl(url: string): boolean {
  if (typeof window === 'undefined' || !window.location?.origin) return false;
  try {
    return new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

/**
 * The single read of the plugin registration global.
 *
 * `window.__station_ai_plugins` is a shared mutable window property that any
 * executing bundle can write at any time — including a bundle whose load the
 * registry already reported as failed, which keeps running after the rejection
 * and after `performReload`'s `delete` (archive#4302). So presence of an entry
 * is never on its own evidence that the load the registry awaited produced it;
 * every read here is paired with the admission check in `loadPlugin`.
 */
function readBundleRegistration(name: string): PluginBundleExports | undefined {
  return window.__station_ai_plugins?.[name];
}

interface BundleNodeMarker {
  readonly attribute: string;
  readonly value: (url: string) => string;
}

/** Installed bundles: swept wholesale by every registry reload. */
const INSTALLED_BUNDLE_MARKER: BundleNodeMarker = {
  attribute: 'data-station-plugin',
  value: (url) => url,
};

const DRAFT_NODE_ATTRIBUTE = 'data-station-plugin-draft';

function draftBundleMarker(registrationKey: string): BundleNodeMarker {
  return { attribute: DRAFT_NODE_ATTRIBUTE, value: () => registrationKey };
}

/** One executed plugin draft revision and the one way to take it down again. */
export interface PluginDraftBundle {
  readonly exports: PluginBundleExports;
  readonly unload: () => void;
}

/** The draft counterpart of {@link readBundleRegistration}: a separate global. */
function readDraftRegistration(
  registrationKey: string,
): PluginBundleExports | undefined {
  return window.__station_ai_plugin_drafts?.[registrationKey];
}

/**
 * Removes one draft revision's registration and the nodes it added. Scoped
 * to that key, so it can never remove an installed plugin's nodes or another
 * revision's.
 */
function unloadDraftBundle(registrationKey: string): void {
  const drafts = window.__station_ai_plugin_drafts;
  if (drafts) delete drafts[registrationKey];
  document.querySelectorAll(`[${DRAFT_NODE_ATTRIBUTE}]`).forEach((node) => {
    if (node.getAttribute(DRAFT_NODE_ATTRIBUTE) === registrationKey)
      node.remove();
  });
}

export class PluginRegistry {
  /** This and `pluginMeta` are written by `turnOff`, which knows what runs. */
  readonly layouts = new Map<string, RegisteredPluginLayout>();
  /**
   * What runs here and how it stops (authority model E-7), loaded the first time a Station
   * lists a plugin, so a Station without plugins never pays for it.
   */
  declare turnOff?: PluginTurnOff;
  readonly pluginMeta = new Map<string, any>();
  readonly pluginDisposers = new Map<string, PluginDisposer>();
  private reloadInFlight: Promise<PluginRegistrySettledLoadState> | undefined;
  private reloadQueued = false;
  private apiBase = '';
  private connectionKey = '';
  private allowRemoteBundles = false;
  private remoteProfile = false;
  private pinnedLocal = false;
  private nativeHost = false;
  private apiBaseGeneration = 0;
  /** Records of an older pass authorize nothing; an app that stays moves on. */
  private registryGeneration = 0;
  private apiBaseAbortController = new AbortController();
  private failedPluginNames: string[] = [];
  private failure: PluginRegistryFailure | undefined;
  /**
   * Set only when the settled load failed for a reason that may pass: a
   * `registry-unavailable` read (timeout, transport failure, 5xx, not a
   * refusal or an abort), or Station's own withdrawal-tracking module that
   * could not be fetched (`bundle-load-failure` for every plugin).
   */
  private inventoryRetryable = false;
  /** Healthy probes still to skip before the next inventory re-read. */
  private healthyProbesToSkip = 0;
  /** Probes skipped after the next re-read; grows up to a ceiling. */
  private healthyProbeBackoff = 1;
  /** Whether the in-flight load is a background re-read nobody is watching. */
  private backgroundReloadInFlight = false;
  private loadListeners = new Set<() => void>();
  private loadStatus: PluginRegistryLoadStatus = {
    state: 'loading',
    failedPluginNames: [],
    failure: undefined,
  };

  constructor(
    private readonly platformPromise: PromiseLike<{
      readonly platform: 'web' | 'tauri';
      readonly activatePlugin?: NativePlatformAdapter['activatePlugin'];
    }> = nativePlatformPromise,
    private readonly admitsBundles: () => boolean = () => true,
  ) {}

  subscribe = (listener: () => void) => {
    this.loadListeners.add(listener);
    return () => this.loadListeners.delete(listener);
  };

  getLoadStatus = () => this.loadStatus;

  setApiBase(
    apiBase: string,
    connectionKey = apiBase,
    {
      allowRemoteBundles = false,
      remoteProfile = false,
      pinnedLocal = false,
    }: PluginRegistryConnectionOptions = {},
  ) {
    if (
      this.apiBase !== apiBase ||
      this.connectionKey !== connectionKey ||
      this.allowRemoteBundles !== allowRemoteBundles ||
      this.remoteProfile !== remoteProfile ||
      this.pinnedLocal !== pinnedLocal
    ) {
      this.apiBaseAbortController.abort();
      this.apiBaseAbortController = new AbortController();
      this.apiBaseGeneration += 1;
      this.resetHealthyProbeBackoff();
    }
    this.apiBase = apiBase;
    this.connectionKey = connectionKey;
    this.allowRemoteBundles = allowRemoteBundles;
    this.remoteProfile = remoteProfile;
    this.pinnedLocal = pinnedLocal;
  }

  /**
   * A host-enrolled Station on this computer, in the desktop shell: its
   * installed bundles come through the desktop host's pinned listener like a
   * supervised local Station's, and nothing else about it is local. That is
   * a Station's enrolled `https://127.0.0.1` origin, or the plain origin of
   * this desktop's own local Station after the local-host cutover gave it a
   * host-enrolled credential; a saved remote profile on a plain loopback
   * origin is not one.
   */
  private pinnedLocalDelivery(apiBase: string): boolean {
    return (
      this.nativeHost &&
      this.pinnedLocal &&
      (isEnrolledPinnedOrigin(apiBase) ||
        (!this.remoteProfile && isPinnedLocalPluginOrigin(apiBase)))
    );
  }

  async initialize(): Promise<PluginRegistrySettledLoadState> {
    if (!this.admitsBundles()) {
      this.setLoadStatus('paused');
      return 'paused';
    }
    const apiBase = this.apiBase;
    const apiBaseGeneration = this.apiBaseGeneration;
    const signal = this.apiBaseAbortController.signal;
    this.failedPluginNames = [];
    this.failure = undefined;
    this.inventoryRetryable = false;
    if (!apiBase) return 'ready';
    this.nativeHost = (await this.platformPromise).platform === 'tauri';
    const remoteBrowserIsolation =
      !isLoopbackPluginOrigin(apiBase) &&
      typeof window !== 'undefined' &&
      !this.nativeHost;
    // A paired/hosted native profile is remote authority even when its
    // selected transport terminates on loopback (for example an SSH forward).
    // Origin shape alone must not promote its plugin bytes into the privileged
    // root WebView.
    const pinnedLocal = this.pinnedLocalDelivery(apiBase);
    const remoteNativeIsolation =
      this.nativeHost && this.remoteProfile && !pinnedLocal;
    if (
      !pinnedLocal &&
      remotePluginConsentRequired(
        apiBase,
        this.nativeHost,
        this.remoteProfile,
      ) &&
      !this.allowRemoteBundles
    ) {
      // Remote Station bundles execute in this root webview and therefore
      // share its authenticated request and native-bridge authority. Until
      // plugins run behind an isolated execution boundary, never load code
      // supplied by a non-loopback saved Station.
      log.plugin(
        '[PluginRegistry] Skipped remote plugin bundles pending plugin isolation.',
      );
      this.failure = 'remote-isolation';
      return 'degraded';
    }

    try {
      let inventory: Awaited<ReturnType<PluginRegistry['readInventory']>>;
      try {
        inventory = await this.readInventory(apiBase, signal);
      } catch (e) {
        log.api('[PluginRegistry] Failed to read the plugin inventory:', e);
        this.failure = 'registry-unavailable';
        // Only a read that failed may succeed later; an abort is a new load's.
        this.inventoryRetryable = !signal.aborted;
        return 'degraded';
      }
      if ('refusedStatus' in inventory) {
        this.failure = 'registry-unavailable';
        this.inventoryRetryable = inventory.refusedStatus >= 500;
        return 'degraded';
      }
      const { plugins } = inventory;
      if (!this.isCurrentConfiguredOrigin(apiBase, apiBaseGeneration)) {
        return 'ready';
      }
      let allBundlesLoaded = true;
      const installable = (plugin: any) =>
        plugin.hasBundle &&
        plugin.browserDisabled !== true &&
        (plugin.installationReadiness === undefined ||
          plugin.installationReadiness?.state === 'ready');
      try {
        if (plugins.length)
          this.turnOff ??= (await import('./pluginTurnOff')).default(this);
      } catch {
        // Fail closed: without withdrawal tracking no plugin code runs here.
        // Name what could not load, and let a later pass try again.
        this.failedPluginNames = plugins
          .filter(installable)
          .map((plugin) => plugin.name);
        this.failure = 'bundle-load-failure';
        this.inventoryRetryable = true;
        return 'degraded';
      }
      this.turnOff?.listed(plugins, apiBase, signal);
      const isolated = remoteBrowserIsolation || remoteNativeIsolation;
      const registryGeneration = ++this.registryGeneration;
      const staying = this.turnOff?.keep(plugins, registryGeneration);
      const prefetchedCss = isolated
        ? new Map<string, PrefetchedStylesheet>()
        : this.prefetchBundles(
            plugins.filter(
              (plugin) => installable(plugin) && !staying?.has(plugin.name),
            ),
            apiBase,
            signal,
          );
      for (const plugin of plugins) {
        if (!this.admitsBundles()) break;
        if (!installable(plugin)) continue;
        if (staying?.has(plugin.name) && this.turnOff?.enterAgain(plugin))
          continue;
        if (isolated) {
          if (!this.registerIsolatedPlugin(plugin, registryGeneration)) {
            allBundlesLoaded = false;
            this.failedPluginNames.push(plugin.name);
          }
          continue;
        }
        if (
          !(await this.loadPlugin(
            plugin,
            apiBase,
            apiBaseGeneration,
            signal,
            registryGeneration,
            prefetchedCss.get(plugin.name),
          ))
        ) {
          allBundlesLoaded = false;
          this.failedPluginNames.push(plugin.name);
        }
      }

      log.plugin(
        `[PluginRegistry] Loaded ${this.pluginMeta.size} plugins, ${this.layouts.size} components`,
      );
      if (!allBundlesLoaded) this.failure = 'bundle-load-failure';
      return allBundlesLoaded ? 'ready' : 'degraded';
    } catch (e) {
      // The inventory was read; something after it threw, possibly with some
      // plugins already registered. Re-reading would not change that, so this
      // is not retryable.
      log.api('[PluginRegistry] Failed to initialize:', e);
      this.failure = 'registry-unavailable';
      return 'degraded';
    } finally {
      for (const link of document.head.querySelectorAll(
        `link[${BUNDLE_PRELOAD_ATTRIBUTE}]`,
      ))
        link.remove();
    }
  }

  /**
   * Reads `GET /api/plugins`, retrying a read that timed out, failed in
   * transit or got a 5xx, with a longer deadline each time. The server scans
   * every installed package for this answer, so on a loaded host one read can
   * outlast its deadline while the connection stays healthy. Nothing else
   * retries a failed load then (`PluginRegistryBootstrap` reloads only when
   * the connection comes back), so a single slow read would leave every
   * plugin tab "Unsupported" until the page reloads. The load status stays
   * `loading` across attempts. Returns the status of a refused read; throws
   * when the last attempt fails or the load is aborted.
   */
  /** Also how turn-off tracking re-reads the inventory on reconnect. */
  async readInventory(
    apiBase: string,
    signal: AbortSignal,
  ): Promise<{ plugins: any[] } | { refusedStatus: number }> {
    for (let attempt = 1; ; attempt += 1) {
      const last = attempt >= PLUGIN_REGISTRY_INVENTORY_ATTEMPTS;
      try {
        const res = await authenticatedFetch(`${apiBase}/api/plugins`, {
          signal,
          timeoutMs: PLUGIN_REGISTRY_INVENTORY_TIMEOUT_MS * attempt,
        });
        if (res.ok) return await res.json();
        if (last || !(res.status >= 500))
          return { refusedStatus: Number(res.status) || 0 };
      } catch (error) {
        if (signal.aborted || last) throw error;
      }
      await abortableDelay(PLUGIN_REGISTRY_INVENTORY_RETRY_DELAY_MS, signal);
    }
  }

  /**
   * Called on each healthy connection probe. While the inventory is
   * unavailable for a reason that may pass, re-reads it in the background on
   * the 1st, 3rd, 7th, 15th probe and then every 8th, so a Station that
   * recovers heals this page without a reload. Probes during a re-read do not
   * count, so against a Station that hangs, re-reads never run back to back.
   * The page keeps showing the failure (and its Retry) until a re-read
   * succeeds. A refused read, a load in flight, or any other state does
   * nothing.
   */
  retryUnavailableInventory(): void {
    // Every load clears the flag before its first await, so this also refuses
    // to start a re-read beside a load in flight.
    if (!this.admitsBundles() || !this.inventoryRetryable) return;
    if (this.healthyProbesToSkip > 0) {
      this.healthyProbesToSkip -= 1;
      return;
    }
    this.healthyProbesToSkip = this.healthyProbeBackoff;
    this.healthyProbeBackoff = Math.min(
      this.healthyProbeBackoff * 2 + 1,
      HEALTHY_PROBE_BACKOFF_CEILING,
    );
    void this.startReload(true);
  }

  /**
   * For a Station that listed no plugin: one may have been installed while the
   * event stream was closed. There is nothing to compare or dispose yet.
   */
  readAgainQuietly(): void {
    if (this.loadStatus.state === 'ready' && !this.reloadInFlight)
      void this.startReload(true);
  }

  private resetHealthyProbeBackoff(): void {
    this.healthyProbesToSkip = 0;
    this.healthyProbeBackoff = 1;
  }

  private registerIsolatedPlugin(pluginMeta: any, generation: number): boolean {
    const companions = new Map<string, number>();
    const names = new Set<string>();
    const legacySlug = pluginMeta?.layout?.slug;
    if (typeof legacySlug === 'string' && legacySlug) names.add(legacySlug);
    const name = pluginMeta.name;
    if (Array.isArray(pluginMeta.workspacePanes)) {
      for (const input of pluginMeta.workspacePanes) {
        const descriptor = parseWorkspacePaneDescriptor(input);
        if (
          descriptor?.renderer.kind === 'plugin-component' &&
          descriptor.provenance.origin === 'plugin' &&
          descriptor.provenance.pluginId === name
        ) {
          const slug = descriptor.renderer.name;
          if (
            this.nativeHost &&
            this.remoteProfile &&
            globalThis.location?.protocol === 'tauri:' &&
            globalThis.location.host === 'localhost' &&
            descriptor.companionPort !== undefined
          ) {
            if (names.has(slug)) return false;
            companions.set(slug, descriptor.companionPort);
          } else if (companions.has(slug)) return false;
          names.add(slug);
        }
      }
    }
    if (!names.size) return false;
    const component: LayoutComponent = () =>
      createElement('div', { hidden: true });
    const layouts: [string, RegisteredPluginLayout][] = [];
    for (const declaredSlug of names) {
      const port = companions.get(declaredSlug);
      layouts.push([
        declaredSlug,
        {
          component,
          isolated: true,
          companion:
            port === undefined ? undefined : { port, apiBase: this.apiBase },
          connectionGeneration: this.apiBaseGeneration,
          plugin: {
            name,
            declaredSlug,
            granted: pluginMeta.permissions?.granted,
          },
          owner: {
            pluginId: name,
            source: `plugins/${name}`,
            version: pluginMeta.version,
            generation,
          },
        },
      ]);
    }
    this.turnOff?.entered(pluginMeta, layouts, this.apiBaseGeneration);
    return true;
  }

  private markIsolatedPluginFailed(name: string): void {
    if (!this.failedPluginNames.includes(name))
      this.failedPluginNames.push(name);
    this.failure = 'bundle-load-failure';
    this.setLoadStatus('degraded', this.failedPluginNames, this.failure);
  }

  private setLoadStatus(
    state: PluginRegistryLoadState,
    failedPluginNames: readonly string[] = [],
    failure: PluginRegistryFailure | undefined = undefined,
  ): void {
    if (
      this.loadStatus.state === state &&
      this.loadStatus.failedPluginNames.length === failedPluginNames.length &&
      this.loadStatus.failedPluginNames.every(
        (name, index) => name === failedPluginNames[index],
      ) &&
      this.loadStatus.failure === failure
    ) {
      return;
    }
    this.loadStatus = {
      state,
      failedPluginNames: [...failedPluginNames],
      failure,
    };
    for (const listener of this.loadListeners) listener();
  }

  private isCurrentConfiguredOrigin(
    apiBase: string,
    apiBaseGeneration: number,
  ): boolean {
    return (
      this.admitsBundles() &&
      this.apiBase === apiBase &&
      this.apiBaseGeneration === apiBaseGeneration &&
      (isLoopbackPluginOrigin(apiBase) ||
        this.pinnedLocalDelivery(apiBase) ||
        this.allowRemoteBundles ||
        (typeof window !== 'undefined' && !this.nativeHost))
    );
  }

  /**
   * Starts every installed bundle's stylesheet fetch, and a preload of its
   * script, before the first is applied: N plugins cost about one download's
   * round trip instead of 2N in a row. Applying and executing still happen
   * one bundle at a time in registry order (`loadPlugin`), so each
   * registration is still read at its own script's load event (archive#4302).
   * Desktop delivery resolves its asset URLs one at a time and is left alone.
   */
  private prefetchBundles(
    plugins: any[],
    apiBase: string,
    signal: AbortSignal,
  ): Map<string, PrefetchedStylesheet> {
    const css = new Map<string, PrefetchedStylesheet>();
    if (
      this.nativeHost &&
      (!this.remoteProfile || this.pinnedLocalDelivery(apiBase))
    )
      return css;
    for (const plugin of plugins) {
      const base = `${apiBase}/api/plugins/${encodeURIComponent(plugin.name)}`;
      css.set(plugin.name, prefetchStylesheet(`${base}/bundle.css`, signal));
      const script = `${base}/bundle.js`;
      if (!isSameOriginBundleUrl(script)) continue;
      const link = document.createElement('link');
      link.rel = 'preload';
      link.as = 'script';
      link.href = script;
      link.referrerPolicy = 'no-referrer';
      link.setAttribute(BUNDLE_PRELOAD_ATTRIBUTE, '');
      document.head.appendChild(link);
    }
    return css;
  }

  private async loadPlugin(
    pluginMeta: any,
    apiBase: string,
    apiBaseGeneration: number,
    signal: AbortSignal,
    registryGeneration = this.registryGeneration,
    prefetchedCss?: PrefetchedStylesheet,
  ): Promise<boolean> {
    const name = pluginMeta.name;
    try {
      const pinned = this.pinnedLocalDelivery(apiBase);
      const desktopDelivery =
        this.nativeHost && (!this.remoteProfile || pinned);
      const assetUrl = async (asset: 'bundle.js' | 'bundle.css') => {
        if (desktopDelivery) {
          const url = await desktopPluginBundleUrl(apiBase, name, asset, {
            pinned,
          });
          if (!url) throw new Error('Unsupported desktop plugin origin.');
          return url;
        }
        return `${apiBase}/api/plugins/${encodeURIComponent(name)}/${asset}`;
      };
      // Load CSS first, then JS bundle.
      const cssUrl = await assetUrl('bundle.css');
      await this.loadCSS(
        cssUrl,
        apiBase,
        apiBaseGeneration,
        signal,
        INSTALLED_BUNDLE_MARKER,
        desktopDelivery,
        prefetchedCss,
      );

      const bundleUrl = await assetUrl('bundle.js');
      // From here the browser may run it, even after this load gives up.
      this.turnOff?.ran(pluginMeta);

      // Whatever is already on the window before this load begins. A bundle
      // the registry disowned (timeout, abort, error) still executes, and it
      // can re-create `window.__station_ai_plugins` after `performReload`'s
      // `delete` has run — so an entry that is merely PRESENT may be the
      // corpse of a load this registry already reported as failed.
      const priorRegistration = readBundleRegistration(name);

      // Load IIFE bundle via script tag — it registers on window.__station_ai_plugins
      const observedRegistration = await this.loadScript(
        bundleUrl,
        () => readBundleRegistration(name),
        apiBase,
        apiBaseGeneration,
        signal,
        INSTALLED_BUNDLE_MARKER,
        desktopDelivery,
      );
      if (!this.isCurrentConfiguredOrigin(apiBase, apiBaseGeneration))
        return true;
      this.turnOff?.ran(pluginMeta, observedRegistration);

      // Admitted only when THIS load was observed to produce it: the value is
      // read at the instant the browser reported the script executed, and it
      // must be a different object from the one that was there beforehand.
      // A late bundle's write lands after that instant, so it cannot be
      // adopted by the pass that was waiting for it; and on any later pass it
      // is identical to `priorRegistration`, so it cannot be adopted there
      // either. That is the property: a plugin the registry reported as
      // failed cannot become live by finishing late (archive#4302).
      const pluginExports =
        observedRegistration && observedRegistration !== priorRegistration
          ? observedRegistration
          : undefined;
      if (!pluginExports) {
        log.api(`[PluginRegistry] Plugin ${name} did not register exports`);
        return false;
      }

      // The desktop adapter adds device ports for this desktop's own local
      // Station only, whatever its credential; any other pinned Station's
      // bundles get no native grant.
      const disposer =
        desktopDelivery && (!pinned || !this.remoteProfile)
          ? (await this.platformPromise).activatePlugin?.(
              pluginExports,
              apiBase,
              signal,
            )
          : pluginExports.activate?.({ apiBase });
      if (disposer) this.pluginDisposers.set(name, disposer);

      const owner = () => ({
        pluginId: name,
        source: `plugins/${name}`,
        version: pluginMeta.version,
        generation: registryGeneration,
      });
      const layouts: [string, RegisteredPluginLayout][] = [];
      // Register named component exports
      if (
        pluginExports.components &&
        typeof pluginExports.components === 'object'
      ) {
        for (const [id, component] of Object.entries(
          pluginExports.components,
        )) {
          layouts.push([
            id,
            { component: component as LayoutComponent, owner: owner() },
          ]);
          log.plugin(`[PluginRegistry] Registered: ${id}`);
        }
      }

      // Also register default export
      if (pluginExports.default) {
        layouts.push([
          name,
          {
            component: pluginExports.default as LayoutComponent,
            owner: owner(),
          },
        ]);
      }

      this.turnOff?.entered(pluginMeta, layouts, apiBaseGeneration, [
        cssUrl,
        bundleUrl,
      ]);
      return true;
    } catch {
      this.disposePlugin(name);
      // Plugin failures can contain provider authorization or signed
      // endpoints. Keep the host log content-free at this trust boundary.
      log.api(`[PluginRegistry] Couldn't load plugin ${name}`);
      return false;
    }
  }

  /**
   * Same-origin scripts need no nonce and carry the browser's session cookie.
   * Desktop installed assets use the bounded host-authenticated protocol.
   * Other cross-origin bundles are refused; plugins are not handed the shell nonce.
   * In-process code can still read DOM .nonce and reach Tauri internals.
   */
  private async loadScript(
    url: string,
    readRegistration: () => PluginBundleExports | undefined,
    apiBase: string,
    apiBaseGeneration: number,
    signal: AbortSignal,
    marker: BundleNodeMarker = INSTALLED_BUNDLE_MARKER,
    desktopDelivery = false,
  ): Promise<PluginBundleExports | undefined> {
    if (!desktopDelivery && !isSameOriginBundleUrl(url)) {
      throw new Error('Cross-origin plugin bundles are not supported.');
    }
    // Plugin-only shared modules are fetched on demand; the bundle's require
    // shim reads them synchronously once it executes, so resolve them first.
    if (!this.isCurrentConfiguredOrigin(apiBase, apiBaseGeneration))
      return undefined;
    await ensurePluginSharedRuntimeReady();
    if (!this.isCurrentConfiguredOrigin(apiBase, apiBaseGeneration))
      return undefined;
    const host: Window & { require?: (name: string) => unknown } = window;
    if (!host.require) {
      const shared = host.__station_ai_shared ?? {};
      host.require = (m: string) => {
        // Alias old package names
        if (shared[m]) return shared[m];
        if (m.startsWith('react')) return shared.react;
        console.warn('[Plugin] Unknown shared module:', m);
        return {};
      };
    }
    return await this.executeBundleByUrl(url, readRegistration, signal, marker);
  }

  /** The browser loads the admitted URL; plugin script elements are not assigned a nonce. */
  private async executeBundleByUrl(
    url: string,
    readRegistration: () => PluginBundleExports | undefined,
    signal: AbortSignal,
    marker: BundleNodeMarker,
  ): Promise<PluginBundleExports | undefined> {
    // An already-aborted signal never fires `abort`, so without this the
    // script would be appended and run after the caller had given up.
    if (signal.aborted) throw new Error('Plugin bundle loading was aborted.');
    const script = document.createElement('script');
    script.referrerPolicy = 'no-referrer';
    script.src = url;
    // Bundles execute in registry order today because each load is awaited;
    // keep that ordering explicit rather than depending on the await alone.
    script.async = false;
    script.setAttribute(marker.attribute, marker.value(url));
    return await new Promise<PluginBundleExports | undefined>(
      (resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const settle = (
          error?: Error,
          observed?: PluginBundleExports | undefined,
        ) => {
          if (timer !== undefined) clearTimeout(timer);
          script.removeEventListener('load', handleLoad);
          script.removeEventListener('error', handleError);
          signal.removeEventListener('abort', handleAbort);
          if (!error) {
            resolve(observed);
            return;
          }
          // The element is deliberately LEFT IN PLACE. Removing a `<script src>`
          // does not cancel its pending fetch or its evaluation, so a bundle
          // that timed out or was aborted can still execute afterwards --
          // verified in Chromium. Removing the element would only hide that a
          // load is still in flight, and the reload sweep clears
          // `[data-station-plugin]` anyway.
          //
          // So this rejection means "the registry is not waiting for this any
          // more", NOT "this code will not run". A late bundle still executes in
          // the shell realm and can write `window.__station_ai_plugins` behind
          // the registry's back (archive#4302). The inline path could refuse
          // this because it re-checked the origin between fetch and append; a
          // browser-driven load structurally cannot.
          //
          // What IS in the host's power is refusing to trust the result. The
          // registration is read below at the instant the browser reports this
          // script executed, and `loadPlugin` admits it only if this load
          // produced it — so a write that lands after this settle is never
          // adopted, here or on any later pass.
          reject(error);
        };
        // Read synchronously in the load handler: a `load` event on a classic
        // script fires after its evaluation, so this is the registration THIS
        // script produced. Reading after the `await` instead would let any
        // later write — including a disowned bundle finishing at last — stand
        // in for it.
        const handleLoad = () => settle(undefined, readRegistration());
        const handleError = () =>
          settle(new Error("Couldn't load the plugin bundle."));
        const handleAbort = () =>
          settle(new Error('Plugin bundle loading was aborted.'));
        // A script element that never fires either event would leave plugin
        // discovery pending forever; the inventory deadline applies here too.
        timer = setTimeout(
          () => settle(new Error('Plugin bundle loading timed out.')),
          PLUGIN_REGISTRY_INVENTORY_TIMEOUT_MS,
        );
        script.addEventListener('load', handleLoad);
        script.addEventListener('error', handleError);
        signal.addEventListener('abort', handleAbort);
        document.head.appendChild(script);
      },
    );
  }

  private async loadCSS(
    url: string,
    apiBase: string,
    apiBaseGeneration: number,
    signal: AbortSignal,
    marker: BundleNodeMarker = INSTALLED_BUNDLE_MARKER,
    desktopDelivery = false,
    prefetched?: PrefetchedStylesheet,
  ): Promise<void> {
    if (
      signal.aborted ||
      !this.isCurrentConfiguredOrigin(apiBase, apiBaseGeneration)
    )
      return;
    if (desktopDelivery) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.referrerPolicy = 'no-referrer';
      link.href = url;
      link.setAttribute(marker.attribute, marker.value(url));
      await new Promise<void>((resolve, reject) => {
        const settle = (error?: Error) => {
          clearTimeout(timer);
          link.removeEventListener('load', loaded);
          link.removeEventListener('error', failed);
          signal.removeEventListener('abort', aborted);
          if (error) {
            link.remove();
            reject(error);
          } else resolve();
        };
        const loaded = () => settle();
        const failed = () =>
          settle(new Error('Desktop plugin stylesheet failed.'));
        const aborted = () =>
          settle(new Error('Desktop plugin stylesheet aborted.'));
        const timer = setTimeout(failed, PLUGIN_REGISTRY_INVENTORY_TIMEOUT_MS);
        link.addEventListener('load', loaded);
        link.addEventListener('error', failed);
        signal.addEventListener('abort', aborted);
        document.head.appendChild(link);
      });
      return;
    }
    const css = prefetched
      ? await prefetched.read()
      : await (async () => {
          const res = await authenticatedFetch(url, {
            signal,
            timeoutMs: PLUGIN_REGISTRY_INVENTORY_TIMEOUT_MS,
          });
          if (!res.ok) throw new Error(`Couldn't load plugin CSS: ${url}`);
          return res.text();
        })();
    if (!this.isCurrentConfiguredOrigin(apiBase, apiBaseGeneration)) return;
    if (!css.trim()) return;
    const style = document.createElement('style');
    style.textContent = css;
    if (marker === INSTALLED_BUNDLE_MARKER)
      style.setAttribute('data-plugin-css', url);
    style.setAttribute(marker.attribute, marker.value(url));
    document.head.appendChild(style);
  }

  /**
   * Whether this connection executes plugin bundles in this realm at all:
   * the same decision `initialize` makes for installed bundles, answered
   * without loading anything. A draft preview (epic #2323 S3) runs in the
   * installed loopback plugin runtime and nowhere else, so where installed
   * plugins would be isolated or refused, this client refuses to run a draft.
   * That is a client decision, not a server guarantee: the server serves a
   * draft's bytes to any reader of its Project, and serving is not executing.
   */
  async executesBundlesInProcess(): Promise<boolean> {
    const apiBase = this.apiBase;
    if (!apiBase || !isSameOriginBundleUrl(apiBase)) return false;
    const nativeHost = (await this.platformPromise).platform === 'tauri';
    if (apiBase !== this.apiBase || nativeHost) return false;
    return isLoopbackPluginOrigin(apiBase);
  }

  /**
   * Executes one plugin DRAFT revision (epic #2323 S3) in this realm, through
   * the exact loader installed bundles use, and returns its exports.
   *
   * The caller is the Plugin preview pane, and it calls this only after the
   * viewing person explicitly chose to run this revision. What differs from
   * an installed load is identity, never mechanism: the bundle registers on
   * `window.__station_ai_plugin_drafts[registrationKey]` (so it cannot take
   * an installed plugin's place), its nodes carry `data-station-plugin-draft`
   * (so a registry reload does not sweep a running draft's styles, and
   * unloading a draft cannot touch an installed plugin's), and nothing is
   * added to this registry's layouts.
   *
   * Admission mirrors `loadPlugin`: the registration must be a new object
   * observed at the instant this load executed.
   */
  async loadDraftBundle({
    bundleUrl,
    cssUrl,
    registrationKey,
    signal,
  }: {
    bundleUrl: string;
    cssUrl?: string;
    registrationKey: string;
    signal: AbortSignal;
  }): Promise<PluginDraftBundle> {
    if (!this.admitsBundles()) {
      throw new Error('Plugin bundles are disabled during shell recovery.');
    }
    if (!(await this.executesBundlesInProcess())) {
      throw new Error('Plugin drafts do not run on this connection.');
    }
    const apiBase = this.apiBase;
    const apiBaseGeneration = this.apiBaseGeneration;
    const marker = draftBundleMarker(registrationKey);
    const read = () => readDraftRegistration(registrationKey);
    try {
      if (cssUrl) {
        await this.loadCSS(cssUrl, apiBase, apiBaseGeneration, signal, marker);
      }
      const prior = read();
      const observed = await this.loadScript(
        bundleUrl,
        read,
        apiBase,
        apiBaseGeneration,
        signal,
        marker,
      );
      const exports = observed && observed !== prior ? observed : undefined;
      if (!exports) throw new Error('The draft did not register its exports.');
      let disposer: PluginDisposer | undefined;
      try {
        disposer = exports.activate?.({ apiBase }) ?? undefined;
      } catch {
        throw new Error('The draft failed to activate.');
      }
      return {
        exports,
        unload: () => {
          try {
            disposer?.();
          } catch {
            log.api('[PluginRegistry] Plugin draft cleanup failed');
          }
          unloadDraftBundle(registrationKey);
        },
      };
    } catch (error) {
      unloadDraftBundle(registrationKey);
      throw error;
    }
  }

  /**
   * Re-reads the inventory and starts what changed. An app whose files and
   * permissions are the ones it runs with keeps running, and so keeps what a
   * person typed into it. The apps `changed` names are taken down at once,
   * before the read, because they may have lost a permission or been turned
   * off. Null says that something changed and not what: every app is taken
   * down, because only this window enforces some permissions
   * (`navigation.dock`, `ui.confirm`) and the read can take a while.
   */
  reload(
    changed: readonly string[] | null = [],
    switched = false,
  ): Promise<PluginRegistrySettledLoadState> {
    if (!this.admitsBundles()) {
      this.setLoadStatus('paused');
      return Promise.resolve('paused');
    }
    if (this.turnOff?.stop(changed, switched)) {
      this.loadStatus = { ...this.loadStatus };
      for (const listener of this.loadListeners) listener();
    }
    if (this.reloadInFlight) {
      // Every caller gets a fresh pass behind the running one: its read may
      // predate an install or a recovery. Behind a background re-read, show
      // that a load is now under way rather than the old failure.
      if (this.backgroundReloadInFlight) {
        this.backgroundReloadInFlight = false;
        this.setLoadStatus('loading');
      }
      this.reloadQueued = true;
      return this.reloadInFlight;
    }
    return this.startReload(false);
  }

  private startReload(
    background: boolean,
  ): Promise<PluginRegistrySettledLoadState> {
    this.backgroundReloadInFlight = background;
    const operation = this.drainReloads(background);
    this.reloadInFlight = operation;
    const settle = () => {
      if (this.reloadInFlight !== operation) return;
      this.reloadInFlight = undefined;
      this.backgroundReloadInFlight = false;
    };
    void operation.then(settle, settle);
    return operation;
  }

  private async drainReloads(
    background: boolean,
  ): Promise<PluginRegistrySettledLoadState> {
    let loadState: PluginRegistrySettledLoadState = 'ready';
    let quiet = background;
    do {
      this.reloadQueued = false;
      loadState = await this.performReload(quiet);
      quiet = false;
    } while (this.reloadQueued);
    return loadState;
  }

  /**
   * A background pass leaves the settled status (a failure and its Retry) on
   * screen until it finishes; an unchanged result notifies nobody.
   */
  private async performReload(
    background = false,
  ): Promise<PluginRegistrySettledLoadState> {
    if (!background) this.setLoadStatus('loading');
    this.turnOff?.keepCurrent(this.apiBaseGeneration, this.failedPluginNames);
    const { registryGeneration } = this;
    const loadState = await this.initialize();
    // No list was read, so nothing vouches for what still runs.
    if (this.registryGeneration === registryGeneration) {
      this.turnOff?.keepOnly(() => false);
      this.registryGeneration += 1;
    }
    if (!this.admitsBundles()) {
      this.setLoadStatus('paused');
      return 'paused';
    }
    // A failure that may pass keeps its re-read backoff.
    if (!this.inventoryRetryable) this.resetHealthyProbeBackoff();
    // A pass queued behind a background re-read reports the outcome; showing
    // this one's first would flash the old failure between two loads.
    if (background && this.reloadQueued) return loadState;
    this.setLoadStatus(loadState, this.failedPluginNames, this.failure);
    return loadState;
  }

  disposePlugin(name: string): void {
    const disposer = this.pluginDisposers.get(name);
    if (!disposer) return;
    this.pluginDisposers.delete(name);
    try {
      disposer();
    } catch {
      // Plugin cleanup is isolated: one broken plugin cannot retain every
      // other plugin's activation or block the host reload lifecycle.
      log.api(`[PluginRegistry] Plugin ${name} cleanup failed`);
    }
  }

  getLayout(name: string): LayoutComponent | null {
    return this.layouts.get(name)?.component ?? null;
  }

  /**
   * Returns a React component only when its active registry record is owned by
   * the exact contribution bound to the pane occurrence. Component names
   * are intentionally insufficient authority: another contribution may use
   * the same name, or a newer registry generation may have replaced it.
   */
  getTrustedLayout(
    name: string,
    contribution: LayoutCatalogContribution | undefined,
    experience?: Pick<
      PluginFrameHostProps,
      'skillExperience' | 'skillExperienceIdentity'
    >,
  ): LayoutComponent | null {
    const registration = this.layouts.get(name);
    if (!registration || !contribution) return null;
    const { owner } = registration;
    if (
      !authorizesPluginLayout(
        owner,
        this.registryGeneration,
        contribution,
        registration.isolated || Boolean(experience?.skillExperience),
      )
    )
      return null;
    if (experience?.skillExperience) {
      const identity = experience.skillExperienceIdentity;
      if (
        !identity ||
        identity.pluginId !== owner.pluginId ||
        identity.pluginVersion !== owner.version
      )
        return null;
      const metadata = this.pluginMeta.get(owner.pluginId);
      const plugin = registration.plugin ?? {
        name: owner.pluginId,
        declaredSlug: name,
        granted: metadata?.permissions?.granted,
      };
      registration.experienceLayouts ??= new WeakMap();
      const existing = registration.experienceLayouts.get(
        experience.skillExperience,
      );
      if (existing) return existing;
      const props: PluginFrameHostProps = {
        plugin,
        ...experience,
        authorize: () =>
          this.layouts.get(name) === registration &&
          authorizesPluginLayout(
            owner,
            this.registryGeneration,
            contribution,
            true,
          ),
        onObservation: (exports) => {
          if (!exports.includes(plugin.declaredSlug))
            this.markIsolatedPluginFailed(plugin.name);
        },
        onFailure: () => this.markIsolatedPluginFailed(plugin.name),
      };
      const component: LayoutComponent = () => isolatedPluginLayout(props);
      registration.experienceLayouts.set(experience.skillExperience, component);
      return component;
    }
    if (registration.isolated && registration.plugin) {
      // One component for as long as the app runs: a new one restarts its
      // frame. Not one per contribution, which is a new object each time the
      // catalog is read; the check above admits only this owner's.
      if (registration.isolatedLayout) return registration.isolatedLayout;
      const plugin = registration.plugin;
      const props = {
        plugin,
        companion: registration.companion,
        authorize: () =>
          // Gone from here the moment the app is stopped, before the new
          // list is read, which can take as long as Station does.
          this.layouts.get(name) === registration &&
          registration.connectionGeneration === this.apiBaseGeneration &&
          this.admitsBundles() &&
          authorizesPluginLayout(
            owner,
            this.registryGeneration,
            contribution,
            true,
          ),
        onObservation: (exports: readonly string[]) => {
          if (!exports.includes(plugin.declaredSlug))
            this.markIsolatedPluginFailed(plugin.name);
        },
        onFailure: () => this.markIsolatedPluginFailed(plugin.name),
      };
      // The frame remains behind the existing lazy boundary.
      registration.isolatedLayout = () => isolatedPluginLayout(props);
      return registration.isolatedLayout;
    }
    return registration.component;
  }

  hasLayout(name: string): boolean {
    return this.layouts.has(name);
  }

  listLayouts(): Array<{ name: string; manifest: any }> {
    return Array.from(this.pluginMeta.entries()).map(([name, manifest]) => ({
      name,
      manifest,
    }));
  }

  getLayoutManifest(name: string) {
    return this.pluginMeta.get(name) || null;
  }

  /** Aggregate links from all plugins, optionally filtered by placement */
  getLinks(
    placement?: string,
  ): Array<{ label: string; href: string; icon?: string; placement?: string }> {
    const links: Array<{
      label: string;
      href: string;
      icon?: string;
      placement?: string;
    }> = [];
    for (const meta of this.pluginMeta.values()) {
      for (const link of meta.links || []) {
        if (!placement || link.placement === placement) links.push(link);
      }
    }
    return links;
  }
}

export const pluginRegistry = new PluginRegistry(
  nativePlatformPromise,
  shellAdmitsPluginBundles,
);
