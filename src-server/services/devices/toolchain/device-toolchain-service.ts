/**
 * Composition root for the managed device toolchain on a personal host
 * (#1970, D11): the operator's setup choices, the pinned installs, and the
 * supervised hub. Constructed only inside the personal-host gate in
 * `configureRuntimeRoutes`; hosted deployments never build it.
 *
 * Setup choices persist in `<STATION_HOME>/devices/setup.json`:
 * - `hubEnabled` — the operator agreed to install and run the device hub.
 * - `agentAccess` — the operator agreed to install agent-device for agents.
 *   Off keeps manual device controls without giving agents access.
 * Consent to install a tool is recorded with the choice that needs it.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  DeviceFfmpegState,
  DeviceHubSource,
  DevicePlatformReadiness,
  DeviceToolchainStatus,
  DeviceToolchainVersions,
  DeviceToolId,
} from '@kontourai/station-contracts/device-toolchain';
import { createLogger } from '../../../utils/logger.js';
import type {
  MediaToolStatus,
  MediaToolsAcquisition,
} from '../../media-tools/media-tools-acquisition.js';
import { isValidMobileDeviceId } from '../../mobile-device/mobile-device-host.js';
import { type DeviceCaller, mayPerformDeviceAction } from '../device-shares.js';
import type { DeviceHubConnection } from './device-hub-connection.js';
import { DeviceHubSupervisor } from './device-hub-supervisor.js';
import { configuredJavaHome } from './device-java-runtime.js';
import {
  configuredAndroidSdkRoot,
  defaultPlatformProbeDeps,
  probeDevicePlatforms,
} from './device-platform-readiness.js';

const PLATFORM_PROBE_TTL_MS = 30_000;

/** Status is polled while installs run; `xcrun` need not be. */
function cachedPlatformProbe(
  probe: () => Promise<DevicePlatformReadiness[]>,
  /** Bumped when ffmpeg is installed, so readiness is re-read at once. */
  generation: () => number = () => 0,
): (recheck: boolean) => Promise<DevicePlatformReadiness[]> {
  let cached:
    | {
        at: number;
        sdk: string;
        pending: boolean;
        value: Promise<DevicePlatformReadiness[]>;
      }
    | undefined;
  return async (recheck) => {
    const now = Date.now();
    // A saved Android SDK location is answered on the next read, not 30s on.
    const sdk = `${configuredAndroidSdkRoot() ?? ''}\n${configuredJavaHome() ?? ''}\n${generation()}`;
    if (
      !cached ||
      cached.sdk !== sdk ||
      (!cached.pending && (recheck || now - cached.at > PLATFORM_PROBE_TTL_MS))
    ) {
      const current = {
        at: now,
        sdk,
        pending: true,
        value: probe(),
      };
      cached = current;
      try {
        return await current.value;
      } catch (error) {
        if (cached === current) cached = undefined;
        throw error;
      } finally {
        current.pending = false;
      }
    }
    return cached.value;
  };
}

import {
  createNpmCiInstaller,
  DeviceToolConsentRequiredError,
  DeviceToolchain,
} from './device-toolchain.js';

const logger = createLogger({ name: 'device-toolchain' });

interface SetupRecord {
  hubEnabled: boolean;
  agentAccess: boolean;
}

/** A device action the caller may not take, or with no hub to take it on. */
export class DeviceActionRefusedError extends Error {
  constructor(readonly code: 'access-denied' | 'hub-unavailable') {
    super(`Device action refused: ${code}.`);
    this.name = 'DeviceActionRefusedError';
  }
}

/** No ffmpeg install can be offered here (no pinned build for the platform). */
export class DeviceFfmpegUnavailableError extends Error {
  constructor() {
    super('Station cannot install ffmpeg on this platform.');
    this.name = 'DeviceFfmpegUnavailableError';
  }
}

/** An update or install that needs a prior consent that was never given. */
export class DeviceToolNotConsentedError extends Error {
  constructor(readonly tool: DeviceToolId) {
    super(`${tool} has not been set up, so there is nothing to update.`);
    this.name = 'DeviceToolNotConsentedError';
  }
}

