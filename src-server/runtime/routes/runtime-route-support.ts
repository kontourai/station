import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { ACPStatus } from '@kontourai/station-contracts/acp';
import {
  isStationAgentIdentity,
  parseEngineId,
} from '@kontourai/station-contracts/agent-identity';
import type { IPullRequestProvider } from '@kontourai/station-contracts/pull-request-provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { SCHEDULER_TOOL_NOT_ALLOWED_CODE } from '@kontourai/station-contracts/scheduler';
import type { HomeRecoveryDisclosure } from '@kontourai/station-contracts/system-status';
import { readStationHomeRecovery } from '@kontourai/station-shared/station-home-archive';
import {
  servesConnectionRoutes,
  servesWebPushNotifications,
} from '../../capabilities/station-capability-flags.js';
import { getNotificationProviders } from '../../providers/registries/registry.js';
import {
  isHonestlyAvailableConnectedAgent,
  runtimeConnectionSummary,
} from '../../routes/agents/enriched-agents.js';
import { listUnconnectedACPRegistryEntries } from '../../routes/connections/acp.js';
import { getCachedUser } from '../../routes/system/auth.js';
import { readBootHistory } from '../../routes/system/boot-history.js';
import {
  createStatusDiscoveryCache,
  type StatusDiscovery,
} from '../../routes/system/system-status-routes.js';
import { isManagedEngineRefusal } from '../../security/managed-engine-limits.js';
import { runAsStationServer } from '../../security/station-server-scope.js';
import { engineSignInAfterRefusal } from '../../services/acp/engine-auth-status.js';
import { runtimeAgentKey } from '../../services/agents/runtime-agent-identity.js';
import {
  ApprovalInboxNotificationProvider,
  unattendedSessionTitleResolver,
  wireApprovalInboxNotifications,
} from '../../services/approvals/approval-inbox.js';
import {
  createAutomationLedger,
  SharedAutomationLedger,
} from '../../services/automation/automation-ledger.js';
import { AutomationStore } from '../../services/automation/automation-store.js';
import { composeGitHubAutomationObservation } from '../../services/automation/github-poll.js';
import { IsolatedRepairController } from '../../services/automation/repair-controller.js';
import { lanDiscoveryFor } from '../../services/connections/lan-discovery.js';
import { createStationRoutesResolver } from '../../services/connections/station-routes.js';
import {
  remainingStartMs,
  startDeadline,
} from '../../services/execution-target/start-deadline.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import {
  booleanSettingSwitch,
  keepRetiredPreviewSetting,
} from '../../services/feature-previews/retired-preview-choices.js';
import type { FlowRunService } from '../../services/flow/flow-run-service.js';
import {
  type FlowRunProject,
  listStoppedFlowRuns,
} from '../../services/flow/stopped-flow-runs.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import { createEnvironmentRuntimeResourcePostureProbe } from '../../services/infra/resource-posture.js';
import { createServerLogReader } from '../../services/infra/server-log-reader.js';
import {
  resolvePushGatewayConfig,
  wireAgentActivityPublisher,
} from '../../services/notifications/agent-activity-publisher.js';
import type {
  FocusSource,
  InAppLiveness,
} from '../../services/notifications/delivery/router.js';
import { getsNotificationPushes } from '../../services/notifications/native-push-registration-store.js';
import { createNativePushSendFloor } from '../../services/notifications/native-push-send-floor.js';
import { NotificationService } from '../../services/notifications/notification-service.js';
import { registerPluginNotificationProviders } from '../../services/notifications/plugin-notification-providers.js';
import { PushSigningKeyStore } from '../../services/notifications/push-signing-key-store.js';
import { VapidKeyService } from '../../services/notifications/vapid-key-service.js';
import { WebPushService } from '../../services/notifications/web-push-service.js';
import {
  FileConversationAcknowledgementStore,
  ownerDevicePredicate,
} from '../../services/orchestration/conversation-acknowledgement-store.js';
import { ConversationWorkStateStore } from '../../services/orchestration/conversation-work-state-store.js';
import type { CoordinatorWakeDelivery } from '../../services/orchestration/coordinator-session.js';
import {
  createFileFinishedAlertEpisodeStore,
  FinishedAlertEpisodes,
} from '../../services/orchestration/finished-alert-episodes.js';
import { UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION } from '../../services/orchestration/session-owner-attribution.js';
import { notificationChatTitle } from '../../services/orchestration/session-sender-identity.js';
import { createTaskLeadReader } from '../../services/orchestration/task-question-wake.js';
import type { ThreadInboxDelivery } from '../../services/orchestration/thread-inbox.js';
import {
  wireInternalStopRedispatchFailureNotifications,
  wireTurnCompletionNotifications,
} from '../../services/orchestration/turn-completion-notifications.js';
import { PluginLifecycleProposalService } from '../../services/plugins/plugin-lifecycle-proposals.js';
import { ToolLibraryService } from '../../services/plugins/tool-library-service.js';
import { sharedUntrustedContentLedger } from '../../services/plugins/untrusted-content-policy.js';
import { FileAttentionCountingStore } from '../../services/projects/attention-counting-store.js';
import {
  AttentionProjectionService,
  type PausedGateReviewAggregate,
} from '../../services/projects/attention-projection.js';
import { FileAttentionSnoozeStore } from '../../services/projects/attention-snooze-store.js';
import { PersonalSnoozes } from '../../services/projects/personal-snoozes.js';
import { defaultedProjectWorkingDirectory } from '../../services/projects/project-service.js';
import type {
  InterruptedRunFollower,
  ScheduledProjectHold,
  ScheduledProjectRunner,
  ScheduledTurnAdapter,
} from '../../services/scheduling/builtin-scheduler.js';
import { MonitorTaskTurnSupervisor } from '../../services/scheduling/monitor-task-supervisor.js';
import type { ScheduledConversationRunner } from '../../services/scheduling/scheduled-conversation-runs.js';
import { SchedulerService } from '../../services/scheduling/scheduler-service.js';
import { unallowedToolMessage } from '../../services/scheduling/unallowed-tool-words.js';
import { DevicePairingNotificationProvider } from '../../services/ssh/device-pairing-notifications.js';
import { publicIngressOriginResolver } from '../../services/tailscale/public-ingress-origin.js';
import { GhGitHubFollowUpReader } from '../../services/work-item-providers/github-follow-up-reader.js';
import { composeTaskFollowUpPoller } from '../../services/work-item-providers/task-follow-up-poller.js';
import {
  TaskFollowUpWake,
  type TaskFollowUpWakePorts,
} from '../../services/work-item-providers/task-follow-up-wake.js';
import { stationSetupRequirementProbeOutcomes } from '../../telemetry/metrics.js';
import { resolveTaskDispatchAgentStart } from '../../tools/station-control-delegation.js';
import { withinDeadline } from '../../utils/bounded-async.js';
import { errorMessage } from '../../utils/error-message.js';
import { expandTilde } from '../../utils/paths.js';
import { isExternalEngineBoundAgent } from '../agents/agent-engine-classification.js';
import {
  runWithUnattendedPrincipal,
  unallowedCallOf,
} from '../agents/unattended-principal-context.js';
import { createAutomationActionsRuntime } from '../automation-actions-runtime.js';
import { isHostedTenantExecutionRequired } from '../bootstrap/runtime-tenant-context.js';
import { canUseTaskSource } from '../context-efficiency-runtime.js';
import {
  createStationControlCallerRecordResolver,
  stationControlCallerRecordSources,
} from '../mcp/station-control-caller.js';
import { openNativeStationControlRequestRun } from '../mcp/station-control-native-tools.js';
import { waitForAgentConfiguration } from '../plugins/agent-configuration-ready.js';
import { RuntimeConfigurationConflictError } from '../plugins/runtime-configuration-lease.js';
import {
  createStationEngineAvailabilityReader,
  resolveManagedChatBinding,
} from '../plugins/runtime-provider-resolution.js';
import { createAgentActivitySessionReader } from './agent-activity-session-reader.js';
import { configureGitHubWatches } from './github-watch-composition.js';
import { wireNotificationDelivery } from './notification-delivery-wiring.js';
import type { PullRequestFeedbackRuntime } from './runtime-pull-request-feedback.js';
import type { ConfigureRuntimeRoutesContext } from './runtime-routes.js';
import { composeSteppedEngine } from './stepped-engine-composition.js';

