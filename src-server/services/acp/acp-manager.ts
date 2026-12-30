import { isDeepStrictEqual } from 'node:util';
import type { SetProviderRequest } from '@agentclientprotocol/sdk/unstable';
import type { ACPConnectionConfig } from '@kontourai/station-contracts/acp';
import {
  type AcpApprovalControl,
  acpApprovalControl,
} from '@kontourai/station-contracts/engine-capability-matrix';
import type { ServerEventName } from '@kontourai/station-contracts/runtime-events';
import { beginSyncWork, endSyncWork } from '../../utils/sync-work-timing.js';
import {
  type ACPFirstHandshakeListener,
  addACPManagerConnection,
  continueACPFirstContact,
  reconnectACPManagerConnection,
  removeACPManagerConnection,
  runACPManagerProbes,
  shutdownACPManager,
} from './acp-manager-orchestration.js';
import { getACPManagerStatus } from './acp-manager-view.js';
import { ACPProbe, type ACPProbeInitiator } from './acp-probe.js';
import type { AcpSessionListing } from './acp-session-listing.js';

/**
 * Probe architecture: periodic connect→discover→disconnect per ACP source.
 * Caches modes and capabilities for the Connections Hub. Chat turns
 * for ACP connections are driven by the canonical orchestration adapter
 * (`providers/adapters/acp-adapter.ts`), not by this class.
 */
export class ACPManager {
  // Availability probes and real chat launches are independent. Keep
  // diagnostics out of getStatus(), which also feeds public events.
  private readonly chatStartFailures = new Map<
    string,
    { at: string; detail: string }
  >();

  recordChatStart(id: string, failure?: { at: string; detail: string }): void {
    if (failure) this.chatStartFailures.set(id, failure);
    else this.chatStartFailures.delete(id);
  }

  lastChatStartFailure(id: string) {
    return this.chatStartFailures.get(id);
  }

  private probes = new Map<string, ACPProbe>();
  private configs = new Map<string, ACPConnectionConfig>();
  private periodicProbesStarted = false;
  private probeLifecycle = 0;
  private shutdownsInFlight = 0;
  private probeTimer: ReturnType<typeof setInterval> | null = null;
  private firstHandshakeListener?: ACPFirstHandshakeListener;
  /** Connections whose cold first-contact continuation is still running. */
  private continuing = new Set<string>();

  // Chat sessions moved to the orchestration adapter (archive#149), so the
  // manager needs only what probing and connection management use.
  constructor(
    private logger: any,
    private managedWorkspaceHomeDir: string,
    private eventBus?: {
      emit: (event: ServerEventName, data?: Record<string, unknown>) => void;
    },
    /** Replaces the engine probe; tests drive the manager without spawning. */
    private readonly createProbe?: Parameters<
      typeof addACPManagerConnection
    >[0]['createProbe'],
  ) {}

  /**
   * archive#3404: `initiator` defaults to `'request'` because this is called
   * from BOTH a fire-and-forget boot task (`startRuntimeACPConnections`,
   * where nothing is waiting and a cold engine start is exactly the case
   * archive#3404 is about) and a registry install's mode refresh, which an HTTP
   * client is awaiting. Only the boot caller passes `'background'`.
   */
  async startAll(
    configs: ACPConnectionConfig[],
    initiator: ACPProbeInitiator = 'request',
  ): Promise<void> {
    const lifecycle = this.shutdownsInFlight === 0 ? this.probeLifecycle : null;
    await Promise.all(
      configs.map((config) => this.addConnection(config, initiator)),
    );
    if (lifecycle !== this.probeLifecycle) return;
    this.periodicProbesStarted = true;
    this.clearProbeTimer();
    this.reconcileProbeTimer();
  }

  private clearProbeTimer(): void {
    if (this.probeTimer) clearInterval(this.probeTimer);
    this.probeTimer = null;
  }

  private reconcileProbeTimer(): void {
    if (!this.periodicProbesStarted || this.probes.size === 0) {
      this.clearProbeTimer();
    } else {
      this.probeTimer ??= setInterval(() => {
        const startedAt = beginSyncWork();
        try {
          void this.runProbes();
        } finally {
          endSyncWork('timer.acp-probe-sweep', startedAt);
        }
      }, 60_000);
    }
  }

  /**
   * Who registers a saved connection once a background probe gives it its
   * first handshake (the ACP routes). One listener; a later call replaces it.
   */
  onFirstHandshake(listener: ACPFirstHandshakeListener): void {
    this.firstHandshakeListener = listener;
  }

  /** Runs one staleness sweep now (the 60s timer's body). */
  async sweep(): Promise<void> {
    await this.runProbes();
  }

  /** See `continueACPFirstContact`. Returns whether a cold retry started. */
  continueFirstContact(id: string): boolean {
    return continueACPFirstContact({
      id,
      probes: this.probes,
      configs: this.configs,
      eventBus: this.eventBus,
      logger: this.logger,
      onFirstHandshake: (config) => this.firstHandshakeListener?.(config),
      continuing: this.continuing,
    });
  }

  /**
   * The person signed this engine in: contact it now, and register a saved
   * one that never answered before, so its Agent is there without anybody
   * pressing Connect again.
   */
  async contactAfterSignIn(config: ACPConnectionConfig): Promise<void> {
    const known = this.probes.get(config.id);
    const answeredBefore = (known?.getHandshakeObservedAt?.() ?? 0) > 0;
    const answers = known
      ? await this.reconnect(config.id)
      : await this.addConnection(config);
    if (answers && !answeredBefore)
      this.firstHandshakeListener?.(this.configs.get(config.id) ?? config);
  }