export interface DeviceToolchainServiceOptions {
  stationHome: string;
  /** `STATION_MOBILE_DEVICE_HUB_URL`: an externally owned hub, if set. */
  configuredHubUrl?: string;
  toolchain?: DeviceToolchain;
  supervisor?: DeviceHubSupervisor;
  probePlatforms?: () => Promise<DevicePlatformReadiness[]>;
  /**
   * Station's ffmpeg (host or consented pinned copy), shared with the video
   * decoder. Never downloads. Absent: ffmpeg is neither checked nor passed.
   */
  resolveFfmpeg?: () => Promise<string | null>;
  /**
   * Station's pinned ffmpeg download (media tools). Absent: setup cannot
   * offer an install and tells the person to install ffmpeg themselves.
   */
  ffmpegDownloads?: Pick<MediaToolsAcquisition, 'status' | 'startDownload'>;
}

export class DeviceToolchainService {
  readonly toolchain: DeviceToolchain;
  readonly supervisor: DeviceHubSupervisor;
  readonly #setupPath: string;
  readonly #configured: boolean;
  readonly #probePlatforms: (
    recheck: boolean,
  ) => Promise<DevicePlatformReadiness[]>;
  readonly #resolveFfmpeg: (() => Promise<string | null>) | undefined;
  readonly #ffmpegDownloads:
    | Pick<MediaToolsAcquisition, 'status' | 'startDownload'>
    | undefined;
  #ffmpegGeneration = 0;
  /** Unknown until the device sessions exist: treated as busy. */
  #hubIdle: () => boolean = () => false;

  constructor(options: DeviceToolchainServiceOptions) {
    this.#setupPath = join(options.stationHome, 'devices', 'setup.json');
    const runDir = join(options.stationHome, 'devices', 'run');
    this.#configured = Boolean(options.configuredHubUrl);
    this.toolchain =
      options.toolchain ??
      new DeviceToolchain({
        stationHome: options.stationHome,
        installer: createNpmCiInstaller(),
      });
    this.supervisor =
      options.supervisor ??
      new DeviceHubSupervisor({
        mayRestartForSdkChange: () => this.#hubIdle(),
        ...(options.resolveFfmpeg
          ? { resolveFfmpeg: options.resolveFfmpeg }
          : {}),
        resolveLaunch: () => {
          const entry = this.toolchain.installedEntry('expo-device-hub');
          return entry
            ? {
                entry,
                cwd: this.toolchain.installDir('expo-device-hub'),
                version: this.toolchain.pin('expo-device-hub').version,
                runDir,
              }
            : undefined;
        },
      });
    const resolveFfmpeg = options.resolveFfmpeg;
    this.#resolveFfmpeg = resolveFfmpeg;
    this.#ffmpegDownloads = options.ffmpegDownloads;
    this.#probePlatforms = cachedPlatformProbe(
      options.probePlatforms ??
        (() =>
          probeDevicePlatforms(
            resolveFfmpeg
              ? {
                  ...defaultPlatformProbeDeps(),
                  hasFfmpeg: async () => (await resolveFfmpeg()) !== null,
                }
              : undefined,
          )),
      () => this.#ffmpegGeneration,
    );
    // Staging directories an interrupted install left behind.
    this.toolchain.removeStaleStaging();
  }

  /**
   * Ports the managed hub and its stream helpers listen on, read live: the
   * Browser pane's host Chromium must never reach them (Station-listener
   * deny), and they can never be registered as local targets.
   */
  /**
   * Tell the hub when it serves no open device, so a changed Android SDK
   * location can restart it without closing anyone's device.
   */
  setHubIdleCheck(idle: () => boolean): void {
    this.#hubIdle = idle;
  }

  listeningPorts(): number[] {
    return this.supervisor.listeningPorts();
  }

  #readSetup(): SetupRecord {
    try {
      const value = JSON.parse(readFileSync(this.#setupPath, 'utf8')) as {
        hubEnabled?: unknown;
        agentAccess?: unknown;
      };
      return {
        hubEnabled: value.hubEnabled === true,
        agentAccess: value.agentAccess === true,
      };
    } catch {
      // Absent or unreadable: nothing was agreed to.
      return { hubEnabled: false, agentAccess: false };
    }
  }

  #writeSetup(record: SetupRecord): void {
    mkdirSync(join(this.#setupPath, '..'), { recursive: true });
    const temp = `${this.#setupPath}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ version: 1, ...record })}\n`);
    renameSync(temp, this.#setupPath);
  }

  #consented(tool: DeviceToolId, setup = this.#readSetup()): boolean {
    return tool === 'expo-device-hub' ? setup.hubEnabled : setup.agentAccess;
  }

  hubSource(): DeviceHubSource {
    if (this.#configured) return 'configured';
    return this.#readSetup().hubEnabled &&
      this.toolchain.installedEntry('expo-device-hub')
      ? 'managed'
      : 'none';
  }

  /** Current operator opt-in for both managed agent tooling and live device tools. */
  agentAccessEnabled(): boolean {
    return this.#readSetup().agentAccess;
  }

  async status({ recheck = false } = {}): Promise<DeviceToolchainStatus> {
    const setup = this.#readSetup();
    return {
      managedBy: 'station',
      // The routes narrow this for non-operators.
      canManage: true,
      hub: this.toolchain.state('expo-device-hub', setup.hubEnabled),
      agentDevice: this.toolchain.state('agent-device', setup.agentAccess),
      hubProcess: this.supervisor.state(),
      hubSource: this.hubSource(),
      hubEnabled: setup.hubEnabled,
      agentAccess: setup.agentAccess,
      platforms: await this.#probePlatforms(recheck),
      ...(this.#resolveFfmpeg ? { ffmpeg: await this.ffmpegState() } : {}),
    };
  }

  /** Whether ffmpeg is here, can be installed, is installing, or failed. */
  async ffmpegState(): Promise<DeviceFfmpegState> {
    try {
      if (this.#resolveFfmpeg && (await this.#resolveFfmpeg()) !== null)
        return { state: 'ready' };
    } catch {
      // Unknown: fall through to what the download side reports.
    }
    if (!this.#ffmpegDownloads) return { state: 'unavailable' };
    let row: MediaToolStatus | undefined;
    try {
      row = (await this.#ffmpegDownloads.status()).components.find(
        (component) => component.component === 'ffmpeg',
      );
    } catch {
      return { state: 'unavailable' };
    }
    if (!row || row.resolution.status === 'unsupported-platform')
      return { state: 'unavailable' };
    if (row.resolution.status === 'ready') return { state: 'ready' };
    if (row.failure)
      return {
        state: 'failed',
        version: row.version,
        bytes: row.bytes,
        detail: row.failure,
      };
    if (row.progress)
      return {
        state: 'installing',
        receivedBytes: row.progress.receivedBytes,
        totalBytes: row.progress.totalBytes,
      };
    return { state: 'installable', version: row.version, bytes: row.bytes };
  }

  /**
   * Download Station's pinned ffmpeg into the Station home. `consent` must be
   * the literal `true`; nothing is installed system-wide.
   */
  async installFfmpeg(request: {
    consent: true;
  }): Promise<{ completion: Promise<void> }> {
    if (request?.consent !== true) throw new DeviceToolConsentRequiredError();
    const state = await this.ffmpegState();
    if (state.state === 'ready') return { completion: Promise.resolve() };
    if (state.state === 'unavailable' || !this.#ffmpegDownloads)
      throw new DeviceFfmpegUnavailableError();
    const { completion } = await this.#ffmpegDownloads.startDownload({
      consent: true,
      components: ['ffmpeg'],
    });
    const settled = completion.finally(() => {
      // Readiness re-reads ffmpeg now; an idle hub picks it up on next use.
      this.#ffmpegGeneration += 1;
    });
    settled.catch((error: unknown) =>
      logger.warn('ffmpeg install failed', { error: String(error) }),
    );
    return { completion: settled };
  }

  /** Read-only: starts and installs nothing. */
  versions(): DeviceToolchainVersions {
    return this.toolchain.versions({
      'expo-device-hub': this.supervisor.runningVersion(),
    });
  }

  /**
   * Enable the hub: record consent, install the pinned hub, then start it.
   * `consent` must be the literal `true`.
   */
  enableHub(request: { consent: true }): { completion: Promise<void> } {
    if (request?.consent !== true) throw new DeviceToolConsentRequiredError();
    this.#writeSetup({ ...this.#readSetup(), hubEnabled: true });
    const { completion } = this.toolchain.install('expo-device-hub', {
      consent: true,
    });
    return {
      completion: completion.then(async () => {
        // An externally configured hub serves the routes; do not run a second.
        if (
          this.#configured ||
          !this.toolchain.installedEntry('expo-device-hub')
        )
          return;
        await this.supervisor.ensureStarted().catch((error: unknown) => {
          logger.warn('device hub did not start after install', {
            error: String(error),
          });
        });
      }),
    };
  }

  /** Disable the hub: stop it and withdraw the choice. Files stay. */
  async disableHub(): Promise<void> {
    this.#writeSetup({ ...this.#readSetup(), hubEnabled: false });
    await this.supervisor.stop();
  }

  /**
   * Turn agent access on (installs agent-device; needs literal consent) or
   * off (records the choice; nothing is removed or started).
   */
  setAgentAccess(
    enabled: boolean,
    request?: { consent: true },
  ): { completion: Promise<void> } {
    if (!enabled) {
      this.#writeSetup({ ...this.#readSetup(), agentAccess: false });
      return { completion: Promise.resolve() };
    }
    if (request?.consent !== true) throw new DeviceToolConsentRequiredError();
    this.#writeSetup({ ...this.#readSetup(), agentAccess: true });
    return this.toolchain.install('agent-device', { consent: true });
  }

  /**
   * Install the required version of a tool that was already set up, restart
   * the hub onto it, then reclaim versions nothing runs from.
   */
  update(tool: DeviceToolId): { completion: Promise<void> } {
    if (!this.#consented(tool)) throw new DeviceToolNotConsentedError(tool);
    const { completion } = this.toolchain.install(tool, { consent: true });
    return {
      completion: completion.then(async () => {
        if (!this.toolchain.installedEntry(tool)) return;
        if (
          tool === 'expo-device-hub' &&
          this.supervisor.runningVersion() !== null &&
          this.supervisor.runningVersion() !==
            this.toolchain.pin('expo-device-hub').version
        ) {
          await this.supervisor.restart().catch(() => {});
        }
        await this.reclaim(tool);
      }),
    };
  }

  /** Remove obsolete managed installs that nothing runs from. */
  reclaim(tool: DeviceToolId): Promise<string[]> {
    const running = this.supervisor.runningInstallDir();
    return this.toolchain.reclaimObsolete(
      tool,
      tool === 'expo-device-hub' && running ? [running] : [],
    );
  }

  /** Start (or restart after `crashed`) the managed hub. */
  startHub(): Promise<DeviceHubConnection> {
    return this.supervisor.ensureStarted();
  }

  /** The running managed hub, or undefined. Never starts anything. */
  hubConnection(): DeviceHubConnection | undefined {
    return this.supervisor.connection();
  }

  /**
   * The managed hub for a request that needs one: started on demand when the
   * operator enabled it and it is installed. Undefined otherwise, or when an
   * externally configured hub takes precedence.
   */
  async ensureHub(): Promise<DeviceHubConnection | undefined> {
    if (this.#configured) return undefined;
    const live = this.supervisor.connection();
    if (live && !this.#hubIdle()) return live;
    if (
      !this.#readSetup().hubEnabled ||
      !this.toolchain.installedEntry('expo-device-hub')
    )
      return undefined;
    const state = this.supervisor.state().state;
    // A crash waits for a person; a scheduled restart is already on its way.
    if (state === 'crashed' || state === 'blocked' || state === 'restarting')
      return undefined;
    try {
      return await this.supervisor.ensureStarted();
    } catch {
      return undefined;
    }
  }

  /**
   * Attach serve-sim's stream helper to a booted simulator (server-side
   * only; never proxied to clients). The caller must be allowed to DRIVE
   * that device (D12); the hub starts only if the operator enabled it.
   */
  attachStreamHelper(caller: DeviceCaller, udid: string): Promise<Response> {
    return this.#gridAction(caller, 'drive', 'start', udid);
  }

  /**
   * serve-sim's grid shutdown powers the simulator off, so it is the
   * operator's alone, like the hub's `/api/devices/shutdown`.
   */
  detachStreamHelper(caller: DeviceCaller, udid: string): Promise<Response> {
    return this.#gridAction(caller, 'operator', 'shutdown', udid);
  }

  async #gridAction(
    caller: DeviceCaller,
    purpose: 'drive' | 'operator',
    action: 'start' | 'shutdown',
    udid: string,
  ): Promise<Response> {
    if (
      !isValidMobileDeviceId('ios', udid) ||
      !mayPerformDeviceAction(caller, purpose, 'ios', udid, 'local')
    )
      throw new DeviceActionRefusedError('access-denied');
    const hub = await this.ensureHub();
    if (!hub) throw new DeviceActionRefusedError('hub-unavailable');
    return hub.request('POST', `/vendor/serve-sim/grid/api/${action}`, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ udid }),
    });
  }

  async shutdown(): Promise<void> {
    this.toolchain.abort();
    await this.supervisor.stop();
  }
}
