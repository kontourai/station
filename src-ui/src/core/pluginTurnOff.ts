/**
 * Plugin code that ran in a window must stop when the plugin is withdrawn:
 * turned off, removed, hidden from this viewer, or no longer ready (authority
 * model E-7, S3 SQ-6). The registry loads this module the first time a
 * Station lists a plugin, so a Station without plugins never pays for it.
 *
 * - A window that missed the event (stream down, asleep, or rebuilt) catches
 *   up when its stream reopens: `reconcile` compares the inventory and
 *   rebuilds the registry only when a plugin changed. A failed check is retried a few times,
 *   and again when the window is next shown.
 * - A bundle that ignores disposal cannot be force-unloaded. A withdrawn
 *   plugin whose code may have run here is marked (its surfaces say so), and
 *   the document reloads the next time it is hidden. The reload goes through
 *   the browser's own unload, so an unsaved-work prompt still runs; if the
 *   person stays, it is tried again the next time the window is hidden.
 *
 * It also knows what runs: a registry reload stops the apps that changed and
 * leaves the others, with whatever a person typed into them.
 */
// No runtime imports: the registry reads the inventory for it, so loading
// this module fetches this one file and nothing the shell has not loaded.
interface TurnOffRegistry {
  reload(changed: readonly string[]): Promise<unknown>;
  readInventory(
    apiBase: string,
    signal: AbortSignal,
  ): Promise<{ plugins: any[] } | { refusedStatus: number }>;
  readonly layouts: Map<string, any>;
  readonly pluginMeta: Map<string, any>;
  readonly pluginDisposers: ReadonlyMap<string, unknown>;
  disposePlugin(name: string): void;
}

/** What one app added here, and what it must still match to go on running. */
interface RunningPlugin {
  readonly identity: string | undefined;
  readonly connection: number;
  readonly layouts: RunningLayouts;
  /** The addresses its script and styles carry in this document. */
  readonly nodes: readonly string[];
}

type RunningLayouts = readonly (readonly [
  string,
  { readonly owner: { generation: number } },
])[];

/**
 * The exact files and permissions an app runs with. Undefined when Station
 * does not name its files, and then nobody can tell that it is unchanged.
 */
function runningIdentity(plugin: any): string | undefined {
  return plugin.installationGeneration
    ? JSON.stringify([
        plugin.installationGeneration,
        plugin.version,
        plugin.permissions?.granted,
      ])
    : undefined;
}

/** Reloads this document: the only way to stop code that already ran. */
export const documentReload = { run: () => window.location.reload() };

/** Failed reconnect checks retried before waiting for the window to show. */
export const RECONCILE_RETRY_DELAYS_MS = [2_000, 8_000, 30_000];

/**
 * What decides whether each listed plugin's bundle may run here, and what it
 * may do: whether it is turned off, ready and carries a bundle, the version and
 * build it runs, and its granted permissions, some of which only this window
 * enforces. A hidden tab closes its stream on purpose (ADR 0018), so it misses
 * updates and permission changes too, not only a turn-off.
 */
function admissions(plugins: readonly any[]): Map<string, string> {
  return new Map(
    plugins.map((plugin) => [
      String(plugin?.name),
      JSON.stringify([
        plugin?.browserDisabled === true,
        plugin?.installationReadiness?.state,
        plugin?.hasBundle === true,
        plugin?.version,
        plugin?.installationGeneration,
        [...(plugin?.permissions?.granted ?? [])].sort(),
      ]),
    ]),
  );
}

/** Whether a fresh window would load this listed plugin's bundle. */
function loadable(plugin: any): boolean {
  return (
    plugin?.hasBundle === true &&
    plugin.browserDisabled !== true &&
    (plugin.installationReadiness === undefined ||
      plugin.installationReadiness?.state === 'ready')
  );
}

const visible = () =>
  typeof document === 'undefined' || document.visibilityState !== 'hidden';

export class PluginTurnOff {
  /**
   * Plugins whose bundle may have executed in this document, with the
   * components it registered. Disposal is cooperative: code that ran here can
   * keep running after the registry drops it, so this outlives every pass.
   */
  private ranInProcess = new Map<
    string,
    { displayName: string; components: Set<string> }
  >();
  /** Withdrawn plugins whose code may have run here, by name: display name. */
  private withdrawn = new Map<string, string>();
  private admission = new Map<string, string>();
  private apiBase = '';
  private signal = new AbortController().signal;
  private documentReloadScheduled = false;
  /** A reconnect check failed and has not succeeded since. */
  private reconcileOwed = false;
  private reconcileInFlight:
    | Promise<'unchanged' | 'reloaded' | 'unavailable'>
    | undefined;

