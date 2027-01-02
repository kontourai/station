import './runtime/bootstrap/server-compile-cache.js';
import { assertSupportedNodeVersion } from '@kontourai/station-shared/node-runtime';
import { sweepStationTempRoot } from '@kontourai/station-shared/temp-dir';
import { homeAtBoot } from './runtime/bootstrap/home-at-boot.js';
import './telemetry.js';

/**
 * Station — local-first AI agent system
 * Main entry point
 */

import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type LifecycleShutdownReason,
  OwnStartTimeUnknownError,
} from '@kontourai/station-shared/lifecycle-events';
import type { LoadedManagedPolicy } from '@kontourai/station-shared/managed-policy';
import { installNodeHttpCompatibility } from '@kontourai/station-shared/node-http-compat';
import {
  createLockedFoldersSync,
  StationDriveNotPrivateError,
  StationHomeNotYoursError,
} from '@kontourai/station-shared/station-home-folder';
import { closeMarkedStationHomeSync } from '@kontourai/station-shared/station-home-schema';
import {
  assertStationHomeUpdateSettled,
  StationHomeUpdateUnfinishedError,
} from '@kontourai/station-shared/station-home-update-hold';
import {
  CORE_PORT_TAKEN_EXIT_CODE,
  CORE_STARTUP_REFUSED_EXIT_CODE,
  HANDOFF_DEFAULTS,
} from '@kontourai/station-supervisor/protocol';
import { consumeHomeRestoreMarkerAtBoot } from './domain/home-restore-marker-boot.js';
import {
  ensureStationHomeSchemaSync,
  StationHomeResetRequiredError,
} from './domain/home-schema-gate.js';
import { assertManagedSettingsValid } from './domain/managed-settings.js';
import { writeBootRecord } from './routes/system/boot-history.js';
import { captureBuildProvenance } from './routes/system/build-provenance.js';
import { reportSelfUpdateRestartAtBoot } from './routes/system/self-update-boot-report.js';
import { installSupervisedRestartResolver } from './routes/system/self-update-handoff.js';
import {
  type ActiveLocalPublication,
  publishOwnActiveLocalStation,
} from './runtime/bootstrap/active-local-publication.js';
import { allocateFreePortBlock } from './runtime/bootstrap/allocate-port-block.js';
import {
  installCrashHandlers,
  logFatalAndFlush,
} from './runtime/bootstrap/crash-handlers.js';
import { bootManagedPolicy } from './runtime/bootstrap/managed-policy-boot.js';
import {
  installStdoutEpipeGuard,
  writeReadinessHandshake,
} from './runtime/bootstrap/readiness-handshake.js';
import {
  AUTO_ALLOCATE_PORT,
  resolveRuntimePort,
} from './runtime/bootstrap/runtime-port.js';
import { createRuntimeProcessLifecycle } from './runtime/bootstrap/runtime-process-lifecycle.js';
import type { SelfHostedBrokerStatus } from './runtime/bootstrap/self-hosted-broker-runtime.js';
import { loadSelfHostedBrokerConnectorConfig } from './runtime/bootstrap/self-hosted-connector-config.js';
import { scheduleStationCompileCachePrune } from './runtime/bootstrap/station-compile-cache.js';
import { StationRuntime } from './runtime/bootstrap/station-runtime.js';
import { armSupervisedParentWatchdog } from './runtime/bootstrap/supervised-parent-watchdog.js';
import {
  createSigtermHandler,
  runSupervisorDrain,
} from './runtime/bootstrap/supervisor-drain.js';
import {
  allowHomeAccess,
  installListenerLink,
  parkUnderSupervisor,
  type SupervisorLink,
} from './runtime/bootstrap/supervisor-link.js';
import { API_DOCS_PATH } from './runtime/routes/api-docs-launch.js';
import { installManagedApprovalCeiling } from './security/managed-approval-ceiling.js';
import { installManagedCapabilityLimits } from './security/managed-capability-limits.js';
import { installManagedEngineLimits } from './security/managed-engine-limits.js';
import {
  assertManagedAdoptedListenersLoopback,
  assertNoManagedRelayConnector,
  assertNoManagedTailscaleServeExposure,
  createManagedListenerAdmission,
  installManagedListenerAdmission,
  localClientsOnly,
  ManagedNetworkExposureError,
  managedTailscaleCommand,
  resolveManagedListenHost,
} from './security/managed-network-exposure.js';
import { closedAtStart } from './services/infra/data-folder-access.js';
import { sweepOrphanedOwnedProcesses } from './services/infra/process-utils.js';
import {
  getInstalledServerLogSink,
  installServerLogSink,
} from './services/infra/server-log-store.js';
import { startStdoutLogFileRotation } from './services/infra/server-stdout-log-file.js';
import {
  initializeWorkloadResources,
  stopWorkloadResources,
} from './services/infra/workload-resources.js';
import { readTelemetryCompanionSavedPorts } from './services/telemetry-companion-control.js';
import { lifecycleService } from './telemetry/metrics.js';
import {
  createLogger,
  flushLogRepeatSummaries,
  resolveLogLevel,
} from './utils/logger.js';
import { resolveHomeDir } from './utils/paths.js';

