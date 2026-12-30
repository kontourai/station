import {
  type MCPLocalConnectionCustody,
  MCPLocalCustodyError,
} from '@kontourai/station-shared/mcp';
import { closeBrowserCodeLogins } from '../../services/connections/browser-code-login.js';
import { cancelSharedDeviceCodeLogins } from '../../services/connections/device-code-login.js';
import { closeSharedAttachedPathProbe } from '../../services/orchestration/attached-session-path-probe.js';
import { closeSharedGitHubSignIn } from '../../services/projects/github-sign-in.js';
import { awaitSettlementWithin } from '../../utils/bounded-async.js';
import { stopLiveGitProcessGroups } from '../../utils/git-exec.js';
import {
  type OptionalNetworkShutdownTask,
  shutdownOptionalNetworkWork,
} from './optional-network-shutdown.js';

const RETIRED_MCP_DISCONNECT_TIMEOUT_MS = 2_000;
/**
 * How long shutdown waits for a placement already in flight. A placement
 * awaiting an engine start answers only once the orchestration service comes
 * down, so this wait must not hold that step back for long.
 */
const CONVERSATION_DELIVERY_IDLE_TIMEOUT_MS = 1_000;

/**
 * Background work that starts turns on the orchestration service outside any
 * request: the conversation inbox and delegated-result delivery.
 */
export interface ConversationDeliveryShutdown {
  name: string;
  /** Synchronous: nothing new is placed, and nothing more is recorded. */
  stop(): void;
  /** Every placement already in flight has finished. */
  idle(): Promise<void>;
}

const conversationDeliveries = new WeakMap<
  object,
  ConversationDeliveryShutdown[]
>();

/**
 * `configureRuntimeRoutes` composes conversation delivery over the
 * orchestration service and registers it here against that service, so
 * {@link shutdownRuntimeServices} stops it before the service it places turns
 * on shuts down. Until it is stopped, that shutdown's own `session.exited`
 * events (and the deliveries' re-check timers) drive placement on a service
 * that is coming down.
 */
export function registerConversationDeliveryShutdown(
  orchestrationService: object,
  delivery: ConversationDeliveryShutdown,
): void {
  const registered = conversationDeliveries.get(orchestrationService) ?? [];
  registered.push(delivery);
  conversationDeliveries.set(orchestrationService, registered);
}