  /** Apps somebody turned off, as far as this window knows. */
  private off = new Set<string>();
  /** Every loaded app, in the listed order, which decides a shared name. */
  private running = new Map<string, RunningPlugin>();

  constructor(private readonly registry: TurnOffRegistry) {
    globalThis.document?.addEventListener('visibilitychange', () => {
      if (this.reconcileOwed && visible()) void this.reconcile();
    });
  }

  /** An app was loaded, or stays: its components and what it is known by. */
  entered(
    pluginMeta: any,
    layouts: RunningLayouts,
    connection: number,
    nodes: readonly string[] = [],
  ): void {
    const { name } = pluginMeta;
    for (const [id, layout] of layouts) this.registry.layouts.set(id, layout);
    this.registry.pluginMeta.delete(name);
    this.registry.pluginMeta.set(name, pluginMeta);
    this.running.delete(name);
    this.running.set(name, {
      identity: runningIdentity(pluginMeta),
      connection,
      layouts,
      nodes,
    });
  }

  /** Puts an app that stays in its listed place; false when it has stopped. */
  enterAgain(pluginMeta: any): boolean {
    const running = this.running.get(pluginMeta.name);
    if (!running) return false;
    this.entered(
      pluginMeta,
      running.layouts,
      running.connection,
      running.nodes,
    );
    return true;
  }

  /**
   * Stops every app the new list does not vouch for, lets the others go on
   * under this pass's generation, and answers their names.
   */
  keep(plugins: readonly any[], generation: number): ReadonlySet<string> {
    const staying = new Set<string>(
      plugins
        .filter((plugin) => {
          const identity = runningIdentity(plugin);
          return (
            identity &&
            loadable(plugin) &&
            this.running.get(plugin.name)?.identity === identity
          );
        })
        .map((plugin) => plugin.name),
    );
    this.keepOnly((name) => staying.has(name));
    for (const { layouts } of this.running.values())
      for (const [, { owner }] of layouts) owner.generation = generation;
    return staying;
  }

  /**
   * What may go on running while the list is read: not an app of another
   * connection, one that failed, or one without a mark of its files.
   */
  keepCurrent(connection: number, failed: readonly string[]): void {
    this.keepOnly((name) => {
      const running = this.running.get(name);
      return (
        running?.identity !== undefined &&
        running.connection === connection &&
        !failed.includes(name)
      );
    });
  }

  /**
   * Stops the named apps, or every app for null; whether one was running.
   * One that ran when its switch was used is off, before any list says so.
   */
  stop(names: readonly string[] | null, switched = false): boolean {
    const stopping = [...this.running.keys()].filter(
      (name) => names?.includes(name) ?? true,
    );
    for (const name of stopping) {
      this.takeDown(name);
      if (switched) this.off.add(name);
    }
    return stopping.length > 0;
  }

  /** Stops one app and removes all it left in this document. */
  private takeDown(name: string): void {
    const { layouts, pluginMeta } = this.registry;
    this.registry.disposePlugin(name);
    const nodes = this.running.get(name)?.nodes ?? [];
    this.running.delete(name);
    pluginMeta.delete(name);
    layouts.clear();
    for (const running of this.running.values())
      for (const [id, layout] of running.layouts) layouts.set(id, layout);
    for (const node of document.querySelectorAll('[data-station-plugin]'))
      if (nodes.includes(node.getAttribute('data-station-plugin') ?? ''))
        node.remove();
    // Tidying, not the guarantee: a bundle still in flight from an earlier
    // pass writes here again right after it runs (archive#4302), so the
    // registry requires each load to observe its own registration.
    delete window.__station_ai_plugins?.[name];
  }

  /**
   * Stops every app `stays` refuses, and removes what failed loads left.
   * Only between loads: a load in flight has nothing here to be known by.
   */
  keepOnly(stays: (name: string) => boolean): void {
    for (const name of new Set([
      ...this.registry.pluginDisposers.keys(),
      ...this.running.keys(),
    ]))
      if (!stays(name)) this.takeDown(name);
    const nodes = new Set<string | null>(
      [...this.running.values()].flatMap((running) => running.nodes),
    );
    for (const node of document.querySelectorAll('[data-station-plugin]'))
      if (!nodes.has(node.getAttribute('data-station-plugin'))) node.remove();
    if (!this.running.size) delete window.__station_ai_plugins;
  }