assertSupportedNodeVersion();
installNodeHttpCompatibility();

// Capture process identity before normal boot can mutate its environment or
// baked banner state. Crash records and diagnostics bundles share this value.
const buildProvenanceSnapshot = captureBuildProvenance();
process.env.STATION_PROCESS_STARTED_AT ??= String(Date.now());

/** Best-effort synchronous drain of the durable log sink — installed once
 * per process, so this reads whatever `installServerLogSink` most recently
 * installed rather than closing over a fixed reference. */
function flushLogSink(): void {
  try {
    getInstalledServerLogSink()?.flushSync();
  } catch {
    // best-effort; the crash path must never throw
  }
}

/**
 * The saved telemetry companion ports, for the startup Serve check. Under
 * the limit a companion whose ports cannot be read refuses startup, since
 * Station cannot show that nothing forwards to it.
 */
async function managedTelemetryCompanionPorts(
  policy: LoadedManagedPolicy,
  home: string,
): Promise<number[]> {
  try {
    return await readTelemetryCompanionSavedPorts(home);
  } catch (error) {
    throw new ManagedNetworkExposureError(
      policy,
      `Station cannot read the telemetry companion's ports (${error instanceof Error ? error.message.slice(0, 200) : 'unreadable'})`,
      'Repair or remove the telemetry-companion folder in the Station home, then start Station again.',
    );
  }
}

async function parkOrExit(): Promise<SupervisorLink | null> {
  try {
    return await parkUnderSupervisor();
  } catch (error) {
    console.error('Station could not start under its supervisor:', error);
    process.exit(1);
  }
}