export async function shutdownRuntimeServices({
  logger,
  timers,
  stopHealthChecks,
  schedulerService,
  orchestrationService,
  settleSessionExitWrites,
  attachedSessionFollowService,
  consoleBridgeService,
  httpServer,
  voltAgent,
  mcpConfigs,
  mcpCustody,
  retiredMcpConfigs,
  activeAgents,
  acpBridge,
  connectionService,
  modelCatalog,
  feedbackService,
  notificationService,
  voiceService,
  mcpUiFrameServer,
  consentListener,
  terminalSessions,
  monitoringEmitter,
  sshEnvironmentService,
  configLoader,
  optionalNetworkShutdownTasks,
  optionalNetworkShutdownBudgetMs,
}: {
  logger: any;
  timers: NodeJS.Timeout[];
  stopHealthChecks?: () => Promise<void>;
  schedulerService?: { stop(): Promise<void> };
  orchestrationService?: {
    stopCascadeDelivery?(): void;
    shutdown(): Promise<void>;
  };
  settleSessionExitWrites?: () => Promise<void>;
  attachedSessionFollowService?: { stop(): void };
  consoleBridgeService?: { stop(): Promise<void> };
  /** #6654: Station's API server, stopped before the agent framework. */
  httpServer?: { stop(): Promise<void> };
  voltAgent?: { shutdown(): Promise<void> };
  mcpConfigs: Map<string, { disconnect(): Promise<void> }>;
  mcpCustody?: MCPLocalConnectionCustody;
  retiredMcpConfigs?: Set<{ disconnect(): Promise<void> }>;
  activeAgents: Map<string, any>;
  acpBridge: { shutdown(): Promise<void> };
  connectionService?: { dispose(): void };
  modelCatalog?: { dispose(): void };
  feedbackService: { stop(): void };
  notificationService?: { shutdown(): Promise<void> };
  voiceService: { stop(): Promise<void> };
  mcpUiFrameServer?: { close(): Promise<void> };
  consentListener?: { close(): Promise<void> };
  terminalSessions?: { dispose(): Promise<void> };
  monitoringEmitter?: { flush(): Promise<void> };
  sshEnvironmentService?: { shutdown(): Promise<void> };
  /**
   * Optional since station#1815. Omitting it is a HANDOVER, not a skip, and
   * the omission is logged below. That makes it RECORDED, not
   * distinguishable: a caller who forgot the parameter emits the identical
   * line, and two independent readers flagged an earlier version of this
   * sentence for implying otherwise. The line is a trace to follow, not a
   * detector.
   *
   * `StationRuntime` disposes its own loader after the native-engine adoption
   * window has settled. The reason is narrower than an earlier version of
   * this comment claimed: it is NOT that `ConfigLoader.dispose` documents a
   * live-writer hazard — it documents the cost of its deferred watcher close,
   * and the ordering rule for a caller that DELETES the watched tree lives on
   * `whenWatcherClosed`, not on `dispose` — and the adoption's registry half
   * does not reach the loader at all
   * (`updateAgentRegistry` takes only `getProjectHomeDir()` and writes through
   * the module-level `saveRegistry`). What the loader IS is the write handle
   * for the other half: `materializeEngineAgent` and `materializeStationAgent`
   * go through it. Disposing the component a live caller is still writing
   * through is a lifecycle inversion whether or not this particular dispose
   * tolerates it, and putting it after the window costs nothing.
   */
  configLoader?: { dispose(): Promise<void> };
  optionalNetworkShutdownTasks?: readonly OptionalNetworkShutdownTask[];
  optionalNetworkShutdownBudgetMs?: number;
}): Promise<void> {
  logger.info('Shutting down Station Runtime...');
  // Fence admissions synchronously, before any unrelated shutdown awaits.
  const localMcpCleanup = mcpCustody?.shutdown();
  orchestrationService?.stopCascadeDelivery?.();

  const failures: Error[] = [];
  // The same fence for conversation delivery: stopped now, so no event or
  // re-check timer during the awaits below places a turn. What it holds stays
  // queued for the next start's reconcile.
  const deliveries = orchestrationService
    ? (conversationDeliveries.get(orchestrationService) ?? [])
    : [];
  if (orchestrationService) conversationDeliveries.delete(orchestrationService);
  for (const delivery of deliveries) {
    try {
      delivery.stop();
    } catch (error) {
      const step = `${delivery.name}.stop`;
      failures.push(new Error(`${step} failed`, { cause: error }));
      logger.error('Shutdown step failed', { step, error });
    }
  }
  const attempt = async (
    step: string,
    cleanup: (() => void | Promise<void>) | undefined,
  ): Promise<void> => {
    if (!cleanup) return;
    try {
      await cleanup();
    } catch (error) {
      const failure = new Error(`${step} failed`, { cause: error });
      failures.push(failure);
      logger.error('Shutdown step failed', { step, error });
    }
  };

  await shutdownOptionalNetworkWork(optionalNetworkShutdownTasks ?? [], {
    logger,
    budgetMs: optionalNetworkShutdownBudgetMs,
  });

  for (const timer of timers) clearTimeout(timer);
  timers.length = 0;
  await attempt('runtimeHealthChecks.stop', stopHealthChecks);

  // Engine and GitHub device-code logins are child processes waiting on a person. Their
  // own deadlines bound them, but a restart must not leave them running until
  // the code expires.
  await attempt('deviceCodeLogins.cancelAll', async () => {
    cancelSharedDeviceCodeLogins();
    closeBrowserCodeLogins();
    closeSharedGitHubSignIn();
  });

  await attempt(
    'schedulerService.stop',
    schedulerService ? () => schedulerService.stop() : undefined,
  );
  await attempt(
    'attachedSessionFollowService.stop',
    attachedSessionFollowService
      ? () => attachedSessionFollowService.stop()
      : undefined,
  );
  // #3406: the attached-session path probe's helper, including one stuck in
  // a read on a hung mount, which would never see this process go away.
  await attempt('attachedPathProbe.close', closeSharedAttachedPathProbe);
  // archive#1093 Part B fix round (HIGH): the coalescing worker backing
  // this service now owns a real (unref'd, but still real) batch timer —
  // `stop()` disposes it so nothing outlives shutdown.
  await attempt(
    'consoleBridgeService.stop',
    consoleBridgeService ? () => consoleBridgeService.stop() : undefined,
  );
  // A placement that was already running finishes before the service it is
  // calling shuts down. Bounded: one awaiting an engine start is released by
  // that shutdown, and a stopped delivery records nothing for it either way.
  for (const delivery of deliveries) {
    await attempt(`${delivery.name}.idle`, async () => {
      const idle = await awaitSettlementWithin(
        delivery.idle(),
        CONVERSATION_DELIVERY_IDLE_TIMEOUT_MS,
      );
      if (!idle)
        logger.warn('Conversation delivery was still placing at shutdown', {
          delivery: delivery.name,
        });
    });
  }
  await attempt(
    'orchestrationService.shutdown',
    orchestrationService ? () => orchestrationService.shutdown() : undefined,
  );
  // Exit finalizers may still use Git and the room stores after the
  // orchestration service stops. Their owner must settle them first.
  try {
    await settleSessionExitWrites?.();
  } catch (error) {
    if (failures.length === 0) throw error;
    throw new AggregateError(
      [...failures, error],
      'Runtime shutdown cleanup was incomplete.',
    );
  }
  await attempt(
    'httpServer.stop',
    httpServer ? () => httpServer.stop() : undefined,
  );
  await attempt(
    'voltAgent.shutdown',
    voltAgent ? () => voltAgent.shutdown() : undefined,
  );

  if (localMcpCleanup) {
    await attempt('mcpCustody.shutdown', async () => {
      const cleanup = await localMcpCleanup;
      if (cleanup.state !== 'settled')
        throw new MCPLocalCustodyError(cleanup.state);
      mcpConfigs.clear();
      retiredMcpConfigs?.clear();
    });
  } else {
    for (const [key, mcpConfig] of mcpConfigs.entries()) {
      await attempt(`mcpConfigs.${key}.disconnect`, async () => {
        await mcpConfig.disconnect();
        if (mcpConfigs.get(key) === mcpConfig) mcpConfigs.delete(key);
        logger.info('MCP disconnected', { mcp: key });
      });
    }

    if (retiredMcpConfigs) {
      const entries = Array.from(retiredMcpConfigs);
      const retained = new Set<{ disconnect(): Promise<void> }>();
      await Promise.all(
        entries.map((config, index) =>
          attempt(`retiredMcpConfigs.${index}.disconnect`, async () => {
            const disconnect = Promise.resolve().then(() =>
              config.disconnect(),
            );
            disconnect.catch(() => undefined);
            const settled = await awaitSettlementWithin(
              disconnect,
              RETIRED_MCP_DISCONNECT_TIMEOUT_MS,
            );
            if (!settled) {
              retained.add(config);
              throw new Error('Retired MCP disconnect timed out.');
            }
            try {
              await disconnect;
            } catch (error) {
              retained.add(config);
              throw error;
            }
          }),
        ),
      );
      retiredMcpConfigs.clear();
      for (const config of retained) retiredMcpConfigs.add(config);
    }
  }
  activeAgents.clear();

  await attempt('connectionService.dispose', () =>
    connectionService?.dispose(),
  );
  await attempt('modelCatalog.dispose', () => modelCatalog?.dispose());
  await attempt('acpBridge.shutdown', () => acpBridge.shutdown());
  await attempt('feedbackService.stop', () => feedbackService.stop());
  await attempt(
    'notificationService.shutdown',
    notificationService ? () => notificationService.shutdown() : undefined,
  );
  await attempt('voiceService.stop', () => voiceService.stop());
  await attempt(
    'mcpUiFrameServer.close',
    mcpUiFrameServer ? () => mcpUiFrameServer.close() : undefined,
  );
  await attempt(
    'consentListener.close',
    consentListener ? () => consentListener.close() : undefined,
  );
  await attempt('terminalSessions.dispose', () => terminalSessions?.dispose());
  await attempt('sshEnvironmentService.shutdown', () =>
    sshEnvironmentService?.shutdown(),
  );
  await attempt('monitoringEmitter.flush', () => monitoringEmitter?.flush());
  // #2363: git, gh and glab run detached in their own process groups (so a
  // deadline can stop what they started); without this they would outlive
  // Station. After every service that runs git has stopped.
  await attempt('git process groups', () => {
    const stopped = stopLiveGitProcessGroups();
    if (stopped > 0) logger.info('Stopped git process groups', { stopped });
  });
  if (configLoader) {
    await attempt('configLoader.dispose', () => configLoader.dispose());
  } else {
    // Recorded rather than skipped in silence: without this a caller that
    // simply forgot the parameter would lose a teardown step with no compile
    // error and no trace of it ever having been expected. It does not
    // separate that caller from a deliberate handover, and cannot.
    //
    // "here", not "was not run": the only production caller omits this
    // parameter and USUALLY disposes its loader moments later, so a line
    // claiming the step did not run would assert something untrue on most
    // real emissions — not all, because that dispose is itself conditional
    // on the adoption window settling and is deliberately skipped when the
    // budget expires, which pairs this line with the expiry warning a few
    // seconds later. Either way the claim is not this function's to make.
    // What it can derive is that it was given no target.
    //
    // The message says only what is observable here. A deliberate handover
    // and an omission look identical from inside this function — the
    // parameter is absent, and that is all it knows — so calling it
    // "delegated" would tell the very reader this line exists for exactly the
    // wrong thing.
    logger.info('Shutdown step had no target here', {
      step: 'configLoader.dispose',
    });
  }

  if (failures.length > 0) {
    logger.error('Shutdown completed with errors', {
      failureCount: failures.length,
    });
    throw new AggregateError(
      failures,
      `Station Runtime shutdown failed in ${failures.length} cleanup step${failures.length === 1 ? '' : 's'}`,
    );
  }

  logger.info('Shutdown complete');
}