  /**
   * Reads the CURRENT effective ACP switch (the persisted setting, never a
   * value captured at boot) before every periodic probe round. Probing runs
   * the engine's program, so while the switch is off the round starts
   * nothing; the probes are kept, and the first due round after it is turned
   * back on probes again. A read that fails counts as off: nothing is
   * started on a guess.
   */
  setSwitchReader(read: () => Promise<boolean>): void {
    this.readSwitch = read;
  }

  private readSwitch?: () => Promise<boolean>;

  private async runProbes(): Promise<void> {
    if (this.readSwitch) {
      const on = await this.readSwitch().catch(() => false);
      if (!on) return;
    }
    await runACPManagerProbes({
      sessions: new Map(),
      probes: this.probes,
      configs: this.configs,
      onFirstHandshake: (config) => this.firstHandshakeListener?.(config),
      eventBus: this.eventBus,
      getAvailableConnectionCount: () =>
        Array.from(this.probes.values()).filter((probe) => probe.isAvailable())
          .length,
    });
  }

  async addConnection(
    config: ACPConnectionConfig,
    initiator: ACPProbeInitiator = 'request',
  ): Promise<boolean> {
    // A connection that is turned off is never probed, by boot, a registry
    // reload or the periodic sweep: probing runs the engine's program. One
    // that was on loses its probe, so its sweep stops with it. An explicit
    // Add or Retry answers for a turned-off engine before it gets here
    // (`connectNewACPConnection`).
    if (config.enabled === false) {
      this.continuing.delete(config.id);
      if (this.probes.has(config.id)) await this.removeConnection(config.id);
      return false;
    }
    // A registry reload re-adds every saved connection. Replacing a probe
    // whose first start is still running would dispose it mid-start and its
    // success could never register; the same config keeps that probe.
    if (isDeepStrictEqual(this.configs.get(config.id), config)) {
      if (this.continuing.has(config.id)) return false;
      // A check of the same setup should carry forward its probe history.
      if (initiator === 'request') return this.reconnect(config.id);
    }
    this.continuing.delete(config.id);
    try {
      return await addACPManagerConnection({
        config,
        initiator,
        probes: this.probes,
        configs: this.configs,
        logger: this.logger,
        ...(this.createProbe ? { createProbe: this.createProbe } : {}),
        managedWorkspaceHomeDir: this.managedWorkspaceHomeDir,
        eventBus: this.eventBus,
        removeConnection: (id) => this.removeConnection(id),
      });
    } finally {
      this.reconcileProbeTimer();
    }
  }

  async removeConnection(id: string): Promise<void> {
    this.chatStartFailures.delete(id);
    this.continuing.delete(id);
    await removeACPManagerConnection({
      id,
      probes: this.probes,
      configs: this.configs,
    });
    this.reconcileProbeTimer();
  }

  async reconnect(id: string): Promise<boolean> {
    return reconnectACPManagerConnection({
      id,
      probes: this.probes,
      eventBus: this.eventBus,
    });
  }

  async setProvider(id: string, input: SetProviderRequest): Promise<void> {
    const probe = this.probes.get(id);
    if (!probe) throw new Error(`ACP connection '${id}' is not active.`);
    await probe.setProvider(input);
  }

  assertProviderSupported(
    id: string,
    providerId: string,
    apiType: string,
  ): void {
    const probe = this.probes.get(id);
    if (!probe) throw new Error(`ACP connection '${id}' is not active.`);
    probe.assertProviderSupported(providerId, apiType);
  }

  async disableProvider(id: string, providerId: string): Promise<void> {
    const probe = this.probes.get(id);
    if (!probe) throw new Error(`ACP connection '${id}' is not active.`);
    await probe.disableProvider(providerId);
  }

  async shutdown(): Promise<void> {
    this.probeLifecycle++;
    this.shutdownsInFlight++;
    this.periodicProbesStarted = false;
    const probeTimer = this.probeTimer;
    this.probeTimer = null;
    try {
      await shutdownACPManager({
        probeTimer,
        cullTimer: null,
        probes: this.probes,
        configs: this.configs,
      });
    } finally {
      this.shutdownsInFlight--;
    }
  }

  isConnected(): boolean {
    return Array.from(this.probes.values()).some((probe) =>
      probe.isAvailable(),
    );
  }

  /**
   * archive#1549: the return type is now taken FROM `getACPManagerStatus`
   * rather than re-declared here. The hand-written copy had already drifted
   * — it omitted the `capabilities` field archive#895 wave B started emitting, so
   * every caller typed through this method saw a shape narrower than what
   * actually crossed the boundary at runtime, and a new field would have
   * been invisible again. One declaration, at the producer.
   */
  getStatus(): ReturnType<typeof getACPManagerStatus> {
    return getACPManagerStatus(this.probes, this.configs, 0);
  }

  /**
   * Each held connection's last `session/list` answer (see
   * `ACPProbe.cachedSessionListing`), for `AcpSessionListSource`. Reads the
   * probe caches only; it starts no process.
   */
  sessionListings(): Array<{
    connection: ACPConnectionConfig;
    listing: AcpSessionListing;
  }> {
    const listings: Array<{
      connection: ACPConnectionConfig;
      listing: AcpSessionListing;
    }> = [];
    for (const [id, probe] of this.probes) {
      const listing = probe.getSessionListing?.();
      const connection = this.configs.get(id);
      if (listing && connection) listings.push({ connection, listing });
    }
    return listings;
  }

  /**
   * #3290: who decides which of this connection's actions ask, from the
   * command it launches. `undefined` for a connection this manager does not
   * hold (not configured, or disabled).
   */
  approvalControl(connectionId: string): AcpApprovalControl | undefined {
    const config = this.configs.get(connectionId);
    return config ? acpApprovalControl(config.command) : undefined;
  }
}
