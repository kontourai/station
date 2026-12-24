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
 */
// No runtime imports: the registry reads the inventory for it, so loading
// this module fetches this one file and nothing the shell has not loaded.
interface TurnOffRegistry {
  reload(): Promise<unknown>;
  readInventory(
    apiBase: string,
    signal: AbortSignal,
  ): Promise<{ plugins: any[] } | { refusedStatus: number }>;
}

/** Reloads this document: the only way to stop code that already ran. */
export const documentReload = { run: () => window.location.reload() };

/** Failed reconnect checks retried before waiting for the window to show. */
export const RECONCILE_RETRY_DELAYS_MS = [2_000, 8_000, 30_000];

/**
 * What this window's plugins were loaded from: which are listed, whether each
 * is turned off, ready and carries a bundle, and the version and permissions
 * it runs with. A hidden tab closes its stream on purpose (ADR 0018), so it
 * misses updates and permission changes too, not only a turn-off.
 */
function admissionFingerprint(plugins: readonly any[]): string {
  return plugins
    .map((plugin) =>
      JSON.stringify([
        String(plugin?.name),
        plugin?.browserDisabled === true,
        plugin?.installationReadiness?.state,
        plugin?.hasBundle === true,
        plugin?.version,
        plugin?.installationGeneration,
        [...(plugin?.permissions?.granted ?? [])].sort(),
      ]),
    )
    .sort()
    .join('\n');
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
  private admission: string | undefined;
  private apiBase = '';
  private signal = new AbortController().signal;
  private documentReloadScheduled = false;
  /** A reconnect check failed and has not succeeded since. */
  private reconcileOwed = false;
  private reconcileInFlight:
    | Promise<'unchanged' | 'reloaded' | 'unavailable'>
    | undefined;

  constructor(private readonly registry: TurnOffRegistry) {
    globalThis.document?.addEventListener('visibilitychange', () => {
      if (this.reconcileOwed && visible()) void this.reconcile();
    });
  }

  /** Each registry pass, with the inventory it read successfully. */
  listed(plugins: readonly any[], apiBase: string, signal: AbortSignal): void {
    this.admission = admissionFingerprint(plugins);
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
    if (admissionFingerprint(plugins) === this.admission) return 'unchanged';
    await this.registry.reload();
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