  /** Each registry pass, with the inventory it read successfully. */
  listed(plugins: readonly any[], apiBase: string, signal: AbortSignal): void {
    this.admission = admissions(plugins);
    this.off = new Set(
      plugins.filter((it) => it?.browserDisabled === true).map((it) => it.name),
    );
    this.apiBase = apiBase;
    this.signal = signal;
    // A full pass read the inventory itself, so no older check is owed.
    this.reconcileOwed = false;
    const listed = new Map(plugins.map((plugin) => [plugin?.name, plugin]));
    let added = false;
    for (const [name, ran] of this.ranInProcess) {
      const plugin = listed.get(name);
      // Says nothing either way: a record the server could not read this
      // time, or one it is still activating (a reinstall in flight settles
      // on its own; the next listing decides). Turned off is still off.
      if (
        plugin?.status === 'rejected' ||
        (plugin?.activationInFlight === true &&
          plugin.browserDisabled !== true) ||
        this.withdrawn.has(name)
      )
        continue;
      if (plugin && loadable(plugin)) continue;
      this.withdrawn.set(name, ran.displayName);
      added = true;
    }
    if (added) this.scheduleDocumentReload();
  }

  /**
   * A plugin's bundle may have executed here (its script was handed to the
   * browser, which can run it after the registry stopped waiting), and later
   * what it registered: from now on only a document reload is sure to stop it.
   */
  ran(pluginMeta: any, registration?: any): void {
    const name = String(pluginMeta.name);
    const ran = this.ranInProcess.get(name) ?? {
      displayName: String(pluginMeta.displayName || name),
      components: new Set<string>(),
    };
    this.ranInProcess.set(name, ran);
    const components = registration?.components;
    if (components && typeof components === 'object')
      for (const id of Object.keys(components)) ran.components.add(id);
    if (registration?.default) ran.components.add(name);
  }

  /**
   * The display name of a withdrawn plugin that registered `componentId` in
   * this window, or null. Its surfaces say so until the window reloads.
   */
  turnedOffPluginFor(componentId: string): string | null {
    for (const [name, displayName] of this.withdrawn) {
      if (this.ranInProcess.get(name)?.components.has(componentId))
        return displayName;
    }
    return null;
  }

  /** Whether somebody turned this app off, so its views can say so. */
  isOff(name: string): boolean {
    return this.off.has(name);
  }

  /** Withdrawn plugins whose code may have run in this window. */
  turnedOffPluginNames(): readonly string[] {
    return [...this.withdrawn.keys()];
  }

  /**
   * After the stream reopens: re-read the inventory and rebuild the registry
   * only when a plugin changed meanwhile. One inventory read; no rebuild
   * when nothing changed. A failed read is retried on a bounded ladder, then
   * when the window is next shown.
   */
  reconcile(): Promise<'unchanged' | 'reloaded' | 'unavailable'> {
    this.reconcileInFlight ??= this.check(0).finally(() => {
      this.reconcileInFlight = undefined;
    });
    return this.reconcileInFlight;
  }

  private async check(
    attempt: number,
  ): Promise<'unchanged' | 'reloaded' | 'unavailable'> {
    // The registry has moved to another Station or has not read one yet; its
    // own next pass decides, so there is nothing owed here.
    if (!this.apiBase || this.signal.aborted) return 'unavailable';
    const { apiBase, signal } = this;
    let plugins: unknown;
    try {
      const inventory = await this.registry.readInventory(apiBase, signal);
      plugins = 'plugins' in inventory ? inventory.plugins : undefined;
    } catch {
      plugins = undefined;
    }
    if (!Array.isArray(plugins)) {
      if (signal.aborted) return 'unavailable';
      this.reconcileOwed = true;
      const delay = RECONCILE_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) return 'unavailable';
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (!this.reconcileOwed) return 'unavailable';
      return this.check(attempt + 1);
    }
    this.reconcileOwed = false;
    const now = admissions(plugins);
    const changed = [
      ...new Set([...now.keys(), ...this.admission.keys()]),
    ].filter((name) => now.get(name) !== this.admission.get(name));
    if (!changed.length) return 'unchanged';
    await this.registry.reload(changed);
    return 'reloaded';
  }

  /**
   * Reloads when the window is hidden, now or later. Kept armed: a reload the
   * person cancelled (an unsaved-work prompt) is tried again the next time
   * the window is hidden, never forced.
   */
  private scheduleDocumentReload(): void {
    if (this.documentReloadScheduled) return;
    this.documentReloadScheduled = true;
    const reload = documentReload.run;
    const reloadIfHidden = () => {
      if (!visible()) reload();
    };
    globalThis.document?.addEventListener('visibilitychange', reloadIfHidden);
    reloadIfHidden();
  }
}

/** The registry's entry point; a default export keeps its call site small. */
export default (registry: TurnOffRegistry) => new PluginTurnOff(registry);