async function main() {
  // Under the process supervisor this generation is loaded while the previous
  // one still serves and owns the home, so it parks before anything below:
  // the temp and orphan sweeps (which could kill the live generation's
  // engines), the schema gate, the log sink, and the lifecycle journal.
  const supervisorLink = await parkOrExit();
  if (supervisorLink) {
    // The Station before this one has ended, and nothing is written yet.
    closeMarkedStationHomeSync(resolveHomeDir());
    installListenerLink(supervisorLink);
  }
  allowHomeAccess();
  await initializeWorkloadResources({ homeDir: resolveHomeDir() });
  // Set as boot reaches them; a drain before then exits without them.
  let runtimeForDrain: StationRuntime | undefined;
  let gracefulShutdown:
    | ((
        signal: LifecycleShutdownReason,
        forcedExitCode?: number,
      ) => Promise<void>)
    | undefined;
  supervisorLink?.onDrain((request) => {
    void runSupervisorDrain(request, {
      link: supervisorLink,
      runtime: () => runtimeForDrain,
      shutdown: () => gracefulShutdown,
      exit: (code) => process.exit(code),
    });
  });

  if (process.env.STATION_SERVICE_MANAGED === '1') {
    lifecycleService.add(1, { action: 'boot', platform: process.platform });
  }
  const processLifecycle = createRuntimeProcessLifecycle();
  processLifecycle.installExitObserver();
  processLifecycle.observeGenerationStart();
  // A killed or crashed process never runs its own temp cleanup, so reclaim
  // anything older than a day before doing anything else. Best-effort: a
  // failure here must never block boot.
  void sweepStationTempRoot().catch(() => {});
  // Node never prunes its compile cache; bound this home's after startup.
  void scheduleStationCompileCachePrune(resolveHomeDir());
  // archive#1863: an engine child spawned with `detached: true` outlives a
  // SIGKILLed/crashed Station, and none of that Station's in-process cleanup
  // ever runs. Reap orphaned engine processes a PREVIOUS Station on this host
  // recorded but never cleaned up. The sweep is provably scoped — it only
  // reaps children whose recorded owner pid is demonstrably gone — so it
  // cannot touch a live sibling Station's engines. Best-effort, like the temp
  // sweep: a failure here must never block boot.
  const orphanEngineSweep = sweepOrphanedOwnedProcesses({
    log: (message, data) => console.log(`[station] ${message}`, data ?? ''),
  }).catch(() => {});
  let port = resolveRuntimePort(
    process.env.PORT,
    process.env.STATION_PORT_MODE,
  );
  // A later generation serves on the sockets its supervisor holds, so their
  // base port wins over PORT (and over allocating a fresh block for PORT=0).
  const adoptedApiPort = supervisorLink?.adoptedPort('api') ?? null;
  if (adoptedApiPort !== null) {
    if (port !== AUTO_ALLOCATE_PORT && port !== adoptedApiPort) {
      console.warn(
        `[station] PORT ${port} differs from the supervisor-held API port ${adoptedApiPort}; serving on ${adoptedApiPort}`,
      );
    }
    port = adoptedApiPort;
  }
  const projectHomeDir = resolveHomeDir();

  // A failed update whose earlier data was not put back: the service's
  // launcher will put it back over whatever is here, so only the server that
  // launcher is trialling may open the home. Before anything reads, restores
  // or migrates it.
  try {
    assertStationHomeUpdateSettled(projectHomeDir, {
      supervised: supervisorLink !== null,
    });
  } catch (error) {
    if (!(error instanceof StationHomeUpdateUnfinishedError)) throw error;
    processLifecycle.observeShutdown('startup_failure');
    processLifecycle.observeExit(CORE_STARTUP_REFUSED_EXIT_CODE);
    // One line that starts with the code: the desktop app matches it to stop
    // retrying, and the CLI's failed-start report prints it.
    console.error(error.message);
    process.exit(CORE_STARTUP_REFUSED_EXIT_CODE);
  }

  // #3851: a rolled-back update handoff restores the home it left BEFORE the
  // schema gate reads it (the target may have migrated it); a marker this
  // release cannot account for refuses boot. No marker: nothing happens.
  try {
    consumeHomeRestoreMarkerAtBoot(projectHomeDir);
  } catch (error) {
    // The normal fatal path (review F9). The durable log sink is installed
    // only now: a marked home is not a fresh one, and `logs` is a live root
    // the restore never touches.
    processLifecycle.observeShutdown('startup_failure');
    processLifecycle.observeExit(1);
    console.error('Failed to start Station:', error);
    try {
      installServerLogSink({
        directory: join(projectHomeDir, 'logs', 'server'),
      });
    } catch {
      // The console line above is all that can be recorded.
    }
    logFatalAndFlush(
      createLogger({ name: 'station', level: resolveLogLevel() }),
      'Failed to start Station',
      { err: error },
      flushLogSink,
      buildProvenanceSnapshot,
    );
    process.exit(1);
  }

  // The schema gate must own the first write to a Station home. In
  // particular, installing the durable log sink first creates logs/server in
  // an otherwise fresh home and makes that home look like incompatible
  // marker-less application data.
  try {
    ensureStationHomeSchemaSync(projectHomeDir);
    closedAtStart(closeMarkedStationHomeSync(projectHomeDir));
    createLockedFoldersSync(projectHomeDir);
  } catch (error) {
    if (
      !(error instanceof StationHomeResetRequiredError) &&
      !(error instanceof StationDriveNotPrivateError) &&
      !(error instanceof StationHomeNotYoursError)
    )
      throw error;
    processLifecycle.observeShutdown('startup_failure');
    processLifecycle.observeExit(CORE_STARTUP_REFUSED_EXIT_CODE);
    console.error(error.message);
    process.exit(CORE_STARTUP_REFUSED_EXIT_CODE);
  }

  // A restore or an update may have replaced the home as a whole just now.
  homeAtBoot?.();

  // Root logger + durable NDJSON sink, wired as early as possible — before
  // the runtime (and every module-scope logger it transitively imports)
  // does any real work, so boot itself is captured in the store.
  const serverLogSink = installServerLogSink({
    directory: join(projectHomeDir, 'logs', 'server'),
    journalOwnerMismatch: processLifecycle.journalOwnerMismatch,
  });
  writeBootRecord(
    serverLogSink.writeLine.bind(serverLogSink),
    buildProvenanceSnapshot,
  );
  // Said where the log would have been, and on the Developer page.
  if (serverLogSink.unprotected)
    console.error(
      "Station isn't keeping its server log: others on this computer could read it.",
    );
  const logger = createLogger({
    name: 'station',
    level: resolveLogLevel(),
  });
  // #4995: the launcher's stdout log file is held open by this process for
  // its whole life, so only this process can keep it bounded.
  if (process.env.STATION_LOG_FILE) {
    startStdoutLogFileRotation({ path: process.env.STATION_LOG_FILE, logger });
  }

  // The machine administrator's managed policy (#4515), loaded once, before
  // anything it may restrict is built. A policy this build cannot enforce
  // refuses startup: running anyway would look managed without being so.
  // Loaded after the schema gate and the log sink so the refusal reaches
  // the durable log; neither depends on the policy.
  let managedPolicy: LoadedManagedPolicy | null;
  const refuseStartup: (error: unknown) => never = (error) => {
    processLifecycle.observeShutdown('startup_failure');
    processLifecycle.observeExit(CORE_STARTUP_REFUSED_EXIT_CODE);
    // One line that starts with the marker: the desktop sidecar matches it
    // to stop retrying, and the CLI's failed-start report prints it.
    console.error(error instanceof Error ? error.message : String(error));
    logFatalAndFlush(
      logger,
      'Failed to start Station',
      { err: error },
      flushLogSink,
      buildProvenanceSnapshot,
    );
    return process.exit(CORE_STARTUP_REFUSED_EXIT_CODE);
  };
  try {
    // The same load the OTel bootstrap read before `main()` (#4521).
    managedPolicy = bootManagedPolicy();
    // #4517: composite values and cross-field rules are checked against
    // the settings file schema, which the contract parser cannot see.
    if (managedPolicy?.document.settings) {
      const { validator } = await import('./domain/validator.js');
      assertManagedSettingsValid(managedPolicy, (config) =>
        validator.validateAppConfig(config),
      );
    }
  } catch (error) {
    refuseStartup(error);
  }
  // #4521: the capability switches every seam reads, installed before
  // anything they govern is built.
  installManagedCapabilityLimits(managedPolicy);
  // #4520: the engine allow list and pinned launch fields, before any engine
  // is started.
  installManagedEngineLimits(managedPolicy);
  // #4518: the approval ceiling every gate reads, installed before anything
  // that can start or change a run is built.
  installManagedApprovalCeiling(managedPolicy);
  if (managedPolicy) {
    logger.info('Managed policy loaded', {
      source: managedPolicy.source,
      digest: managedPolicy.digest,
      organization: managedPolicy.summary.organization,
    });
  }

  // #4519: without `remote` in the policy's `limits.clients`, bind loopback
  // (and refuse a non-loopback STATION_HOST) before anything listens.
  let configuredHost: string | undefined;
  try {
    configuredHost = resolveManagedListenHost(
      managedPolicy,
      process.env.STATION_HOST || undefined,
    );
    assertManagedAdoptedListenersLoopback(
      managedPolicy,
      supervisorLink?.adoptedAddresses() ?? [],
    );
  } catch (error) {
    refuseStartup(error);
  }
  const host = configuredHost || '0.0.0.0';
  const displayHost = host.includes(':') ? `[${host}]` : host;

  // PORT=0 / STATION_PORT_MODE=auto: reserve a contiguous free block for the
  // HTTP, voice (port+2), and consent (port+3) listeners before the runtime
  // binds them, then report the resolved base back to a supervising parent.
  if (port === AUTO_ALLOCATE_PORT) {
    port = await allocateFreePortBlock(host);
  }

  try {
    // #4519: a relay connector and a Tailscale Serve route are both ways in
    // from off this machine. The Serve check covers every listener port
    // and the UI proxy's.
    assertNoManagedRelayConnector(
      managedPolicy,
      Boolean(process.env.STATION_BROKER_CONFIG_FILE),
    );
    const uiPort = Number.parseInt(process.env.STATION_UI_PORT ?? '', 10);
    const consentPort = Number.parseInt(
      process.env.STATION_CONSENT_PORT ?? '',
      10,
    );
    await assertNoManagedTailscaleServeExposure(
      managedPolicy,
      [
        port,
        port + 2,
        Number.isInteger(consentPort) ? consentPort : port + 3,
        ...(Number.isInteger(uiPort) && uiPort > 0 ? [uiPort] : []),
        // Round 2: a telemetry companion outlives Station, so one already
        // running publishes these now; Start admits them again.
        ...(managedPolicy && localClientsOnly(managedPolicy)
          ? await managedTelemetryCompanionPorts(managedPolicy, projectHomeDir)
          : []),
      ],
      managedTailscaleCommand(managedPolicy),
    );
  } catch (error) {
    refuseStartup(error);
  }
  // The same two checks for every listener opened later (the MCP Apps
  // frame origin, the repair relay), which StationRuntime admits as each
  // binds.
  const listenerAdmission = createManagedListenerAdmission(
    managedPolicy,
    managedTailscaleCommand(managedPolicy),
  );
  installManagedListenerAdmission(listenerAdmission);

  const connector = loadSelfHostedBrokerConnectorConfig({
    homeDir: projectHomeDir,
    observeStatus: (status: SelfHostedBrokerStatus) => {
      const message = 'Self-hosted relay lifecycle status';
      const detail = { ...status };
      if (status.state === 'failed') logger.warn(message, detail);
      else logger.info(message, detail);
    },
  });

  let stdoutBrokenPipe = false;
  // Install before runtime initialization: boot logs are still stdout writes,
  // and Desktop can disappear while initialization is in flight.
  installStdoutEpipeGuard(process.stdout, () => {
    stdoutBrokenPipe = true;
    // No logging in this callback: EPIPE means stdout is gone, and a log
    // write here would recurse through the same error handler.
    void gracefulShutdown?.('stdout_epipe', 1);
  });
  try {
    // #4820: constructing the runtime opens the event store (and runs its
    // read-marker migration), which can fail, for example on a SQLite lock
    // another writer holds past the busy timeout. Inside this boundary, that
    // failure gets the same startup-failure report as any other.
    const runtime = new StationRuntime({
      projectHomeDir,
      // #4507: deferred Task worktree finalizations wait for this.
      orphanEngineSweep,
      port,
      host: configuredHost,
      logger,
      buildProvenanceSnapshot,
      managedPolicy,
      listenerAdmission,
      ...(connector
        ? {
            relayInvitationOwner: connector.invitationOwner,
            virtualApplication: connector.virtualApplication,
            selfHostedBrokerConnector: connector.selfHostedBrokerConnector,
          }
        : {}),
    });
    runtimeForDrain = runtime;
    await runtime.initialize();
    let shuttingDown = false;
    let activeLocal: ActiveLocalPublication | undefined;

    // The read side of archive#1903: a self-update that never confirmed the
    // new server was healthy used to leave no trace at all past a log line
    // from a process that had already exited. A no-op for anything other
    // than a source-checkout install with a failed or stale-pending record.
    reportSelfUpdateRestartAtBoot(dirname(fileURLToPath(import.meta.url)));

    console.log('\\n═══════════════════════════════════════════════════');
    console.log('  STATION STARTED');
    console.log('═══════════════════════════════════════════════════');
    console.log(`  ✓ HTTP Server:  http://${displayHost}:${port}`);
    console.log(
      `  ✓ API docs:     http://${displayHost}:${port}${API_DOCS_PATH}`,
    );
    console.log('');
    const loadedAgents = runtime.listAgents();
    console.log('  Loaded agents:', loadedAgents.join(', '));
    console.log('═══════════════════════════════════════════════════\\n');
    logger.info('Station started', { port, host, agents: loadedAgents });

    gracefulShutdown = async (
      signal: LifecycleShutdownReason,
      forcedExitCode?: number,
    ) => {
      if (shuttingDown) return;
      shuttingDown = true;
      // First, so a CLI stops discovering a Station that is going away.
      activeLocal?.remove();
      processLifecycle.observeShutdown(signal);
      console.log(`\n\nShutting down gracefully (${signal})...`);
      logger.info('Station shutting down', { signal });
      let exitCode = forcedExitCode ?? (signal === 'uncaughtException' ? 1 : 0);
      try {
        try {
          await runtime.shutdown();
        } finally {
          try {
            await stopWorkloadResources();
          } finally {
            // #5054: a repeat window still open at exit would otherwise lose
            // its "Suppressed K repeats" line. Synchronous and never throws,
            // so it cannot delay or fail the shutdown. The uncaughtException
            // path reaches this too: its crash handler calls this function.
            flushLogRepeatSummaries();
          }
        }
        logger.info('Station shutdown complete', { signal, exitCode });
      } catch (error) {
        exitCode = 1;
        console.error('Shutdown completed with cleanup errors:', error);
        logger.error('Shutdown completed with cleanup errors', {
          signal,
          err: error,
        });
      }
      processLifecycle.observeExit(exitCode);
      if (supervisorLink?.draining) await supervisorLink.reportDrained();
      process.exit(exitCode);
    };

    process.on('SIGINT', () => void gracefulShutdown?.('SIGINT'));
    process.on(
      'SIGTERM',
      createSigtermHandler({
        link: supervisorLink,
        shutdown: () => gracefulShutdown,
        killGraceMs: HANDOFF_DEFAULTS.killGraceMs,
      }),
    );
    // The supervisor's IPC channel closing means it is gone (protocol).
    supervisorLink?.setShutdownHandler(() =>
      gracefulShutdown?.('supervisor_disconnect', 1),
    );
    armSupervisedParentWatchdog({
      logger,
      onSupervisorGone: () => gracefulShutdown?.('SIGTERM', 1),
    });
    installCrashHandlers(logger, {
      flushSync: flushLogSink,
      buildProvenanceSnapshot,
      onUncaughtException: () => {
        void gracefulShutdown?.('uncaughtException');
      },
    });

    // The desktop sidecar's discovery record, for a CLI on this machine
    // (#6048). After the shutdown handlers, so every graceful exit removes it.
    activeLocal = publishOwnActiveLocalStation({
      env: process.env,
      homeDir: projectHomeDir,
      host,
      port,
      logger,
    });

    // A supervisor may stop us immediately after readiness. Install all
    // shutdown handlers before publishing that ownership handoff.
    // Emit a single structured readiness line for a supervising parent process
    // (the desktop spawner) once every listener is bound. No-op unless the
    // supervisor opted in with STATION_STDOUT_HANDSHAKE=1.
    if (
      !writeReadinessHandshake(
        process.stdout,
        port,
        host,
        process.env.STATION_STDOUT_HANDSHAKE === '1',
        runtime.pinnedLocalHostEndpoint(),
      )
    ) {
      stdoutBrokenPipe = true;
    }
    if (
      !supervisorLink &&
      !stdoutBrokenPipe &&
      process.env.STATION_DESKTOP_UPDATE_BOOT
    ) {
      runtime.connectDesktopRestart(
        () => void gracefulShutdown?.('supervisor_drain'),
      );
    }
    // Cover both an earlier async EPIPE and a synchronous handshake refusal.
    if (stdoutBrokenPipe) void gracefulShutdown('stdout_epipe', 1);
    // The supervisor's readiness, sent once every listener has settled. The
    // boot id is per generation: STATION_BOOT_ID is inherited unchanged by
    // every generation a supervisor forks.
    // A supervised in-app update is resolved by the generation its handoff
    // leaves serving, which hears the outcome once it is ready.
    if (supervisorLink) {
      installSupervisedRestartResolver(
        dirname(fileURLToPath(import.meta.url)),
        logger,
      );
    }
    await supervisorLink?.ready(randomUUID(), port);
  } catch (error) {
    // A listener refused by admission is the same one-line managed refusal.
    if (error instanceof ManagedNetworkExposureError) refuseStartup(error);
    processLifecycle.observeShutdown('startup_failure');
    // Its supervisor tells this apart from a version that crashes.
    const code =
      supervisorLink && portIsTaken(error) ? CORE_PORT_TAKEN_EXIT_CODE : 1;
    processLifecycle.observeExit(code);
    console.error('Failed to start Station:', error);
    logFatalAndFlush(
      logger,
      'Failed to start Station',
      { err: error },
      flushLogSink,
      buildProvenanceSnapshot,
    );
    process.exit(code);
  }
}

function portIsTaken(error: unknown): boolean {
  for (let at = error; at instanceof Error; at = at.cause)
    if ((at as NodeJS.ErrnoException).code === 'EADDRINUSE') return true;
  return false;
}

main().catch((error: unknown) => {
  // What failed before Station had a log of its own: one line for a person,
  // then what is behind it.
  if (error instanceof OwnStartTimeUnknownError)
    console.error(`${error.message}\n`, error.cause);
  else console.error('Failed to start Station:', error);
  process.exit(1);
});
