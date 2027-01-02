import { join } from 'node:path';
import type { ServerEventName } from '@kontourai/station-contracts/runtime-events';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { listProviders } from '../../providers/registries/registry.js';
import { reapStaleSeatbeltSessionDirs } from '../../security/confinement/seatbelt.js';
import {
  engineSpawnTmpDirPath,
  reapEngineSpawnTmpDir,
} from '../../services/infra/engine-spawn-tmpdir.js';
import { reapStaleSessionTmpDirs } from '../../services/infra/session-tmpdir.js';
import { checkPluginUpdates } from '../../services/plugins/plugin-update-check.js';
import { errorMessage } from '../../utils/error-message.js';
import { resolveHomeDir } from '../../utils/paths.js';

/** archive#2204: bound engine-spawn artifacts even when ACP bootstrap fails. */
const ENGINE_SPAWN_TMP_REAP_INTERVAL_MS = 5 * 60_000;
const ENGINE_SPAWN_TMP_MAX_AGE_MS = 30 * 60_000;

interface RuntimeTaskTimerContext {
  timers: NodeJS.Timeout[];
}

interface RuntimeLogger {
  info: (message: string, meta?: Record<string, unknown>) => void;
  warn: (message: string, meta?: Record<string, unknown>) => void;
  debug: (message: string, meta?: Record<string, unknown>) => void;
}

interface RuntimeEventBus {
  emit: (event: ServerEventName, data?: Record<string, unknown>) => void;
}

interface ACPBridgeLike {
  startAll: (
    connections: any[],
    initiator?: 'request' | 'background',
  ) => Promise<void>;
  isConnected: () => boolean;
}

export function mergeRuntimeACPConnections(
  acpConnections: any[],
  providerEntries: Array<{ provider: { getConnections?: () => any[] } }>,
): any[] {
  const providerConnections = providerEntries.flatMap(
    (entry) => entry.provider.getConnections?.() || [],
  );
  const configIds = new Set(
    acpConnections.map((connection: any) => connection.id),
  );

  return [
    ...acpConnections,
    ...providerConnections.filter(
      (connection: any) => !configIds.has(connection.id),
    ),
  ];
}

/**
 * The saved connections Station may probe in the background: registered ones
 * only (a config saved after a failed first add is retryable, not an added
 * engine), and none at all when the ACP switch is off. A connection turned off
 * is passed through as such, so the manager retires its probe instead of
 * starting it. Probing runs the engine's program.
 */
export function admitBackgroundACPConnections<
  T extends { id: string; enabled?: boolean },
>(
  connections: T[],
  state: {
    registeredIds?: ReadonlySet<string>;
    acpSwitchOn?: boolean;
  },
): T[] {
  const registered = state.registeredIds
    ? connections.filter((connection) =>
        state.registeredIds?.has(connection.id),
      )
    : connections;
  return state.acpSwitchOn === false
    ? registered.map((connection) => ({ ...connection, enabled: false }))
    : registered;
}

/**
 * Reap Station-owned engine spawn artifacts independently of every engine
 * connection's startup path. Both the initial sweep and recurring work are
 * detached best-effort: an unreadable tmp dir must never affect boot.
 */
export function scheduleRuntimeEngineSpawnTmpReaping(
  context: RuntimeTaskTimerContext & {
    logger: RuntimeLogger;
    reap?: () => void;
    setIntervalImpl?: typeof setInterval;
  },
): void {
  const setIntervalImpl = context.setIntervalImpl || setInterval;
  const reap =
    context.reap ||
    (() => {
      try {
        reapEngineSpawnTmpDir(
          engineSpawnTmpDirPath(),
          ENGINE_SPAWN_TMP_MAX_AGE_MS,
        );
      } finally {
        // #2494: confined sessions' temp directories whose owner process is
        // gone (from boot, and on the same schedule), whether or not the
        // sweep above failed.
        reapStaleSeatbeltSessionDirs(resolveHomeDir());
        // Per-session engine TMPDIRs (chat-host-images) a crashed Station left.
        reapStaleSessionTmpDirs(resolveHomeDir());
      }
    });
  const runReap = () => {
    void Promise.resolve()
      .then(reap)
      .catch((error: any) =>
        context.logger.warn('[Runtime] Engine spawn tmp reap failed', {
          error: error.message,
        }),
      );
  };

  runReap();
  context.timers.push(
    setIntervalImpl(runReap, ENGINE_SPAWN_TMP_REAP_INTERVAL_MS),
  );
}