const WEB_PUSH_FALLBACK_SUBJECT = 'mailto:push@station.local';

/**
 * The one production Adapter from a scheduler receipt to a runtime agent.
 * The scheduler owns its opaque job/run identity; this Adapter carries it in
 * the runtime's private invocation context rather than accepting caller
 * supplied unattended authority.
 */
/**
 * #2377 slice D: a personal Station has one person, its operator: not
 * hosted, and no other people's accounts (local accounts or deployment
 * authentication). Only there is an ownerless job the operator's.
 */
export function isPersonalStation(
  context: Pick<
    ConfigureRuntimeRoutesContext,
    'localAccounts' | 'deploymentAuthentication'
  >,
): boolean {
  return (
    !isHostedTenantExecutionRequired() &&
    !context.localAccounts &&
    !context.deploymentAuthentication
  );
}

/** What a run of a job with no recorded owner tells the model (#2377 slice D). */
export const JOB_OWNER_NEEDED_MODEL_NOTE =
  'Station tools are unavailable for this run: this scheduled job has no recorded owner. Do not call Station tools.';

export function createScheduledTurnAdapter(
  activeAgents: ReadonlyMap<
    string,
    {
      generateText(
        prompt: string,
        options?: unknown,
      ): Promise<{ text?: string }>;
    }
  >,
  /** Throws while the Agent is held (#6397). */
  assertMayWork: (agentSlug: string) => void,
  runtime?: Pick<
    ConfigureRuntimeRoutesContext,
    'buildRuntimeContext' | 'getAgentConfigurationRevision'
  >,
): ScheduledTurnAdapter {
  return {
    invoke: async ({ agentSlug, prompt, principal, signal, receipt }) => {
      if (signal.aborted) {
        return {
          kind: 'definitely-not-invoked' as const,
          error: 'Scheduler invocation was cancelled before dispatch',
        };
      }
      const resolvedSlug = runtimeAgentKey(agentSlug);
      if (runtime) {
        try {
          await waitForAgentConfiguration(
            runtime.buildRuntimeContext(),
            resolvedSlug,
            signal,
            startDeadline(),
          );
          signal.throwIfAborted();
          if (runtime.getAgentConfigurationRevision() === null)
            throw new RuntimeConfigurationConflictError();
        } catch (error) {
          return {
            kind: 'definitely-not-invoked' as const,
            error: errorMessage(error),
          };
        }
      }
      const agent = activeAgents.get(resolvedSlug);
      if (!agent) {
        return {
          kind: 'definitely-not-invoked' as const,
          error: `Agent '${resolvedSlug}' not found`,
        };
      }
      // This turn never crosses the orchestration's turn admission.
      try {
        assertMayWork(agentSlug);
      } catch (error) {
        return {
          kind: 'definitely-not-invoked' as const,
          error: errorMessage(error),
        };
      }
      // #2377 slice D: a run acts for the job's recorded owner, through its
      // own in-process station-control caller. A job with no owner (one
      // created before owners were recorded, on a shared or hosted Station)
      // gets no caller, and the model is told it has no Station tools.
      const owner = receipt.job.createdBy;
      const run = owner
        ? openNativeStationControlRequestRun({
            principalId: owner.userId,
            // RD-1: the standing of the device that created the job.
            narrowed: owner.standing === 'narrowed',
          })
        : undefined;
      const generate = () =>
        agent.generateText(
          owner ? prompt : `${JOB_OWNER_NEEDED_MODEL_NOTE}\n\n${prompt}`,
          { signal },
        );
      try {
        return await runWithUnattendedPrincipal(
          { kind: 'scheduled-job', jobId: principal.jobId },
          principal.runId,
          async () => {
            try {
              const result = await (run ? run.run(generate) : generate());
              return { kind: 'completed' as const, output: result.text ?? '' };
            } catch (error) {
              const call = unallowedCallOf(error);
              if (!call) throw error;
              // Refused before the tool ran, so this is no open question.
              return {
                kind: 'failed' as const,
                error: unallowedToolMessage(call),
                failureCode: SCHEDULER_TOOL_NOT_ALLOWED_CODE,
              };
            }
          },
        );
      } catch (error) {
        // #4515: refused by the managed policy before the model was called.
        if (isManagedEngineRefusal(error))
          return {
            kind: 'definitely-not-invoked' as const,
            error: errorMessage(error),
          };
        return {
          kind: 'indeterminate' as const,
          error:
            error instanceof Error ? error.message : 'Scheduler agent failed',
        };
      } finally {
        await run?.close();
      }
    },
  };
}

/**
 * VAPID subject: the RFC 8292 contact the push service can reach if it needs
 * to reach Station's operator about abuse. An https origin is preferred when
 * one is configured (the same ALLOWED_ORIGINS remote/tailnet origin used for
 * runtime CORS); otherwise a mailto fallback, which every push service also
 * accepts. NOT_VERIFIED: acceptance of the mailto fallback by every provider
 * is unconfirmed — revisit if a provider rejects it.
 */