/** Resolves when home reads finish. The bridge owns the longer handshake. */
export async function startRuntimeACPConnections(context: {
  signal?: AbortSignal;
  loadACPConfig: () => Promise<{ connections: any[] }>;
  loadRegisteredRuntimeConnectionIds?: () => Promise<ReadonlySet<string>>;
  /** Whether the ACP switch is on; absent reads as on. */
  loadACPSwitchOn?: () => Promise<boolean>;
  acpBridge: ACPBridgeLike;
  logger: RuntimeLogger;
  listProvidersFn?: typeof listProviders;
  /** Re-resolve role bindings after slow ACP handshakes publish readiness. */
  onReady?: () => void | Promise<void>;
}): Promise<void> {
  const { signal, logger, acpBridge } = context;
  const reportFailure = (error: unknown) => {
    if (signal?.aborted && error === signal.reason) return;
    logger.warn('[Runtime] ACP startup failed', { error: errorMessage(error) });
  };
  try {
    if (signal?.aborted) return;
    const acpConfig = await context.loadACPConfig();
    if (signal?.aborted) return;
    const merged = mergeRuntimeACPConnections(
      acpConfig.connections,
      (context.listProvidersFn ?? listProviders)('acpConnections'),
    );
    const registeredIds = await context.loadRegisteredRuntimeConnectionIds?.();
    if (signal?.aborted) return;
    const acpSwitchOn = await context.loadACPSwitchOn?.();
    if (signal?.aborted) return;

    // archive#3404: first contact can take 40s. Shutdown stops the bridge
    // independently and must never wait here for an engine to answer.
    void acpBridge
      .startAll(
        admitBackgroundACPConnections(merged, {
          ...(registeredIds ? { registeredIds } : {}),
          acpSwitchOn,
        }),
        'background',
      )
      .then(async () => {
        if (signal?.aborted || !acpBridge.isConnected()) return;
        logger.info('[Runtime] ACP connections established');
        try {
          await context.onReady?.();
        } catch (error) {
          logger.warn('[Runtime] ACP-ready reconciliation failed', {
            error: errorMessage(error),
          });
        }
      })
      .catch(reportFailure);
  } catch (error) {
    reportFailure(error);
  }
}

export function scheduleRuntimePluginUpdateCheck(
  context: RuntimeTaskTimerContext & {
    projectHomeDir: string;
    checkForUpdates?: (pluginsDir: string) => Promise<{ updates: unknown[] }>;
    eventBus: RuntimeEventBus;
    logger: RuntimeLogger;
    setTimeoutImpl?: typeof setTimeout;
  },
): void {
  // station#2236: this check runs the update scan in-process. The previous
  // shape HTTP self-fetched this server's own operator-only route over
  // loopback with no credential, so it 401'd (`credential_missing`) on
  // every boot and the updates-available event never fired. A server
  // calling itself over HTTP to reach its own service is the defect;
  // `checkForUpdates` is injectable so tests never need a plugins dir.
  const pluginsDir = join(context.projectHomeDir, 'plugins');
  const checkForUpdates =
    context.checkForUpdates ??
    (async (dir: string) =>
      checkPluginUpdates({ pluginsDir: dir, logger: context.logger }));
  const setTimeoutImpl = context.setTimeoutImpl || setTimeout;

  context.timers.push(
    setTimeoutImpl(async () => {
      try {
        const { updates } = await checkForUpdates(pluginsDir);
        if (updates.length > 0) {
          context.eventBus.emit(SERVER_EVENTS.PLUGINS_UPDATES_AVAILABLE, {
            count: updates.length,
            updates,
          });
          context.logger.info('Plugin updates available', {
            count: updates.length,
          });
        }
      } catch (error: any) {
        context.logger.debug('Failed to check for plugin updates', {
          error: errorMessage(error),
        });
      }
    }, 5000),
  );
}