function resolveWebPushSubject(): string {
  const httpsOrigin = (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .find((origin) => origin.startsWith('https://'));
  return httpsOrigin ?? WEB_PUSH_FALLBACK_SUBJECT;
}

const statusDiscoveries = new WeakMap<object, StatusDiscovery>();

/**
 * The runtime's one engine discovery. The status route reads it and the
 * registry re-check asks it to look again, so the two share its scan and never
 * run two. The capabilities probe builds these deps again; it gets the same one.
 */
function runtimeStatusDiscovery(
  context: ConfigureRuntimeRoutesContext,
): StatusDiscovery {
  let discovery = statusDiscoveries.get(context);
  if (!discovery) {
    discovery = createStatusDiscoveryCache(
      createRuntimeSystemRouteDepsWithoutDiscovery(context),
    );
    statusDiscoveries.set(context, discovery);
  }
  return discovery;
}

export function createRuntimeSystemRouteDeps(
  context: ConfigureRuntimeRoutesContext,
) {
  return {
    ...createRuntimeSystemRouteDepsWithoutDiscovery(context),
    discovery: runtimeStatusDiscovery(context),
  };
}

function createRuntimeSystemRouteDepsWithoutDiscovery(
  context: ConfigureRuntimeRoutesContext,
) {
  return {
    // #4522: the update routes enforce the managed policy's update limit.
    managedUpdates: context.managedPolicy?.document.limits?.updates ?? null,
    getHomeRecovery: (): HomeRecoveryDisclosure => {
      const result = readStationHomeRecovery(
        context.configLoader.getProjectHomeDir(),
      );
      return result.kind === 'recovered'
        ? {
            kind: 'recovered-from-copy',
            recoveryId: result.recovery.recoveryId,
            snapshotCreatedAt: result.recovery.snapshotCreatedAt,
            authorityTransferred: false,
          }
        : result;
    },
    getBootHistory: () =>
      readBootHistory(
        createServerLogReader({
          directory: `${context.configLoader.getProjectHomeDir()}/logs/server`,
        }),
        Number(process.env.STATION_PROCESS_STARTED_AT ?? Date.now()),
      ),
    getACPStatus: () => {
      const status = context.acpBridge.getStatus();
      return {
        connected: status.connections.some(
          (connection: any) => connection.status === ACPStatus.AVAILABLE,
        ),
        connections: status.connections,
      };
    },
    listProviderConnections: () => {
      // Review H1: one derivation. `ConnectionService` owns the bound check
      // receipts, and chat readiness / the setup recommendation read them
      // here rather than each re-deriving an optimistic answer.
      const gated = context.connectionService.checkGatedModelConnectionIds();
      return context.providerService
        .listProviderConnections()
        .map((connection) => ({
          id: connection.id,
          type: connection.type,
          enabled: connection.enabled,
          capabilities: connection.capabilities,
          ...(gated.has(connection.id) ? { checkGated: true } : {}),
        }));
    },
    isManagedChatReady: () => context.activeAgents.has('default'),
    // Delta review H2: WHICH connection the managed engine would select for
    // the default agent, using the selection resolver itself rather than a
    // second guess.
    //
    // Delta2 review H2: through `getLiveAppConfig()`, not `context.appConfig`.
    // That field is the route-construction snapshot; changing the default
    // model connection replaces the runtime's own `appConfig` and rebuilds the
    // default agent, and status has to follow the agent that now exists rather
    // than keep answering for the one that booted.
    resolveManagedChatBinding: () =>
      resolveManagedChatBinding(
        { execution: context.agentMetadataMap.get('default')?.execution },
        {
          appConfig: context.getLiveAppConfig(),
          listProviderConnections: () =>
            context.providerService.listProviderConnections(),
        },
      ),
    checkOllamaAvailability: context.checkOllamaAvailability,
    // Also live: `defaultModel` and `region` are settings a user can change
    // while Station runs, and a status route reporting the boot-time values
    // would contradict the runtime that has already adopted the new ones.
    getAppConfig: () => context.getLiveAppConfig(),
    // station#3677 review MED 4: the runtime's own consent availability for
    // the `/api/system/instance` self-report — live, so a listener that
    // failed to bind reads unavailable no matter what answers its port.
    getConsentAvailability: () => {
      const state = context.consentChannel.state();
      return state.status === 'listening'
        ? { status: 'listening' as const, port: state.port }
        : { status: 'unavailable' as const };
    },
    // Live, not the boot-time `context.appConfig` snapshot — and deliberately
    // the SAME call `enriched-agents.ts` uses to decide whether to manufacture
    // a selectable agent, so chat readiness and agent availability cannot
    // disagree (station#1194).
    listEngineConnectionStates: (signal?: AbortSignal) =>
      context.connectionService.listEngineConnectionStates(signal),
    listUnconnectedACPRegistryEntries: () =>
      listUnconnectedACPRegistryEntries(context.configLoader),
    eventBus: context.eventBus,
    appConfig: context.appConfig,
    ...(resolveRuntimeConnectionRoutesEnabled()
      ? {
          resolveStationRoutes: createStationRoutesResolver({
            publication: () => context.consentChannel?.publication,
            boundAddress: () =>
              lanDiscoveryFor(context.configLoader).boundAddress(),
            networkInterfaces,
            servedOrigins: () =>
              context.consentChannel.publication
                ? Promise.resolve(context.consentChannel.publication.appOrigins)
                : publicIngressOriginResolver(context.port).resolveOwned(),
            magicDnsHost: () =>
              publicIngressOriginResolver(context.port).magicDnsHost(),
            environmentId: async () =>
              (await context.environmentSecurityService.getPublicHandshake())
                .environmentId,
          }),
        }
      : {}),
    port: context.port,
    host: context.host,
    publicOrigins: (process.env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    skillService: context.skillService,
    resourcePosture:
      context.resourcePosture ?? createEnvironmentRuntimeResourcePostureProbe(),
    // #1244: the terminal surface's live PTY capability, so a Station whose
    // node-pty never built reports a specific degraded reason on the same
    // readiness record that carries chat/runtime/acp.
    probeTerminalCapability: async () =>
      (await context.ptyAdapter.probeCapability?.()) ?? { state: 'available' },
  };
}

/**
 * Ceiling on how long a setup-requirement observation is reused across
 * `/api/attention` reads. The inbox polls every 10s, and each read costs an
 * agent-directory listing plus a spec read for every candidate up to the first
 * Station-engine one — N spec reads, not one, since an external-engine binding
 * is only visible in the spec — plus the provider-connection list. The
 * projection bounds `readSessionFlowRun` the same way and for the same reason.
 * Short enough that configuring a connection clears the item within one poll.
 */
const STATION_SETUP_REQUIREMENT_CACHE_TTL_MS = 5_000;

/**
 * Reuses a setup-requirement observation for {@link
 * STATION_SETUP_REQUIREMENT_CACHE_TTL_MS}. Concurrent reads share one
 * in-flight read rather than each starting their own.
 */
export function memoizeStationSetupRequirement<T>(
  read: () => Promise<T>,
  ttlMs: number = STATION_SETUP_REQUIREMENT_CACHE_TTL_MS,
  now: () => number = Date.now,
): () => Promise<T> {
  let cached: { at: number; value: Promise<T> } | undefined;
  return () => {
    const observedAt = now();
    if (cached && observedAt - cached.at < ttlMs) return cached.value;
    const value = read();
    cached = { at: observedAt, value };
    // A read that rejected must not be cached as an answer.
    void value.catch(() => {
      if (cached?.value === value) cached = undefined;
    });
    return value;
  };
}

/** The built-in Station Agent's public identity (`agent-service.ts`). */
const BUILTIN_STATION_AGENT_SLUG = 'station';

/**
 * #1536 D8: the one thing standing between this Station and a working chat on
 * its own engine, or `null` when nothing is.
 *
 * `createStationEngineAvailabilityReader` is the authority — the same function
 * with the same inputs the agents route reads for
 * `available: false`/`unavailableReason` — so the attention item's body is the
 * picker's sentence rather than a second wording of the same requirement, and
 * the two cannot disagree about which app config they read. An agent
 * bound to an EXTERNAL engine has no managed-model concept, so it is skipped:
 * asking a model-resolution probe about Claude Code reports a working Agent as
 * broken (the `deriveAgentCatalog` lesson).
 *
 * #4388 (deliberate reversal of #1536 D8 for this one Agent): the built-in
 * Station Agent is optional. A fresh home whose chats run on Claude Code or
 * Codex never asked for it, so its missing model connection is informational
 * — the Agents page and the picker's disabled row already say "Not set up" —
 * and is not attention: it raised a bell badge and "Needs attention" that no
 * working chat would ever clear, while Station details said "No notices". An
 * Agent the person authored on Station's own engine still projects, because
 * they did ask for it.
 */
type StationSetupRequirement = {
  agentSlug: string;
  agentName: string;
  reason: string;
};

/**
 * One owner's setup-requirement probe. It answers exactly as
 * {@link readStationSetupRequirement}, and additionally remembers the last
 * failure it reported (#4995): `/api/attention` polls this every few seconds,
 * so a probe that cannot answer for the same reason on every poll used to
 * write the same warning ~240 times a morning. It now warns once per change
 * of failure identity (the error message) and logs once when reads recover.
 * The state lives in this closure, owned by whoever composed the probe — the
 * runtime support services — never in module scope.
 */
export function createStationSetupRequirementProbe(
  context: ConfigureRuntimeRoutesContext,
): () => Promise<StationSetupRequirement | null> {
  let reportedFailure: string | undefined;
  return async () => {
    let requirement: StationSetupRequirement | null;
    try {
      requirement = await deriveStationSetupRequirement(context);
    } catch (error) {
      const failure = errorMessage(error);
      stationSetupRequirementProbeOutcomes.add(1, { outcome: 'failed' });
      if (failure !== reportedFailure) {
        reportedFailure = failure;
        // A read that could not answer is not a claim that setup is
        // incomplete.
        context.logger.warn('Station setup requirement probe failed', {
          error: failure,
        });
      }
      return null;
    }
    stationSetupRequirementProbeOutcomes.add(1, {
      outcome: requirement ? 'blocked' : 'ready',
    });
    if (reportedFailure !== undefined) {
      context.logger.info('Station setup requirement probe recovered', {
        previousError: reportedFailure,
      });
      reportedFailure = undefined;
    }
    return requirement;
  };
}

/**
 * A single, stateless probe read. Long-lived callers compose
 * {@link createStationSetupRequirementProbe} instead so a repeating failure is
 * reported once.
 */
export async function readStationSetupRequirement(
  context: ConfigureRuntimeRoutesContext,
): Promise<StationSetupRequirement | null> {
  return createStationSetupRequirementProbe(context)();
}

/**
 * Whether the Agent Starter Work would run on can start now. A Station-engine
 * Agent is asked the one availability reader every surface asks, so an Agent
 * bound to a connection that cannot run reads as unavailable with the same
 * sentence the relay refuses its turn with.
 */
export async function checkStarterAgentReadiness(
  context: ConfigureRuntimeRoutesContext,
  requestedAgentId?: string,
) {
  const agents = await context.agentService.listAgents();
  const agentId =
    requestedAgentId ??
    agents.map((agent) => agent.slug).find((slug) => slug === 'station') ??
    agents[0]?.slug;
  if (!agentId)
    return {
      state: 'unavailable' as const,
      reason:
        'No ready Agent is available. Choose an Agent before starting Starter Work.',
    };
  try {
    const spec = await context.agentService.getAgent(agentId);
    const managed = createStationEngineAvailabilityReader(context)(spec);
    if (managed) return { state: 'unavailable' as const, reason: managed };
    if (!spec.execution?.agentConnectionId)
      return { state: 'ready' as const, agentId };
    const connections = new Map(
      (
        await context.connectionService.listRuntimeConnections({
          only: spec.execution.agentConnectionId,
          includeModelCatalog: false,
          includeCommands: false,
        })
      ).map((connection) => [
        connection.id,
        runtimeConnectionSummary({ ...connection, parseEngineId }),
      ]),
    );
    return isHonestlyAvailableConnectedAgent(spec, connections)
      ? { state: 'ready' as const, agentId }
      : {
          state: 'deferred' as const,
          reason: 'The selected Agent engine is still becoming ready.',
        };
  } catch {
    return {
      state: 'unavailable' as const,
      reason: 'The selected Agent is unavailable.',
    };
  }
}

/**
 * The Agent record an execution target is admitted against: a Station-engine
 * Agent that cannot run is marked unavailable with the reader's reason, which
 * `resolveExecutionTarget` refuses with. An Agent bound to an engine is judged
 * by that engine, not by a model connection.
 */
export async function readExecutionTargetAgent(
  context: ConfigureRuntimeRoutesContext,
  id: string,
) {
  const assistant = isStationAgentIdentity(id);
  if (
    assistant &&
    context.builtinEngineUndecided?.() &&
    context.settleBuiltinEngine
  ) {
    const left = remainingStartMs();
    if (left)
      await withinDeadline(
        context.settleBuiltinEngine(),
        left,
        () => undefined,
      );
  }
  const spec = await context.agentService.getAgent(id);
  if (assistant && context.builtinEngineUndecided?.())
    return { ...spec, readiness: 'checking' as const };
  const unavailable = spec.execution?.agentConnectionId
    ? null
    : createStationEngineAvailabilityReader(context)(spec);
  return {
    ...spec,
    ...(unavailable
      ? { available: false, unavailableReason: unavailable }
      : {}),
  };
}

async function deriveStationSetupRequirement(
  context: ConfigureRuntimeRoutesContext,
): Promise<StationSetupRequirement | null> {
  const agents = await context.agentService.listAgents();
  // Review L4: the subject has to be DETERMINISTIC — the item's id embeds
  // this slug, and its first-observed timestamp is keyed by it, so a subject
  // that varied with store order would re-mint the row. And taking
  // `agents[0]` unconditionally silenced the notice whenever the agent that
  // happened to sort first was external-engine bound, even with a blocked
  // Station-engine agent right behind it. The first Station-engine
  // candidate by slug, never the optional built-in Agent (#4388).
  const candidates = [...agents]
    .filter((agent) => agent.slug !== BUILTIN_STATION_AGENT_SLUG)
    .sort((left, right) => left.slug.localeCompare(right.slug));
  const readAvailability = createStationEngineAvailabilityReader(context);
  for (const metadata of candidates) {
    // #4995: the listing includes registry-default Agents (`claude`,
    // `muse`, …) that never have an `agent.json`. Each is an engine
    // connection, so it is external-engine bound and would be skipped below
    // anyway; reading its absent file instead failed the whole probe. Skipping
    // an absent spec keeps the order — and so the chosen subject — unchanged.
    const spec = await context.agentService.findAgent(metadata.slug);
    if (!spec || isExternalEngineBoundAgent(spec)) continue;
    const reason = readAvailability(spec);
    if (!reason) return null;
    return {
      agentSlug: metadata.slug,
      agentName: metadata.name ?? spec.name ?? metadata.slug,
      reason,
    };
  }
  return null;
}

/**
 * Whether this deployment serves Web Push, from the same predicate the public
 * handshake uses to advertise `webPushNotifications` (#4177).
 */
export function resolveRuntimeWebPushEnabled(
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  return servesWebPushNotifications({
    hosted: isHostedTenantExecutionRequired(environment),
  });
}

/**
 * Whether this deployment serves Station routes, from the same predicate the
 * public handshake uses to advertise `connectionRoutes`.
 */
export function resolveRuntimeConnectionRoutesEnabled(
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  return servesConnectionRoutes({
    hosted: isHostedTenantExecutionRequired(environment),
  });
}

export function configureRuntimeSupportServices(
  context: ConfigureRuntimeRoutesContext,
  flowRunService: Pick<
    FlowRunService,
    'decisionCount' | 'getRunConsole' | 'listRuns' | 'settleAcceptedException'
  >,
  options: {
    webPushEnabled?: boolean;
    threadInbox?: () =>
      | Pick<ThreadInboxDelivery, 'submit' | 'entry' | 'hasWaitingFollowUp'>
      | undefined;
    /** The one record of what each person has put off, shared with the routes. */
    workState?: ConversationWorkStateStore;
    /**
     * The coordinator wake, once composed (absent on a hosted Station). A
     * restart that finds a finish already written hands its record here
     * instead of re-emitting NOTIFICATION_DELIVERED (see
     * `onReplayedDelivery` in turn-completion-notifications.ts).
     */
    coordinatorWakes?: () =>
      | Pick<CoordinatorWakeDelivery, 'observeNotification'>
      | undefined;
    /**
     * Pull request agent feedback: its tick, shutdown, #4508 overlap, its
     * Needs-you items, and the notification service its notices go to.
     */
    workFollowUp?: Pick<
      import('../../services/projects/work-follow-up.js').WorkFollowUp,
      'tick'
    >;
    pullRequestFeedback?: Pick<
      PullRequestFeedbackRuntime,
      'tick' | 'close' | 'owns' | 'attentionSources' | 'bindNotifier'
    >;
    /**
     * #2064 (D4): paused Survey/Flow gate review sessions for the attention
     * projection. Injected rather than constructed here because the
     * aggregate needs the live project inventory, which the caller already
     * holds (it builds the same `SurveyFlowReviewService` the Review page
     * reads). Absent means gate-review attention is simply unavailable.
     */
    listGateReviews?: () => Promise<PausedGateReviewAggregate>;
    /** The live project inventory, for Flow runs found by their Project. */
    flowRunProjects?: () => readonly FlowRunProject[];
    /**
     * #2620: focus presence and which focused surfaces can show the in-app
     * toast. Absent: delivery treats nothing as focused (interrupt all).
     */
    focus?: FocusSource;
    inAppLiveness?: InAppLiveness;
    automationNewItemsSetting?: FeaturePreviewSelector | undefined;
    /** The `githubAutomationObservations` setting; absent on a hosted Station. */
    automationObservationsSetting?: FeaturePreviewSelector | undefined;
    /** The `githubAutomationTasks` setting; absent on a hosted Station. */
    automationTasksSetting?: FeaturePreviewSelector | undefined;
    pullRequestProviders?: () => readonly IPullRequestProvider[];
    /**
     * Runs automations that target a conversation, through its inbox.
     * Absent (hosted, or no inbox): such a job fails without invoking.
     */
    conversationRuns?: ScheduledConversationRunner;
    /** Follows runs a restart cut off to their result in their chats. */
    interruptedRuns?: InterruptedRunFollower;
    jobRefusal?: import('../../services/scheduling/builtin-scheduler.js').BuiltinSchedulerOptions['jobRefusal'];
    /** Whose automations run. Absent (hosted): everybody's. */
    jobOwnership?: import('../../services/scheduling/job-owner-hold.js').JobOwnership;
    /** #5070: runs a Project job as a Task. Absent: no Project jobs. */
    projectRuns?: ScheduledProjectRunner;
    /** #5069: which Projects hold their schedules. */
    projectHold?: ScheduledProjectHold;
  } = {},
) {
  // The hosted registry is immutable deployment configuration. Until pairing
  // records have durable tenant ownership, Web Push delivery is off by
  // default there; callers can inject the same resolved boolean when they
  // compose the public Push routes.
  const webPushEnabled =
    options.webPushEnabled ?? resolveRuntimeWebPushEnabled();
  const notificationService = new NotificationService(
    context.eventBus,
    context.configLoader.getProjectHomeDir(),
    60_000,
    {
      projectMembership: context.projectMembership,
      onAsyncDispatchError: (operation, error) =>
        context.logger.warn('Notification async adapter failed', {
          operation,
          error: errorMessage(error),
        }),
    },
  );
  // Composed before this service exists; its notices go here from now on.
  options.pullRequestFeedback?.bindNotifier(notificationService);
  // #5072: the local Project a session recorded at its start, the same
  // record station-control callers resolve, so a Project's notification
  // level reaches its turn and approval notifications.
  const resolveSessionRecord = createStationControlCallerRecordResolver(
    stationControlCallerRecordSources({
      orchestrationService: context.orchestrationService,
      getProject: (slug) => context.storageAdapter.getProject(slug),
      coordinatorEnabled: () => false,
    }),
  );
  const resolveSessionProjectId = (threadId: string) =>
    resolveSessionRecord(threadId)?.localProjectId;
  const resolveChatTitle = (threadId: string) =>
    notificationChatTitle(context.orchestrationEventStore, threadId);
  const approvalInboxProvider = new ApprovalInboxNotificationProvider({
    approvalRegistry: context.approvalRegistry,
    orchestrationService: context.orchestrationService,
    resolveSessionProjectId,
    unattendedSessionTitle: unattendedSessionTitleResolver({
      orchestration: context.orchestrationService,
      store: context.orchestrationEventStore,
      tasks: context.taskGraphService,
    }),
  });
  notificationService.addProvider(approvalInboxProvider);
  // An inbound pairing request used to surface only inside the Connections
  // modal, so a device could sit waiting with nothing telling the operator.
  // Shared with the attention projection below (#765 D5): same source, so
  // the activity notification and the needs-attention item cannot disagree
  // about which requests exist.
  const resolveDevicePairing = () => {
    try {
      return context.environmentSecurityService.devicePairing;
    } catch {
      // Environment not initialised yet; nothing is pending by definition.
      return null;
    }
  };
  notificationService.addProvider(
    new DevicePairingNotificationProvider(resolveDevicePairing),
  );
  registerPluginNotificationProviders(
    notificationService,
    getNotificationProviders(),
    context.logger,
  );
  // Why a session's "finished" alert (and its phone card's Done) must wait:
  // the service's facts plus a follow-up waiting in the conversation's inbox,
  // which the service does not own (finished-alert-hold.ts).
  const readFinishedAlertHold = (threadId: string): string[] => {
    const reasons: string[] =
      context.orchestrationService.readFinishedAlertHold(threadId);
    if (options.threadInbox?.()?.hasWaitingFollowUp(threadId))
      reasons.push('queued-follow-up');
    return reasons;
  };
  wireApprovalInboxNotifications(
    context.eventBus,
    approvalInboxProvider,
    notificationService,
    context.logger,
  );
  // station#1225: turn-completion notifications — schedules a record when a
  // turn completes/fails for a session with a reader.
  // Whether it interrupts a surface (Web Push, native alert, desktop feed)
  // is the delivery router's focus/liveness decision below, not a check on
  // whether the owner holds any open `/events` stream.
  // One record of each thread's completion episode: the listener below
  // writes it, the phone card reads it, so both send one "finished" per
  // episode, after confirmation (finished-alert-episodes.ts).
  const finishedAlertEpisodes = new FinishedAlertEpisodes();
  wireTurnCompletionNotifications(
    context.eventBus,
    context.orchestrationService,
    notificationService,
    context.logger,
    {
      resolveProjectId: resolveSessionProjectId,
      resolveChatTitle,
      readTurnFilesChanged: (threadId, turnId) =>
        context.orchestrationEventStore?.readTurnFilesChanged(threadId, turnId),
      peerTasks: {
        store: context.orchestrationEventStore,
      },
      readFinishedAlertHold,
      onReplayedDelivery: (notification) =>
        options.coordinatorWakes?.()?.observeNotification(notification),
      episodes: finishedAlertEpisodes,
      episodeStore: createFileFinishedAlertEpisodeStore(
        context.configLoader.getProjectHomeDir(),
      ),
    },
  );
  // station#3525 fix round FIX 1: the corrective half — see that function's
  // own docblock. Must be wired alongside `wireTurnCompletionNotifications`
  // or a credential-profile restart that itself fails leaves its stopped
  // turn's "needs attention" push silently swallowed with nothing to
  // deliver it.
  wireInternalStopRedispatchFailureNotifications(
    context.eventBus,
    context.orchestrationService,
    notificationService,
    context.logger,
    { resolveProjectId: resolveSessionProjectId, resolveChatTitle },
  );
  notificationService.dispatch('service-start', () =>
    notificationService.start(),
  );
  const monitorTurns = new MonitorTaskTurnSupervisor({
    eventBus: context.eventBus,
    registerTurnAdmission: (admission) =>
      context.orchestrationService.registerTurnAdmission(admission),
    interruptTurn: (sessionId) =>
      context.orchestrationService.interruptTurn(sessionId),
    listEvents: (sessionId) =>
      (context.orchestrationEventStore?.listEvents(sessionId) ?? []).map(
        (event) => event.payload,
      ),
  });
  const integrationSecretResolver = context.secretBindingAdministration;
  // Observe-only Automation intake (epic #3439, S2): `github-poll` sources
  // ride the scheduler's tick through the external monitor's transport. One
  // lazily opened ledger serves the poller and the read route.
  const automationHome = context.configLoader.getProjectHomeDir();
  const automationLedger = new SharedAutomationLedger(
    () =>
      createAutomationLedger({ directory: join(automationHome, 'automation') }),
    () => existsSync(join(automationHome, 'automation', 'automation.sqlite')),
  );
  // Resolves a rule's or grant's Project slug to its id on read and write.
  const automationStore = new AutomationStore(
    automationHome,
    undefined,
    context.projectService,
  );
  // #4508: Task tracker follow-ups ride the same tick, behind the
  // `taskTrackerFollowUps` setting (default off), read at each poll and
  // wake; the store is the runtime's, shared with Task briefs.
  const taskFollowUps = context.taskFollowUps;
  // The lead wake (decision 2) needs the durable event store's lead reader
  // and the conversation inbox; without them follow-ups are recorded only.
  const followUpEventStore = context.orchestrationEventStore;
  let taskFollowUpWake: TaskFollowUpWake | undefined;
  const taskFollowUpPoller = taskFollowUps
    ? composeTaskFollowUpPoller(isHostedTenantExecutionRequired(), {
        enabled: () =>
          context.configLoader.readAppConfigSync().taskTrackerFollowUps ===
          true,
        store: () => taskFollowUps.forWrite(),
        tasks: context.taskGraphService,
        reader: new GhGitHubFollowUpReader(),
        wake: () => taskFollowUpWake,
        logger: context.logger,
      })
    : undefined;
  // Graduated 2026-12-21 into the setting. Settings shows the setting only
  // beside this entry, which mirrors it where the poller is composed.
  if (taskFollowUpPoller)
    context.featurePreviews.keepGraduated({
      id: 'task-tracker-follow-ups',
      label: 'Task tracker follow-ups',
      description:
        'Now a Station setting in Settings → Agent runs. This switch can no longer be changed.',
      enabled: () => taskFollowUpPoller.enabled(),
    });
  if (taskFollowUps && taskFollowUpPoller && followUpEventStore)
    taskFollowUpWake = new TaskFollowUpWake({
      store: () => taskFollowUps.forRead(),
      enabled: () => taskFollowUpPoller.enabled(),
      readTask: (taskId) => context.taskGraphService.readTaskView(taskId),
      readLead: createTaskLeadReader({
        eventStore: followUpEventStore,
        service: context.orchestrationService,
      }),
      conversationOf: (sessionId) =>
        followUpEventStore.conversationForSession(sessionId)?.conversationId ??
        sessionId,
      // The question wake's own re-check, with execute authority.
      mayReadTask: (task, owner) =>
        canUseTaskSource(context, task, owner, true),
      forgeFeedbackOwned: (itemRef, kind) =>
        options.pullRequestFeedback?.owns(itemRef, kind) === true,
      get submit(): TaskFollowUpWakePorts['submit'] {
        const inbox = options.threadInbox?.();
        return inbox ? (input) => inbox.submit(input) : undefined;
      },
      logger: context.logger,
    });
  const automationObservation = composeGitHubAutomationObservation(
    context.configLoader,
    isHostedTenantExecutionRequired(),
    {
      store: automationStore,
      newItemsSetting: options.automationNewItemsSetting,
      ledger: automationLedger,
      integrationSecretResolver,
      logger: context.logger,
    },
  );
  const automationActions =
    !isHostedTenantExecutionRequired() && context.orchestrationEventStore
      ? createAutomationActionsRuntime({
          hosted: false,
          // Rules and rules in steps share the one default-off setting.
          tasksSetting: booleanSettingSwitch(
            context.configLoader,
            'githubAutomationTasks',
          ),
          stepsSetting: booleanSettingSwitch(
            context.configLoader,
            'githubAutomationTasks',
          ),
          newItemsSetting: options.automationNewItemsSetting,
          projectMembership: context.projectMembership,
          untrustedMarks: () => sharedUntrustedContentLedger.durableMarks,
          store: automationStore,
          projects: context.projectService,
          // The dispatch's own start resolution, for a rule's preflight.
          checkAgentStart: (input) =>
            runAsStationServer(() =>
              resolveTaskDispatchAgentStart(
                input,
                context.orchestrationService,
              ),
            ),
          steppedEngine: composeSteppedEngine(context),
          ledger: () => automationLedger.get(),
          existingLedger: () => automationLedger.getExisting(),
          taskGraph: context.taskGraphService,
          taskDispatcher: context.taskDispatcher,
          orchestration: context.orchestrationService,
          eventStore: context.orchestrationEventStore,
          eventBus: context.eventBus,
          inbox: () => options.threadInbox?.(),
          logger: context.logger,
        })
      : undefined;
  const {
    reactiveWatches,
    githubWebhookIntake,
    unsubscribeReactiveWatchFlush,
  } = configureGitHubWatches(
    context,
    options,
    automationStore,
    automationLedger,
    () => {
      void automationActions?.tick();
    },
  );
  // The default-off `isolatedGitHubRepairs` setting replaced its preview. Its
  // generation advances with each observed change, so turning it off and on
  // again ends every unused publication grant.
  const repairSetting = booleanSettingSwitch(
    context.configLoader,
    'isolatedGitHubRepairs',
  );
  const isolatedRepairs = isHostedTenantExecutionRequired()
    ? undefined
    : new IsolatedRepairController({
        home: automationHome,
        enabled: () => repairSetting.enabled(),
        generation: () => repairSetting.generation(),
        policy: automationStore,
        ledger: () => automationLedger.get(),
        tasks: context.taskGraphService,
        projects: context.projectService,
        projectRoot: (id) => {
          const project = context.projectService
            .listProjects()
            .find((p) => p.id === id);
          if (!project) return undefined;
          const config = context.projectService.getProject(project.slug);
          return config.workingDirectory
            ? expandTilde(config.workingDirectory)
            : defaultedProjectWorkingDirectory(project.slug, automationHome);
        },
        isAgentCurrent: async (id) =>
          (await context.agentService.listAgents()).some(
            (agent) => agent.slug === id,
          ),
        logger: context.logger,
        ...(context.listenerAdmission
          ? { listenerAdmission: context.listenerAdmission }
          : {}),
      });
  if (isolatedRepairs)
    keepRetiredPreviewSetting(
      context.featurePreviews,
      {
        id: 'isolated-github-repairs',
        label: 'Isolated GitHub repairs',
        settingsPlace: 'Agent runs',
      },
      () => repairSetting.enabled(),
    );
  const schedulerService = new SchedulerService({
    logger: context.logger,
    chatDeleted: (conversationId) =>
      context.orchestrationEventStore?.conversationDeletions.isDeleted(
        conversationId,
      ) === true,
    builtin: {
      notificationService,
      jobRefusal: options.jobRefusal,
      ...(options.interruptedRuns
        ? { interruptedRuns: options.interruptedRuns }
        : {}),
      ...(options.jobOwnership ? { jobOwnership: options.jobOwnership } : {}),
      turnAdapter: createScheduledTurnAdapter(
        context.activeAgents,
        (slug) => context.agentService.assertMayWork(slug),
        context,
      ),
      // #2377 slice D: only a personal Station's older ownerless jobs are
      // the operator's; a shared or hosted Station never guesses an owner.
      ...(isPersonalStation(context)
        ? { personalJobOwner: { userId: LOCAL_OPERATOR_PRINCIPAL_ID } }
        : {}),
      ...(options.conversationRuns
        ? { conversationRuns: options.conversationRuns }
        : {}),
      ...(options.projectRuns ? { projectRuns: options.projectRuns } : {}),
      ...(options.projectHold ? { projectHold: options.projectHold } : {}),
      integrationSecretResolver,
      automationPoller: {
        async poll(input) {
          // #4508: started, never awaited. Follow-ups keep their own single
          // flight and deadline, so slow GitHub reads cannot hold up the
          // observation, actions and repairs below.
          taskFollowUpPoller?.tick(input);
          options.pullRequestFeedback?.tick(input);
          void options.workFollowUp
            ?.tick(input.now, input.signal, notificationService)
            .catch(() => context.logger.warn('Work map notification failed'));
          await automationObservation.poller?.poll(input);
          if (!input.signal.aborted) await reactiveWatches?.flushPendingWakes();
          if (!input.signal.aborted) await automationActions?.tick();
          if (!input.signal.aborted) await isolatedRepairs?.tick();
        },
        async close() {
          unsubscribeReactiveWatchFlush?.();
          await taskFollowUpPoller?.close();
          await options.pullRequestFeedback?.close();
          taskFollowUps?.close();
          await isolatedRepairs?.close();
          automationActions?.close();
          githubWebhookIntake?.close();
          reactiveWatches?.close();
          automationObservation.poller?.close();
          automationLedger.close();
        },
      },
      onActionableMonitor: async (input) => {
        const author = {
          kind: 'automation',
          automation: `job:${input.jobId}`,
          name: input.jobLabel,
        } as const;
        const task = await context.taskGraphService
          .by(author)
          .createTaskIdempotent(
            {
              projectId: input.projectId,
              title: `Review ready: ${input.jobLabel}`,
              description: input.prompt,
              agentId: input.agentId,
              createdBy: 'external-monitor',
            },
            'external-monitor',
            `${input.jobId}:${input.fingerprint}`,
          );
        const dispatched = await runWithUnattendedPrincipal(
          input.principal,
          input.principal.runId,
          () =>
            context.taskDispatcher.dispatch(task.id, {
              author,
              agentId: input.agentId,
              // #4005: a dispatch naming an Agent but no provider now starts
              // the Agent's engine. A monitor keeps the seeded Session it
              // always had: nothing on this path sends the Task's prompt as
              // a turn (the supervisor below only observes and bounds turns
              // something else starts), so a started engine would sit idle
              // holding a process. Sending the first turn belongs to the
              // generalized unattended Task envelope (automations S3).
              provider: 'task-dispatch',
              sourceSurface: 'external-monitor',
              fullAccessGrant: null,
              // An external monitor acts for no request. Whoever set the job
              // up owns (reads) the session it dispatches, but the monitored
              // source drives it, so it acts for no one. A job without a
              // creator gets here only as the owner's: else it is held
              // (`job-owner-hold.ts`).
              ownerUserId:
                input.createdBy?.userId ?? LOCAL_OPERATOR_PRINCIPAL_ID,
              ownerAttribution: UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
              monitor: {
                agentId: input.agentId,
                signal: input.monitor.signal,
                deadlineAt: input.monitor.deadlineAt,
                maxCompletedTurns: input.monitor.maxCompletedTurns,
                maxTokens: input.monitor.maxTokens,
                onSessionReserved: ({ taskId, sessionId }) => {
                  monitorTurns.arm({
                    triggerId: input.triggerId,
                    taskId,
                    sessionId,
                    deadlineAt: input.monitor.deadlineAt,
                    limits: {
                      maxTurns: input.monitor.maxCompletedTurns,
                      maxTokens: input.monitor.maxTokens,
                    },
                    signal: input.monitor.signal,
                    onInitialTurnStarted: input.monitor.onInitialTurnStarted,
                  });
                },
                onSessionAbandoned: (sessionId) =>
                  monitorTurns.abandon(sessionId),
              },
            }),
        );
        if (dispatched.kind === 'dispatched') {
          const sessionId = dispatched.result.session.threadId;
          // The monitor envelope survives Task dispatch.  A wall deadline or
          // scheduler stop therefore stops the actual running session too;
          // turn identity is deliberately omitted until the orchestration
          // event seam has authoritatively observed it.
          input.monitor.signal.addEventListener(
            'abort',
            () => {
              void context.orchestrationService
                .interruptTurn(sessionId)
                .catch(() => undefined);
            },
            { once: true },
          );
        }
        return {
          task: {
            taskId: task.id,
            ...(dispatched.kind === 'dispatched'
              ? {
                  sessionId: dispatched.result.session.threadId,
                }
              : dispatched.kind === 'indeterminate' && dispatched.sessionId
                ? { sessionId: dispatched.sessionId }
                : {}),
          },
          outcome:
            dispatched.kind === 'dispatched'
              ? 'started'
              : dispatched.kind === 'indeterminate'
                ? 'possible-start'
                : dispatched.kind === 'terminal'
                  ? 'terminal'
                  : dispatched.kind === 'contended'
                    ? 'contended'
                    : 'definitely-not-started',
        };
      },
      readMonitorTerminals: async (triggers) =>
        triggers.flatMap((trigger) => {
          const task = context.taskGraphService.readTaskView(
            trigger.task.taskId,
          );
          if (!task || !['done', 'canceled'].includes(task.status)) return [];
          const usage = monitorTurns.receipt(trigger);
          return [
            {
              triggerId: trigger.triggerId,
              terminal:
                task.status === 'done'
                  ? ('completed' as const)
                  : ('failed' as const),
              ...(usage ? { usage } : {}),
            },
          ];
        }),
      enforceMonitorLimits: async (triggers) => monitorTurns.enforce(triggers),
      adoptMonitorTasks: ({ triggers, signal, onInitialTurnStarted }) => {
        for (const trigger of triggers)
          monitorTurns.adopt(trigger, signal, (task) =>
            onInitialTurnStarted(trigger.triggerId, task),
          );
      },
      onMonitorTerminal: (triggerId) => monitorTurns.release(triggerId),
      disposeMonitorTasks: () => monitorTurns.close(),
    },
  });

  const vapidKeyService = new VapidKeyService(
    context.configLoader.getProjectHomeDir(),
  );
  const webPushService = new WebPushService(
    vapidKeyService.loadOrCreate(),
    resolveWebPushSubject(),
  );
  // Agent-activity push to registered phones through the Kontour push
  // gateway (docs/design/notification-delivery.md, "Station contract").
  // Off exactly where Web Push is off: hosted paired-device records have no
  // tenant binding. The key store only reads here; the first registration
  // creates the key.
  const pushSigningKeyStore = new PushSigningKeyStore(
    context.configLoader.getProjectHomeDir(),
    () => context.environmentSecurityService.devicePairing.environmentId(),
  );
  const pushGateway = resolvePushGatewayConfig();
  // One per-phone FCM send floor for the card and Station notifications,
  // which share each phone's push token budget at the gateway (#2588).
  const nativePushSendFloor = createNativePushSendFloor();
  if (!pushGateway)
    context.logger.warn(
      'STATION_PUSH_GATEWAY_URL must be an https origin with no path, query or credentials; agent-activity push is off',
    );

  // One record of what each person has put off: the Inbox lists by it, and
  // alerts and the phone's card stay quiet by it.
  const workState =
    options.workState ??
    new ConversationWorkStateStore(context.configLoader.getProjectHomeDir());
  const personalSnoozes = new PersonalSnoozes(
    workState,
    new FileAttentionSnoozeStore(context.configLoader.getProjectHomeDir()),
    ownerDevicePredicate(() =>
      context.environmentSecurityService.devicePairing.listDevices(),
    ),
  );
  const chatId = (sessionId: string) =>
    context.orchestrationEventStore?.conversationForSession(sessionId)
      ?.conversationId ?? sessionId;

  // #2586: every notification past the in-app feed goes through the
  // delivery router (audience → policy → channels). Off exactly where Web
  // Push was: hosted paired-device records have no tenant binding.
  const {
    preferences: notificationPreferences,
    router: notificationDeliveryRouter,
    desktopHostChannel,
    isFeedDevice: isNotificationFeedDevice,
  } = wireNotificationDelivery({
    enabled: webPushEnabled,
    homeDir: context.configLoader.getProjectHomeDir(),
    eventBus: context.eventBus,
    logger: context.logger,
    devicePairing: context.environmentSecurityService.devicePairing,
    webPushService,
    canUserReadSession: (sessionId, authority) =>
      context.orchestrationService.canUserReadSession(sessionId, authority),
    isSnoozed: (authority, sessionId, since) =>
      personalSnoozes.holds(authority, chatId(sessionId), since, Date.now()),
    getNotification: (id) => notificationService.get(id),
    // #2589 iOS alerts and #2588 Android alerts through the push gateway;
    // each channel is dormant until a phone of its platform registers.
    ...(pushGateway
      ? {
          apnsAlert: {
            devicePairing: context.environmentSecurityService.devicePairing,
            signingKey: pushSigningKeyStore,
            gateway: pushGateway,
          },
          fcmAlert: {
            devicePairing: context.environmentSecurityService.devicePairing,
            signingKey: pushSigningKeyStore,
            gateway: pushGateway,
            sendFloor: nativePushSendFloor,
          },
        }
      : {}),
    ...(options.focus ? { focus: options.focus } : {}),
    ...(options.inAppLiveness ? { inAppLiveness: options.inAppLiveness } : {}),
  });

  const agentActivityPublisher = wireAgentActivityPublisher({
    eventBus: context.eventBus,
    devicePairing: context.environmentSecurityService.devicePairing,
    signingKey: pushSigningKeyStore,
    gateway: pushGateway ?? {
      sendUrl: '',
      liveActivityUrl: '',
      channelsUrl: '',
      alertUrl: '',
      audience: '',
    },
    enabled: webPushEnabled && pushGateway !== null,
    sendFloor: nativePushSendFloor,
    getsNotificationPushes,
    logger: context.logger,
    // Each phone reads what its own paired device may read (see
    // agent-activity-session-reader.ts); hosted mode never reaches this.
    sessionReaderFor: createAgentActivitySessionReader({
      listDevices: () =>
        context.environmentSecurityService.devicePairing.listDevices(),
      deviceLocality: (deviceId) =>
        context.environmentSecurityService.devicePairing.deviceLocality(
          deviceId,
        ),
      deviceHasOwnerStanding: (deviceId) =>
        context.environmentSecurityService.deviceHasOwnerStanding(deviceId),
      isNamedAsStation: (deviceId) =>
        context.environmentSecurityService.devicePairing.isNamedAsStation(
          deviceId,
        ),
      finishedAlertHeld: (threadId) =>
        finishedAlertEpisodes.isPending(threadId),
      finishedAlertRelease: (threadId) =>
        finishedAlertEpisodes.releaseFor(threadId),
      isDelegatedChildSession: (threadId) =>
        context.orchestrationService.isDelegatedChildSession(threadId),
      snoozesForRead: (authority) => {
        const holds = personalSnoozes.holdsForRead(authority);
        return (sessionId, since) =>
          holds(chatId(sessionId), since, Date.now());
      },
      listSessionReadModel: (authority, options) =>
        context.orchestrationService.listSessionReadModel(authority, options),
      listProjectionEvents: (threadIds) => {
        const byThread = new Map<string, CanonicalRuntimeEvent[]>();
        const persisted =
          context.orchestrationEventStore?.listSessionProjectionEventsForThreads(
            threadIds,
          );
        for (const [threadId, events] of persisted ?? [])
          byThread.set(
            threadId,
            events.map((event) => event.payload),
          );
        return byThread;
      },
      projectNames: () =>
        new Map(
          context.projectService
            .listProjects()
            .map((project) => [project.slug, project.name] as const),
        ),
    }),
  });

  // A held finish that settles, or a finish released after its window,
  // changes the card without a lifecycle event of its own.
  finishedAlertEpisodes.subscribe(() => agentActivityPublisher.requestFlush());
  // So does a snooze, or its end.
  workState.onSnoozesChanged(() => agentActivityPublisher.requestFlush());

  /** The engine a chat runs on, when it is one the person connected. */
  const connectedEngine = (threadId: string) => {
    const id =
      context.orchestrationEventStore?.readSessionConnectionId(threadId);
    const connected = context.acpBridge
      .getStatus()
      .connections.find((entry) => entry.id === id);
    return connected && { id: connected.id, name: connected.name };
  };
  const attentionCounting = new FileAttentionCountingStore(
    context.configLoader.getProjectHomeDir(),
  );
  const attentionProjection = new AttentionProjectionService(
    notificationService,
    context.orchestrationService,
    flowRunService,
    context.approvalRegistry,
    // station#1914: a fresh instance over the SAME file
    // (`conversation-acknowledgements.json`) `createGlobalConversationRoutes`
    // already persists to — `JsonFileStore` is stateless per call, so a
    // second reader/writer over one path is the established pattern here
    // (mirrors every other per-consumer store instance in this function),
    // not a new storage mechanism.
    new FileConversationAcknowledgementStore(
      context.configLoader.getProjectHomeDir(),
      ownerDevicePredicate(() =>
        context.environmentSecurityService.devicePairing.listDevices(),
      ),
    ),
    () => getCachedUser().alias,
    // #765 D5: pending pairing requests project as needs-attention items,
    // from the same resolver the notification provider polls.
    resolveDevicePairing,
    // #1536 D8: whether Station's own Agent can run, through
    // `createStationEngineAvailabilityReader` — the same function with the
    // same inputs the New Chat picker's Station row and `/api/boot`'s catalog
    // now read. An inbox that reads "Nothing needs you right now" while that
    // row says "Needs: No enabled LLM provider connection is configured" is
    // reading a fact nobody projected, not a quiet Station; the two reading
    // different app configs (review H2) is that same disagreement inverted.
    memoizeStationSetupRequirement(createStationSetupRequirementProbe(context)),
    // #2064 (D4): the inbox widens to carry every item meaning "a human must
    // decide". Both sources are the SAME ones `/review-queue` reads, so the
    // bell's count and the Review page cannot disagree about what is pending.
    context.proposedChangeService,
    options.listGateReviews,
    // #2323 S5: open plugin lifecycle proposals. A fresh instance over the
    // SAME file the `/api/plugin-proposals` and `/api/plugins` routes write;
    // the store is stateless per call, the established pattern above.
    new PluginLifecycleProposalService(
      context.configLoader.getProjectHomeDir(),
    ),
    new ToolLibraryService(context.configLoader.getProjectHomeDir()),
    {
      store: personalSnoozes,
    },
    {
      pullRequestFeedback: options.pullRequestFeedback,
      automations: () => schedulerService.listJobs(),
      accessTokensWaiting: () =>
        context.environmentSecurityService.devicePairing.tokensWaitingForOwner(),
      loginOfDevice: (deviceId) =>
        context.environmentSecurityService.devicePairing.loginOfDevice(
          deviceId,
        ),
      openPrincipal: (principalId) =>
        context.environmentSecurityService.devicePairing.isOpenPrincipalId(
          principalId,
        ),
      tokenMaker: (tokenId) =>
        context.environmentSecurityService.devicePairing.tokenMakerName(
          tokenId,
        ),
      openLogins: () =>
        context.environmentSecurityService.devicePairing.openLogins(),
      // A device connected with a code that waits for "This is my device".
      // One under a Tailscale sign-in is answered with that sign-in, so it
      // is not asked a second time here. A removed device is not asked at
      // all: it can't act any more, and Devices with access still lists it
      // with its own question (a decision, not an oversight).
      waitingDevices: () =>
        context.environmentSecurityService.devicePairing
          .listDevices()
          .filter(
            (device) =>
              device.ownerConfirmation === 'unconfirmed' &&
              device.revokedAt === null &&
              device.principalBinding === undefined &&
              device.requester?.login === undefined,
          )
          .map((device) => ({
            id: device.id,
            name: device.name,
            since: device.issuedAt ?? device.createdAt,
            scope: device.scope,
            ...(device.lastSeenFrom === 'tailnet'
              ? { lastUsedOverTailscale: true as const }
              : {}),
            // As Devices with access says who approved it.
            ...(device.approvedBy?.kind === 'operator'
              ? { approvedBy: 'the Station owner' }
              : device.approvedBy?.kind === 'device' &&
                  device.approvedBy.deviceName
                ? { approvedBy: device.approvedBy.deviceName }
                : {}),
          })),
      ownLogin: () =>
        context.environmentSecurityService.devicePairing.ownLogin(),
      ...(options.flowRunProjects
        ? {
            stoppedFlowRuns: () =>
              listStoppedFlowRuns(
                flowRunService,
                options.flowRunProjects!(),
                context.logger,
              ),
          }
        : {}),
      signInWorkingSince: (chat) => {
        const connected = connectedEngine(chat.threadId);
        return chat.provider === 'acp' && connected
          ? engineSignInAfterRefusal(connected.id).workingSince
          : context.connectionService.chatSignInWorkingSince?.(chat);
      },
      connectedEngine: (threadId) => {
        const connected = connectedEngine(threadId);
        return (
          connected && {
            ...connected,
            signInRefused: engineSignInAfterRefusal(connected.id).refused,
          }
        );
      },
      errorCutOffWork: (threadId) =>
        context.orchestrationEventStore?.latestErrorCutOffWork(threadId) ??
        false,
      failuresSince: () => attentionCounting.failuresSince(),
    },
  );
  return {
    schedulerService,
    automationLedger,
    automationStore,
    automationPreview: automationObservation.preview,
    automationActions,
    reactiveWatches,
    githubWebhookIntake,
    isolatedRepairs,
    notificationService,
    approvalInboxProvider,
    attentionProjection,
    webPushService,
    webPushEnabled,
    notificationPreferences,
    notificationDeliveryRouter,
    desktopHostChannel,
    isNotificationFeedDevice,
    pushSigningKeyStore,
    pushGatewayAvailable: pushGateway !== null,
    agentActivityPublisher,
    /** #4508: the follow-up lead wake, for the inbox's placement re-check. */
    taskFollowUpWake,
  };
}
