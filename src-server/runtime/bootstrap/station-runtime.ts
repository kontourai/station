import { UNKNOWN_CLIENT_ORIGIN } from '@kontourai/station-contracts/client-origin';
import type { DeploymentAuthenticationConfiguration } from '@kontourai/station-contracts/deployment-authentication';
import { sessionLifecycleOutcome } from '@kontourai/station-contracts/session-lifecycle';
import { analyticsHomeExportActivation } from '../../analytics/analytics-activation.js';
import { ReviewedTariffConfigurationService } from '../../analytics/reviewed-tariff-config.js';
import { servesCoordinatorSession } from '../../capabilities/station-capability-flags.js';
import { pluginAgentInstallationBinding } from '../../domain/plugin-agent-ownership.js';
import { parseProjectPortableIdentity } from '../../domain/project-identity-record.js';
import {
  getBrandingProvider,
  listProviders,
} from '../../providers/registries/registry.js';
import { AcpSessionListSource } from '../../providers/sessions/acp-session-list-source.js';
import { ClaudeTranscriptSessionSource } from '../../providers/sessions/claude-transcript-session-source.js';
import { CodexRolloutSessionSource } from '../../providers/sessions/codex-rollout-session-source.js';
import { GrokSessionSource } from '../../providers/sessions/grok-session-source.js';
import { OpenCodeSessionSource } from '../../providers/sessions/opencode-session-source.js';
import { createConversationMessageReader } from '../../routes/chat/conversation-message-reader.js';
import type { StationPeopleSources } from '../../services/access/station-people.js';
import { stationPeopleSources } from '../../services/access/station-people-sources.js';
import { agentTerminalsFor } from '../../services/acp/acp-session-terminals.js';
import { engineSignIn } from '../../services/acp/engine-sign-in.js';
import { AgentStewardshipStore } from '../../services/agents/agent-stewardship-store.js';
import type { ChatAppCore } from '../../services/chat-apps/chat-app-core.js';
import type { HostConfiguredChatChannelAdapter } from '../../services/chat-apps/chat-channel-adapter-registry.js';
import { lanDiscoveryFor } from '../../services/connections/lan-discovery.js';
import { lanListenersFor } from '../../services/connections/lan-listener.js';
import { NativeSurfaceRegistry } from '../../services/connections/native-surface-registry.js';
import { pinnedHostListenerFor } from '../../services/connections/pinned-host-listener.js';
import type { RelayInvitationOwner } from '../../services/connections/relay-invitation-owner.js';
import {
  commitAccountSharingAtBoot,
  deploymentAccountSharingVariables,
  resolveAccountSharingAtBoot,
  rollBackAccountSharingAtBoot,
} from '../../services/identity/account-sharing-setting.js';
import { createApplicationSessionRuntime } from '../../services/identity/application-session-runtime.js';
import { connectedAccountOwnerIdForTurnAccount } from '../../services/identity/connected-account-owner.js';
import {
  type LoadedDeploymentAuthentication,
  loadDeploymentAuthentication,
  readDeploymentAuthenticationConfiguration,
} from '../../services/identity/deployment-authentication-loader.js';
import {
  type LoadedLocalAccounts,
  type LocalAccountConfiguration,
  loadLocalAccounts,
  readLocalAccountConfiguration,
} from '../../services/identity/local-account-runtime.js';
import { NativeRelayEnrollmentService } from '../../services/identity/native-relay-enrollment-service.js';
import { isOperatorOwner } from '../../services/identity/operator-owner.js';
import { OperatorSessionService } from '../../services/identity/operator-sessions.js';
import { heldToProjectRoles } from '../../services/identity/principal-kinds.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import { createRelayEnrollmentRuntime } from '../../services/identity/relay-enrollment-service.js';
import { stationHomeRecoveryId } from '../../services/orchestration/stream-epoch-recovery.js';
import { DistributionProfileService } from '../../services/plugins/distribution-profile-service.js';
import {
  createEngineMcpOAuthResolver,
  currentEngineMcpAccountOwner,
} from '../../services/plugins/engine-mcp-oauth.js';
import { scanInstalledPluginInventory } from '../../services/plugins/installed-plugin-inventory.js';
import { externalUntrustedContentStages } from '../../services/plugins/mediated-untrusted-content-gate.js';
import {
  closePluginActivationSession,
  completePluginActivationComposition,
  deliverPluginActivationNotifications,
  type PluginActivationComposition,
  pluginActivationCompositionPermit,
  preparePluginActivationComposition,
} from '../../services/plugins/plugin-activation-composition.js';
import { PluginBrowserRecovery } from '../../services/plugins/plugin-browser-recovery.js';
import { unfinishedPluginFolderChanges } from '../../services/plugins/plugin-folder-change.js';
import { createLocalPluginInstallationHost } from '../../services/plugins/plugin-installation-local.js';
import type { PluginInstallationHost } from '../../services/plugins/plugin-installation-service.js';
import { PluginOperationalContributions } from '../../services/plugins/plugin-operational-contributions.js';
import {
  hasExactPluginGrant,
  pluginGatewayTools,
  type ResolvePluginGateways,
  resolvePluginGateways,
} from '../../services/plugins/plugin-tool-gateway.js';
import {
  createLocalRegistryTrustPolicyAuthority,
  type RegistryTrustPolicyAuthority,
} from '../../services/plugins/registry-trust-policy.js';
import { installCatalogServerAddressPolicy } from '../../services/plugins/remote-mcp-address-policy.js';
import { ToolLibraryService } from '../../services/plugins/tool-library-service.js';
import { deploymentClientMetadataUrl } from '../../services/plugins/tool-server-oauth.js';
import { registerToolServerOAuthCapability } from '../../services/plugins/tool-server-oauth-capabilities.js';
import { sharedUntrustedContentLedger } from '../../services/plugins/untrusted-content-policy.js';
import { UntrustedConversationMarks } from '../../services/plugins/untrusted-conversation-marks.js';
import { deriveWorkspaceHomeRoleStatus } from '../../services/plugins/workspace-home-role-service.js';
import { KeepAwake } from '../../services/power/keep-awake.js';
import { ProjectManifestStore } from '../../services/projects/project-manifest-store.js';
import { createProjectMembershipRuntime } from '../../services/projects/project-membership-runtime.js';
import { createProjectNativeToolLoader } from '../../services/projects/project-native-tools.js';
import { hasProjectS3Sources } from '../../services/projects/project-s3-sources.js';
import { resolveProjectMcpServers } from '../../services/projects/project-tools.js';
import { NativeRelayEnrollmentJournal } from '../../services/relay/native-relay-enrollment-journal.js';
import { ConnectionSigningKeyStore } from '../../services/ssh/connection-signing-key-store.js';
import {
  GitHubWorkItemObserver,
  type WorkItemObserver,
} from '../../services/work-item-providers/github-work-item-observer.js';
import {
  TaskFollowUpStoreHolder,
  taskFollowUpStorePath,
} from '../../services/work-item-providers/task-follow-up-store.js';
import { awaitSettlementWithin } from '../../utils/bounded-async.js';
import { errorMessage } from '../../utils/error-message.js';
import { recordManagedModelContext } from '../context-efficiency-runtime.js';
import { currentNativeForegroundRelay } from '../conversation/native-foreground-invocation.js';
import { learningMayReadProject } from '../learning-project-read.js';
import {
  composeLearningReviewRuntime,
  type LearningReviewRuntime,
} from '../learning-review-runtime.js';
import type { ToolServerConnectionStatus } from '../mcp/tool-server-connections.js';
import { createCanonicalTaskSourceReader } from '../task-source-read-authority.js';
import {
  type AutomationChatHoldForBrief,
  briefWithholds,
} from './automation-chat-hold-for-brief.js';
import {
  createNativeDeviceProofRuntime,
  type NativeApplicationConnectorConfiguration,
  type NativeDeviceProofRuntime,
  nativeDeviceProofPilotEnabled,
} from './native-device-proof-runtime.js';
import { orchestrationUsageRefFor } from './orchestration-usage-ref.js';
import {
  parseDeviceSessionCookie,
  parseSecureDeviceSessionCookie,
} from './runtime-http.js';
/**
 * VoltAgent runtime integration for Station
 * Handles dynamic agent loading, switching, and MCP tool management
 */

import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { join, resolve, sep } from 'node:path';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import {
  type EngineConnectionId,
  type EngineId,
  engineConnectionId,
  parseEngineId,
} from '@kontourai/station-contracts/agent-identity';
import { CHAT_HOST_IMAGES_PREVIEW_ID } from '@kontourai/station-contracts/chat-host-images';
import type { AppConfig } from '@kontourai/station-contracts/config';
import {
  type BuiltinAgentEngineBinding,
  type ControlPlaneObservation,
  resolveBuiltinAgentEngineBinding,
  resolveEngineCapabilityMatrix,
} from '@kontourai/station-contracts/engine-capability-matrix';
import {
  managedPolicyAllowsRemoteClients,
  managedRemoteClientsDenial,
} from '@kontourai/station-contracts/managed-policy';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { isAcpFamilyEngine } from '@kontourai/station-contracts/provider';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import {
  INTERNAL_SESSION_READ_SCOPE,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import type { ConnectionReadinessEvidence } from '@kontourai/station-contracts/tool';
import type { LoadedManagedPolicy } from '@kontourai/station-shared/managed-policy';
import {
  type MCPConnection,
  MCPLocalConnectionCustody,
} from '@kontourai/station-shared/mcp';
import {
  orchestrationStoreQuarantineNotice,
  quarantineOrchestrationStore,
} from '@kontourai/station-shared/orchestration-store-quarantine';
import { DEFAULT_SERVER_PORT } from '@kontourai/station-shared/ports';
import {
  acquireStationHomeRuntimeLease,
  type StationHomeRuntimeLease,
} from '@kontourai/station-shared/station-home-lifecycle';
import { Agent, AgentRegistry, VoltAgent } from '@voltagent/core';
import packageJson from '../../../package.json' with { type: 'json' };
import { FileMemoryAdapter } from '../../adapters/file/memory-adapter.js';
import type { UsageAggregator } from '../../analytics/usage-aggregator.js';
import {
  ConfigLoader,
  DEFAULT_SYSTEM_PROMPT,
  isAgentOrIntegrationConfigPath,
} from '../../domain/config-loader.js';
import { AgentConfigNotFoundError } from '../../domain/config-loader-agents.js';
import type { FileStorageAdapter } from '../../domain/file-storage-adapter.js';
import { ensureStationHomeSchemaSync } from '../../domain/home-schema-gate.js';
import { installManagedAppSettings } from '../../domain/managed-settings.js';
import { getOrchestrationDatabasePath } from '../../domain/migrations/003-orchestration-events.js';
import type { IPtyAdapter } from '../../domain/pty-adapter.js';
import { registerRuntimeConversationKnowledgeRoot } from '../../knowledge-store/conversation-root-bootstrap.js';
import type { KnowledgeStoreProvider } from '../../knowledge-store/knowledge-store-provider.js';
import type { MonitoringEmitter } from '../../monitoring/emitter.js';
import type { ProviderSessionStartInput } from '../../providers/adapter-shape.js';
import { isAcpResumeCursor } from '../../providers/adapters/acp-adapter.js';
import { acpLaunchToolServerDefinitions } from '../../providers/adapters/acp-launch-tool-servers.js';
import { BedrockAdapter } from '../../providers/adapters/bedrock-adapter.js';
import { ClaudeAdapter } from '../../providers/adapters/claude-adapter.js';
import { CodexAdapter } from '../../providers/adapters/codex-adapter.js';
import { CopilotSdkAdapter } from '../../providers/adapters/copilot-sdk-adapter.js';
import { MuseAdapter } from '../../providers/adapters/muse-adapter.js';
import { runMuseMcpList } from '../../providers/adapters/muse-mcp-status.js';
import { runMuseSchemaCommand } from '../../providers/adapters/muse-serve-schema.js';
import { OllamaAdapter } from '../../providers/adapters/ollama-adapter.js';
import type { StationDefaultToolsMcpOptions } from '../../providers/adapters/station-default-tools-mcp.js';
import {
  assertSettingsCredentialExpectation,
  type ConnectionLaunchGuard,
  type CredentialProfileAppHomeEnvOptions,
  configuredEngineHomes,
  createCredentialProfileAppHomeEnvPeek,
  createCredentialProfileAppHomeEnvResolver,
  credentialProfileEnvForHome,
} from '../../providers/app-home/credential-profile-env.js';
import { normalizeCredentialProfileRegistry } from '../../providers/app-home/credential-profile-registry.js';
import {
  BedrockModelCatalog,
  ProviderOutOfReachError,
} from '../../providers/llm/bedrock-models.js';
import { disposeRetainedPreparedPluginProviders } from '../../providers/registries/registry.js';
import { selectCredentialFromSettings } from '../../routes/connections/app-home.js';
import type { BuildProvenanceSnapshot } from '../../routes/system/build-provenance.js';
import { createStationConfinementPreflight } from '../../security/confinement/confinement-preflight.js';
import { loadConfinedNetworkPlan } from '../../security/confinement/confinement-provider.js';
import {
  createManagedListenerAdmission,
  type ManagedListenerAdmission,
  managedSuspensionLogContext,
} from '../../security/managed-network-exposure.js';
import { resolveStationBrowserOrigins } from '../../security/station-browser-origins.js';
import type { ACPManager } from '../../services/acp/acp-bridge.js';
import { getAgentPolicyService } from '../../services/agents/agent-policy-service.js';
import type { AgentService } from '../../services/agents/agent-service.js';
import type { SkillService } from '../../services/agents/skill-service.js';
import { makeUnattendedGrantResolver } from '../../services/agents/unattended-grant-resolver.js';
import { UnattendedGrantStore } from '../../services/agents/unattended-grant-store.js';
import { ApprovalGuardianService } from '../../services/approvals/approval-guardian.js';
import { ApprovalRegistry } from '../../services/approvals/approval-registry.js';
import { createGuardianConversationReader } from '../../services/approvals/guardian-conversation.js';
import type { ConnectionService } from '../../services/connections/connection-service.js';
import { engineProxyLaunch } from '../../services/connections/engine-proxy-routing.js';
import { readVerifiedNativePionApplicationRequest } from '../../services/connections/native-v2-pion-application-adapter.js';
import type { ProviderService } from '../../services/connections/provider-service.js';
import { RoutePublications } from '../../services/connections/route-publications.js';
import {
  readVerifiedNativeVirtualApplicationRequest,
  type VirtualApplication,
  VirtualApplicationIngress,
} from '../../services/connections/virtual-application.js';
import { ConsentChannelService } from '../../services/consent/consent-channel.js';
import {
  parseTrustedConsentOrigin,
  TRUSTED_CONSENT_ORIGIN_ENV,
} from '../../services/consent/consent-origin.js';
import { AssignmentClaimService } from '../../services/evidence/assignment-claim-service.js';
import type { ConsoleBridgeService } from '../../services/evidence/console-bridge-service.js';
import { WorkflowSidecarService } from '../../services/evidence/workflow-sidecar-service.js';
import {
  FeaturePreviewRegistry,
  type FeaturePreviewSelector,
} from '../../services/feature-previews/feature-preview-registry.js';
import { liftChatServerLogApprovalChoice } from '../../services/feature-previews/retired-preview-choices.js';
import type { FeedbackService } from '../../services/feedback/feedback-service.js';
import { OperatorPasskeyEnrollmentService } from '../../services/identity/operator-passkey-enrollment.js';
import { LazyOperatorPasskeyRegistry } from '../../services/identity/operator-passkey-registry.js';
import { FleetCandidateService } from '../../services/inference/fleet-candidate-service.js';
import { FleetProbeService } from '../../services/inference/fleet-probe-service.js';
import { installSessionTmpDirPolicy } from '../../services/infra/session-tmpdir.js';
import type { KnowledgeService } from '../../services/knowledge/knowledge-service.js';
import type { NotificationService } from '../../services/notifications/notification-service.js';
import type { OperationalEventPublisher } from '../../services/operational-events/operational-event-outbox.js';
import { createRuntimeLifecycleOperationalEvent } from '../../services/operational-events/runtime-lifecycle-operational-event.js';
import type { AttachedSessionFollowService } from '../../services/orchestration/attached-session-follow-service.js';
import { ChatHostImagesSetting } from '../../services/orchestration/chat-host-images-setting.js';
import { EventBus } from '../../services/orchestration/event-bus.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import { ExternalSessionHistorySettingsStore } from '../../services/orchestration/external-session-history-settings.js';
import { filesNamedInChats } from '../../services/orchestration/files-named-in-chats.js';
import { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import { OrchestrationStreamPresence } from '../../services/orchestration/orchestration-stream-presence.js';
import { settleOutsideConversationsChoice } from '../../services/orchestration/outside-conversations-choice.js';
import type { ProjectTaskRoomRuntime } from '../../services/orchestration/project-task-room-runtime.js';
import { projectSessionLifecycle } from '../../services/orchestration/session-lifecycle-service.js';
import { PeerCredentialStore } from '../../services/peers/peer-credential-store.js';
import { PeerReadinessService } from '../../services/peers/peer-readiness-service.js';
import { AgentPluginLoader } from '../../services/plugins/agent-plugin-loader.js';
import type { MCPService } from '../../services/plugins/mcp-service.js';
import { FocusPresence } from '../../services/presence/focus-presence.js';
import type { FileTreeService } from '../../services/projects/file-tree-service.js';
import type { LayoutService } from '../../services/projects/layout-service.js';
import {
  ProjectCreationService,
  requestedProjectPublisher,
} from '../../services/projects/project-creation-service.js';
import { localProjectIdFor } from '../../services/projects/project-local-id.js';
import { ProjectResourceResolver } from '../../services/projects/project-resource-resolver.js';
import type { ProjectService } from '../../services/projects/project-service.js';
import {
  resolveProjectWorkspacePath,
  type WorkspacePathResolver,
} from '../../services/projects/project-workspace-path.js';
import type { ProposedChangeService } from '../../services/projects/proposed-change-service.js';
import { RepositoryAcquisitionService } from '../../services/projects/repository-acquisition-service.js';
import { composeTaskBriefSource } from '../../services/projects/task-brief-source.js';
import { composeTaskDispatcher } from '../../services/projects/task-dispatch-composition.js';
import type { AuthoredTaskDispatcher } from '../../services/projects/task-dispatcher.js';
import {
  type AuthoredTaskGraph,
  TaskGraphService,
} from '../../services/projects/task-graph-service.js';
import { WorktreeOutputSettlementService } from '../../services/projects/worktree-output-settlement-service.js';
import { WorktreeProvisioningService } from '../../services/projects/worktree-provisioning-service.js';
import { createRemoteStationForwarder } from '../../services/remote-stations/remote-station-forwarder.js';
import type { SchedulerService } from '../../services/scheduling/scheduler-service.js';
import type {
  FileSecretBindingAdministration,
  SecretBindingIntegrationAdministration,
} from '../../services/secrets/secret-binding-administration.js';
import { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import type { SshEnvironmentService } from '../../services/ssh/ssh-environment-service.js';
import type { TerminalSessions } from '../../services/terminal/terminal-sessions.js';
import { UsageTelemetryService } from '../../services/usage-telemetry-service.js';
import {
  consentListenerState,
  orchestrationStoreQuarantineDispositions,
  orchestrationStreamPresenceRosterOps,
} from '../../telemetry/metrics.js';
import { configuredTelemetryShutdownTask } from '../../telemetry.js';
import { reconfigureOtelTelemetryDelivery } from '../../telemetry-delivery-state.js';
import { setRuntimeControlApiBase } from '../../tools/station-control-shared.js';
import {
  applyConfiguredLogLevel,
  createLogger,
  type Logger,
  logStartupLogLevelDiagnostics,
  resolveLogLevel,
} from '../../utils/logger.js';
import { expandTilde, resolveHomeDir } from '../../utils/paths.js';
import { narrowPrivateHomeState } from '../../utils/private-home-state.js';
import type { VoiceSessionService } from '../../voice/voice-session.js';
import { isExternalEngineBoundAgent } from '../agents/agent-engine-classification.js';
import {
  type AgentHooksDeps,
  createAgentHooks,
} from '../agents/agent-hooks.js';
import {
  createStagedPreToolPolicyEvaluator,
  type PullRequestWatchPolicy,
  type StagedPreToolPolicyEvaluator,
} from '../agents/pre-tool-policy.js';
import {
  bindPreToolPolicyGeneration,
  type PreToolPolicyGeneration,
  PreToolPolicyGenerations,
  type PreToolPolicyLaunchRead,
  unboundPreToolPolicyGeneration,
} from '../agents/pre-tool-policy-generation.js';
import {
  activatePreparedRuntimeAgentInstance,
  buildRuntimeAgentInstance,
  prepareRuntimeAgentInstance,
  type RuntimeAgentPreparationState,
  registerGlobalTools,
} from '../agents/runtime-agent-builder.js';
import {
  reloadRuntimeAgents,
  reloadRuntimeSkillsAndAgents,
  switchRuntimeAgent,
} from '../agents/runtime-agent-lifecycle.js';
import {
  type ConsentListener,
  createConsentApp,
  startConsentListener,
} from '../consent/consent-listener.js';
import { FleetRoutingReceiptLog } from '../conversation/fleet-routing-receipt-log.js';
import {
  startTaskRoomAcceptanceControl,
  type TaskRoomAcceptanceControl,
} from '../diagnostics/task-room-acceptance-control.js';
import * as MCPManager from '../mcp/mcp-manager.js';
import {
  type MCPUIFrameServer,
  McpUiFrameAdmissionRefused,
  startMcpUiFrameServer,
} from '../mcp/mcp-ui-frame-server.js';
import { createNativeOutputDeclarationTool } from '../native-output-declaration.js';
import {
  composeProjectCoordinationRuntime,
  type ProjectCoordinationRuntime,
} from '../project-coordination-runtime.js';
import {
  composeProjectWorkingRuntime,
  type ProjectWorkingRuntime,
} from '../project-working-configuration-runtime.js';
import { externalMcpWildcardRequiresConsent } from '../tools/tool-approval.js';
import { isAutoApprovedExternalTool } from '../tools/tool-executor.js';
import { composeLocalMedia } from './local-media-runtime.js';
import type { StationHttpApp } from './station-http-app.js';
import type { StationHttpServer } from './station-http-server.js';

/**
 * The recovery Adapter accepts only Station runtime connection identities.
 * Engine/provider labels and public connection ids are intentionally not
 * interchangeable at this Seam.
 */
function credentialRecoveryRuntimeConnectionId(
  provider: string,
): 'claude' | 'codex' | undefined {
  if (provider === 'claude') return 'claude';
  if (provider === 'codex') return 'codex';
  return undefined;
}

export { loadStablePreToolPolicySpec } from '../agents/pre-tool-policy-generation.js';

/** An external session's connection a launch would now refuse. */
const EXTERNAL_CONNECTION_REVOKED = Symbol('external-connection-revoked');

import { recordAdoptedBuiltinEngine } from './builtin-engine-adoption.js';
import {
  BuiltinEngineRecheck,
  builtinEngineAwaitsCheck,
} from './builtin-engine-recheck.js';
import { primeEnginePrerequisites } from './engine-prerequisite-priming.js';
import { adoptDetectedNativeEngines } from './native-engine-adoption.js';
import {
  currentTenantExecutionContext,
  isHostedTenantExecutionRequired,
  loadHostedTenantRegistryFromEnvironment,
} from './runtime-tenant-context.js';

/** A reload prepared against settings that changed before it could publish. */
class RuntimeConfigurationChangedError extends Error {
  constructor() {
    super('Runtime configuration changed while agents were being reloaded.');
  }
}

/** Waits between tries to build Agents whose provider was away. */
const LEFT_OUT_RETRY_DELAYS_MS = [
  1_000, 5_000, 30_000, 120_000, 300_000,
] as const;

/** Reloads one plugin activation may use when settings change under it. */
const PLUGIN_ACTIVATION_RELOAD_PASSES = 3;

/** More than the engines a Station has, so a silent one never makes another wait. */
const ENGINE_BINDING_CHECK_CONCURRENCY = 32;
/**
 * A reload has `AGENT_CONFIGURATION_ACTIVATION_DEADLINE_MS` for everything, and
 * one that overruns it never activates. Half of that leaves room for the rest.
 */
const RELOAD_ENGINE_CHECK_TIMEOUT_MS = 5_000;

const CONFIGURATION_RECONCILIATION_DELAYS_MS = [250, 1_000, 5_000] as const;
/**
 * How many reconciliation passes may go by without activating a slug before
 * Station stops calling it "in progress".
 *
 * Something has to end the sentence. Non-`ManagedModelUnavailableError`
 * preparation failures reject the whole pass, and the pass retries forever, so
 * a permanently broken definition reported 503 "activating" — with a
 * `Retry-After` — for the life of the process, and the editor's only word for
 * it was "hasn't finished activating". Three passes spans the whole backoff
 * rail (250ms, 1s, 5s), so a genuinely slow activation still lands inside it.
 */
const MAX_ACTIVATION_ATTEMPTS = 3;
const CONFIGURATION_READ_LEASE_TIMEOUT_MS = 30_000;
/**
 * How long an immediate (`activationMode: 'wait'`) mutation may hold the
 * serialized configuration queues waiting for its own activation.
 *
 * Connection, provider and plugin writes activate synchronously so their
 * response describes a live runtime. That is worth waiting for, but not
 * without end: the activation runs inside both configuration queues, so a
 * hanging provider probe or an unresponsive MCP server during a tool rebuild
 * used to wedge every later configuration mutation AND shutdown behind it
 * (archive#3622). Past the deadline the mutation stops owning the queues,
 * reports `configurationActivation: 'pending'` (a 202 the routes already
 * emit), and hands the rest to the reconciliation rail.
 *
 * Ten seconds is above the observed cost of a full agent rebuild with live
 * MCP servers and well below any HTTP client timeout, so a slow-but-healthy
 * activation still answers `applied`.
 */
const AGENT_CONFIGURATION_ACTIVATION_DEADLINE_MS = 10_000;
/**
 * The receipt reason when a plugin's activation did not complete in its own
 * pass. Its readiness then reads `pending` with `recovery: 'review'` until a
 * person runs recovery; no background pass finishes it.
 */
export const PLUGIN_ACTIVATION_STOPPED_REASON =
  'The plugin was saved, but its activation did not finish and was stopped. ' +
  'It is not active; recover it to activate it.';
/**
 * How long shutdown waits for the configuration queues to drain before
 * proceeding without them. An abandoned activation is by definition one
 * nobody can wait for, and `gracefulShutdown` ends in `process.exit` — so the
 * drain is a courtesy to in-flight durable writes, not a barrier.
 */
const AGENT_CONFIGURATION_SHUTDOWN_DRAIN_GRACE_MS = 5_000;

/**
 * How long shutdown waits for the aborted native-engine adoption window
 * (station#1815).
 *
 * Two things this number is NOT, both of which earlier revisions of this
 * comment claimed it was.
 *
 * It is not a wedge threshold. The window's remaining work is an
 * agent-registry write; `saveRegistry` takes two file mutation locks in
 * sequence, each with a 10 s admission deadline of its own
 * (`lifecycle-events.ts` `acquireGen`), inside a load-CAS-save loop that
 * retries up to 8 times — and each of those iterations re-enters
 * `loadOrCreateAgentRegistry`, which has an 8-attempt loop of its own. The
 * #1815 reviewer measured a completely healthy adoption against ONE ordinary
 * lock holder at 10_000 ms. So expiry cannot
 * mean "wedged" and is not reported as such — see
 * `settleNativeEngineAdoption`.
 *
 * Nor is it "the time this process has". There is no such quantity. The
 * graces Station actually runs under span three orders of magnitude, and the
 * primary desktop product gives the tightest of the non-zero ones:
 *
 *   `station stop` on Windows  0 s  (`taskkill /F /T`, no graceful phase)
 *   Desktop quit               1 s  (`terminate_desktop_child`, 20 x 50 ms)
 *   `station stop` on Unix     5 s  (`killProcessTree`)
 *   systemd                   30 s  (`TimeoutStopSec`)
 *   launchd                  600 s  (`ExitTimeOut`)
 *   a bare SIGTERM       unbounded
 *
 * `station-runtime-adoption-lease.test.ts` reads those numbers from their
 * own sources and pins which of them can reach the disclosure below, so the
 * list above cannot quietly stop being true.
 *
 * WHICH SUPERVISORS SEE THE DISCLOSURE. The grace starts at SIGTERM and this
 * wait is deliberately last, so reaching `settleNativeEngineAdoption`'s
 * warning needs `grace > budget` strictly — and even that is only necessary,
 * not sufficient, because teardown consumes an unmeasured part of the grace
 * first. `station stop` on Unix gives exactly this budget, so the kill always
 * lands inside the wait: an operator who stops Station during a contended
 * adoption write gets the lease correctly withheld and NO line saying why.
 * That leaves systemd, launchd and a bare signal as the only supervisors
 * under which the disclosure can appear. An earlier revision of this comment
 * claimed the Unix stop as one of them; it never was.
 *
 * What the number IS, then: not a wedge threshold, not "the time this process
 * has", and not a disclosure guarantee. It is large enough that the
 * uncontended write — the overwhelmingly common one, milliseconds against a
 * home this process can write — always finishes, so an ordinary shutdown
 * releases the lease properly; and small enough that an unsupervised caller
 * is not blocked on a wedged writer indefinitely. Its relationship to the
 * supervisor graces is a mismatch this constant cannot fix, and raising it
 * would only move which supervisors kill the process mid-wait.
 */
export const NATIVE_ENGINE_ADOPTION_SHUTDOWN_BUDGET_MS = 5_000;

/**
 * The configuration generation a reload prepared against. Every publication
 * gate re-captures it and refuses to commit if any component moved — see
 * `assertAgentConfigurationRevisions`.
 */
interface AgentConfigurationGeneration {
  provider: number;
  appConfig: number;
  selectedPackageFingerprint?: string;
  persistence?: number;
  activationEpoch?: number;
}

import { isDeepStrictEqual } from 'node:util';
import { BUILTIN_STATION_AGENT_MCP_SERVER_IDS } from '@kontourai/station-contracts/agent';
import {
  generateConversationTitle,
  resolveTitleModel,
} from '../../routes/chat/chat-title-generation.js';
import type { AccountSharingRuntimeState } from '../../routes/system/account-sharing-routes.js';
import { getCachedUser } from '../../routes/system/auth.js';
import { SecurityAuditLog } from '../../security/security-audit-log.js';
import { runAsStationServer } from '../../security/station-server-scope.js';
import type { BrowserService } from '../../services/browser/browser-service.js';
import { createTailscaleRunner } from '../../services/connections/tailscale-serve-exposure.js';
import type { DeviceSessionService } from '../../services/devices/device-session-service.js';
import type { DeviceToolchainService } from '../../services/devices/toolchain/device-toolchain-service.js';
import { discordAnswers } from '../../services/discord/discord-answers.js';
import { DiscordGatewayService } from '../../services/discord/discord-gateway-service.js';
import type { LiveSurfaceRegistry } from '../../services/live-surface/registry.js';
import { LspPoolService } from '../../services/lsp/lsp-pool-service.js';
import type { AgentActivityPublisher } from '../../services/notifications/agent-activity-publisher.js';
import type { NotificationDeliveryRouter } from '../../services/notifications/delivery/router.js';
import {
  ActionOperationService,
  FileActionOperationStore,
} from '../../services/operations/action-operation-service.js';
import { FleetDispatchActionOperationObserver } from '../../services/operations/fleet-dispatch-action-operation-observer.js';
import {
  ConversationTitleGeneration,
  subscribeConversationTitleGeneration,
} from '../../services/orchestration/conversation-title-generation.js';
import { FileDelegationAttemptClaimStore } from '../../services/orchestration/delegation-attempt-claim-store.js';
import {
  createMCPToolProvenanceGeneration,
  type MCPToolProvenanceGeneration,
} from '../../services/orchestration/mcp-tool-provenance.js';
import { PromptSuggestions } from '../../services/orchestration/prompt-suggestions.js';
import { disposeAllPluginPublicServerModules } from '../../services/plugins/plugin-public-server.js';
import type { TaskBrowserRecording } from '../../services/projects/task-browser-recording.js';
import {
  createRuntimeSearch,
  type RuntimeSearch,
} from '../../services/search/runtime-search.js';
import type { ServerUpdateCoordinator } from '../../services/server-update/server-update-coordinator.js';
import {
  assertTaskDispatchAgentExists,
  continueExecutionTargetMessage,
  resolveTaskDispatchAgentStart,
} from '../../tools/station-control-delegation.js';
import { hasNoStationEngineInstanceToBuild } from '../agents/agent-engine-classification.js';
import { buildRuntimeContext as createRuntimeContext } from '../agents/runtime-context-builder.js';
import { bootstrapRuntimeDefaultAgent } from '../agents/runtime-default-agent.js';
import { replaceRuntimeTemplateVariables } from '../agents/runtime-template-variables.js';
import { bootstrapRuntimeVoiceAgent } from '../agents/runtime-voice-agent.js';
import { currentAuthorizedTurnCorrelation } from '../conversation/authorized-turn-correlation.js';
import { RuntimeEventLog } from '../conversation/runtime-event-log.js';
import type { StrandsFramework } from '../frameworks/strands-adapter.js';
import { strandsToolServerOpener } from '../frameworks/strands-tool-loader.js';
import { VoltAgentFramework } from '../frameworks/voltagent-adapter.js';
import {
  extendGeneration,
  isSameGeneration,
  LateToolServers,
} from '../mcp/late-tool-servers.js';
import {
  createStationControlCallerRecordResolver,
  stationControlCallerRecordSources,
} from '../mcp/station-control-caller.js';
import {
  claudeInProcessStationControlOptions,
  createCodexBoundToolServer,
} from '../mcp/station-control-in-process.js';
import {
  coordinatorGeneration,
  mintCodexStationMcpHeaderAuth,
  mintStationControlMcpHeaderAuth,
  revokeStationControlMcpToken,
} from '../mcp/station-control-mcp-token.js';
import {
  createPluginOperationalEventSubscriptionService,
  type PluginOperationalEventSubscriptionService,
} from '../plugins/plugin-operational-event-subscriptions.js';
import { RuntimeConfigurationConflictError } from '../plugins/runtime-configuration-lease.js';
import {
  createRuntimeFrameworkModel,
  ManagedModelUnavailableError,
  resolveDefaultManagedModelHint,
  resolveManagedModelBinding,
  resolveRuntimeEmbeddingProvider,
  resolveRuntimeVectorDbProvider,
} from '../plugins/runtime-provider-resolution.js';
import { configureRuntimeRoutes } from '../routes/runtime-routes.js';
import { loadLspTools } from '../tools/lsp-tools.js';
import { SC_AUTO_APPROVED_TOOLS } from '../tools/runtime-control-tools.js';
import { guardRuntimeGenerationTools } from '../tools/runtime-generation-tools.js';
import type {
  DispatchEvidenceSource,
  DispatchFleetRouting,
  ITool,
  RuntimeContext,
} from '../types.js';
import {
  createEventStoreWorkItemPrincipalLiveness,
  WorkItemCapture,
} from '../work-item-capture.js';
import {
  ownLoginReader,
  readHostTailnetLogin,
  settleDeviceOwnersAtStartup,
} from './device-owner-migration.js';
import {
  assertHostedPersistenceBeforeSchemaSync,
  prepareHostedPersistenceAfterSchemaSync,
} from './hosted-persistence-boundary.js';
import {
  runRuntimeHealthChecks,
  startRuntimeHealthChecks,
} from './runtime-health.js';
import {
  type InitializeRuntimeDeps,
  initializeRuntime,
} from './runtime-initialize.js';
import { createRuntimeInitializationDeps } from './runtime-initialize-deps.js';
import { rebuildOrClearRuntimeProjections } from './runtime-projection-recovery.js';
import { createRuntimeServiceBundle } from './runtime-service-bootstrap.js';
import { shutdownRuntimeServices } from './runtime-shutdown.js';
import {
  checkOllamaAvailability,
  getActiveRuntimeProjectSlug,
} from './runtime-startup.js';
import { readVerifiedPionApplicationRequest } from './self-hosted-broker-pion-runtime.js';
import { finalizeSessionExit } from './session-exit-finalization.js';
import {
  BUILTIN_STATION_DOCS_TOOL_SERVER_ID,
  BUILTIN_STATION_KNOWLEDGE_TOOL_SERVER_ID,
  stationControlRuntimeIdentity,
  stationControlSpawnEnv,
  stationDocsRuntimeIdentity,
  stationKnowledgeRuntimeIdentity,
} from './station-control-runtime-env.js';
import { startStoreIntegrityVerification } from './store-integrity-verification.js';
import { bootProgress } from './supervisor-link.js';

interface PersistedAgentActivationTransaction {
  preparationState: RuntimeAgentPreparationState;
  originalState: RuntimeAgentPreparationState;
  previousAgent: Agent | undefined;
  hadPreviousMetadata: boolean;
  previousMetadata: unknown;
}

type PersistedAgentReloadTarget =
  | { kind: 'reload-all' }
  | { kind: 'removed' }
  | { kind: 'external'; metadata: any; spec: AgentSpec }
  | { kind: 'managed'; metadata: any; spec: AgentSpec };

export interface StationRuntimeOptions {
  /**
   * #4507: the boot sweep that reaps engine processes a previous Station
   * left running (`sweepOrphanedOwnedProcesses`). An engine is spawned
   * detached, so one can outlive a crashed or restarted core and keep
   * working in a Task's worktree until this settles; the startup retry of
   * deferred Task worktree finalizations waits for it. Absent: nothing to
   * wait for.
   */
  orphanEngineSweep?: Promise<unknown>;
  /** Trusted connector composition; no virtual listener is enabled by default. */
  virtualApplication?: {
    origin: string;
    ready: (application: VirtualApplication) => void;
  };
  /** Explicit self-hosted routing composition; requires virtualApplication. */
  relayInvitationOwner?: RelayInvitationOwner;
  selfHostedBrokerConnector?: {
    /** Validated native application lane actually selected by the trusted connector factory. */
    nativeApplication?: NativeApplicationConnectorConfiguration;
    create(application: VirtualApplication): {
      start(): Promise<void>;
      shutdown(): Promise<void>;
    };
  };

  projectSharing?: boolean;
  authentication?: DeploymentAuthenticationConfiguration;
  localAccounts?: LocalAccountConfiguration;
  pluginInstallationHost?: PluginInstallationHost;
  /** Trusted host registrations. Package manifests cannot load a transport. */
  chatChannelAdapters?: readonly HostConfiguredChatChannelAdapter[];
  projectHomeDir?: string;
  port?: number;
  host?: string;
  logLevel?: 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';
  /** Pre-built root logger (e.g. one `index.ts` already wired to the
   * durable server-log sink at boot). Defaults to constructing one
   * internally, same as before this option existed. */
  logger?: Logger;
  /** Immutable process identity captured by the entrypoint during bootstrap. */
  buildProvenanceSnapshot?: BuildProvenanceSnapshot;
  /**
   * The managed policy the entrypoint loaded before construction (#4515);
   * null or absent means none is installed. Fixed for the process lifetime:
   * a changed policy takes effect on restart.
   */
  managedPolicy?: LoadedManagedPolicy | null;
  /**
   * #4519: admits each listener opened after startup (loopback bind, no
   * Tailscale Serve route). Built from `managedPolicy` when absent.
   */
  listenerAdmission?: ManagedListenerAdmission;
}

/** How long session recovery may take before update readiness warns. */
const SESSION_RECOVERY_WARNING_MS = 5 * 60_000;

type EngineConnections = Awaited<
  ReturnType<StationRuntime['listEngineConnections']>
>;

/**
 * Main runtime for Station system
 * Manages VoltAgent instances with dynamic agent loading
 */
export class StationRuntime {
  private readonly virtualApplicationConfiguration?: StationRuntimeOptions['virtualApplication'];
  private readonly virtualApplicationLifetime = new AbortController();
  /**
   * #5066: the watching-Task refusals, bound once the routes compose pull
   * request feedback. Every agent's pre-tool policy reads it per call, so
   * an agent built before that binding is still covered.
   */
  private readonly pullRequestWatchSlot: { current?: PullRequestWatchPolicy } =
    {};
  private readonly pullRequestWatchPolicy: PullRequestWatchPolicy = (input) =>
    this.pullRequestWatchSlot.current?.(input);
  private virtualApplication?: VirtualApplicationIngress;
  private readonly relayInvitationOwner?: RelayInvitationOwner;
  private readonly selfHostedBrokerConfiguration?: StationRuntimeOptions['selfHostedBrokerConnector'];
  private selfHostedBroker?: {
    start(): Promise<void>;
    shutdown(): Promise<void>;
  };
  private selfHostedBrokerShutdown?: Promise<void>;

  /** Not readonly: a stored Settings choice that fails to load turns it off (#4305). */
  private projectSharingEnabled: boolean;
  private projectMembership?: ReturnType<typeof createProjectMembershipRuntime>;
  private readonly authenticationConfiguration?: DeploymentAuthenticationConfiguration;
  private deploymentAuthentication?: LoadedDeploymentAuthentication;
  private localAccountConfiguration?: LocalAccountConfiguration;
  /** #4305: process configuration that decides sharing; empty when Settings does. */
  private readonly accountSharingLockedBy: readonly string[];
  /** What others could open in this home until this start (`private-home-state`). */
  private narrowedHomeState: readonly string[] = [];
  /** #4305: this boot is trying a staged Settings change. */
  private accountSharingApplying = false;
  /** #4305: why the stored Settings choice is not in effect this boot. */
  private accountSharingStartupFailure?: string;
  private localAccounts?: LoadedLocalAccounts;
  private applicationSessions?: ReturnType<
    typeof createApplicationSessionRuntime
  >;
  /**
   * #2893 opt-in native Device request-proof pilot. Composed only behind an
   * explicit opt-in AND a supported provider/session capability; any
   * unsupported configuration fails closed at startup.
   */
  private nativeDeviceProofPilot?: NativeDeviceProofRuntime;
  private nativeRelayEnrollment?: NativeRelayEnrollmentService;
  private nativeSurfaceRegistry?: NativeSurfaceRegistry;
  private relayEnrollment?: Awaited<
    ReturnType<typeof createRelayEnrollmentRuntime>
  >;
  private readonly pluginInstallationHost: PluginInstallationHost;
  private configLoader: ConfigLoader;
  private appConfig!: AppConfig;
  private logger: Logger;
  private readonly buildProvenanceSnapshot?: BuildProvenanceSnapshot;
  private readonly managedPolicy: LoadedManagedPolicy | null = null;
  private readonly listenerAdmission: ManagedListenerAdmission;
  /** One persistent grant store shared by default and persisted managed agents. */
  private readonly unattendedGrantStore: UnattendedGrantStore;
  private readonly discordGatewayService: DiscordGatewayService;
  readonly chatApps: ChatAppCore;
  private readonly pluginBrowserRecovery: PluginBrowserRecovery;
  private readonly pluginOperationalContributions: PluginOperationalContributions;
  private readonly resolveUnattendedGrant: NonNullable<
    AgentHooksDeps['resolveUnattendedGrant']
  >;
  private voltAgent?: VoltAgent;
  /** #6654: Station's API server; Station, not VoltAgent, stops it. */
  private httpServer?: StationHttpServer;
  private mcpConfigs: Map<string, MCPConnection> = new Map();
  private readonly mcpCustody = new MCPLocalConnectionCustody();
  private mcpConnectionStatus: Map<string, ToolServerConnectionStatus> =
    new Map();
  /** Set once the first Agents are published, and taken away by shutdown. */
  private lateToolServersReady = false;
  private readonly lateToolServers = new LateToolServers({
    custody: this.mcpCustody,
    agentServers: () => this.runningAgentToolServers(),
    agentTools: (slug) => this.agentTools.get(slug) ?? [],
    statuses: () => this.mcpConnectionStatus,
    // Strands keeps its own clients and never replaces one.
    isPublished: (connection) =>
      this.appConfig?.runtime === 'strands' ||
      [...this.mcpConfigs.values()].includes(connection as MCPConnection),
    ready: () =>
      this.lateToolServersReady &&
      this.getStableAgentConfigurationRevision() !== null,
    serialize: (operation) => this.serializeAgentConfigurationAccess(operation),
    rebuild: (slug) => this.rebuildAgentWithLateTools(slug),
    changed: () => this.emitAgentsChanged(),
    logger: () => this.logger,
  });
  private retiredMcpConfigs = new Set<{ disconnect(): Promise<void> }>();
  private integrationMetadata: Map<
    string,
    { type: string; transport?: string; toolCount?: number }
  > = new Map();
  private activeAgents: Map<string, any> = new Map();
  private agentMetadataMap: Map<string, any> = new Map();
  private agentSpecs: Map<string, AgentSpec> = new Map(); // Cache agent specs
  private memoryAdapters: Map<string, FileMemoryAdapter> = new Map();
  private agentTools: Map<string, ITool[]> = new Map(); // Cache loaded tools per agent
  private globalToolRegistry: Map<string, ITool> = new Map(); // All unique tools by name
  private agentFixedTokens: Map<
    string,
    { systemPromptTokens: number; mcpServerTokens: number }
  > = new Map(); // Cache fixed token counts per agent
  private agentHooksMap: Map<string, ReturnType<typeof createAgentHooks>> =
    new Map();
  private toolNameMapping: Map<
    string,
    {
      original: string;
      normalized: string;
      server: string | null;
      tool: string;
    }
  > = new Map(); // Tool name mapping with parsed data
  private toolNameReverseMapping: Map<string, string> = new Map(); // Original -> Normalized for O(1) lookup
  private mcpToolProvenanceGeneration: MCPToolProvenanceGeneration =
    createMCPToolProvenanceGeneration();
  private monitoringEvents = new EventEmitter();
  private monitoringEmitter!: MonitoringEmitter;
  private agentStats = new Map<
    string,
    { conversationCount: number; messageCount: number; lastUpdated: number }
  >();
  private agentStatus = new Map<string, 'idle' | 'running'>();
  private agentConfigurationRevision = 0;
  /** Each external session's pre-tool policy binding, by provider thread. */
  private readonly preToolPolicyGenerations = new PreToolPolicyGenerations();
  private agentConfigurationMutationQueue: Promise<void> = Promise.resolve();
  private agentConfigurationPersistenceQueue: Promise<void> = Promise.resolve();
  private agentConfigurationPersistenceRevision = 0;
  /** Installed-plugin Skill source generation requested versus loaded. */
  private pluginSkillSourceRevision = 0;
  private loadedPluginSkillSourceRevision = 0;
  /**
   * Bumped every time an activation is abandoned at its deadline
   * (archive#3622). It is part of the generation snapshot every reload
   * captures, so an abandoned pass that eventually wakes up fails its own
   * `assertAgentConfigurationRevisions` gate and rolls back instead of
   * publishing a snapshot built before a later writer ran. That is what makes
   * releasing the queue lease safe: the abandoned pass can still be running,
   * but it can no longer become a second writer over the live agent maps.
   */
  private agentConfigurationActivationEpoch = 0;
  /** Overridable so suites can prove the bound without waiting for it. */
  private agentConfigurationActivationDeadlineMs =
    AGENT_CONFIGURATION_ACTIVATION_DEADLINE_MS;
  private agentConfigurationShutdownDrainGraceMs =
    AGENT_CONFIGURATION_SHUTDOWN_DRAIN_GRACE_MS;
  private agentConfigurationMutationsClosed = false;
  /** The external engine the built-in Agent last bound to, if any. */
  private boundBuiltinEngine: BuiltinAgentEngineBinding | null = null;
  /** Identity of the last automatic write. A saved choice alone cannot prove it. */
  private builtinAdoption?: { connectionId: EngineConnectionId };
  /** Agents that could not be built, `default` for the Assistant. */
  private agentsLeftOut = new Set<string>();
  private leftOutRetry: NodeJS.Timeout | undefined;
  private leftOutRetryAttempt = 0;
  private readonly builtinEngineRecheck = new BuiltinEngineRecheck({
    awaitsCheck: async () =>
      this.builtinEngineAwaitsCheck(
        await this.configLoader.loadAppConfig(),
        await this.listEngineConnections(),
      ),
    reload: async () => {
      await this.reloadDefaultAgent();
      // An open page shows the engine found, and Settings reads it anew.
      this.emitAgentsChanged();
      this.eventBus.emit(SERVER_EVENTS.CONFIG_CHANGED, { source: 'config' });
    },
    stopped: () => this.agentConfigurationMutationsClosed,
    onError: (error) =>
      this.logger.warn('Built-in agent engine could not be rechecked', {
        error: errorMessage(error),
      }),
    timers: () => this.timers,
  });
  private loadedProviderLaunchabilityRevision: number | null = null;
  private loadedAppConfigLaunchabilityRevision: number | null = null;
  private loadedSelectedPackageFingerprint: string | null = null;
  private shutdownPromise: Promise<void> | null = null;
  private initializeInFlight: Promise<void> | null = null;
  private configurationReconciliationScheduled = false;
  /**
   * Narrow agent activations currently running, keyed by slug. Present for
   * exactly as long as the work is — see `trackAgentActivation`.
   *
   * Initialized lazily at both use sites as well as here. Several runtime
   * suites build a partial instance with `Object.create(StationRuntime.
   * prototype)` and assign only the fields they need, so a class field that
   * only a real constructor populates turns "I added an index" into a
   * TypeError inside every such harness — which is exactly how this arrived
   * (the registry-publication rollback test stopped registering anything at
   * all). An in-memory index has no reason to demand construction.
   */
  private agentActivationsInFlight = new Map<string, Promise<void>>();
  /**
   * The latest durable write for each slug and how many reloads missed it.
   * Only a pending save means "activating" to the tools route. A deletion
   * still needs a reload to retire any previously active instance.
   */
  private agentsAwaitingReconciliation = new Map<
    string,
    { attempts: number; expected: 'present' | 'absent' }
  >();
  /**
   * Slugs whose activation was tried and kept failing. Recorded so a read
   * route can stop saying "still activating" — which was true for a while and
   * then became a lie — and say what actually went wrong instead.
   */
  private agentActivationFailures = new Map<
    string,
    { reason: string; at: string }
  >();
  private configurationReconciliationAttempt = 0;
  private reconciliationChurnWindowStartMs = 0;
  private reconciliationChurnCount = 0;
  private readonly nativeEngineAdoptionAbort = new AbortController();
  /**
   * The in-flight adoption window, held so shutdown can wait for it
   * (station#1815).
   *
   * Aborting the signal above ends the retry SCHEDULE. It says nothing about
   * a PATH probe or an agent-registry write already running, and this runtime
   * owns the home's runtime lease until shutdown releases it — so releasing
   * on the abort alone handed the home away with a writer still live. Live
   * symptom (#1791): `STATION_HOME_RESET_REQUIRED` and `ENOENT: rename` out
   * of the adoption, minutes after the case that started it had ended.
   */
  private nativeEngineAdoptionSettled?: Promise<unknown>;
  /**
   * station#1586 (item 6, fix round M2): aborted on shutdown so the boot-time
   * prerequisite priming settles instead of outliving the runtime, exactly
   * like the adoption window beside it.
   *
   * What it bounds is the PRIMING, not the child process. `ClaudeAdapter`
   * deliberately does not forward a caller's signal into its shared
   * `--version` probe (one caller abandoning readiness must not abort an
   * observation another is awaiting — see `versionProbe`'s comment), so a
   * probe already spawned still runs to its own 30s ceiling.
   * Nor does it cut a prime already under way: the signal is read once,
   * before the first await, and the adapter drops it on the way to
   * `runCommand`. What it does, exactly and only, is prevent a prime from
   * STARTING after shutdown. Killing the child, or interrupting a prime in
   * flight, would need a change in the adapter's shared-probe contract.
   */
  private readonly enginePrerequisitePrimingAbort = new AbortController();
  private configurationSourceUnsubscribers: Array<() => void> = [];
  private stopConversationTitleGeneration?: () => void;
  private promptSuggestions?: PromptSuggestions;
  private stopTaskLifecycleEvents?: () => void;
  private taskWorktreeRetryAdmissionClosed = false;
  private readonly taskWorktreeRetries = new Set<Promise<void>>();
  private readonly sessionExitFinalizations = new Set<Promise<void>>();
  private readonly assignmentClaimUpdates = new Set<Promise<void>>();
  private schedulerService?: SchedulerService;
  private keepAwake?: KeepAwake;
  private kitLifecycleReady: Promise<void> = Promise.resolve();
  private notificationService?: NotificationService;
  private projectTaskRoomRuntime?: ProjectTaskRoomRuntime;
  private stopWorktreeSizes?: () => void;
  /** #90 Browser pane (personal hosts only); its Chromium processes stop with us. */
  private browserService?: BrowserService;
  private taskRecordings?: TaskBrowserRecording;
  private taskRecordingsShutdown?: Promise<void>;
  private deviceToolchainService?: DeviceToolchainService;
  /** #1970 device sessions (personal hosts only); their decoders stop with us. */
  private deviceSessions?: DeviceSessionService;
  private agentActivityPublisher?: AgentActivityPublisher;
  /** #3851: the server's own update lifecycle. */
  private serverUpdate?: ServerUpdateCoordinator;
  /** #3851: the warning for a session recovery that does not settle. */
  private recoveryWarningTimer?: ReturnType<typeof setTimeout>;
  private notificationDeliveryRouter?: NotificationDeliveryRouter;
  /** #90 live surfaces (personal hosts only); disposed after the browsers. */
  private liveSurfaceRegistry?: LiveSurfaceRegistry;
  /** Epic #2323 S3: draft watchers and built drafts, released on shutdown. */
  private pluginDraftService?: { dispose(): void };
  /** #1973 SSH device hosts: their sessions, ssh sessions and forwards. */
  private deviceHosts?: { dispose(): Promise<void> };
  private taskRoomAcceptanceControl?: TaskRoomAcceptanceControl;
  private metricsLog: Array<{
    timestamp: number;
    agentSlug: string;
    event: string;
    conversationId?: string;
    messageCount?: number;
    cost?: number;
  }> = [];
  private eventLogPath: string;
  private eventLog: RuntimeEventLog;
  private modelCatalog?: BedrockModelCatalog;
  private usageAggregator?: UsageAggregator;
  private port: number;
  private host?: string;
  private approvalRegistry: ApprovalRegistry;
  private readonly claudeTranscriptSource = new ClaudeTranscriptSessionSource();
  // Discovery also reads the Codex homes Station points its own sessions at
  // (connection config home, app home, credential profiles), so a session
  // run under one of them is found and continues in that same home.
  private readonly codexRolloutSource = new CodexRolloutSessionSource({
    listConfiguredHomes: () =>
      configuredEngineHomes({
        engine: 'codex',
        loadConnectionSettings: async () =>
          (await this.configLoader.loadAppConfig()).agentConnections?.codex,
      }),
  });
  private readonly openCodeSessionSource = new OpenCodeSessionSource();
  private bedrockAdapter = new BedrockAdapter();
  // The Claude adapter's app-home settings and connection-launch resolver,
  // held here so the confinement preflight (#4774) reads the same ones a
  // start does. Comments on their use sit at the adapter options below.
  private readonly claudeAppHomeSettings: CredentialProfileAppHomeEnvOptions = {
    engine: 'claude',
    loadConnectionSettings: async () =>
      (await this.configLoader.loadAppConfig()).agentConnections?.claude,
    warn: (message) =>
      (this.logger?.warn as ((...a: unknown[]) => void) | undefined)?.(message),
    selectCredential: (settings) =>
      selectCredentialFromSettings('claude', settings),
  };
  private readonly claudeConnectionLaunch = async (
    guard?: ConnectionLaunchGuard,
  ) => {
    const config = await this.configLoader.loadAppConfig();
    // The launch environment is built from this read, so a start that was
    // shown an account is judged against it as well.
    if (guard)
      assertSettingsCredentialExpectation(
        this.claudeAppHomeSettings,
        config.agentConnections?.claude,
        guard.credentialProfileRef,
        guard.expectedCredential,
      );
    // A route that arrives from the stored file with no passing check for its
    // current configuration is asked once here, before the engine is started.
    return this.connectionService.checkedEngineProxyLaunch(
      'claude',
      config.agentConnections?.claude?.config,
    );
  };
  private claudeAdapter = new ClaudeAdapter({
    promptSuggestionsEnabled: () => this.promptSuggestions?.enabled() ?? false,
    onPromptSuggestion: (threadId, turnId, text) =>
      this.promptSuggestions?.publish(threadId, turnId, text),
    isCoordinatorSession: (threadId) =>
      this.isClaudeCoordinatorSession(threadId),
    resolveCoordinatorStationControl: async (threadId) =>
      this.orchestrationService?.resolveCoordinatorStationControl(threadId),
    coordinatorGenerationForSession: (threadId) =>
      coordinatorGeneration(
        this.orchestrationEventStore.conversationForSession(threadId)
          ?.conversationId ?? threadId,
      ),
    resolvePluginGateways: (input) => this.resolvePluginGateways(input),
    resolveMcpOAuth: (input) => this.resolveExternalMcpOAuth(input),
    nativeSessionOwnership: {
      assertMutable: (sessionId) =>
        this.orchestrationEventStore.assertNativeSessionMutable(sessionId),
      claim: (key, sessionId, rebind) =>
        this.orchestrationEventStore.claimNativeSessionIdentity(
          key,
          sessionId,
          rebind,
        ),
      retired: (sessionId) =>
        this.orchestrationEventStore.recordNativeSessionRetired(sessionId),
    },
    resolveSourceHome: (affinity) =>
      this.claudeTranscriptSource.resolveSourceHome(affinity),
    resolvePreToolPolicy: (input) =>
      this.resolveExternalPreToolPolicy(input, 'authentic'),
    // Skills materialization opt-in (docs/design/connections-onboarding.md
    // §5) — closures only; `this.configLoader`/`this.skillService` are
    // assigned later in the constructor body, but neither closure is
    // invoked until a session actually starts, well after construction
    // completes.
    getProvideSkills: async () => {
      const appConfig = await this.configLoader.loadAppConfig();
      const provideSkills =
        appConfig.agentConnections?.claude?.config?.provideSkills;
      return Array.isArray(provideSkills)
        ? provideSkills.filter((id): id is string => typeof id === 'string')
        : undefined;
    },
    // Claude Code's Artifact tool (AppConfig.claudeArtifactsEnabled), read
    // per session start; same lazy-capture posture as `getProvideSkills`.
    getArtifactsEnabled: async () =>
      (await this.configLoader.loadAppConfig()).claudeArtifactsEnabled === true,
    resolveSkillDir: async (id) => {
      try {
        const skill = await this.skillService.getSkill(id);
        return skill.path || null;
      } catch {
        return null;
      }
    },
    // App-home profile opt-in (archive#896, agent-engine-unification.md §6.1's
    // overlay model, channel 2). `undefined` ⇒ the SDK spawn keeps today's
    // byte-identical behavior (full process env, no CLAUDE_CONFIG_DIR
    // override) — this closure is only invoked at `startSession` time, well
    // after construction, same lazy-capture posture as `getProvideSkills`.
    // Legacy no-ref lookup failures degrade to the global config. An explicit
    // or configured credential profile fails closed so a successful turn can
    // never be attributed to credentials that were not actually applied.
    // #2966: a selected profile's env overlay joins its home key here
    // (`credential-profile-env.ts` owns the merge and its exclusions).
    getAppHomeEnv: createCredentialProfileAppHomeEnvResolver(
      this.claudeAppHomeSettings,
    ),
    // station#2072: per-connection env overrides + explicit config home
    // (`config.env`, `config.configHome`) — re-sanitized and tilde-expanded
    // by `connectionSpawnEnv`, so a hand-edited config file meets the same
    // rules the write-time sanitizer enforced. `undefined` when the
    // connection configured neither — the adapter then keeps today's
    // byte-identical spawn env. Lazy-captured posture identical to
    // `getAppHomeEnv` above: only invoked at spawn time, well after
    // construction.
    getConnectionLaunch: this.claudeConnectionLaunch,
    // Station#1157 review fix (MEDIUM): the built-in station-control MCP
    // server needs THIS instance's actual bound port, not
    // `process.env.PORT`/`STATION_PORT` (stale/unset under `PORT=0`/
    // auto-allocate — see `stationControlSpawnEnv`'s doc comment). `this.port`
    // is assigned later in the constructor body (field initializers run
    // first, same lazy-capture posture as `getProvideSkills` above), but
    // this closure is only invoked at `startSession` time, well after
    // construction completes.
    getStationControlEnv: () => stationControlSpawnEnv(this.port),
    // Station #90 lane D (station #122): station-control runs IN-PROCESS for
    // Claude (`station-control-in-process.ts`), so neither the internal API
    // token nor a caller token ever reaches the CLI's `--mcp-config` argv.
    // The record resolver is read lazily: the orchestration service is
    // assigned after this field initializer runs. The same options serve the
    // built-in browser tools (`station-browser`, #90 D14) in-process too.
    ...claudeInProcessStationControlOptions(() =>
      this.orchestrationService
        ? createStationControlCallerRecordResolver(
            this.stationControlRecordSources(),
          )
        : undefined,
    ),
    // `this.logger` is not assigned until later in the constructor body
    // (field initializers run first) — wrap it in a lazily-evaluated shim
    // rather than capturing `this.logger` (which would freeze in as
    // `undefined`).
    logger: {
      warn: (msg: string, ...args: unknown[]) =>
        (this.logger?.warn as ((...a: unknown[]) => void) | undefined)?.(
          msg,
          ...args,
        ),
    },
    // #4769: each distinct broker decision of a restricted session, kept in
    // the Station log (content-free: host, port, verdict, reason, time).
    logNetworkDecision: (details: Record<string, unknown>) =>
      (this.logger?.info as ((...a: unknown[]) => void) | undefined)?.(
        'Confined network decision',
        details,
      ),
  });
  private readonly codexAppHomeSettings: CredentialProfileAppHomeEnvOptions = {
    engine: 'codex',
    loadConnectionSettings: async () =>
      (await this.configLoader.loadAppConfig()).agentConnections?.codex,
    warn: (message) =>
      (this.logger?.warn as ((...a: unknown[]) => void) | undefined)?.(message),
    selectCredential: (settings) =>
      selectCredentialFromSettings('codex', settings),
  };
  private codexAdapter = new CodexAdapter({
    promptSuggestionsEnabled: () => this.promptSuggestions?.enabled() ?? false,
    toolFamiliesEnabled: () => this.codexToolFamiliesEnabled(),
    resolveBoundToolPolicy: (input) =>
      this.resolveExternalPreToolPolicy(input, 'authentic'),
    boundToolsEpoch: () =>
      this.featurePreviews.generation('codex-bound-browser-device-tools'),
    boundToolsEnabled: () =>
      this.codexBoundToolsPreview?.select({
        enabled: () => true,
        disabled: () => false,
      }) ?? false,
    createBoundTools: (input) =>
      createCodexBoundToolServer({
        ...input,
        resolveRecord: createStationControlCallerRecordResolver(
          this.stationControlRecordSources(),
        ),
        dispatch: (request) => {
          if (!this.codexToolDispatch)
            throw new Error('Station tool dispatch unavailable');
          return this.codexToolDispatch(request);
        },
      }),
    resolvePluginGateways: (input) => this.resolvePluginGateways(input),
    resolveMcpOAuth: (input) => this.resolveExternalMcpOAuth(input),
    nativeSessionOwnership: {
      assertMutable: (sessionId) =>
        this.orchestrationEventStore.assertNativeSessionMutable(sessionId),
      claim: (key, sessionId, rebind) =>
        this.orchestrationEventStore.claimNativeSessionIdentity(
          key,
          sessionId,
          rebind,
        ),
      retired: (sessionId) =>
        this.orchestrationEventStore.recordNativeSessionRetired(sessionId),
    },
    resolveSourceHome: (affinity) =>
      this.codexRolloutSource.resolveSourceHomeWithRefresh(affinity),
    // A session found in a credential-profile home runs with that profile's
    // overlay too, as a profile spawn would (proxy URL, masked ambient keys).
    resolveSourceHomeEnv: (sourceHome) =>
      credentialProfileEnvForHome(
        {
          engine: 'codex',
          loadConnectionSettings: async () =>
            (await this.configLoader.loadAppConfig()).agentConnections?.codex,
          warn: (message) =>
            (this.logger?.warn as ((...a: unknown[]) => void) | undefined)?.(
              message,
            ),
        },
        sourceHome,
      ),
    // App-home profile opt-in (archive#896 wave 2, agent-engine-unification.md
    // §6.1's overlay model, channel 2) — mirrors claudeAdapter's
    // getAppHomeEnv closure above; codex has no `getProvideSkills` analog
    // (skills stay claude/workspace-channel only this wave). As above,
    // selected-profile failures block the spawn instead of falling back.
    getAppHomeEnv: createCredentialProfileAppHomeEnvResolver(
      this.codexAppHomeSettings,
    ),
    // station#2072: codex counterpart of claudeAdapter's getConnectionEnv
    // closure above — same sanitization, same lazy capture, `CODEX_HOME`
    // as the config-home key.
    getConnectionLaunch: async (guard) => {
      const config = await this.configLoader.loadAppConfig();
      // As the Claude launch above: judged against the read it is built from.
      if (guard)
        assertSettingsCredentialExpectation(
          this.codexAppHomeSettings,
          config.agentConnections?.codex,
          guard.credentialProfileRef,
          guard.expectedCredential,
        );
      return this.connectionService.checkedEngineProxyLaunch(
        'codex',
        config.agentConnections?.codex?.config,
      );
    },
    // archive#1195: the wire-safe substitution for the built-in
    // station-control server (see codex-mcp-passthrough.ts's header
    // comment) — mints a per-session, short-lived, station-control-scoped
    // bearer token and returns the URL it authenticates against THIS
    // instance's own station-control HTTP/SSE MCP endpoint
    // (station-control-mcp-route.ts). `this.port` is assigned early in the
    // constructor body (same lazy-capture posture as
    // `getStationControlEnv` above), but this closure is only invoked at
    // `startSession` time, well after construction completes.
    // #2376 slice 3: the adapter passes `toolFamilies` only for a session
    // it admitted (preview on, qualified Codex version, header-token path);
    // every other mint starts with the whole catalog.
    mintStationControlMcpAuth: (
      threadId: string,
      tenantExecutionContext,
      allowedTools,
      generation,
      toolFamilies,
    ) =>
      mintCodexStationMcpHeaderAuth({
        port: this.port,
        sessionId: threadId,
        conversationId:
          this.orchestrationEventStore.conversationForSession(threadId)
            ?.conversationId ?? threadId,
        serverId: 'station-control',
        tenantExecutionContext,
        allowedTools,
        coordinatorGeneration: generation,
        toolFamilies: toolFamilies === true,
      }),
    mintStationKnowledgeMcpAuth: (
      threadId,
      tenantExecutionContext,
      allowedTools,
      generation,
    ) =>
      mintCodexStationMcpHeaderAuth({
        port: this.port,
        sessionId: threadId,
        conversationId:
          this.orchestrationEventStore.conversationForSession(threadId)
            ?.conversationId ?? threadId,
        serverId: 'station-knowledge',
        tenantExecutionContext,
        allowedTools,
        coordinatorGeneration: generation,
      }),
    revokeStationControlMcpAuth: (threadId: string) =>
      revokeStationControlMcpToken(threadId),
    // `this.logger` is not assigned until later in the constructor body
    // (field initializers run first) — wrap it in a lazily-evaluated shim
    // rather than capturing `this.logger` (which would freeze in as
    // `undefined`).
    logger: {
      warn: (msg: string, ...args: unknown[]) =>
        (this.logger?.warn as ((...a: unknown[]) => void) | undefined)?.(
          msg,
          ...args,
        ),
    },
  });
  // Muse Code runs one `muse serve` host per session (#2452), so approvals
  // reach Station and workflow subagents appear as child work; a session
  // whose host cannot be used falls back to one `muse exec` per turn. A
  // connection's credential profile gives Muse its own app home (#1942), read
  // through these settings; the default profile keeps the user's own Muse
  // home. The logger closure reads `this.logger` lazily for the same reason
  // the Codex one above does.
  private readonly museAppHomeSettings: CredentialProfileAppHomeEnvOptions = {
    engine: 'muse',
    loadConnectionSettings: async () =>
      (await this.configLoader.loadAppConfig()).agentConnections?.muse,
    warn: (message) =>
      (this.logger?.warn as ((...a: unknown[]) => void) | undefined)?.(message),
    selectCredential: (settings) =>
      selectCredentialFromSettings('muse', settings),
  };
  // #6067: the credential for a chat's default Station tools on the engines
  // that take only that set (Muse, the Copilot SDK). The ACP header mint,
  // always with the tool list: it answers with the list the credential is
  // held to, and the adapter delivers nothing unless that is the list it
  // asked for. `this.port` is read at session start, as the Codex mint's is.
  private readonly stationDefaultToolsMcp: StationDefaultToolsMcpOptions = {
    mintStationControlMcpAuth: (threadId, allowedTools) =>
      mintStationControlMcpHeaderAuth(
        this.port,
        threadId,
        undefined,
        'station-control',
        false,
        undefined,
        allowedTools,
      ),
    revokeStationControlMcpAuth: (threadId) =>
      revokeStationControlMcpToken(threadId),
  };
  private museAdapter = new MuseAdapter({
    ...this.stationDefaultToolsMcp,
    getConnectionLaunch: async () => ({
      binaryPath: (await this.configLoader.loadAppConfig()).agentConnections
        ?.muse?.config?.binaryPath,
    }),
    // A host on a schema fingerprint nobody verified is checked against its
    // own schema export (`muse-serve-schema.ts`).
    serve: { schemaCommandRunner: runMuseSchemaCommand },
    // #1942: Muse's credential profiles, through the same resolver as the
    // Claude and Codex adapters (lazy: invoked at session start only).
    getAppHomeEnv: createCredentialProfileAppHomeEnvResolver(
      this.museAppHomeSettings,
    ),
    peekAppHomeEnv: () =>
      createCredentialProfileAppHomeEnvPeek(this.museAppHomeSettings)(),
    // The engine's own MCP servers, read at session start (`muse mcp list`).
    listMcpServers: runMuseMcpList,
    logger: {
      warn: (msg: string, context?: unknown) =>
        (this.logger?.warn as ((...a: unknown[]) => void) | undefined)?.(
          msg,
          context,
        ),
      info: (msg: string, context?: unknown) =>
        (this.logger?.info as ((...a: unknown[]) => void) | undefined)?.(
          msg,
          context,
        ),
    },
  });
  // GitHub Copilot through the Copilot SDK (docs/decisions/copilot-sdk-engine.md).
  // Built here, before the preview registry exists, so it reads the
  // `copilot-sdk-engine` preview through a lazy selector: until the bind in
  // the constructor runs, and on a hosted runtime where it never binds,
  // every selection takes the disabled branch.
  private copilotSdkPreview: FeaturePreviewSelector | undefined;
  private copilotSdkAdapter = new CopilotSdkAdapter({
    ...this.stationDefaultToolsMcp,
    getConnectionLaunch: async () => ({
      binaryPath: (await this.configLoader.loadAppConfig()).agentConnections?.[
        'copilot-sdk'
      ]?.config?.binaryPath,
    }),
    preview: {
      select: (branches) =>
        this.copilotSdkPreview
          ? this.copilotSdkPreview.select(branches)
          : branches.disabled(),
    },
    logger: {
      warn: (msg: string, context?: unknown) =>
        (this.logger?.warn as ((...a: unknown[]) => void) | undefined)?.(
          msg,
          context,
        ),
      info: (msg: string, context?: unknown) =>
        (this.logger?.info as ((...a: unknown[]) => void) | undefined)?.(
          msg,
          context,
        ),
    },
  });
  private ollamaAdapter = new OllamaAdapter();
  private orchestrationService!: OrchestrationService;
  private failedInitializationOrchestration?: OrchestrationService;
  private nativeForkStoredReadBinder?: import('../../security/native-fork-read-admission.js').NativeForkReadAdmissionDomain['bindAtConversationMount'];
  private projectRoomRuntime?: { close(): Promise<void> };
  private resourcePosture?: import('../../services/infra/resource-posture.js').RuntimeResourcePostureProbe;
  private attachedSessionFollowService?: AttachedSessionFollowService;
  private consoleBridgeService?: ConsoleBridgeService;
  private orchestrationEventStore: EventStore;
  private registryTrustPolicyAuthority?: RegistryTrustPolicyAuthority;
  /**
   * The store `startStoreIntegrityVerification` verifies on a schedule. Held
   * because the constructor's own derivation is a local, and re-deriving it at
   * the timer is how two seams end up naming different files.
   */
  private orchestrationDatabasePath: string;
  /**
   * Stops the scheduled store verification, including a probe already
   * running. Clearing the interval alone would leave that child reparented to
   * init when `gracefulShutdown` exits the process (archive#3218 review).
   */
  private stopStoreIntegrityVerification?: () => void;
  private stopHealthChecks?: () => Promise<void>;
  private readonly operationalEventPublisher: OperationalEventPublisher;
  private readonly pluginOperationalEventSubscriptions: PluginOperationalEventSubscriptionService;
  private readonly stationHomeRuntimeLease: StationHomeRuntimeLease;

  // Services
  private agentService!: AgentService;
  private skillService!: SkillService;
  private mcpService!: MCPService;
  private secretBindingAdministration!: FileSecretBindingAdministration;
  private secretBindingIntegrationAdministration!: SecretBindingIntegrationAdministration;
  private layoutService!: LayoutService;
  private storageAdapter!: FileStorageAdapter;
  private projectService!: ProjectService;
  private repositoryAcquisitions!: RepositoryAcquisitionService;
  private providerService!: ProviderService;
  private proposedChangeService!: ProposedChangeService;
  private connectionService!: ConnectionService;
  private knowledgeService!: KnowledgeService;
  private knowledgeStoreProvider!: KnowledgeStoreProvider;
  private fileTreeService!: FileTreeService;
  private readonly taskGraphService: AuthoredTaskGraph;
  private runtimeSearch?: RuntimeSearch;
  private searchAdmissionStopped = false;
  private searchRetirementRequired = false;
  private readonly taskDispatchAssignmentClaims: Pick<
    AssignmentClaimService,
    'claim' | 'release' | 'status'
  >;
  private readonly resolveTaskDispatchWorkspace: WorkspacePathResolver;
  private taskDispatcher!: AuthoredTaskDispatcher;
  /** #4003: the one exact-identity tracker reader (host `gh` login). */
  private readonly workItemObserver: WorkItemObserver =
    new GitHubWorkItemObserver();
  /** #4508: Task follow-ups; the scheduler's poller writes, briefs read. */
  /**
   * #5869: whether a Session is a held automation chat kept from another
   * Session's Agent. The routes compose the hold after the dispatcher, so
   * they fill this in; until then every other Session's last turn is
   * withheld from a dispatch brief (`briefWithholds`).
   */
  private readonly automationChatHoldForBrief: AutomationChatHoldForBrief = {};
  private readonly taskFollowUps = new TaskFollowUpStoreHolder(() =>
    taskFollowUpStorePath(this.configLoader.getProjectHomeDir()),
  );
  /**
   * #4771: what became of each worktree Session's output. Absent without an
   * orchestration store; Session-exit cleanup then records nothing.
   */
  private worktreeOutputSettlements?: WorktreeOutputSettlementService;
  private readonly worktreeProvisioning = new WorktreeProvisioningService(
    undefined,
    undefined,
    {
      namedFiles: (folder) =>
        filesNamedInChats(this.orchestrationEventStore, folder),
    },
  );
  private ptyAdapter!: IPtyAdapter;
  private readonly scopedTerminals: { sessions?: TerminalSessions<Request> } =
    {};
  private voiceService!: VoiceSessionService;
  private voiceWsAttached = false;
  private runtimeVoiceAgentProvisioned = false;
  private acpBridge: ACPManager;
  private feedbackService: FeedbackService;
  private environmentSecurityService: EnvironmentSecurityService;
  /**
   * This Station's own environment id, captured once identity is initialized
   * (archive#1398). `null` before then, and a `null` here means fleet
   * routing stays unwired rather than stamping receipts with a placeholder
   * identity — a receipt that cannot say whose decision it records is not a
   * receipt.
   */
  private stationEnvironmentId: string | null = null;
  /** archive#1398 — see {@link StationRuntime.fleetProbes}. */
  private fleetProbeService: FleetProbeService | undefined;
  private readonly featurePreviews: FeaturePreviewRegistry;
  private pluginGatewayPreview?: FeaturePreviewSelector;
  private readonly pluginGatewayEnabled = () =>
    this.pluginGatewayPreview?.select({
      enabled: () => true,
      disabled: () => false,
    }) === true;
  private readonly pluginGatewaySource = async (slug: string, id: string) => {
    if (
      !this.pluginGatewayEnabled() ||
      !/^[a-z0-9][a-z0-9-]*$/.test(slug) ||
      !/^agent-plugin-[a-f0-9]{24}$/.test(id)
    )
      return undefined;
    const marker = () =>
      pluginAgentInstallationBinding(
        join(this.configLoader.getProjectHomeDir(), 'agents', slug),
      );
    const owner = marker();
    if (!owner?.generation) return undefined;
    const preview = this.featurePreviews.generation('plugin-tool-gateway');
    const origin = (await this.configLoader.listIntegrations()).find(
      (t) => t.id === id,
    )?.origin;
    if (origin?.kind !== 'plugin' || origin.pluginName !== owner.plugin)
      return undefined;
    const generation = JSON.stringify([
      owner.plugin,
      owner.generation,
      preview,
    ]);
    const spec = await this.configLoader.loadAgent(slug);
    const { definition, contributed } =
      await this.configLoader.loadIntegrationWithOwnership(id);
    if (
      !contributed ||
      definition.id !== id ||
      marker()?.generation !== owner.generation ||
      this.featurePreviews.generation('plugin-tool-gateway') !== preview ||
      !this.pluginGatewayEnabled()
    )
      return undefined;
    const names = pluginGatewayTools(spec, definition);
    return names.length ? { definition, generation, names } : undefined;
  };
  private readonly resolvePluginGateways: ResolvePluginGateways = (input) =>
    resolvePluginGateways(input, {
      port: this.port,
      source: this.pluginGatewaySource,
      policy: (launch) =>
        this.resolveExternalPreToolPolicy(launch, 'authentic', true),
      active: (thread) => this.orchestrationService.hasActiveTurn(thread),
      mcp: this.mcpService,
      audit: (server, tool, outcome) =>
        this.logger.info('Plugin tool gateway', {
          server,
          tool,
          outcome,
          threadId: input.threadId,
        }),
    });
  private localV1GatewayPreview?: FeaturePreviewSelector;
  private lspCodeIntelligence?: {
    preview: FeaturePreviewSelector;
    pool: LspPoolService;
  };
  private readonly stationAgentPromptPolicy?: ConstructorParameters<
    typeof VoltAgentFramework
  >[0];
  private codexToolDispatch?: (request: Request) => Promise<Response>;
  private projectWorkingConfiguration: ProjectWorkingRuntime | undefined;
  private learningReview: LearningReviewRuntime | undefined;
  private reviewedTariffConfiguration:
    | ReviewedTariffConfigurationService
    | undefined;
  private reviewedTariffsPreview: FeaturePreviewSelector | undefined;
  private readonly reviewedTariffsEnabled = () =>
    this.reviewedTariffsPreview?.select({
      enabled: () => true,
      disabled: () => false,
    }) ?? false;
  private readonly getReviewedTariffConfiguration = () => {
    if (!this.reviewedTariffsEnabled()) return undefined;
    try {
      return (this.reviewedTariffConfiguration ??=
        new ReviewedTariffConfigurationService(
          join(this.configLoader.getProjectHomeDir(), 'security'),
        ));
    } catch {
      return undefined;
    }
  };
  /** Bound during composition, then selected at the fleet-routing branch. */
  private fleetConsumerProbesPreview!: FeaturePreviewSelector;
  private providerFailoverPreview?: FeaturePreviewSelector;
  private readonly providerFailoverEnabled = () =>
    this.providerFailoverPreview?.select({
      enabled: () => true,
      disabled: () => false,
    }) === true;
  /** Chat images from the host (`AppConfig.chatHostImages`), graduated. */
  private chatHostImages!: ChatHostImagesSetting;
  private memberPasskeysPreview!: FeaturePreviewSelector;
  /** #4305: gates the Settings control, not deployment configuration. */
  private accountSharingSettingPreview!: FeaturePreviewSelector;
  /** #6048: absent in a hosted runtime, which never binds it. */
  private hostReachabilityPreview?: FeaturePreviewSelector;
  private codexBoundToolsPreview?: FeaturePreviewSelector;
  private codexToolFamiliesPreview?: FeaturePreviewSelector;
  /** The `codex-tool-families` preview's current choice. */
  private codexToolFamiliesEnabled(): boolean {
    return (
      this.codexToolFamiliesPreview?.select({
        enabled: () => true,
        disabled: () => false,
      }) ?? false
    );
  }
  private coordinatorSessionPreview?: FeaturePreviewSelector;
  /** #6067: default orchestration tools; never bound on a hosted Station. */
  private stationDefaultToolsPreview?: FeaturePreviewSelector;
  /** #5062/#5065/#5068: the `project-coordination` preview's composition. */
  /**
   * Composed with the services; absent until then, so every reader below
   * (initialization deps, routes, dispatch) treats it as optional, like the
   * other runtime collaborators a failed startup may never have built.
   */
  private projectCoordination?: ProjectCoordinationRuntime;
  private openCodeNativeEnginePreview?: FeaturePreviewSelector;
  private sshEnvironmentService: SshEnvironmentService;
  private timers: NodeJS.Timeout[] = [];
  private analyticsMaintenance?: (
    assertRuntime: () => Promise<void>,
  ) => Promise<void>;
  public readonly eventBus = new EventBus();
  // archive#1225: shared per-user live-`/events`-subscriber presence for
  // `createOrchestrationRoutes` — see
  // `ConfigureRuntimeRoutesContext.orchestrationStreamPresence`'s doc.
  public readonly orchestrationStreamPresence = new OrchestrationStreamPresence(
    {
      onRosterOp: (op) => orchestrationStreamPresenceRosterOps.add(1, { op }),
    },
  );
  // #2585: which surfaces are being looked at. Written by the focus route,
  // read by notification delivery; one instance so both see the same truth.
  public readonly focusPresence = new FocusPresence();
  private framework!: VoltAgentFramework | StrandsFramework;
  // Different-origin MCP Apps sandbox proxy. It uses an ephemeral loopback port
  // by default; MCP_UI_FRAME_PORT can pin that port for deployments.
  private mcpUiFrameServer: MCPUIFrameServer | null = null;
  // archive#3677: the distinct-origin consent surface. The channel service
  // (transaction store + truthful availability state) exists from
  // construction so routes can consult it even when the listener never
  // binds; the listener itself starts during initialize.
  // A malformed STATION_OAUTH_CLIENT_METADATA_URL throws here, refusing
  // startup, so sign-in and status reads can rely on it.
  readonly deploymentClientMetadataUrl = deploymentClientMetadataUrl(
    process.env,
  );
  private dynamicRoutesEnabled = () => false;
  private routePublications?: RoutePublications;
  // A malformed STATION_TRUSTED_CONSENT_ORIGIN throws here, refusing startup.
  public readonly consentChannel = new ConsentChannelService({
    trustedOrigin: parseTrustedConsentOrigin(
      process.env[TRUSTED_CONSENT_ORIGIN_ENV],
    ),
    resolvePublication: () =>
      this.routePublications?.resolve() ??
      Promise.resolve({
        consentOrigin: this.consentChannel.trustedOrigin,
        source: 'unavailable',
        appOrigins: [],
        status: 'disabled',
      }),
  });
  private consentListener: ConsentListener | null = null;
  // #3257 (S2b): the operator passkey enrollment ceremony. The registry file is
  // created only when a ceremony actually begins (which needs
  // STATION_TRUSTED_CONSENT_ORIGIN), so a Station that never enrolls a passkey
  // never creates the database; it is closed with the other private stores.
  private operatorPasskeyRegistry?: LazyOperatorPasskeyRegistry;
  private operatorPasskeys?: OperatorPasskeyEnrollmentService;
  private operatorSessions?: OperatorSessionService;
  private usageTelemetry?: UsageTelemetryService;
  /** One durable operation authority shared by route and fleet composition. */
  private actionOperations!: ActionOperationService;
  /** #485: durable receiver request-claim owner for opt-in attempts. */
  private delegationAttemptClaims!: FileDelegationAttemptClaimStore;

  private uninstallCatalogAddressPolicy?: () => void;

  private readonly engineMcpOAuth = createEngineMcpOAuthResolver({
    homeDir: () => this.configLoader.getProjectHomeDir(),
    port: () => this.port,
    getIntegration: (id) => this.mcpService.getIntegration(id),
    needsSignIn: (id, resource) =>
      this.mcpService.markOAuthNeedsSignIn(id, resource),
    // Read per refresh: the field is assigned during startup, after this
    // initializer runs.
    oauthClientSecrets: {
      resolveOAuthClientSecret: (input) =>
        this.secretBindingAdministration.resolveOAuthClientSecret(input),
    },
  });

  /**
   * A plugin change a predecessor did not finish is settled before anything
   * reads the plugins. Almost never needed, so the installer is loaded only then.
   */
  private async settleUnfinishedPluginChanges(): Promise<void> {
    const projectHomeDir = this.configLoader.getProjectHomeDir();
    const pluginsDir = join(projectHomeDir, 'plugins');
    try {
      if (unfinishedPluginFolderChanges(pluginsDir).length === 0) return;
      const { settleUnfinishedPluginChanges } = await import(
        '../../services/plugins/plugin-install-transaction.js'
      );
      await settleUnfinishedPluginChanges({
        agentsDir: join(projectHomeDir, 'agents'),
        pluginsDir,
        projectHomeDir,
        logger: this.logger,
      });
    } catch (error) {
      this.logger.error('Unfinished plugin changes could not be settled', {
        error: errorMessage(error),
      });
    }
  }

  private async resolveExternalMcpOAuth(input: ProviderSessionStartInput) {
    const servers = input.agent?.toolServers ?? [];
    if (
      !servers.some(
        (server) =>
          server.transport === 'sse' || server.transport === 'streamable-http',
      )
    )
      return new Map<string, string>();
    const spec = input.agent
      ? await this.configLoader.loadAgent(input.agent.slug)
      : undefined;
    const principalId = input.tenantExecutionContext
      ? undefined
      : connectedAccountOwnerIdForTurnAccount(
          this.orchestrationService.sessionRecordedOwnerId(input.threadId) !==
            undefined
            ? this.orchestrationService.resolveSessionActingPrincipal(
                input.threadId,
              )?.id
            : currentEngineMcpAccountOwner(),
        );
    return this.engineMcpOAuth(
      servers,
      principalId,
      typeof input.metadata?.projectSlug === 'string'
        ? input.metadata.projectSlug
        : spec?.project,
      input.threadId,
    );
  }

  private async resolveExternalPreToolPolicy(
    input: ProviderSessionStartInput,
    toolNameProvenance: 'authentic' | 'self-reported',
    gateway = false,
  ): Promise<StagedPreToolPolicyEvaluator | undefined> {
    if (!input.agent) return undefined;
    let generation: PreToolPolicyGeneration;
    try {
      generation = await bindPreToolPolicyGeneration({
        getStableRevision: () => this.getStableAgentConfigurationRevision(),
        readLaunch: () => this.readExternalSessionLaunch(input),
      });
    } catch (error) {
      // A start that raced a configuration change (or could not read its
      // configuration) still refuses every tool, but is registered as
      // replaced, so its next turn restarts and binds it. Throwing here left
      // the adapter's deny-all policy with nothing registered: the session
      // refused every call until it idled out.
      this.logger?.warn?.(
        'External session started unbound; it restarts at its next turn',
        { threadId: input.threadId, error: errorMessage(error) },
      );
      generation = unboundPreToolPolicyGeneration({
        name: input.agent.slug,
        prompt: '',
      });
    }
    this.preToolPolicyGenerations.register(input.threadId, generation);
    // Rebuilt whenever the binding advances, so the approval guardian is
    // never one built from a replaced app configuration.
    const build = () =>
      this.buildExternalPreToolPolicy(
        input,
        toolNameProvenance,
        generation,
        gateway,
      );
    let evaluate = build();
    let builtAt = generation.revision();
    return async (tool, invocation, options) => {
      await generation.refresh();
      if (generation.revision() !== builtAt) {
        evaluate = build();
        builtAt = generation.revision();
      }
      return evaluate(tool, invocation, options);
    };
  }

  /**
   * What this external session was launched with, read again from the
   * current configuration: the Agent record, the resolved Agent definition
   * from the same resolver its start used (tool servers, skills, grants),
   * and the engine connection it runs on, from the same launch resolution
   * the adapter used. Never logged or stored: only hashed.
   */
  private async readExternalSessionLaunch(
    input: ProviderSessionStartInput,
  ): Promise<PreToolPolicyLaunchRead> {
    const slug = input.agent!.slug;
    let spec: AgentSpec;
    try {
      spec = await this.configLoader.loadAgent(slug);
    } catch (error) {
      return error instanceof AgentConfigNotFoundError
        ? { state: 'missing' }
        : { state: 'unreadable' };
    }
    // The launch resolver lives on the orchestration service, which starts
    // every session; without it nothing can be compared, so nothing passes.
    if (!this.orchestrationService) return { state: 'unreadable' };
    let agent: ProviderSessionStartInput['agent'];
    try {
      agent = await this.orchestrationService.resolveLaunchAgent(input);
    } catch {
      // The start gate refuses this launch now (a Project policy refusal,
      // an Ask rule the engine cannot enforce): a fresh start would not run.
      return { state: 'missing' };
    }
    // The resolver degrades to no definition when a read fails; a start
    // would be refused, but nothing says the configuration changed.
    if (!agent) return { state: 'unreadable' };
    let connection: unknown;
    try {
      connection = await this.readExternalSessionConnection(input, agent);
    } catch {
      return { state: 'unreadable' };
    }
    if (connection === EXTERNAL_CONNECTION_REVOKED) return { state: 'missing' };
    let settings: unknown;
    try {
      settings = await this.readExternalSessionSettings(input);
    } catch {
      // An invalid confined network policy refuses a confined start.
      return { state: 'missing' };
    }
    return { state: 'read', spec, launch: { agent, connection, settings } };
  }

  /**
   * Station settings a launch reads once and the engine keeps until it
   * stops, so a change reaches a running session only by a restart:
   * Claude's Artifact tool (`claudeArtifactsEnabled`), and, for a session
   * started confined, the confined network policy its egress broker copied
   * at start. New-chat defaults (approval mode, workspace isolation, the
   * no-Project folder) are deliberately start-only: they choose how a new
   * chat starts, not what a running one may do.
   */
  private async readExternalSessionSettings(
    input: ProviderSessionStartInput,
  ): Promise<unknown> {
    const load = () => this.configLoader.loadAppConfig();
    return {
      ...(input.provider === 'claude'
        ? { artifacts: (await load()).claudeArtifactsEnabled === true }
        : {}),
      ...(input.confinementPlan
        ? { network: (await loadConfinedNetworkPlan(load)) ?? null }
        : {}),
    };
  }

  /**
   * The engine connection an external session runs on, as its launch
   * resolved it: Claude and Codex through the engine's connection settings
   * and the model proxy connection they name (a revoked or disabled proxy
   * refuses a launch); an ACP engine through its connection record. It is
   * fingerprinted because the engine process keeps the credentials and
   * routing it was launched with: a revoked connection must not keep running.
   */
  private async readExternalSessionConnection(
    input: ProviderSessionStartInput,
    agent: ProviderSessionStartInput['agent'],
  ): Promise<unknown> {
    if (input.provider === 'claude' || input.provider === 'codex') {
      const config = await this.configLoader.loadAppConfig();
      const connections = this.providerService.listProviderConnections();
      const settings = config.agentConnections?.[input.provider];
      try {
        // Only what a launch binds: the connection config (environment,
        // config home, default Skills, proxy choice), the proxy launch it
        // resolves, and the active credential profile. Recovery bookkeeping
        // (`outcome`, receipts, profile status) changes during an ordinary
        // recovery cycle and binds nothing, so it would only restart
        // sessions for no reason.
        const registry = normalizeCredentialProfileRegistry(
          settings?.credentialRecovery,
        );
        return {
          config: settings?.config,
          // The active profile and its record (its environment overlay),
          // as the spawn resolves them.
          activeProfile: registry.profiles.find(
            (profile) => profile.ref === registry.activeProfileRef,
          ),
          activeProfileRef: registry.activeProfileRef,
          launch: engineProxyLaunch(
            input.provider,
            settings?.config,
            connections,
          ),
        };
      } catch {
        return EXTERNAL_CONNECTION_REVOKED;
      }
    }
    if (isAcpFamilyEngine(input.provider)) {
      const id =
        typeof input.metadata?.connectionId === 'string'
          ? input.metadata.connectionId
          : isAcpResumeCursor(input.resumeCursor)
            ? input.resumeCursor.connectionId
            : undefined;
      if (id === undefined) return null;
      const config = await this.configLoader.loadACPConfig();
      const record = config.connections.find(
        (candidate) => candidate.id === id,
      );
      if (!record) return EXTERNAL_CONNECTION_REVOKED;
      const { name: _name, icon: _icon, ...launched } = record;
      return {
        record: launched,
        // The servers the adapter resolves itself at launch from this
        // connection's `provideToolServers` (or `toolServerMode: 'add'`),
        // through the same resolution the ACP adapter and OpenCode use.
        toolServers: await acpLaunchToolServerDefinitions(
          agent,
          record,
          (serverId) =>
            this.configLoader.loadIntegration(serverId).catch(() => null),
        ),
      };
    }
    return null;
  }

  private buildExternalPreToolPolicy(
    input: ProviderSessionStartInput,
    toolNameProvenance: 'authentic' | 'self-reported',
    generation: PreToolPolicyGeneration,
    gateway: boolean,
  ): StagedPreToolPolicyEvaluator {
    const spec = generation.spec;
    const requiresSourceConsent = (toolName: string) =>
      externalMcpWildcardRequiresConsent(
        toolName,
        input.agent,
        toolNameProvenance,
        spec.tools?.unattendedAutoApprove,
      );
    return createStagedPreToolPolicyEvaluator({
      spec: {
        ...spec,
        tools: input.agent?.askBeforeUse
          ? {
              mcpServers: [],
              ...spec.tools,
              askBeforeUse: input.agent.askBeforeUse,
            }
          : spec.tools,
      },
      pullRequestWatchPolicy: this.pullRequestWatchPolicy,
      autopilotActive: (invocation: import('../types.js').InvocationContext) =>
        this.orchestrationService?.isAutopilotActiveFor(
          invocation.sessionId ?? invocation.conversationId ?? '',
        ) === true,
      projectToolPolicy: () => {
        this.assertAgentMayWork(input.agent!.slug);
        const policy = new ToolLibraryService(
          this.configLoader.getProjectHomeDir(),
        );
        const projectSlug = input.metadata?.projectSlug;
        const project =
          typeof projectSlug === 'string'
            ? this.projectService.getProject(projectSlug)
            : spec.project
              ? this.projectService.getProject(spec.project)
              : undefined;
        policy.assertAgent(
          input.agent!.slug,
          spec,
          project?.id,
          input.agent?.toolServers
            ?.filter(
              (server) =>
                server.id !== 'station-control' || !server.coordinatorDerived,
            )
            .map((server) => server.id) ?? [],
          project?.name,
        );
      },
      agentPolicyService: getAgentPolicyService(this.logger),
      approvalGuardian: new ApprovalGuardianService({
        appConfig: this.appConfig,
        framework: this.framework,
        listProviderConnections: () =>
          this.providerService.listProviderConnections(),
        logger: this.logger,
        modelCatalog: this.modelCatalog,
        projectHomeDir: this.configLoader.getProjectHomeDir(),
        readConversation: createGuardianConversationReader(
          this.orchestrationEventStore,
        ),
      }),
      isCurrentRuntimeGeneration: () => {
        const state = generation.state();
        if (state === 'settling') return 'settling';
        return state === 'current';
      },
      resolveUnattendedGrant: this.resolveUnattendedGrant,
      toolNameMapping: this.toolNameMapping,
      toolApprovalRules: (tool) =>
        requiresSourceConsent(tool.toolName)
          ? { mcpServers: [], askBeforeUse: [tool.toolName] }
          : undefined,
      // The gateway already matched the exact live unattended grant. Keep
      // the unattended guardian and hard denies ahead of that grant.
      isUnattendedGranted: (tool) =>
        gateway && hasExactPluginGrant(spec, tool.toolName),
      isGranted: (tool) =>
        !gateway &&
        !requiresSourceConsent(tool.toolName) &&
        isAutoApprovedExternalTool(
          tool.toolName,
          input.agent?.autoApprove,
          input.agent?.toolServers,
          toolNameProvenance,
        ),
      // #3483: after the conversation read untrusted content (seen at a
      // Station seam), an engine that asks Station asks the person too.
      // #4828: and its writes to known instruction-file and git-hook
      // locations are denied by path, best effort (an engine-native web read
      // marks it too).
      ...externalUntrustedContentStages({
        loadIntegration: (id) => this.configLoader.loadIntegration(id),
      }),
      logger: this.logger,
    });
  }

  constructor(options: StationRuntimeOptions = {}) {
    registerToolServerOAuthCapability('pre-registered-clients');
    this.virtualApplicationConfiguration = options.virtualApplication
      ? { ...options.virtualApplication }
      : undefined;
    this.relayInvitationOwner = options.relayInvitationOwner;
    this.selfHostedBrokerConfiguration = options.selfHostedBrokerConnector;
    if (
      this.selfHostedBrokerConfiguration &&
      !this.virtualApplicationConfiguration
    )
      throw new Error(
        'Self-hosted broker requires virtual application ingress',
      );

    const configuredSharing = process.env.STATION_PROJECT_SHARING;
    if (
      configuredSharing !== undefined &&
      configuredSharing !== '0' &&
      configuredSharing !== '1'
    )
      throw new Error('STATION_PROJECT_SHARING must be 0 or 1.');
    this.projectSharingEnabled =
      options.projectSharing ?? configuredSharing === '1';
    this.localAccountConfiguration = structuredClone(
      options.localAccounts ?? readLocalAccountConfiguration(process.env),
    );
    if (
      this.localAccountConfiguration &&
      (!this.projectSharingEnabled ||
        options.authentication ||
        process.env.STATION_AUTHENTICATION_MODULE)
    )
      throw new Error(
        'Local accounts require Project sharing and cannot be combined with an authentication module.',
      );
    this.authenticationConfiguration = structuredClone(
      options.authentication ??
        (this.localAccountConfiguration
          ? undefined
          : readDeploymentAuthenticationConfiguration(process.env)),
    );
    // #4305: the deployment decides whenever it says anything; the stored
    // Settings choice is read only below, once the home is known good.
    this.accountSharingLockedBy = [
      ...deploymentAccountSharingVariables(process.env),
      ...(options.projectSharing !== undefined ||
      options.localAccounts ||
      options.authentication
        ? ['runtime options']
        : []),
    ];
    const projectHomeDir = options.projectHomeDir || resolveHomeDir();
    // archive#3217, and it has to be HERE rather than in `index.ts`: the
    // pre-boot hooks `index.ts` runs are not on every entry point's path, so
    // a quarantine wired there would never run for the CLI. Above the runtime
    // lease because the quarantine takes the MAINTENANCE lease, which proves no
    // runtime holds this home — and this process's own runtime lease would be
    // the counterexample.
    //
    // The hosted pre-gate runs first, and only claims what it actually does:
    // outside hosted-tenant mode it returns immediately, and even inside it
    // this call checks the home ROOT's ownership and symlink safety, not the
    // per-path assertions that run after the schema sync below. The quarantine
    // does its own symlink check on the one directory it creates.
    assertHostedPersistenceBeforeSchemaSync(projectHomeDir);
    const orchestrationStoreQuarantine =
      quarantineOrchestrationStore(projectHomeDir);
    // Every outcome but the ordinary one is counted. `home-active` and
    // `store-unreadable` are the states where the boot is about to die on
    // `EventStoreIntegrityError`, and an operator who cannot tell whether the
    // quarantine ran, declined, or could not look is reading the same message
    // this branch exists to replace.
    if (orchestrationStoreQuarantine.kind !== 'no-marker') {
      orchestrationStoreQuarantineDispositions.add(1, {
        outcome: orchestrationStoreQuarantine.kind,
      });
    }
    const stationHomeRuntimeLease =
      acquireStationHomeRuntimeLease(projectHomeDir);
    this.stationHomeRuntimeLease = stationHomeRuntimeLease;
    let openedEventStore: EventStore | undefined;
    let openedConfigLoader: ConfigLoader | undefined;
    try {
      // No EventStore/SQLite, watcher, or ConfigLoader application-data read is
      // allowed before the home marker has failed closed or been bootstrapped.
      assertHostedPersistenceBeforeSchemaSync(projectHomeDir);
      ensureStationHomeSchemaSync(projectHomeDir);
      const orchestrationDatabasePath =
        getOrchestrationDatabasePath(projectHomeDir);
      prepareHostedPersistenceAfterSchemaSync(
        projectHomeDir,
        `${projectHomeDir}/data`,
        orchestrationDatabasePath,
      );
      // Before the first private file is read. A hosted home was just held to
      // exact rights instead.
      if (!isHostedTenantExecutionRequired())
        this.narrowedHomeState = narrowPrivateHomeState(projectHomeDir);
      if (this.accountSharingLockedBy.length === 0) {
        // Never throws for stored state: a staged change a previous boot
        // never committed is rolled back here, before anything uses it.
        const stored = resolveAccountSharingAtBoot(projectHomeDir);
        this.accountSharingApplying = stored.applying;
        if (stored.unreadable)
          this.accountSharingStartupFailure =
            'The stored setting could not be read, so Project sharing is off.';
        if (stored.choice.enabled) {
          this.projectSharingEnabled = true;
          this.localAccountConfiguration = {
            publicOrigin: stored.choice.publicOrigin,
          };
        }
      }
      this.port = options.port ?? DEFAULT_SERVER_PORT;
      this.buildProvenanceSnapshot = options.buildProvenanceSnapshot;
      this.managedPolicy = options.managedPolicy ?? null;
      // #4517: before any config is loaded, so every reader (this runtime's
      // loader and the ones plugin routes build) sees the managed values.
      installManagedAppSettings(this.managedPolicy);
      this.listenerAdmission =
        options.listenerAdmission ??
        createManagedListenerAdmission(this.managedPolicy);
      setRuntimeControlApiBase(this.port);
      this.host = options.host;
      this.eventLogPath = `${projectHomeDir}/monitoring`;
      this.environmentSecurityService = new EnvironmentSecurityService({
        homeDir: projectHomeDir,
        soleStation: true,
        // #4519: without `remote` in `limits.clients`, only this machine's
        // home-possession credentials are issued or accepted.
        localClientsOnly: !managedPolicyAllowsRemoteClients(
          this.managedPolicy?.summary,
        ),
        ...(this.managedPolicy
          ? { managedOrganization: this.managedPolicy.summary.organization }
          : {}),
      });

      const agentPluginLoader = new AgentPluginLoader({
        projectHomeDir,
        journal: () =>
          this.orchestrationEventStore.createPackageMcpAdmissionJournal(),
        report: (report) =>
          this.logger?.warn('Agent Plugin component was not loaded', report),
      });
      // #3483: Station connects to catalog-supplied servers only at
      // addresses it checked.
      this.uninstallCatalogAddressPolicy = installCatalogServerAddressPolicy(
        () => projectHomeDir,
      );
      // #3483: a conversation that read untrusted content stays marked
      // across turns and restarts until a person clears it.
      sharedUntrustedContentLedger.attachDurableMarks(
        new UntrustedConversationMarks(projectHomeDir),
        (message, meta) => this.logger?.warn(message, meta),
      );
      this.configLoader = openedConfigLoader = new ConfigLoader({
        projectHomeDir,
        watchFiles: true,
        enforceHomeSchema: true,
        // The runtime opens its EventStore after constructing the loader.
        sharedComputePublication: {
          begin: (kind, id) =>
            this.orchestrationEventStore
              .sharedComputeGenerations()
              .begin(kind, id),
        },
        integrationSources: [agentPluginLoader],
        pluginAgentAdmission: (pluginId, generation, composition) =>
          agentPluginLoader.admitsPluginAgent(
            pluginId,
            generation,
            composition,
          ),
      });
      // #4519: nearby discovery advertises Station to the network.
      if (
        this.managedPolicy &&
        !managedPolicyAllowsRemoteClients(this.managedPolicy.summary)
      ) {
        lanDiscoveryFor(this.configLoader).refuseByManagedPolicy(
          managedRemoteClientsDenial(this.managedPolicy.summary),
        );
        lanListenersFor(this.configLoader).refuseByManagedPolicy(
          managedRemoteClientsDenial(this.managedPolicy.summary),
        );
      }
      // archive#3063: the built-in tool servers' spawn identity (dist path,
      // STATION_API_BASE/STATION_PORT) is THIS instance's property, resolved
      // fresh on every `loadIntegration` — never read from, and never
      // persisted to, the shared `integrations/` files. Two co-homed
      // instances (desktop app + launchd service) therefore agree on the
      // persisted bytes, which is what lets the byte-identical save skip
      // converge instead of the cross-process reload ping-pong this issue
      // fixed. Lazy closures: `this.port` is already final here (set above,
      // pre-resolved by index.ts even under PORT=0 auto-allocate).
      this.configLoader.registerBuiltinIntegrationRuntimeIdentity(
        'station-control',
        () => stationControlRuntimeIdentity(this.port),
      );
      this.configLoader.registerBuiltinIntegrationRuntimeIdentity(
        BUILTIN_STATION_DOCS_TOOL_SERVER_ID,
        () => stationDocsRuntimeIdentity(),
      );
      this.configLoader.registerBuiltinIntegrationRuntimeIdentity(
        BUILTIN_STATION_KNOWLEDGE_TOOL_SERVER_ID,
        () => stationKnowledgeRuntimeIdentity(this.port),
      );
      this.orchestrationDatabasePath = orchestrationDatabasePath;
      // An update of a large history runs in one go, so it can't count.
      bootProgress('opening-data', { limitMs: 15 * 60_000 });
      this.orchestrationEventStore = openedEventStore = new EventStore(
        orchestrationDatabasePath,
      );
      this.orchestrationEventStore.bindSessionActivity(
        (threadId) =>
          this.orchestrationService?.hasLocalSessionBinding(threadId) ?? false,
      );
      this.orchestrationEventStore.bindUsageExportActivation(
        analyticsHomeExportActivation(projectHomeDir),
      );
      this.orchestrationEventStore.bindStreamRecoveryId(
        stationHomeRecoveryId(projectHomeDir),
      );
      this.operationalEventPublisher =
        this.orchestrationEventStore.createOperationalEventPublisher({
          appended: ({ journalSequence, event }) => {
            this.eventBus.emit(SERVER_EVENTS.OPERATIONAL_EVENT, {
              journalSequence,
              event,
            });
          },
        });

      const resolvedLogLevel = resolveLogLevel(options.logLevel);
      this.logger =
        options.logger ??
        createLogger({
          name: 'station',
          level: resolvedLogLevel,
        });
      this.actionOperations = new ActionOperationService(
        new FileActionOperationStore(projectHomeDir),
      );
      // #485 receiver request-claim slice: the durable execution-domain
      // owner for opt-in portable delegation attempts — deliberately a
      // separate store from the prunable UI ActionOperation ledger.
      this.delegationAttemptClaims = new FileDelegationAttemptClaimStore(
        projectHomeDir,
      );
      // Reported at the first moment there is a logger to report it with. The
      // quarantine itself has to run before this — before the EventStore that
      // would otherwise refuse to open — so the outcome waits here rather than
      // the decision moving later.
      const quarantineNotice = orchestrationStoreQuarantineNotice(
        orchestrationStoreQuarantine,
      );
      if (quarantineNotice) {
        this.logger.warn(quarantineNotice, {
          outcome: orchestrationStoreQuarantine.kind,
          ...(orchestrationStoreQuarantine.kind === 'quarantined'
            ? {
                quarantineDir: orchestrationStoreQuarantine.quarantineDir,
                // Names AND sizes AND provenance: a bare list of names would
                // have the log repeating the same claim the record was fixed
                // to stop making.
                files: orchestrationStoreQuarantine.files,
              }
            : {}),
          ...('marker' in orchestrationStoreQuarantine
            ? { observedAt: orchestrationStoreQuarantine.marker.observedAt }
            : {}),
        });
      }
      this.featurePreviews = new FeaturePreviewRegistry(
        projectHomeDir,
        this.logger,
      );
      this.featurePreviews.bind({
        id: 'usage-status-capsule',
        label: 'Usage status in the header',
        description:
          'See reported subscription limits and reset times from the header. Station refreshes the readings while the app is open.',
      });
      this.featurePreviews.bind({
        id: 'settings-overview',
        label: 'Settings overview',
        description:
          'Open Settings to an overview of your account, this device, and the Stations you can reach.',
      });
      if (
        !isHostedTenantExecutionRequired() &&
        !loadHostedTenantRegistryFromEnvironment()
      ) {
        if (
          !this.localAccountConfiguration &&
          !this.authenticationConfiguration
        ) {
          this.pluginGatewayPreview = this.featurePreviews.bind({
            id: 'plugin-tool-gateway',
            label: 'Plugin tools for external engines',
            description:
              'Let external engines call installed plugin tools approved for unattended use through Station. Calls can run plugin code or contact outside services.',
          });
        }
        this.localV1GatewayPreview = this.featurePreviews.bind({
          id: 'local-v1-gateway',
          label: 'Local API gateway',
          description:
            'Serve configured model routes to scoped clients on this host. Requests can spend provider credits.',
        });
        this.lspCodeIntelligence = {
          preview: this.featurePreviews.bind({
            id: 'lsp-code-intelligence',
            label: 'LSP code intelligence',
            description:
              'Give native Project turns read-only code navigation using operator-configured language servers. Servers use host CPU and memory.',
          }),
          pool: new LspPoolService(process.env.STATION_LSP_SERVERS),
        };
        const inspector = this.featurePreviews.bind({
          id: 'context-cache-inspector',
          label: 'Context and cache inspector',
          description:
            'See recent Station Agent context estimates and provider cache measurements.',
        });
        const toolFolding = this.featurePreviews.bind({
          id: 'context-tool-folding',
          label: 'Tool folding',
          description:
            'Shorten completed tool work in future Station Agent prompts without a model call.',
        });
        this.stationAgentPromptPolicy = {
          inspect: () =>
            inspector.select({ enabled: () => true, disabled: () => false }),
          foldTools: () =>
            toolFolding.select({ enabled: () => true, disabled: () => false }),
        };
        const publicationPreview = this.featurePreviews.bind({
          id: 'dynamic-route-publications',
          label: 'Dynamic HTTPS routes',
          description:
            'Discover private Tailscale app and approval addresses live, configure an approval address without restarting, include the app address in Nearby Stations discovery, and choose a configured HTTPS address for an invitation.',
        });
        const uiPort = Number(process.env.STATION_UI_PORT);
        this.dynamicRoutesEnabled = () =>
          publicationPreview.select({
            enabled: () => true,
            disabled: () => false,
          }) &&
          lanDiscoveryFor(this.configLoader).managedPolicyRefusal() ===
            undefined;
        this.routePublications = new RoutePublications({
          appPorts: [
            this.port,
            ...(Number.isInteger(uiPort) && uiPort > 0 ? [uiPort] : []),
          ],
          consentPort:
            process.env.STATION_CONSENT_PORT === undefined
              ? this.port + 3
              : Number(process.env.STATION_CONSENT_PORT),
          enabled: this.dynamicRoutesEnabled,
          configuredOrigin: async () =>
            (await this.configLoader.loadAppConfig()).trustedConsentOrigin,
          legacyOrigin: this.consentChannel.trustedOrigin,
        });
        const routePublications = this.routePublications;
        lanDiscoveryFor(this.configLoader).setAppOriginResolver((look) =>
          routePublications.nearbyAppOrigin(look),
        );
        // #6048: Connect a device sets up Tailscale Serve for this Station
        // on request. A hosted runtime has no host tailnet to publish on.
        this.hostReachabilityPreview = this.featurePreviews.bind({
          id: 'host-reachability',
          label: 'Reachable from Connect a device',
          description:
            'When a phone cannot reach this Station, Connect a device says why and can make it reachable on your tailnet with Tailscale Serve on a free HTTPS port.',
        });
        // #6048: the listener reads this at every check (every 5 s), so
        // turning the preview off closes the Wi-Fi listeners within one.
        const lanListenerPreview = this.featurePreviews.bind({
          id: 'lan-listener',
          label: 'Wi-Fi connections',
          description:
            'Let a Station that accepts only local connections, such as the desktop app, also accept unencrypted connections from devices on the same Wi-Fi once its operator turns that on.',
        });
        lanListenersFor(this.configLoader).setPreview(() =>
          lanListenerPreview.select({
            enabled: () => true,
            disabled: () => false,
          }),
        );
        // #6019: the listener reads this at every check (every 5 s) and on
        // every request, so turning the preview off closes it within one.
        const pinnedLocalHostPreview = this.featurePreviews.bind({
          id: 'pinned-local-host',
          label: 'Private connection for the Station app',
          description:
            'Let the Station app and CLI on this computer connect over an encrypted local listener that proves it is this Station, and sign in by proving access to your Station home.',
        });
        const pinnedHostListener = pinnedHostListenerFor(this.configLoader);
        pinnedHostListener.bindLog((message, detail) =>
          this.logger.warn(message, detail),
        );
        pinnedHostListener.setPreview(() =>
          pinnedLocalHostPreview.select({
            enabled: () => true,
            disabled: () => false,
          }),
        );
        this.reviewedTariffsPreview = this.featurePreviews.bind({
          id: 'reviewed-usage-tariffs',
          label: 'Reviewed tariff sources',
          description:
            'Review exact published price observations separately from engine costs and account billing.',
        });
      }
      this.bindFleetConsumerProbesPreview();
      if (
        !isHostedTenantExecutionRequired() &&
        !loadHostedTenantRegistryFromEnvironment()
      ) {
        this.providerFailoverPreview = this.featurePreviews.bind({
          id: 'provider-failover',
          label: 'Provider failover',
          description:
            'Try another Model Connection after an explicit availability refusal. The next connection receives the request and may incur charges.',
        });
      }
      this.composeChatHostImagesSetting();
      this.bindMemberPasskeysPreview();
      this.bindAccountSharingSettingPreview();
      this.bindCoordinatorSessionPreview();
      // #6067: not offered on a hosted Station, where no session is given
      // the default tools; an unbound selector reads as off everywhere.
      if (
        !isHostedTenantExecutionRequired() &&
        !loadHostedTenantRegistryFromEnvironment()
      ) {
        this.stationDefaultToolsPreview = this.featurePreviews.bind({
          id: 'station-default-tools',
          label: 'Station tools in chats',
          // #6067 DEFAULT SWITCH. Off until the security review's blockers
          // (docs/decisions/html-replies.md, "Review findings and the
          // default") are closed and re-reviewed. Turning the default on is
          // this one line: `defaultEnabled: true`.
          defaultEnabled: false,
          description:
            'Give each new chat you start a small set of Station tools, on any Agent and engine: find, read, fork and settle chats, and delegate work to another Agent. Each acts with your access.',
        });
      }
      this.openCodeNativeEnginePreview = this.featurePreviews.bind({
        id: 'opencode-native-engine',
        label: 'OpenCode native engine',
        description:
          'Run new OpenCode chats as their own engine: OpenCode 2 over its own local server where Station verified its API, otherwise over ACP as today. Existing chats keep their engine.',
      });
      if (
        !isHostedTenantExecutionRequired() &&
        !loadHostedTenantRegistryFromEnvironment()
      ) {
        this.codexBoundToolsPreview = this.featurePreviews.bind({
          id: 'codex-bound-browser-device-tools',
          label: 'Codex browser and device tools',
          description:
            'Let Codex Sessions use authorized browser and device tools through a bound channel. New Sessions also get Station Control there instead of a header token, adding about 110 KB of tool definitions to each thread.',
        });
        // Runs the operator's own Copilot CLI and sign-in, so a hosted
        // multi-tenant runtime never offers it.
        this.copilotSdkPreview = this.featurePreviews.bind({
          id: 'copilot-sdk-engine',
          label: 'GitHub Copilot through the Copilot SDK',
          description:
            'Add a GitHub Copilot engine that drives your installed Copilot CLI through the Copilot SDK, with Station approvals, rewind and subagent reporting. Each message spends your Copilot requests.',
        });
      }
      // #2376 slice 3. A new id, not the withdrawn progressive-tools one, so
      // a host that saved that choice is not opted in by an upgrade.
      this.codexToolFamiliesPreview = this.featurePreviews.bind({
        id: 'codex-tool-families',
        label: 'Codex tool families',
        description:
          'Start new Codex Sessions that use Station Control over its header token with a short index of tool families instead of every tool; the agent loads a family when it needs one. Needs Codex 0.167.0 or later, and stays off for the Codex browser and device tools channel. A change applies to new and resumed Sessions; a running Session keeps what it started with.',
      });
      // Journal consumers wire after the quarantine notice: the runtime must
      // report a recorded corruption before anything asks the store for more
      // than its publisher.
      this.registryTrustPolicyAuthority =
        createLocalRegistryTrustPolicyAuthority(
          projectHomeDir,
          this.orchestrationEventStore.createRegistryTrustPolicyDecisions(),
        );
      this.pluginInstallationHost =
        options.pluginInstallationHost ??
        createLocalPluginInstallationHost(
          join(projectHomeDir, 'plugins'),
          this.orchestrationEventStore.createPackageMcpAdmissionJournal(),
        );
      this.pluginOperationalEventSubscriptions =
        createPluginOperationalEventSubscriptionService({
          packageMcpJournal:
            this.orchestrationEventStore.createPackageMcpAdmissionJournal(),
          eventBus: this.eventBus,
          eventStore: this.orchestrationEventStore,
          logger: this.logger,
          projectHomeDir,
        });
      this.pluginBrowserRecovery = new PluginBrowserRecovery(
        projectHomeDir,
        process.env.STATION_SHELL_SAFE_MODE === '1',
      );
      this.pluginOperationalContributions = new PluginOperationalContributions({
        homeDir: projectHomeDir,
        journal:
          this.orchestrationEventStore.createPackageMcpAdmissionJournal(),
        recovery: this.pluginBrowserRecovery,
        preview: this.featurePreviews.bind({
          id: 'plugin-operational-contributions',
          label: 'Plugin operational contributions',
          description:
            'Discover consented Automation triggers and Orbit agent templates, and enable consented Chat-App transports supplied by this host.',
        }),
      });
      this.chatApps = this.pluginOperationalContributions.createChatAppCore(
        options.chatChannelAdapters,
      );
      this.unattendedGrantStore = new UnattendedGrantStore(
        projectHomeDir,
        undefined,
        new SecurityAuditLog(projectHomeDir),
      );
      // #2377 slice C2b: a bound Discord conversation on a saved Environment
      // forwards through the remote seam, as the routes do. Built once, here;
      // the SSH service is assigned later in startup, so it is read at call
      // time rather than captured now.
      const remoteStations = createRemoteStationForwarder({
        ssh: {
          list: () => this.sshEnvironmentService.list(),
          connect: (id) => this.sshEnvironmentService.connect(id),
        },
        peers: new PeerCredentialStore(projectHomeDir),
        readiness: new PeerReadinessService(),
        warn: (message) => this.logger.warn(message),
      });
      const answers = () =>
        this.orchestrationService &&
        this.orchestrationEventStore &&
        discordAnswers(this.orchestrationEventStore, this.orchestrationService);
      this.discordGatewayService = new DiscordGatewayService({
        homeDir: projectHomeDir,
        logger: this.logger,
        chatApps: this.chatApps,
        // #4519: Discord commands come from off this machine.
        ...(this.managedPolicy &&
        !managedPolicyAllowsRemoteClients(this.managedPolicy.summary)
          ? {
              managedRefusal: managedRemoteClientsDenial(
                this.managedPolicy.summary,
              ),
            }
          : {}),
        eventBus: this.eventBus,
        // Discord supplies only the bound Station conversation. The shared
        // continuation resolves that conversation's persisted target and then
        // enters the same executeForegroundMessage seam as POST /chat.
        executeForegroundMessage: (input) => {
          if (!this.orchestrationService) {
            throw new Error('Station orchestration is unavailable');
          }
          // #2377: a Discord message is a person's turn Station drives
          // itself; its loopback calls run as server code.
          const orchestrationService = this.orchestrationService;
          return runAsStationServer(() =>
            continueExecutionTargetMessage(
              // A Discord account is no device Station could ask, not even the
              // owner's own: as an unknown sender it never gets full access.
              { ...input, clientOrigin: UNKNOWN_CLIENT_ORIGIN },
              orchestrationService,
              remoteStations,
            ),
          );
        },
        readTranscript: (turn) => answers()?.readTranscript(turn) ?? '',
        turnEnd: (turn) => answers()?.turnEnd(turn) ?? { kind: 'open' },
      });
      this.resolveUnattendedGrant = makeUnattendedGrantResolver(
        this.unattendedGrantStore,
        { logger: this.logger },
      );
      logStartupLogLevelDiagnostics(this.logger, options.logLevel);
      this.eventLog = new RuntimeEventLog(this.eventLogPath, this.logger);
      this.taskDispatchAssignmentClaims = new AssignmentClaimService({
        logger: this.logger,
      });
      this.resolveTaskDispatchWorkspace = (projectId: string) => {
        const resolver = new ProjectResourceResolver({
          homeDir: projectHomeDir,
          source: {
            getProject: (slug) => this.projectService.getProject(slug),
            listLayouts: (slug) => this.storageAdapter.listLayouts(slug),
          },
        });
        return resolveProjectWorkspacePath(projectId, { resolver });
      };
      this.projectWorkingConfiguration = composeProjectWorkingRuntime({
        home: projectHomeDir,
        hosted: isHostedTenantExecutionRequired(),
        projects: () => this.projectService.listProjects(),
        resolveDirectory: this.resolveTaskDispatchWorkspace,
        canRead: (projectId, principalId) =>
          // v2: the operator (and Station's own work) reads every Project;
          // every other principal needs current Project membership.
          !heldToProjectRoles(
            principalId,
            (id) =>
              this.environmentSecurityService.isOperatorOwnedPrincipalId(id),
            isHostedTenantExecutionRequired(),
          ) ||
          Boolean(
            this.projectMembership?.service
              .admissionsForResolvedPrincipal(principalId)
              .some(
                (entry) =>
                  entry.scope.localProjectId === projectId &&
                  entry.member.status === 'active' &&
                  entry.member.actions.includes('view'),
              ),
          ),
      });
      this.approvalRegistry = new ApprovalRegistry(this.logger, {
        eventBus: this.eventBus,
      });
      const services = createRuntimeServiceBundle({
        projectHomeDir,
        tasks: () => this.taskGraphService.listTasks(),
        port: this.port,
        host: this.host,
        logger: this.logger,
        configLoader: this.configLoader,
        agentPluginLoader,
        approvalRegistry: this.approvalRegistry,
        eventBus: this.eventBus,
        orchestrationEventStore: this.orchestrationEventStore,
        environmentSecurityService: this.environmentSecurityService,
        monitoringEvents: this.monitoringEvents,
        memoryAdapters: this.memoryAdapters,
        activeAgents: this.activeAgents,
        agentMetadataMap: this.agentMetadataMap,
        agentSpecs: this.agentSpecs,
        agentTools: this.agentTools,
        agentHooks: this.agentHooksMap,
        mcpConfigs: this.mcpConfigs,
        mcpCustody: this.mcpCustody,
        mcpConnectionStatus: this.mcpConnectionStatus,
        integrationMetadata: this.integrationMetadata,
        toolNameMapping: this.toolNameMapping,
        resetAllRuntimeProjections: async (resetIntegrationState) => {
          await this.recoverRuntimeProjections(resetIntegrationState);
        },
        usageAggregatorRef: { get: () => this.usageAggregator },
        persistEvent: (event: any) => this.eventLog.persist(event),
        bootstrapVoiceAgent: async () => this.bootstrapVoiceAgent(),
        resolveVectorDbProvider: () =>
          resolveRuntimeVectorDbProvider(this.providerService),
        resolveEmbeddingProvider: () =>
          resolveRuntimeEmbeddingProvider(this.providerService),
      });
      this.storageAdapter = services.storageAdapter;
      this.agentService = services.agentService;
      this.skillService = services.skillService;
      this.mcpService = services.mcpService;
      this.orchestrationEventStore.setMcpAppResourceResolver((ref) =>
        this.mcpService.getOpenMCPAppResourceUri(ref),
      );
      this.secretBindingAdministration = services.secretBindingAdministration;
      this.secretBindingIntegrationAdministration =
        services.secretBindingIntegrationAdministration;
      this.layoutService = services.layoutService;
      this.projectService = services.projectService;
      this.repositoryAcquisitions = new RepositoryAcquisitionService(
        this.configLoader.getProjectHomeDir(),
        () => this.projectService.listProjects(),
      );
      this.providerService = services.providerService;
      this.proposedChangeService = services.proposedChangeService;
      this.knowledgeService = services.knowledgeService;
      this.knowledgeStoreProvider = services.knowledgeStoreProvider;
      this.projectCoordination = this.composeProjectCoordination();
      this.fileTreeService = services.fileTreeService;
      this.ptyAdapter = services.ptyAdapter;
      this.voiceService = services.voiceService;
      this.monitoringEmitter = services.monitoringEmitter;
      this.acpBridge = services.acpBridge;
      this.connectionService = services.connectionService;
      this.feedbackService = services.feedbackService;
      this.sshEnvironmentService = services.sshEnvironmentService;

      // Compose the graph only once all of its graph/read dependencies are
      // concrete. This is deliberately later than the assignment Adapter above:
      // `ProjectService` is created by the runtime bundle, and a graph whose
      // workspace resolver is installed later would make startup ordering part
      // of its Interface. The sidecar reader is stateless, but belongs at this
      // same composition seam for the identical reason.
      this.taskGraphService = new TaskGraphService(projectHomeDir, {
        projectService: this.projectService,
        fleetAssignmentProject: (subject) =>
          this.orchestrationEventStore
            .flowAssignmentStore()
            .activeProject(subject),
        localProjectIdFor: (identity) =>
          localProjectIdFor(this.projectService, identity),
        workflowSidecarReader: new WorkflowSidecarService({
          logger: this.logger,
        }),
        assignmentClaimService: this.taskDispatchAssignmentClaims,
        resolveProjectWorkspace: this.resolveTaskDispatchWorkspace,
        worktreeProvisioning: this.worktreeProvisioning,
        // #4507: a Task worktree is never removed while a Session in it has a
        // running turn. Read when finalization runs, not at construction.
        isWorkspaceBusy: (path) => this.isWorkspaceBusy(path),
        stationId: () => this.stationEnvironmentId,
        recordedChanges: {
          store: this.orchestrationEventStore.recordedChangesStore(),
          stationId: () => {
            if (!this.stationEnvironmentId)
              throw new Error('Station has not read its identity yet.');
            return this.stationEnvironmentId;
          },
        },
      });
      this.promptSuggestions = new PromptSuggestions(
        () => this.configLoader.readAppConfigSync().promptSuggestions === true,
        this.eventBus,
        this.orchestrationEventStore,
        (threadId, turnId) =>
          this.codexAdapter.sampleNextPrompt(threadId, turnId),
      );
      // Release a task's assignment claim when its orchestration session ends
      // (natural completion or `stopSession`/cancel — both surface as the
      // same canonical `session.exited` event). Never throws into the
      // EventBus: `releaseClaimForSession` already catches internally, and
      // the `.catch` here is defense-in-depth for the subscription callback
      // itself.
      // #4266: name a conversation with the title model after its first
      // completed turn. Off unless `titleModel` is set, and always off on a
      // hosted Station; detached and best-effort, so it never delays a turn.
      const conversationTitles = new ConversationTitleGeneration({
        eventStore: this.orchestrationEventStore,
        enabled: () => resolveTitleModel(this.appConfig ?? {}) !== undefined,
        // The owner's title model names only the owner's own chats.
        ownersChat: (threadId) =>
          isOperatorOwner(
            this.orchestrationService?.sessionRecordedOwnerId(threadId),
          ),
        generate: (input) =>
          generateConversationTitle({
            ctx: this.buildRuntimeContext(),
            ...input,
          }),
        logger: this.logger,
      });
      const unsubscribeTitles = subscribeConversationTitleGeneration(
        this.eventBus,
        conversationTitles,
      );
      this.stopConversationTitleGeneration = () => {
        conversationTitles.stop();
        unsubscribeTitles();
      };
      const settlementStore =
        this.orchestrationEventStore?.worktreeOutputSettlementStore();
      this.worktreeOutputSettlements = settlementStore
        ? new WorktreeOutputSettlementService({
            store: settlementStore,
            worktrees: this.worktreeProvisioning,
            pullRequestProviders: () =>
              listProviders('pullRequest').map((entry) => entry.provider),
            // A worktree is not settled while a turn runs in it, the rule
            // Task finalization follows (#4507).
            isWorkspaceBusy: (path) => this.isWorkspaceBusy(path),
          })
        : undefined;
      // Emit diagnostics before scheduling boot writers. If construction
      // throws, its synchronous cleanup can still close the store and lease.
      if (this.narrowedHomeState.length > 0)
        this.logger.warn(
          'Other users of this computer could open private files in this Station home. They no longer can.',
          { narrowed: this.narrowedHomeState },
        );
      this.logger.info('Station Runtime initializing', {
        voltagentCore: '1.1.37',
        aiSdkBedrock: '3.0.56',
        nodeVersion: process.version,
      });
      this.stopTaskLifecycleEvents = this.eventBus.subscribe((serverEvent) => {
        if (serverEvent.event !== SERVER_EVENTS.ORCHESTRATION_EVENT) return;
        const event = serverEvent.data?.event as
          | {
              method?: string;
              sessionId?: string;
              provider?: string;
              reason?: string;
              exitCode?: number;
            }
          | undefined;
        // #4507: a turn or Session ending may free a finished Task's
        // worktree that was kept while a turn ran in it. Retried after this
        // event's own handling, so the turn no longer counts as running.
        if (
          event?.method === 'turn.completed' ||
          event?.method === 'turn.aborted' ||
          event?.method === 'session.exited'
        )
          setImmediate(() => this.retryDeferredTaskWorktreeFinalizations());
        if (event?.method !== 'session.exited' || !event.sessionId) return;
        const sessionId = event.sessionId;
        this.trackTaskLifecycleWrite(this.assignmentClaimUpdates, () =>
          this.taskGraphService.releaseClaimForSession(
            sessionId,
            event.reason ?? 'session.exited',
          ),
        );
        this.trackTaskLifecycleWrite(this.sessionExitFinalizations, () =>
          finalizeSessionExit(
            { ...event, sessionId },
            {
              // The event bus receives committed exits, including ones
              // published by orchestration after its public reads stop.
              readExitDetail: async (id) => {
                const store = this.orchestrationEventStore;
                const session = store.readSessionByThread(id);
                if (!session) return null;
                const events = store.listEventPayloads(
                  id,
                  [
                    'session.started',
                    'session.configured',
                    'session.exited',
                    'session.state-changed',
                    'turn.started',
                    'turn.completed',
                    'turn.aborted',
                    'runtime.error',
                    'request.opened',
                    'request.resolved',
                    'session.stop-settled',
                  ],
                  false,
                  true,
                );
                return {
                  session: {
                    ...session,
                    lifecycleState: projectSessionLifecycle({ session, events })
                      .lifecycleState,
                  },
                  events,
                };
              },
              publishAgentFinished: async ({
                sessionId: id,
                provider,
                detail,
              }) => {
                const binding =
                  this.orchestrationEventStore?.readProjectTaskRoomExecutionBinding(
                    id,
                  );
                const task = binding
                  ? this.taskGraphService.readTaskView(binding.taskId)
                  : this.taskGraphService
                      .listTasks()
                      .find((candidate) => candidate.sessionId === id);
                if (!task) return;
                const outcome =
                  sessionLifecycleOutcome(detail.session.lifecycleState) ??
                  'cancelled';
                await this.projectTaskRoomRuntime?.publishAgentFinished({
                  taskId: task.id,
                  sessionId: id,
                  provider,
                  outcome,
                  occurredAt: detail.session.updatedAt,
                });
              },
              finalizeWorktree: (exit) =>
                this.worktreeOutputSettlements
                  ? this.worktreeOutputSettlements.finalizeSessionExit(exit)
                  : this.worktreeProvisioning.finalize(exit),
              warn: (message, fields) => this.logger.warn(message, fields),
            },
          ),
        );
      });

      // #4507: retry durable deferred worktrees after the orphan sweep.
      // Waiting for the sweep performs no work against the Task graph.
      void Promise.resolve(options.orphanEngineSweep)
        .catch(() => undefined)
        .then(() => this.retryDeferredTaskWorktreeFinalizations());
      this.trackTaskLifecycleWrite(this.assignmentClaimUpdates, async () => {
        const result =
          await this.taskGraphService.reconcileStaleAssignmentClaims();
        if (result.releasedSubjects.length > 0) {
          this.logger.info(
            'Startup reconciliation released stale assignment claims',
            {
              subjects: result.releasedSubjects,
            },
          );
        }
      });
    } catch (error) {
      this.promptSuggestions?.stop();
      this.stopConversationTitleGeneration?.();
      this.taskWorktreeRetryAdmissionClosed = true;
      this.stopTaskLifecycleEvents?.();
      this.stopTaskLifecycleEvents = undefined;
      const failures: unknown[] = [error];
      let persistenceClosed = true;
      try {
        if (openedEventStore) {
          const closed = openedEventStore.close();
          if (closed.kind !== 'closed')
            throw new Error(
              `Orchestration EventStore did not close: ${closed.kind}`,
            );
        }
      } catch (closeError) {
        persistenceClosed = false;
        failures.push(closeError);
      }
      if (openedConfigLoader) void openedConfigLoader.dispose().catch(() => {});
      if (persistenceClosed) {
        try {
          stationHomeRuntimeLease.release();
        } catch (releaseError) {
          failures.push(releaseError);
        }
      }
      if (failures.length > 1) {
        throw new AggregateError(
          failures,
          'Runtime construction failed and home ownership cleanup was incomplete',
        );
      }
      throw error;
    }
  }

  /**
   * Reload agents from disk
   */
  async reloadAgents(): Promise<void> {
    await this.mutateAgentConfiguration(() =>
      this.reloadConfigurationFromDisk(),
    );
  }

  private async recoverRuntimeProjections(
    resetIntegrationState: () => void,
  ): Promise<void> {
    await this.mutateAgentConfiguration(() =>
      rebuildOrClearRuntimeProjections(
        () => {
          resetIntegrationState();
          return this.reloadConfigurationFromDisk();
        },
        () => {
          resetIntegrationState();
          this.globalToolRegistry.clear();
          this.toolNameReverseMapping.clear();
          this.activeAgents.clear();
        },
      ),
    );
  }

  /**
   * Plain-data engine connections used to resolve the built-in binding. With
   * `check: false` no engine is asked anything: none reads as ready, and none
   * as having answered.
   */
  private async listEngineConnections({
    checkTimeoutMs,
    check = true,
  }: {
    checkTimeoutMs?: number;
    check?: boolean;
  } = {}): Promise<
    Array<{
      id: EngineConnectionId;
      type: string;
      name: string;
      enabled: boolean;
      status: string;
      engineId?: EngineId;
      capabilities: string[];
      controlPlaneObservation?: ControlPlaneObservation;
      unverified: boolean;
    }>
  > {
    // Readiness comes from prerequisites, so the binding asks for neither
    // model discovery nor commands: both can start an engine at every boot.
    // Nor does it ask the model connections: they decide only Station's own
    // engine, which the binding reads from saved settings. Startup waits for
    // this read, so every engine is asked at once, under its one limit.
    return (
      await this.connectionService.listRuntimeConnections({
        includeModelCatalog: false,
        includeCommands: false,
        includeModelConnections: false,
        concurrency: ENGINE_BINDING_CHECK_CONCURRENCY,
        checkTimeoutMs,
        ...(check ? {} : { includePrerequisites: false }),
      })
    ).map((connection) => ({
      id: engineConnectionId(connection.id),
      type: connection.type,
      name: connection.name,
      enabled: connection.enabled,
      status: check ? connection.status : 'unchecked',
      engineId: parseEngineId(connection.config.engineId),
      capabilities: connection.capabilities,
      // archive#1549: per connection, from the projection the picker
      // reads — so the bootstrap binding and the picker derive the same
      // capability from the same evidence.
      controlPlaneObservation: connection.controlPlaneObservation,
      unverified: !check || connection.config.inspectionPartial === true,
    }));
  }

  /**
   * archive#1194 (epic archive#1191, slice B): resolves the built-in agents'
   * (default + station-voice) engine binding — Station's own engine
   * (`null`) unless the onboarding picker's persisted choice
   * (`appConfig.builtinAgentEngineConnectionId`) or its unchosen sensible
   * default names a ready external engine.
   */
  private async resolveBuiltinEngineBinding(
    appConfig: AppConfig,
    connections?: EngineConnections,
  ): Promise<BuiltinAgentEngineBinding | null> {
    const explicitConnectionId = appConfig.builtinAgentEngineConnectionId;
    const binding = await this.bindBuiltinEngine(
      appConfig,
      // Startup asks no engine, chosen or not: Station opens first, and
      // `builtinEngineRecheck` looks for one nobody has chosen.
      connections ?? (await this.listEngineConnections({ check: false })),
    );
    // Record an adoption so the choice stops being a per-boot guess. Reading
    // readiness again must never take back an engine that is already the
    // built-in agent's — see the recorder's docblock for the failure this
    // closes.
    const adopted = await recordAdoptedBuiltinEngine({
      configLoader: this.configLoader,
      explicitConnectionId,
      binding,
      logger: this.logger,
    });
    if (adopted) this.builtinAdoption = { connectionId: adopted };
    return binding;
  }

  /**
   * Whether nobody has chosen the built-in Agent's engine and Station is still
   * finding one. Until then the Agent runs on Station's own engine as a
   * stopgap, so nothing may be started on it.
   */
  builtinEngineUndecided(): boolean {
    return this.builtinEngineRecheck?.undecided === true;
  }

  /**
   * Looks for that engine now, or joins the look that is running. It may end
   * undecided, when an engine stays silent; the caller brings its own limit.
   */
  async settleBuiltinEngine(): Promise<void> {
    await this.builtinEngineRecheck?.settle();
  }

  /**
   * Finishes a first adoption's own write before a reload fences its inputs.
   * Recording it inside the fence made the reload refuse
   * itself. An engine that becomes ready after this runs is used by the reload
   * and recorded by the next one.
   */
  private async settleBuiltinEngineAdoption(): Promise<
    EngineConnections | undefined
  > {
    const appConfig = await this.configLoader.loadAppConfig();
    if (appConfig.builtinAgentEngineConnectionId !== undefined) return;
    const connections = await this.listEngineConnections({
      checkTimeoutMs: RELOAD_ENGINE_CHECK_TIMEOUT_MS,
    });
    await this.resolveBuiltinEngineBinding(appConfig, connections);
    // An engine just waited for in vain is not waited for again in this reload.
    return connections.some(({ unverified }) => unverified)
      ? connections
      : undefined;
  }

  /**
   * A recorded choice stays, whatever its engine answers now, so nothing waits
   * for that answer: Station opens, and whoever starts the engine asks it.
   */
  private enginesForBinding(
    appConfig: AppConfig,
    checkTimeoutMs?: number,
  ): Promise<EngineConnections> {
    return this.listEngineConnections({
      checkTimeoutMs,
      check: appConfig.builtinAgentEngineConnectionId === undefined,
    });
  }

  /** Resolves the binding for use, and asks again later if it must wait. */
  private async bindBuiltinEngine(
    appConfig: AppConfig,
    connections: EngineConnections,
  ): Promise<BuiltinAgentEngineBinding | null> {
    const binding = await this.computeBuiltinEngineBinding(
      appConfig,
      connections,
    );
    this.boundBuiltinEngine = binding;
    this.builtinEngineRecheck?.update(
      this.builtinEngineAwaitsCheck(appConfig, connections),
    );
    return binding;
  }

  /**
   * #5995: what a plugin install offers a contributed Agent that names no
   * engine — the engine Station's default Agent runs on now, resolved
   * exactly as `resolveBuiltinEngineBinding` resolves it but recording
   * nothing, and the engine connections an Agent may name.
   */
  async describePluginAgentEngineChoice(): Promise<{
    defaultConnectionId: EngineConnectionId | null;
    connectionIds: EngineConnectionId[];
  }> {
    const appConfig = await this.configLoader.loadAppConfig();
    const connections = await this.enginesForBinding(appConfig);
    const binding = await this.computeBuiltinEngineBinding(
      appConfig,
      connections,
    );
    return {
      defaultConnectionId: binding?.connectionId ?? null,
      connectionIds: connections
        .filter(
          (seed) =>
            seed.enabled &&
            seed.capabilities.includes('agent-runtime') &&
            resolveEngineCapabilityMatrix(seed.id, {
              type: seed.type,
              engineId: seed.engineId,
            }).engineId !== 'station',
        )
        .map((seed) => seed.id),
    };
  }

  private async computeBuiltinEngineBinding(
    appConfig: AppConfig,
    connections: EngineConnections,
  ): Promise<BuiltinAgentEngineBinding | null> {
    const externalEngines = (ready: boolean) =>
      connections
        .filter(
          (seed) =>
            seed.enabled &&
            (seed.status === 'ready') === ready &&
            seed.capabilities.includes('agent-runtime'),
        )
        .map((seed) => ({
          connectionId: seed.id,
          matrix: resolveEngineCapabilityMatrix(seed.id, {
            type: seed.type,
            engineId: seed.engineId,
          }),
          controlPlaneObservation: seed.controlPlaneObservation,
        }))
        .filter((engine) => engine.matrix.engineId !== 'station');

    // An unchosen default is decided only once every engine it could be has
    // answered; until then Station's own engine runs, and nothing is recorded.
    if (this.builtinEngineAwaitsCheck(appConfig, connections)) return null;

    return resolveBuiltinAgentEngineBinding({
      explicitConnectionId: appConfig.builtinAgentEngineConnectionId,
      stationChatReady: this.stationChatReady(appConfig),
      readyExternalEngines: externalEngines(true),
      unreadyExternalEngines: externalEngines(false),
    });
  }

  private stationChatReady(appConfig: AppConfig): boolean {
    return (
      resolveDefaultManagedModelHint(
        appConfig,
        this.providerService.listProviderConnections(),
      ) !== null
    );
  }

  private builtinEngineAwaitsCheck(
    appConfig: AppConfig,
    connections: EngineConnections,
  ): boolean {
    return builtinEngineAwaitsCheck(
      appConfig.builtinAgentEngineConnectionId,
      this.stationChatReady(appConfig),
      connections,
    );
  }

  /**
   * archive#1194 (epic archive#1191, slice B): re-applies the built-in DEFAULT
   * agent's engine binding after `builtinAgentEngineConnectionId` changes
   * (the onboarding picker's mutation) — reuses the existing bootstrap
   * function exactly as any other reload does, so a repeat call is
   * idempotent and never clobbers a persisted explicit choice back to
   * Station (see `resolveBuiltinAgentEngineBinding`'s doc comment).
   *
   * Deliberately does NOT touch `station-voice` (review round 2, archive#1194):
   * Voice is a speech-to-speech agent (`voice-session.ts`'s `IS2SProvider`)
   * that never reads an engine binding — rebinding it would silently degrade
   * it to a toolless assistant while claiming to run it on another engine, a
   * category error (Voice is speech, not text chat).
   */
  async rebindBuiltinAgents(): Promise<void> {
    await this.reloadDefaultAgent();
  }

  async applyAgentConfigurationMutation<T>(
    operation: import('../types.js').AgentConfigurationMutationOperation<T>,
    options?: import('../types.js').AgentConfigurationMutationOptions<T>,
  ): Promise<T> {
    if (options?.activationMode === 'defer' && options.pluginActivation)
      throw new Error(
        'Plugin activation requires the owned runtime composition boundary',
      );
    if (options?.activationMode === 'defer') {
      return this.serializeAgentConfigurationPersistence(async () => {
        let mutationBegan = false;
        const activation: import('../types.js').AgentConfigurationActivation = {
          status: 'applied',
        };
        const beginMutation = () => {
          if (mutationBegan) return;
          mutationBegan = true;
          if (options?.rediscoverSkills) {
            this.pluginSkillSourceRevision =
              (this.pluginSkillSourceRevision ?? 0) + 1;
          }
          this.agentConfigurationPersistenceRevision =
            (this.agentConfigurationPersistenceRevision ?? 0) + 1;
          this.loadedProviderLaunchabilityRevision = null;
          this.loadedAppConfigLaunchabilityRevision = null;
        };
        try {
          const result = await operation(beginMutation, activation);
          if (mutationBegan) {
            activation.status = 'pending';
            activation.reason =
              'Configuration was saved, but runtime activation is pending reconciliation.';
            activation.recovery = 'none';
            // Record the expected catalog state after the durable write.
            this.markAgentAwaitingReconciliation(
              options?.resolveAgentSlug?.(result),
              options.expectedAgentPresence,
            );
            this.configurationReconciliationAttempt = 0;
            this.scheduleAgentConfigurationReconciliation();
          }
          return result;
        } catch (error) {
          // A failed operation may still have changed durable state after
          // beginMutation(). Reconcile it without holding the error response.
          if (mutationBegan) {
            this.configurationReconciliationAttempt = 0;
            this.scheduleAgentConfigurationReconciliation();
          }
          throw error;
        }
      });
    }
    // Restored to the pre-branch shape. An earlier round moved agent CREATE
    // to `'wait'` (to make `GET /agents/:slug/tools` answer 200 immediately)
    // and then bounded the response with a timer. Both are gone: the bound
    // was a liveness hazard — a never-settling activation awaited inside both
    // serialized queues wedges every later configuration mutation AND
    // shutdown — and creates no longer need it, because "activating" is now a
    // state the tools route can report (see `trackAgentActivation`).
    //
    // The wait that remains here belongs to connection/provider/plugin
    // mutations, and it is now BOUNDED (archive#3622). The durable write still
    // runs inside both queues — it is fast — and the activation still runs
    // under the access lease so there is exactly one writer over the live
    // agent maps. What changed is that the lease is no longer open-ended:
    // past `agentConfigurationActivationDeadlineMs` the mutation stops
    // awaiting its own activation, bumps the activation epoch so the
    // abandoned pass fails its own publication gate instead of committing a
    // snapshot a later writer has already invalidated, and answers with
    // `configurationActivation: 'pending'` (the 202 the routes already emit).
    // The activation keeps running; the reconciliation rail owns finishing it.
    return this.serializeAgentConfigurationPersistence(() =>
      this.serializeAgentConfigurationAccess(async () => {
        let mutationBegan = false;
        const beginMutation = () => {
          if (mutationBegan) return;
          mutationBegan = true;
          if (options?.rediscoverSkills) {
            this.pluginSkillSourceRevision =
              (this.pluginSkillSourceRevision ?? 0) + 1;
          }
          this.agentConfigurationRevision += 1;
        };
        let result: T | undefined;
        let operationError: unknown;
        const activation: import('../types.js').AgentConfigurationActivation = {
          status: 'applied',
        };
        try {
          result = await operation(beginMutation, activation);
        } catch (error) {
          operationError = error;
        }

        let reloadError: unknown;
        let activationAbandoned = false;
        if (mutationBegan) {
          try {
            const agentSlug =
              operationError === undefined && result !== undefined
                ? options?.resolveAgentSlug?.(result)
                : undefined;
            const activating = this.trackAgentActivation(
              agentSlug,
              (async () => {
                const composition = options?.pluginActivation
                  ? await preparePluginActivationComposition(
                      options.pluginActivation,
                      operationError === undefined ? 'install' : 'compensation',
                    )
                  : undefined;
                if (composition) {
                  await this.reloadForPluginActivation(composition);
                  await completePluginActivationComposition(composition);
                } else if (agentSlug)
                  await this.reloadPersistedAgentFromDisk(agentSlug);
                else await this.reloadConfigurationFromDisk();
              })(),
            );
            const outcome =
              await this.awaitActivationWithinDeadline(activating);
            if (outcome.status === 'abandoned') {
              activationAbandoned = true;
              if (options?.pluginActivation)
                closePluginActivationSession(options.pluginActivation);
              this.abandonStalledActivation(agentSlug, activating);
            } else if (outcome.error !== undefined) {
              throw outcome.error;
            }
          } catch (error) {
            reloadError = error;
            // Never re-open a stable read generation against a persisted
            // definition that failed to activate. Reconciliation must publish
            // a complete runtime snapshot before new work can be admitted.
            this.loadedProviderLaunchabilityRevision = null;
            this.loadedAppConfigLaunchabilityRevision = null;
          } finally {
            if (options?.pluginActivation)
              closePluginActivationSession(options.pluginActivation);
            this.agentConfigurationRevision += 1;
          }
        }

        if (operationError && reloadError) {
          throw new AggregateError(
            [operationError, reloadError],
            'Configuration mutation and runtime reload both failed.',
          );
        }
        if (operationError) throw operationError;
        if (reloadError) {
          activation.status = 'pending';
          // A plugin's activation session closed with this pass, and nothing
          // reopens it: reconciliation reloads the runtime but cannot admit
          // the plugin. Say so rather than promise a reconciliation that will
          // not activate it.
          activation.reason = options?.pluginActivation
            ? PLUGIN_ACTIVATION_STOPPED_REASON
            : 'Configuration was saved, but runtime activation is pending reconciliation.';
          activation.recovery = options?.pluginActivation ? 'required' : 'none';
          this.logger?.error?.(
            'Configuration activation failed after persistence',
            {
              error: reloadError,
            },
          );
          this.configurationReconciliationAttempt = 0;
          this.scheduleAgentConfigurationReconciliation();
        }
        if (activationAbandoned) {
          activation.status = 'pending';
          // The abandoned pass cannot publish a plugin's readiness (the epoch
          // bump and the closed session above), so for a plugin nothing is
          // continuing: it stays inactive until a person recovers it.
          activation.reason = options?.pluginActivation
            ? PLUGIN_ACTIVATION_STOPPED_REASON
            : 'Configuration was saved, but runtime activation did not finish ' +
              'within its deadline and is continuing in the background.';
          activation.recovery = options?.pluginActivation ? 'required' : 'none';
          activation.deadlineMs = this.activationDeadlineMs();
        }
        return result as T;
      }),
    ).then((result) => {
      if (options?.pluginActivation)
        deliverPluginActivationNotifications(
          options.pluginActivation,
          (error) =>
            this.logger?.warn?.('Plugin readiness notification failed', {
              error,
            }),
        );
      return result;
    });
  }

  /**
   * Waits for an activation, but only for as long as holding the
   * configuration queues open is defensible (archive#3622).
   *
   * Never rejects: the activation's own failure is reported as an outcome so
   * the loser of the race cannot become an unhandled rejection when the
   * deadline wins.
   */
  private async awaitActivationWithinDeadline(
    activating: Promise<void>,
  ): Promise<
    | { status: 'settled'; error: unknown }
    | { status: 'abandoned'; error?: never }
  > {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = activating.then(
      () => ({ status: 'settled' as const, error: undefined as unknown }),
      (error: unknown) => ({ status: 'settled' as const, error }),
    );
    const deadline = new Promise<{ status: 'abandoned' }>((resolve) => {
      timer = setTimeout(() => {
        resolve({ status: 'abandoned' as const });
      }, this.activationDeadlineMs());
      this.timers?.push(timer);
    });
    try {
      return await Promise.race([settled, deadline]);
    } finally {
      if (timer) this.releaseRuntimeTimer(timer);
    }
  }

  /**
   * Gives up ownership of an activation that outran its deadline.
   *
   * Three things have to be true for that to be safe, and each is done here:
   * the abandoned pass must not be able to publish (the epoch bump invalidates
   * the generation it prepared against, so its own
   * `assertAgentConfigurationRevisions` gate rejects and rolls back); its
   * eventual settlement must not surface as an unhandled rejection; and
   * something must still finish the job — the reconciliation rail, which is
   * also what makes the outcome observable to a caller that got the 202.
   */
  private abandonStalledActivation(
    slug: string | undefined,
    activating: Promise<void>,
  ): void {
    this.agentConfigurationActivationEpoch =
      (this.agentConfigurationActivationEpoch ?? 0) + 1;
    this.logger?.warn?.(
      'Runtime activation exceeded its deadline; the configuration queues ' +
        'were released and reconciliation now owns it',
      {
        agent: slug,
        deadlineMs: this.activationDeadlineMs(),
      },
    );
    void activating.then(
      () => {
        this.logger?.info?.(
          'Abandoned runtime activation finished after its deadline',
          { agent: slug },
        );
      },
      (error: unknown) => {
        this.logger?.error?.('Abandoned runtime activation failed', {
          agent: slug,
          error,
        });
      },
    );
    this.markAgentAwaitingReconciliation(slug);
    this.configurationReconciliationAttempt = 0;
    this.scheduleAgentConfigurationReconciliation();
  }

  /**
   * Lets in-flight configuration work finish before teardown, without making
   * shutdown hostage to it (archive#3622).
   *
   * `agentConfigurationMutationsClosed` is already set by the time this runs,
   * so nothing new can enter either queue; what is left is whatever was
   * already executing. A durable write is short and worth waiting for. An
   * activation that outran its own deadline is by definition one nobody can
   * wait for, so past the grace period shutdown proceeds and says so.
   */
  private async drainConfigurationQueues(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drained = (async () => {
      await this.agentConfigurationPersistenceQueue;
      await this.agentConfigurationMutationQueue;
      return 'drained' as const;
    })().catch(() => 'drained' as const);
    const grace = new Promise<'timed-out'>((resolve) => {
      timer = setTimeout(() => resolve('timed-out'), this.drainGraceMs());
      this.timers?.push(timer);
    });
    let outcome: 'drained' | 'timed-out';
    try {
      outcome = await Promise.race([drained, grace]);
    } finally {
      if (timer) this.releaseRuntimeTimer(timer);
    }
    if (outcome === 'timed-out') {
      this.logger?.warn?.(
        'Configuration queues did not drain before shutdown; proceeding ' +
          'without them',
        { graceMs: this.drainGraceMs() },
      );
    }
  }

  /**
   * Whether a Session with a running turn works in `path` or below it. Read
   * when asked, never at construction (#4507, #4771).
   */
  private isWorkspaceBusy(path: string): boolean {
    const root = resolve(path);
    return this.orchestrationService
      .listActiveTurnThreadIds()
      .some((threadId) => {
        const cwd =
          this.orchestrationEventStore?.readSessionByThread(threadId)?.cwd;
        if (!cwd) return false;
        const at = resolve(cwd);
        return at === root || at.startsWith(`${root}${sep}`);
      });
  }

  /**
   * Read through accessors, never off the field: several runtime suites build
   * a partial instance with `Object.create(StationRuntime.prototype)` and
   * assign only the fields they need, so a class field only a real constructor
   * populates reads `undefined` there — and `setTimeout(fn, undefined)` fires
   * on the next tick, which would silently turn every wait-mode mutation in
   * those suites into an instant abandonment. Same reason the activation
   * index above is lazily initialized at its use sites.
   */
  private activationDeadlineMs(): number {
    return (
      this.agentConfigurationActivationDeadlineMs ??
      AGENT_CONFIGURATION_ACTIVATION_DEADLINE_MS
    );
  }

  /**
   * The settle budget, as a method for the same reason as `drainGraceMs`
   * below: a prototype-built test double has no constructor-initialized
   * fields, so a default carried on a FIELD would need an `??` fallback that
   * nothing running against a real runtime can ever reach — an unreachable
   * branch, and a default no test could bind. A method lives on the
   * prototype, so the double and the runtime read the same one and a test
   * that does not override it is exercising the shipped value.
   */
  private nativeEngineAdoptionSettleBudgetMs(): number {
    return NATIVE_ENGINE_ADOPTION_SHUTDOWN_BUDGET_MS;
  }

  private drainGraceMs(): number {
    return (
      this.agentConfigurationShutdownDrainGraceMs ??
      AGENT_CONFIGURATION_SHUTDOWN_DRAIN_GRACE_MS
    );
  }

  private releaseRuntimeTimer(timer: ReturnType<typeof setTimeout>): void {
    clearTimeout(timer);
    if (Array.isArray(this.timers)) {
      const index = this.timers.indexOf(timer);
      if (index >= 0) this.timers.splice(index, 1);
    }
  }

  /**
   * The global timer covers unrelated agents and clears when a pass starts.
   * Keep the per-slug expectation until a pass observes the requested state.
   */
  private markAgentAwaitingReconciliation(
    slug: string | undefined,
    expected: 'present' | 'absent' = 'present',
  ): void {
    if (!slug) return;
    this.agentsAwaitingReconciliation ??= new Map();
    this.agentsAwaitingReconciliation.set(slug, {
      attempts: 0,
      expected,
    });
    // Any previous failure belongs to the superseded definition.
    this.agentActivationFailures?.delete(slug);
  }

  /**
   * Settle the pending set against what a finished reconciliation pass
   * actually produced.
   *
   * Retiring the whole set on any successful pass was wrong, and subtly so.
   * `agentConfigurationPersistenceRevision` increments when the durable write
   * BEGINS, so a pass already in flight can capture the new revision, read the
   * agents directory before the file lands, and still succeed — after the
   * create marked its slug. A wholesale clear then retired a slug that pass
   * never saw, and the successor pass could take the loaded-state fast path
   * and no-op, leaving the Agent at 409 forever.
   *
   * So a slug is retired only on EVIDENCE that this pass covered it: the
   * runtime's metadata map is rebuilt from disk on every full reload. A
   * save needs the slug present, a delete needs it absent. A later write
   * replaces that expectation even when the previous pass is still running.
   * A mismatch stays pending and the next pass tries again —
   * bounded by `MAX_ACTIVATION_ATTEMPTS`, because an activation that will
   * never succeed has to stop calling itself "in progress".
   */
  private settleAwaitingReconciliation(passError?: unknown): void {
    const pending = this.agentsAwaitingReconciliation;
    if (!pending || pending.size === 0) return;
    const covered = this.agentMetadataMap ?? new Map();
    for (const [slug, state] of [...pending]) {
      const present = state.expected === 'present';
      if (passError === undefined && covered.has(slug) === present) {
        pending.delete(slug);
        continue;
      }
      state.attempts += 1;
      if (state.attempts < MAX_ACTIVATION_ATTEMPTS) continue;
      pending.delete(slug);
      if (!present) {
        this.logger?.error?.('Agent removal did not reconcile', {
          agent: slug,
          attempts: state.attempts,
          error: passError,
        });
        continue;
      }
      const reason =
        passError instanceof Error
          ? passError.message
          : passError !== undefined
            ? String(passError)
            : 'Station reloaded its agents but this one did not become active.';
      this.agentActivationFailures ??= new Map();
      this.agentActivationFailures.set(slug, {
        reason,
        at: new Date().toISOString(),
      });
      this.logger?.error?.('Agent activation gave up after repeated attempts', {
        agent: slug,
        attempts: state.attempts,
        reason,
      });
    }
  }

  private trackAgentActivation(
    slug: string | undefined,
    activating: Promise<void>,
  ): Promise<void> {
    if (!slug) return activating;
    this.agentActivationsInFlight ??= new Map();
    const inFlight = this.agentActivationsInFlight;
    const tracked = activating.finally(() => {
      // Identity-checked: only clear the entry this call put there.
      if (inFlight.get(slug) === tracked) inFlight.delete(slug);
    });
    inFlight.set(slug, tracked);
    return tracked;
  }

  private scheduleAgentConfigurationReconciliation(): void {
    if (
      this.configurationReconciliationScheduled ||
      this.agentConfigurationMutationsClosed
    ) {
      return;
    }
    // Retry indefinitely, but cap the interval after the initial fast passes.
    // Exhausting this rail would leave both loaded revisions null forever and
    // reject all runtime work until an unrelated config event or restart.
    const delay =
      CONFIGURATION_RECONCILIATION_DELAYS_MS[
        Math.min(
          this.configurationReconciliationAttempt,
          CONFIGURATION_RECONCILIATION_DELAYS_MS.length - 1,
        )
      ];
    this.configurationReconciliationScheduled = true;
    const timer = setTimeout(() => {
      if (Array.isArray(this.timers)) {
        const index = this.timers.indexOf(timer);
        if (index >= 0) this.timers.splice(index, 1);
      }
      this.configurationReconciliationScheduled = false;
      void this.reconcileAgentConfigurationSources()
        .then((reloaded) => {
          this.configurationReconciliationAttempt = 0;
          // Per slug, and only for slugs this pass demonstrably covered —
          // see `settleAwaitingReconciliation` for the race a wholesale clear
          // lost to.
          this.settleAwaitingReconciliation();
          if (this.agentsAwaitingReconciliation?.size) {
            // Still owed. Without this the create's own successor pass is the
            // only retry, and it can no-op on the loaded-state fast path.
            this.scheduleAgentConfigurationReconciliation();
          }
          if (reloaded) this.observeReconciliationChurn();
        })
        .catch((error) => {
          this.configurationReconciliationAttempt += 1;
          this.logger?.error?.('Configuration reconciliation failed', {
            error,
            attempt: this.configurationReconciliationAttempt,
          });
          this.settleAwaitingReconciliation(error);
          this.scheduleAgentConfigurationReconciliation();
        });
    }, delay);
    this.timers?.push(timer);
  }

  /**
   * Churn detector for the reconciliation rail (archive#1574): a healthy runtime
   * reconciles once per external change, so a burst of completions means the
   * reconcile pass itself (or something it triggers) keeps bumping a
   * launchability revision — the feedback loop observed live on 2026-08-02
   * (one pass per ~1.4s, indefinitely, every catalog read unstable). The
   * loop cannot be broken generically here without masking real changes, so
   * the contract is: name the oscillating counters loudly, once per window.
   */
  private observeReconciliationChurn(): void {
    const now = Date.now();
    if (now - this.reconciliationChurnWindowStartMs > 30_000) {
      this.reconciliationChurnWindowStartMs = now;
      this.reconciliationChurnCount = 0;
    }
    this.reconciliationChurnCount += 1;
    if (this.reconciliationChurnCount === 10) {
      this.logger?.error?.(
        'Agent configuration reconciliation ran 10 full reloads in 30s. ' +
          'Either a burst of legitimate configuration changes, or something ' +
          'is bumping a launchability revision after each reconcile pass — ' +
          'if no operator activity explains it, these counters name the ' +
          'oscillating source.',
        {
          providerLaunchabilityRevision:
            this.providerService.getLaunchabilityRevision(),
          appConfigLaunchabilityRevision:
            this.configLoader.getLaunchabilityRevision(),
          loadedProviderLaunchabilityRevision:
            this.loadedProviderLaunchabilityRevision,
          loadedAppConfigLaunchabilityRevision:
            this.loadedAppConfigLaunchabilityRevision,
        },
      );
    }
  }

  /** Resolves true when a reload actually ran (false for the no-op fast path). */
  private async reconcileAgentConfigurationSources(): Promise<boolean> {
    return await this.serializeAgentConfigurationAccess(async () => {
      // The loaded-state check answers "are the provider/app-config sources
      // current", which says nothing about an agent file written since. A
      // pending slug is precisely the case where they are current and the
      // runtime still has not read this agent, so the fast path must not
      // claim there is nothing to do.
      if (
        this.runtimeConfigurationSourcesAreLoaded() &&
        (this.loadedPluginSkillSourceRevision ?? 0) ===
          (this.pluginSkillSourceRevision ?? 0) &&
        !this.agentsAwaitingReconciliation?.size
      ) {
        return false;
      }
      this.agentConfigurationRevision += 1;
      try {
        await this.reloadConfigurationFromDisk();
      } finally {
        this.agentConfigurationRevision += 1;
      }
      return true;
    });
  }

  private runtimeConfigurationSourcesAreLoaded(): boolean {
    return (
      this.loadedProviderLaunchabilityRevision !== null &&
      this.loadedAppConfigLaunchabilityRevision !== null &&
      typeof this.loadedSelectedPackageFingerprint === 'string' &&
      this.providerService.getLaunchabilityRevision() ===
        this.loadedProviderLaunchabilityRevision &&
      this.configLoader.getLaunchabilityRevision() ===
        this.loadedAppConfigLaunchabilityRevision &&
      this.captureSelectedPackageFingerprint() ===
        this.loadedSelectedPackageFingerprint
    );
  }

  /**
   * archive#983 (scoped advance, station#settings-revamp slice 6, docs/
   * design/settings-architecture.md §6): the config watcher already filters,
   * dedupes, and reconciles `agents/*\/agent.json`/`integrations/*\/
   * integration.json` file events into `ConfigLoader.on('add'|'change'|
   * 'remove', ...)`, but until this wiring, nothing in production ever
   * subscribed — the whole watcher half was computed and discarded.
   *
   * This reuses the on-demand `reloadAgents()` entry point
   * (`POST /api/agents/reload`)
   * rather than `scheduleAgentConfigurationReconciliation()` below: that
   * reconciliation path is gated on the provider/app-config LAUNCHABILITY
   * REVISION counters actually having drifted, which an agent/integration
   * file edit never touches, so gating this on it would silently no-op.
   *
   * Review round 1 HIGH 2 + MEDIUM 1, both folded into
   * `runWatchedConfigFileReload` below:
   *
   *   - `CONFIG_CHANGED` is emitted only AFTER `reloadAgents()` resolves —
   *     emitting it up front (as this first shipped) let a client that
   *     refetches on the event win a race against the reload and read the
   *     stale pre-change agent list, and it fired even when the reload
   *     rejected, falsely claiming a change took effect. A rejection is now
   *     logged via the runtime logger (previously silently swallowed) and
   *     emits nothing.
   *   - The handler coalesces a burst of events into one reload rather than
   *     one-per-event (a single external edit routinely produces several:
   *     add+change, or several files touched in one save). Mirrors
   *     `configurationReconciliationScheduled`'s simple boolean reentry
   *     guard rather than a timer-based debounce: a reload already in
   *     flight absorbs every event that arrives before it settles, and at
   *     most one further reload is queued to run immediately after, so a
   *     change that lands mid-reload is still picked up rather than
   *     silently dropped.
   *
   * Not in scope (stays archive#983): reading WHICH agent/integration changed and
   * doing a narrower, content-aware reload — this only stops discarding the
   * notification that *something* under `agents/`/`integrations/` changed.
   */
  private observeRuntimeConfigurationSources(): void {
    if (this.configurationSourceUnsubscribers.length > 0) return;
    const onChange = () => this.scheduleAgentConfigurationReconciliation();
    const projectHomeDir = this.configLoader.getProjectHomeDir();
    let watchedConfigFileReloadInFlight = false;
    let watchedConfigFileReloadQueued = false;
    const runWatchedConfigFileReload = (): void => {
      watchedConfigFileReloadInFlight = true;
      this.reloadAgents()
        .then(() => {
          // Watcher-driven reloads bypass the reconciliation rail, so they
          // must feed the churn detector themselves — the archive#1588 write loop
          // ran 200+ reloads through this exact path without a single churn
          // log because only the rail was counted.
          this.observeReconciliationChurn();
          this.eventBus.emit(SERVER_EVENTS.CONFIG_CHANGED, {
            source: 'config-watcher',
          });
        })
        .catch((error) => {
          this.logger?.error?.(
            'Failed to reload agents after an external agent/integration ' +
              'config file change',
            { error },
          );
        })
        .finally(() => {
          watchedConfigFileReloadInFlight = false;
          if (watchedConfigFileReloadQueued) {
            watchedConfigFileReloadQueued = false;
            runWatchedConfigFileReload();
          }
        });
    };
    const onWatchedConfigFileEvent = (path: unknown): void => {
      if (typeof path !== 'string') return;
      if (!isAgentOrIntegrationConfigPath(projectHomeDir, path)) return;
      if (watchedConfigFileReloadInFlight) {
        watchedConfigFileReloadQueued = true;
        return;
      }
      runWatchedConfigFileReload();
    };
    this.configLoader.on('add', onWatchedConfigFileEvent);
    this.configLoader.on('change', onWatchedConfigFileEvent);
    this.configLoader.on('remove', onWatchedConfigFileEvent);
    this.configurationSourceUnsubscribers = [
      this.providerService.onLaunchabilityChange(onChange),
      this.configLoader.onLaunchabilityChange(onChange),
      () => {
        this.configLoader.off('add', onWatchedConfigFileEvent);
        this.configLoader.off('change', onWatchedConfigFileEvent);
        this.configLoader.off('remove', onWatchedConfigFileEvent);
      },
    ];
    if (!this.runtimeConfigurationSourcesAreLoaded()) onChange();
  }

  private stopObservingRuntimeConfigurationSources(): void {
    const unsubscribers = this.configurationSourceUnsubscribers ?? [];
    this.configurationSourceUnsubscribers = [];
    for (const unsubscribe of unsubscribers) {
      unsubscribe();
    }
  }

  async commitAgentConfigurationRead<T>(
    expectedRevision: number,
    operation: () => Promise<T>,
  ): Promise<T> {
    return this.serializeAgentConfigurationPersistence(() =>
      this.serializeAgentConfigurationAccess(async () => {
        if (this.getStableAgentConfigurationRevision() !== expectedRevision) {
          throw new RuntimeConfigurationConflictError();
        }
        const result = await this.runBoundedConfigurationRead(operation);
        if (this.getStableAgentConfigurationRevision() !== expectedRevision) {
          throw new RuntimeConfigurationConflictError();
        }
        return result;
      }),
    );
  }

  private async runBoundedConfigurationRead<T>(
    operation: () => Promise<T>,
  ): Promise<T> {
    let timeout: NodeJS.Timeout | null = null;
    const leaseTimeout = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        reject(new RuntimeConfigurationConflictError());
      }, CONFIGURATION_READ_LEASE_TIMEOUT_MS);
    });
    try {
      return await Promise.race([operation(), leaseTimeout]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private async reloadAgentsFromDisk(
    composition?: PluginActivationComposition,
  ): Promise<void> {
    // Begun first, so the engine checks below use up the servers' wait too.
    const toolServers = await this.beginToolServers(
      this.appConfig,
      composition,
    );
    const settledConnections = await this.settleBuiltinEngineAdoption();
    const configurationBefore =
      this.captureAgentConfigurationRevisions(composition);
    const registryPolicyApplication =
      await this.registryTrustPolicyAuthority?.captureApplication();
    this.loadedProviderLaunchabilityRevision = null;
    this.loadedAppConfigLaunchabilityRevision = null;
    const preparationState: RuntimeAgentPreparationState = {
      agentFixedTokens: new Map(),
      agentHooksMap: new Map(),
      agentSpecs: new Map(),
      agentTools: new Map(),
      globalToolRegistry: new Map(),
      integrationMetadata: new Map(),
      mcpConfigs: new Map(),
      mcpConnectionStatus: new Map(),
      memoryAdapters: new Map(),
      mcpToolProvenanceGeneration: createMCPToolProvenanceGeneration(),
      // A fresh generation must never inherit a prior runtime name's
      // authority. A replacement may reuse its presentation name; collisions
      // apply only among tools admitted to this staged snapshot.
      toolNameMapping: new Map(),
      toolNameReverseMapping: new Map(),
    };
    for (const [source, target] of [
      [this.agentFixedTokens, preparationState.agentFixedTokens],
      [this.agentHooksMap, preparationState.agentHooksMap],
      [this.agentSpecs, preparationState.agentSpecs],
      [this.agentTools, preparationState.agentTools],
      [this.memoryAdapters, preparationState.memoryAdapters],
    ] as Array<[Map<string, any>, Map<string, any>]>) {
      const defaultValue = source.get('default');
      if (defaultValue !== undefined) target.set('default', defaultValue);
    }
    let stagedAppConfig: AppConfig | null = null;
    const appConfig = await reloadRuntimeAgents({
      configLoader: composition
        ? this.configLoader.forPluginActivationComposition(composition)
        : this.configLoader,
      activeAgents: this.activeAgents,
      agentMetadataMap: this.agentMetadataMap,
      agentSpecs: this.agentSpecs,
      agentTools: this.agentTools,
      memoryAdapters: this.memoryAdapters,
      mcpConfigs: this.mcpConfigs,
      preparedMcpConfigs: preparationState.mcpConfigs,
      mcpConnectionStatus: this.mcpConnectionStatus,
      integrationMetadata: this.integrationMetadata,
      voltAgent: this.voltAgent
        ? {
            registerAgent: (agent) => this.voltAgent?.registerAgent(agent),
            removeAgent: (id) => AgentRegistry.getInstance().removeAgent(id),
          }
        : undefined,
      logger: this.logger,
      eventBus: this.eventBus,
      prepareVoltAgentInstance: (slug, nextAppConfig) =>
        prepareRuntimeAgentInstance(
          this.runtimeAgentBuilderContext(slug, nextAppConfig, composition),
          preparationState,
        ),
      activateVoltAgentInstance: (prepared) =>
        activatePreparedRuntimeAgentInstance(prepared, {
          ...this.runtimeAgentBuilderContext(
            prepared.slug,
            stagedAppConfig ?? this.appConfig,
            composition,
          ),
          ...preparationState,
        }),
      commitPreparedResources: () => {
        this.mcpToolProvenanceGeneration.revoke();
        this.mcpToolProvenanceGeneration =
          preparationState.mcpToolProvenanceGeneration;
        for (const [key, value] of preparationState.mcpConfigs) {
          this.mcpConfigs.set(key, value);
        }
        for (const [key, value] of preparationState.mcpConnectionStatus) {
          this.mcpConnectionStatus.set(key, value);
        }
        for (const [key, value] of preparationState.integrationMetadata) {
          this.integrationMetadata.set(key, value);
        }
        for (const [source, target] of [
          [preparationState.agentFixedTokens, this.agentFixedTokens],
          [preparationState.agentHooksMap, this.agentHooksMap],
          [preparationState.agentSpecs, this.agentSpecs],
          [preparationState.agentTools, this.agentTools],
          [preparationState.memoryAdapters, this.memoryAdapters],
          [preparationState.globalToolRegistry, this.globalToolRegistry],
        ] as Array<[Map<string, any>, Map<string, any>]>) {
          target.clear();
          for (const [key, value] of source) target.set(key, value);
        }
        this.toolNameMapping.clear();
        for (const [key, value] of preparationState.toolNameMapping) {
          this.toolNameMapping.set(key, value);
        }
        this.toolNameReverseMapping.clear();
        for (const [key, value] of preparationState.toolNameReverseMapping) {
          this.toolNameReverseMapping.set(key, value);
        }
      },
      // The connections belong to `lateToolServers`, and the running Agents or
      // the pass that follows this one may be using them.
      cleanupPreparedResources: async () => undefined,
      assertConfigurationCurrent: () =>
        this.assertAgentConfigurationRevisions(
          configurationBefore,
          composition,
        ),
      retainRetiredResource: (_key, config) => {
        this.retiredMcpConfigs.add(config);
      },
      releaseRetiredResource: (config) => {
        this.retiredMcpConfigs.delete(config);
      },
      loadAppConfig: async () => {
        stagedAppConfig = await this.configLoader.loadAppConfig();
        this.applyPersistedNetworkConfiguration(stagedAppConfig);
        return stagedAppConfig;
      },
    });
    await this.reloadDefaultAgentFromConfig(
      appConfig,
      composition,
      settledConnections,
    );
    this.rebuildGlobalToolRegistry();
    this.assertAgentConfigurationRevisions(configurationBefore, composition);
    this.appConfig = appConfig;
    applyConfiguredLogLevel(appConfig.logLevel, this.logger);
    if (registryPolicyApplication)
      await this.registryTrustPolicyAuthority!.publishApplied(
        registryPolicyApplication,
        appConfig.registryTrust,
      );
    this.recordLoadedConfigurationRevisions(configurationBefore);
    if (toolServers) this.lateToolServers.connections.retain(toolServers);
    void this.lateToolServers?.publish();
  }

  /**
   * Start connecting every tool server Station's own engine will load, so that
   * building the Agents waits once for all of them. Returns their ids.
   */
  private async beginToolServers(
    appConfig: AppConfig,
    composition?: PluginActivationComposition,
  ): Promise<ReadonlySet<string> | undefined> {
    if (!this.lateToolServers) return undefined;
    const configLoader = composition
      ? this.configLoader.forPluginActivationComposition(composition)
      : this.configLoader;
    const agents: Array<{ slug: string; tools: AgentSpec['tools'] }> = [];
    for (const metadata of await configLoader.listAgents()) {
      if (hasNoStationEngineInstanceToBuild(metadata)) continue;
      // An unreadable Agent is reported by the build that needs it.
      const spec = await configLoader
        .loadAgent(metadata.slug)
        .catch(() => undefined);
      if (spec) agents.push({ slug: metadata.slug, tools: spec.tools });
    }
    if (!this.boundBuiltinEngine && this.stationChatReady(appConfig))
      agents.push({
        slug: 'station',
        tools: { mcpServers: [...BUILTIN_STATION_AGENT_MCP_SERVER_IDS] },
      });
    await MCPManager.beginToolServerConnections(
      agents,
      {
        configLoader,
        serverPort: this.port,
        integrationSecretResolver: this.secretBindingAdministration,
        custody: this.mcpCustody,
        logger: this.logger,
      },
      appConfig.runtime === 'strands' ? strandsToolServerOpener : undefined,
    );
    return new Set(agents.flatMap(({ tools }) => tools?.mcpServers ?? []));
  }

  private *runningAgentToolServers(): Iterable<readonly [string, string[]]> {
    if (this.activeAgents.has('default'))
      yield ['default', [...BUILTIN_STATION_AGENT_MCP_SERVER_IDS]];
    for (const [slug, spec] of this.agentSpecs)
      if (slug !== 'default' && this.activeAgents.has(slug))
        yield [slug, spec.tools?.mcpServers ?? []];
  }

  /** `LateToolServers` calls this in turn with every configuration change. */
  private async rebuildAgentWithLateTools(slug: string): Promise<void> {
    const before = {
      agent: this.activeAgents.get(slug),
      tools: this.agentTools.get(slug),
      hooks: this.agentHooksMap.get(slug),
    };
    if (slug === 'default') {
      await this.rebuildDefaultAgent(this.appConfig, null);
      this.rebuildGlobalToolRegistry();
    } else {
      const configurationBefore = this.captureAgentConfigurationRevisions();
      const transaction = this.beginPersistedAgentActivationTransaction(slug);
      const staged = transaction.preparationState;
      const prepared = await this.preparePersistedAgentInstance(slug, staged);
      // Its record changed on disk: the reload that follows builds it anew.
      if (
        before.agent &&
        !isDeepStrictEqual(prepared.spec, this.agentSpecs.get(slug))
      )
        return;
      this.publishStagedPersistedAgent(
        slug,
        this.agentMetadataMap.get(slug),
        activatePreparedRuntimeAgentInstance(prepared, {
          ...this.runtimeAgentBuilderContext(slug, this.appConfig),
          ...staged,
        }),
        transaction,
        configurationBefore,
      );
      for (const [from, target] of [
        [staged.mcpConfigs, this.mcpConfigs],
        [staged.mcpConnectionStatus, this.mcpConnectionStatus],
        [staged.integrationMetadata, this.integrationMetadata],
        [staged.toolNameMapping, this.toolNameMapping],
        [staged.toolNameReverseMapping, this.toolNameReverseMapping],
      ] as Array<[Map<string, any>, Map<string, any>]>)
        for (const [key, value] of from) target.set(key, value);
    }
    extendGeneration(before.agent, this.activeAgents.get(slug));
    extendGeneration(before.tools, this.agentTools.get(slug));
    extendGeneration(before.hooks, this.agentHooksMap.get(slug));
    // Copies made for a chosen model were given the tools of that moment.
    for (const key of [...this.activeAgents.keys()])
      if (key.startsWith(`${slug}:`)) this.activeAgents.delete(key);
  }

  private isRuntimeAgentCurrent(slug: string, agent: unknown): boolean {
    return isSameGeneration(this.activeAgents.get(slug), agent);
  }

  /**
   * Full configuration activation plus any retained installed-plugin Skill
   * discovery obligation. The revision comparison makes a failed activation
   * retry discovery and prevents an older abandoned pass from clearing a newer
   * plugin mutation's obligation.
   */
  private async reloadConfigurationFromDisk(
    composition?: PluginActivationComposition,
  ): Promise<void> {
    const requestedSkillRevision = this.pluginSkillSourceRevision ?? 0;
    if (
      (this.loadedPluginSkillSourceRevision ?? 0) !== requestedSkillRevision
    ) {
      await this.skillService.discoverSkills(
        this.configLoader.getProjectHomeDir(),
        getActiveRuntimeProjectSlug(this.storageAdapter),
        ...(composition ? ([composition] as const) : []),
      );
    }
    await this.reloadAgentsFromDisk(composition);
    this.loadedPluginSkillSourceRevision = requestedSkillRevision;
  }

  /**
   * The reload a plugin's activation is waiting on. Any other change left
   * behind by a refused reload is picked up by reconciliation, but a plugin's
   * activation session closes with this pass, so a setting saved at the wrong
   * moment would leave the plugin inactive until a person recovered it. Reload
   * again instead: the runtime admits no work until a pass succeeds, and the
   * caller admits the plugin once, after that.
   *
   * A pass abandoned at its deadline fails the same check. The epoch tells the
   * two apart, because nothing may publish on its behalf any more.
   */
  private async reloadForPluginActivation(
    composition: PluginActivationComposition,
  ): Promise<void> {
    const epoch = this.agentConfigurationActivationEpoch;
    for (let pass = 1; ; pass += 1) {
      try {
        await this.reloadConfigurationFromDisk(composition);
        return;
      } catch (error) {
        if (
          !(error instanceof RuntimeConfigurationChangedError) ||
          pass >= PLUGIN_ACTIVATION_RELOAD_PASSES ||
          this.agentConfigurationActivationEpoch !== epoch
        )
          throw error;
      }
    }
  }

  /**
   * Applies one persisted agent definition without rebuilding every managed
   * agent or rebinding the default model. Agent CRUD writes do not alter the
   * provider/app-config generations, so the broad reload is both unnecessary
   * and the source of save-path queueing under a loaded runtime.
   */
  private async reloadPersistedAgentFromDisk(slug: string): Promise<void> {
    const configurationBefore = this.captureAgentConfigurationRevisions();
    const target = await this.resolvePersistedAgentReloadTarget(slug);
    if (target.kind === 'reload-all') {
      await this.reloadConfigurationFromDisk();
      return;
    }
    const transaction = this.beginPersistedAgentActivationTransaction(slug);
    if (target.kind === 'removed') {
      this.applyRemovedPersistedAgent(slug, transaction, configurationBefore);
    } else if (target.kind === 'external') {
      this.applyExternalPersistedAgent(
        slug,
        target,
        transaction,
        configurationBefore,
      );
    } else {
      await this.activateManagedPersistedAgent(
        slug,
        target,
        transaction,
        configurationBefore,
      );
    }
  }

  private async resolvePersistedAgentReloadTarget(
    slug: string,
  ): Promise<PersistedAgentReloadTarget> {
    // A delete has no persisted spec to inspect, so check the live prior
    // definition first. Its MCP resources still need broad lifecycle cleanup.
    if (this.agentSpecs.get(slug)?.tools?.mcpServers?.length) {
      return { kind: 'reload-all' };
    }
    const metadata = (await this.configLoader.listAgents(undefined, slug)).find(
      (candidate) => candidate.slug === slug,
    );
    if (!metadata) return { kind: 'removed' };
    const spec = await this.configLoader.loadAgent(slug);
    // MCP resources are shared across agents, so their staged lifecycle
    // remains owned by the broad reload transaction.
    if (spec?.tools?.mcpServers?.length) {
      return { kind: 'reload-all' };
    }
    return isExternalEngineBoundAgent(metadata)
      ? { kind: 'external', metadata, spec }
      : { kind: 'managed', metadata, spec };
  }

  private applyRemovedPersistedAgent(
    slug: string,
    transaction: PersistedAgentActivationTransaction,
    configurationBefore: AgentConfigurationGeneration,
  ): void {
    this.removePersistedAgentRuntimeState(slug, transaction);
    this.completePersistedAgentTransition(configurationBefore);
  }

  private applyExternalPersistedAgent(
    slug: string,
    target: Extract<PersistedAgentReloadTarget, { kind: 'external' }>,
    transaction: PersistedAgentActivationTransaction,
    configurationBefore: AgentConfigurationGeneration,
  ): void {
    this.removePersistedAgentRuntimeState(slug, transaction);
    this.agentMetadataMap.set(slug, target.metadata);
    // Deliberate divergence, tolerated: neither cold boot
    // (`runtime-agent-registry.ts`) nor the broad reload
    // (`reloadRuntimeAgents`) ever publishes a spec for an
    // external-engine-bound record — both skip it, and the broad reload's
    // clear-and-copy drops this entry again on the next full reload. So
    // ABSENCE is the steady state every `agentSpecs` consumer already
    // tolerates, and this extra entry is additive rather than load-bearing.
    // The only narrow-path reader is `resolvePersistedAgentReloadTarget`'s
    // MCP guard, and both of its outcomes are correct here: broad cleanup
    // while the entry exists, narrow while it does not, because an external
    // agent's tools belong to its engine and Station never connected MCP
    // resources on its behalf. Converging the two would mean teaching the
    // broad reload to publish specs it never prepared — a change to
    // full-reload semantics, out of scope for narrow activation.
    this.agentSpecs.set(slug, target.spec);
    this.completePersistedAgentTransition(configurationBefore);
  }

  private async activateManagedPersistedAgent(
    slug: string,
    target: Extract<PersistedAgentReloadTarget, { kind: 'managed' }>,
    transaction: PersistedAgentActivationTransaction,
    configurationBefore: AgentConfigurationGeneration,
  ): Promise<void> {
    let nextAgent: Agent;
    try {
      nextAgent = await this.createStagedPersistedAgent(
        slug,
        transaction.preparationState,
      );
    } catch (error) {
      if (!(error instanceof ManagedModelUnavailableError)) throw error;
      this.applyUnavailablePersistedAgent(
        slug,
        target,
        transaction,
        configurationBefore,
        error,
      );
      return;
    }
    this.publishStagedPersistedAgent(
      slug,
      target.metadata,
      nextAgent,
      transaction,
      configurationBefore,
    );
    this.emitAgentsChanged();
  }

  private applyUnavailablePersistedAgent(
    slug: string,
    target: Extract<PersistedAgentReloadTarget, { kind: 'managed' }>,
    transaction: PersistedAgentActivationTransaction,
    configurationBefore: AgentConfigurationGeneration,
    error: ManagedModelUnavailableError,
  ): void {
    this.removePersistedAgentRuntimeState(slug, transaction);
    this.agentMetadataMap.set(slug, target.metadata);
    this.agentSpecs.set(slug, target.spec);
    this.logger.info('Agent is unavailable until a model is configured', {
      agent: slug,
      reason: error.message,
    });
    this.completePersistedAgentTransition(configurationBefore);
  }

  private removePersistedAgentRuntimeState(
    slug: string,
    transaction: PersistedAgentActivationTransaction,
  ): void {
    if (transaction.previousAgent) {
      this.activeAgents.delete(slug);
      AgentRegistry.getInstance().removeAgent(
        transaction.previousAgent.id ?? slug,
      );
    }
    this.agentMetadataMap.delete(slug);
    this.agentSpecs.delete(slug);
    this.agentTools.delete(slug);
    this.agentFixedTokens.delete(slug);
    this.agentHooksMap.delete(slug);
    this.memoryAdapters.delete(slug);
  }

  /**
   * Closing step for the three non-managed narrow outcomes (removed,
   * external, model-unavailable). Unlike `publishStagedPersistedAgent`,
   * these get no rollback: they have already mutated the live maps by the
   * time `assertAgentConfigurationRevisions` can reject, and that asymmetry
   * is deliberate. A rejection here means the provider, app-config, or
   * persistence generation moved mid-transition, so the whole live snapshot
   * is stale — not just this slug — and restoring the prior single-agent
   * entries would republish equally stale state. The throw propagates to
   * `applyAgentConfigurationMutation`'s immediate-activation branch (the
   * only caller of `reloadPersistedAgentFromDisk`; `activationMode: 'defer'`
   * never reaches here), which nulls both loaded launchability revisions.
   * That closes the stable read generation
   * (`getStableAgentConfigurationRevision` returns null, so no new work is
   * admitted) and keeps `runtimeConfigurationSourcesAreLoaded` false, so the
   * scheduled reconciliation — which retries indefinitely at a capped
   * interval — runs a full `reloadAgentsFromDisk` and republishes a
   * complete snapshot. Bounded blast radius, self-healing.
   */
  private completePersistedAgentTransition(
    configurationBefore: AgentConfigurationGeneration,
  ): void {
    this.rebuildGlobalToolRegistry();
    this.emitAgentsChanged();
    this.assertAgentConfigurationRevisions(configurationBefore);
  }

  private beginPersistedAgentActivationTransaction(
    slug: string,
  ): PersistedAgentActivationTransaction {
    return {
      preparationState: this.snapshotRuntimeAgentPreparationState(),
      originalState: this.snapshotRuntimeAgentPreparationState(),
      previousAgent: this.activeAgents.get(slug),
      hadPreviousMetadata: this.agentMetadataMap.has(slug),
      previousMetadata: this.agentMetadataMap.get(slug),
    };
  }

  private snapshotRuntimeAgentPreparationState(): RuntimeAgentPreparationState {
    return {
      agentFixedTokens: new Map(this.agentFixedTokens),
      agentHooksMap: new Map(this.agentHooksMap),
      agentSpecs: new Map(this.agentSpecs),
      agentTools: new Map(this.agentTools),
      globalToolRegistry: new Map(this.globalToolRegistry),
      integrationMetadata: new Map(this.integrationMetadata),
      mcpConfigs: new Map(this.mcpConfigs),
      mcpConnectionStatus: new Map(this.mcpConnectionStatus),
      memoryAdapters: new Map(this.memoryAdapters),
      mcpToolProvenanceGeneration: this.mcpToolProvenanceGeneration,
      toolNameMapping: new Map(this.toolNameMapping),
      toolNameReverseMapping: new Map(this.toolNameReverseMapping),
    };
  }

  private async createStagedPersistedAgent(
    slug: string,
    preparationState: RuntimeAgentPreparationState,
  ): Promise<Agent> {
    const prepared = await this.preparePersistedAgentInstance(
      slug,
      preparationState,
    );
    return activatePreparedRuntimeAgentInstance(prepared, {
      ...this.runtimeAgentBuilderContext(slug, this.appConfig),
      ...preparationState,
    });
  }

  private publishStagedPersistedAgent(
    slug: string,
    metadata: unknown,
    nextAgent: Agent,
    transaction: PersistedAgentActivationTransaction,
    configurationBefore: AgentConfigurationGeneration,
  ): void {
    let publicationAttempted = false;
    try {
      this.assertAgentConfigurationRevisions(configurationBefore);
      publicationAttempted = true;
      this.voltAgent?.registerAgent(nextAgent);
      if (
        transaction.previousAgent &&
        (transaction.previousAgent.id ?? slug) !== (nextAgent.id ?? slug)
      ) {
        AgentRegistry.getInstance().removeAgent(
          transaction.previousAgent.id ?? slug,
        );
      }
      this.copyRuntimeAgentPreparationState(transaction.preparationState);
      this.agentMetadataMap.set(slug, metadata);
      this.activeAgents.set(slug, nextAgent);
      this.rebuildGlobalToolRegistry();
      this.assertAgentConfigurationRevisions(configurationBefore);
    } catch (error) {
      this.restorePersistedAgentActivationTransaction(
        slug,
        nextAgent,
        transaction,
        publicationAttempted,
        error,
      );
    }
  }

  private copyRuntimeAgentPreparationState(
    source: RuntimeAgentPreparationState,
    includeGlobalToolRegistry = false,
  ): void {
    // MCP/integration maps remain staged-only here: narrow activation falls
    // back to the full lifecycle whenever either agent owns MCP resources.
    const maps: Array<[Map<string, any>, Map<string, any>]> = [
      [source.agentFixedTokens, this.agentFixedTokens],
      [source.agentHooksMap, this.agentHooksMap],
      [source.agentSpecs, this.agentSpecs],
      [source.agentTools, this.agentTools],
      [source.memoryAdapters, this.memoryAdapters],
    ];
    if (includeGlobalToolRegistry) {
      maps.push([source.globalToolRegistry, this.globalToolRegistry]);
    }
    for (const [from, target] of maps) {
      target.clear();
      for (const [key, value] of from) target.set(key, value);
    }
  }

  private restorePersistedAgentActivationTransaction(
    slug: string,
    nextAgent: Agent,
    transaction: PersistedAgentActivationTransaction,
    publicationAttempted: boolean,
    error: unknown,
  ): never {
    const rollbackErrors: unknown[] = [];
    this.copyRuntimeAgentPreparationState(transaction.originalState, true);
    if (transaction.previousAgent) {
      this.activeAgents.set(slug, transaction.previousAgent);
    } else {
      this.activeAgents.delete(slug);
    }
    if (transaction.hadPreviousMetadata) {
      this.agentMetadataMap.set(slug, transaction.previousMetadata);
    } else {
      this.agentMetadataMap.delete(slug);
    }
    if (publicationAttempted) {
      try {
        if (
          (nextAgent.id ?? slug) !== (transaction.previousAgent?.id ?? slug)
        ) {
          AgentRegistry.getInstance().removeAgent(nextAgent.id ?? slug);
        }
        if (transaction.previousAgent) {
          this.voltAgent?.registerAgent(transaction.previousAgent);
        }
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length > 0) {
      throw new AggregateError(
        [error, ...rollbackErrors],
        'Persisted agent activation failed and rollback was incomplete.',
      );
    }
    throw error;
  }

  private async preparePersistedAgentInstance(
    slug: string,
    preparationState: RuntimeAgentPreparationState,
  ) {
    return prepareRuntimeAgentInstance(
      this.runtimeAgentBuilderContext(slug, this.appConfig),
      preparationState,
    );
  }

  private emitAgentsChanged(): void {
    try {
      this.eventBus.emit(SERVER_EVENTS.AGENTS_CHANGED, {
        count: this.agentMetadataMap.size,
      });
    } catch (error) {
      this.logger.error('Agent reload event listener failed', { error });
    }
  }

  /** Canonical selected-generation identity, including activation-pending generations.
   * Claims, PIDs and history are not configuration authority. Optional selection
   * metadata participates as opaque identity, never filesystem/path admission.
   * Ordinary reads include actual admission readiness. An explicit composition
   * may project only its exact journal-verified pending permits as ready. */
  private captureSelectedPackageFingerprint(
    composition?: PluginActivationComposition,
  ): string | null {
    // No store, or a store without the admission journal, cannot say what is
    // selected; that is the same unverifiable set as a corrupt journal, so it
    // fails closed rather than manufacturing an empty fingerprint.
    if (
      typeof this.orchestrationEventStore?.createPackageMcpAdmissionJournal !==
      'function'
    )
      return null;
    try {
      const journal =
        this.orchestrationEventStore.createPackageMcpAdmissionJournal();
      const selected = journal?.selectedInstallations();
      if (
        selected?.state !== 'observed' ||
        !Array.isArray(selected.installations)
      )
        return null;
      const ids = new Set<string>();
      const identities: string[] = [];
      for (const item of selected.installations) {
        if (
          !item ||
          [
            item.journalId,
            item.pluginId,
            item.incarnation,
            item.contentDigest,
          ].some((value) => typeof value !== 'string' || value.length === 0) ||
          ids.has(item.pluginId) ||
          [item.materialization, item.dataScope, item.origin].some(
            (value) => value !== undefined && typeof value !== 'string',
          )
        )
          return null;
        ids.add(item.pluginId);
        let admissionOpen = journal!.admissionOpen(item);
        if (!admissionOpen && composition) {
          const permit = pluginActivationCompositionPermit(
            composition,
            journal!,
            item.pluginId,
          );
          if (permit) {
            const permitted = journal!.activationInstallation(permit);
            if (
              [
                'journalId',
                'pluginId',
                'incarnation',
                'contentDigest',
                'materialization',
                'dataScope',
                'origin',
              ].some(
                (key) =>
                  permitted[key as keyof typeof permitted] !==
                  item[key as keyof typeof item],
              )
            )
              return null;
            admissionOpen = true;
          }
        }
        identities.push(
          JSON.stringify([
            item.journalId,
            item.pluginId,
            item.incarnation,
            item.contentDigest,
            item.materialization ?? null,
            item.dataScope ?? null,
            item.origin ?? null,
            admissionOpen,
          ]),
        );
      }
      return createHash('sha256')
        .update(JSON.stringify(identities.sort()))
        .digest('hex');
    } catch {
      return null;
    }
  }

  /**
   * #6397: throws while the Agent is held. Read for each start and tool call,
   * as the tool policy beside it is.
   */
  private assertAgentMayWork(slug: string): void {
    new AgentStewardshipStore(
      this.configLoader.getProjectHomeDir(),
    ).assertMayWork(slug);
  }

  private assertAgentConfigurationRevisions(
    expected: {
      provider: number;
      appConfig: number;
      selectedPackageFingerprint?: string;
      persistence?: number;
      activationEpoch?: number;
    },
    composition?: PluginActivationComposition,
  ): void {
    const current = this.captureAgentConfigurationRevisions(composition);
    if (
      expected.provider !== current.provider ||
      expected.appConfig !== current.appConfig ||
      expected.selectedPackageFingerprint !==
        current.selectedPackageFingerprint ||
      (expected.persistence !== undefined &&
        expected.persistence !== current.persistence) ||
      (expected.activationEpoch !== undefined &&
        expected.activationEpoch !== current.activationEpoch)
    ) {
      throw new RuntimeConfigurationChangedError();
    }
  }

  private captureAgentConfigurationRevisions(
    composition?: PluginActivationComposition,
  ): {
    provider: number;
    appConfig: number;
    selectedPackageFingerprint: string;
    persistence: number;
    activationEpoch: number;
  } {
    const selectedPackageFingerprint =
      this.captureSelectedPackageFingerprint(composition);
    if (selectedPackageFingerprint === null) {
      throw new Error('Selected package generations could not be verified.');
    }
    return {
      selectedPackageFingerprint,
      provider: this.providerService.getLaunchabilityRevision(),
      appConfig: this.configLoader.getLaunchabilityRevision(),
      persistence: this.agentConfigurationPersistenceRevision ?? 0,
      activationEpoch: this.agentConfigurationActivationEpoch ?? 0,
    };
  }

  private recordLoadedConfigurationRevisions(revisions: {
    provider: number;
    appConfig: number;
    selectedPackageFingerprint?: string;
    persistence?: number;
  }): void {
    this.loadedProviderLaunchabilityRevision = revisions.provider;
    this.loadedAppConfigLaunchabilityRevision = revisions.appConfig;
    // Record the selection used by construction, never a new read that could
    // relabel already-built agents after another runtime selected a generation.
    this.loadedSelectedPackageFingerprint =
      typeof revisions.selectedPackageFingerprint === 'string' &&
      revisions.selectedPackageFingerprint.length > 0
        ? revisions.selectedPackageFingerprint
        : null;
  }

  private pendingAgentReload(): Promise<void> | undefined {
    return !this.agentConfigurationMutationsClosed &&
      this.agentConfigurationRevision % 2 !== 0
      ? this.agentConfigurationMutationQueue
      : undefined;
  }

  private getStableAgentConfigurationRevision(): number | null {
    if (
      this.agentConfigurationMutationsClosed ||
      this.agentConfigurationRevision % 2 !== 0 ||
      !this.runtimeConfigurationSourcesAreLoaded()
    )
      return null;
    return this.agentConfigurationRevision;
  }

  /**
   * Rebuild the default Station agent after model connections change so its
   * provider binding reflects the latest persisted connection immediately.
   */
  async reloadDefaultAgent(): Promise<void> {
    await this.mutateAgentConfiguration(async () => {
      const settledConnections = await this.settleBuiltinEngineAdoption();
      const appConfig = await this.configLoader.loadAppConfig();
      this.applyPersistedNetworkConfiguration(appConfig);
      const configurationBefore = this.captureAgentConfigurationRevisions();
      this.loadedProviderLaunchabilityRevision = null;
      this.loadedAppConfigLaunchabilityRevision = null;
      await this.reloadDefaultAgentFromConfig(
        appConfig,
        undefined,
        settledConnections,
      );
      this.rebuildGlobalToolRegistry();
      this.assertAgentConfigurationRevisions(configurationBefore);
      this.appConfig = appConfig;
      this.recordLoadedConfigurationRevisions(configurationBefore);
    });
  }

  private applyPersistedNetworkConfiguration(config: AppConfig): void {
    this.keepAwake?.configure(config);
    void lanListenersFor(this.configLoader).configure(config);
    void lanDiscoveryFor(this.configLoader).configure(config);
    this.usageTelemetry?.reconfigure(config, true);
    reconfigureOtelTelemetryDelivery(config);
  }

  private async initializeUsageTelemetry(): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const snapshot =
        await this.configLoader.captureAppConfigLaunchabilitySnapshot();
      if (this.configLoader.getLaunchabilityRevision() !== snapshot.revision)
        continue;
      // HTTP is already listening: a saved withdrawal must survive late construction.
      const telemetry = new UsageTelemetryService({
        installationPreview: isHostedTenantExecutionRequired()
          ? undefined
          : this.featurePreviews.bind({
              id: 'installation-analytics',
              label: 'Installation analytics',
              description:
                'Offer optional linked usage reports in Privacy & sharing. Sharing requires a separate choice.',
            }),
        pluginTelemetry: this.registryTrustPolicyAuthority
          ? {
              homeDir: this.configLoader.getProjectHomeDir(),
              journal:
                this.orchestrationEventStore.createPackageMcpAdmissionJournal(),
              trustPolicy: this.registryTrustPolicyAuthority,
            }
          : undefined,
        homeDir: this.configLoader.getProjectHomeDir(),
        appConfig: snapshot.config,
        configStore: this.configLoader,
        version: packageJson.version,
        buildProvenance: this.buildProvenanceSnapshot ?? null,
        logger: this.logger,
        telemetrySecretResolver: this.secretBindingAdministration,
        dailyUsage: (day) =>
          this.orchestrationService.listDailyUsage(
            day,
            INTERNAL_SESSION_READ_SCOPE,
          ),
        dailyFacts: async () => {
          const homeDir = this.configLoader.getProjectHomeDir();
          const pluginsDir = `${homeDir}/plugins`;
          const countBucket = (count: number): '0' | '1' | '2-3' | '4+' =>
            count === 0 ? '0' : count === 1 ? '1' : count <= 3 ? '2-3' : '4+';
          const profile = new DistributionProfileService(
            homeDir,
            snapshot.config.distributionProfile,
            this.orchestrationEventStore.createPackageMcpAdmissionJournal(),
          );
          const home = deriveWorkspaceHomeRoleStatus({
            projectHomeDir: homeDir,
            pluginsDir,
            listContributions: () =>
              profile.listPluginWorkspacePaneContributions(),
          });
          const branding = getBrandingProvider();
          const [name, logo, theme, welcome] = await Promise.all([
            branding.getAppName(),
            branding.getLogo?.(),
            branding.getTheme?.(),
            branding.getWelcomeMessage?.(),
          ]);
          return {
            paired_devices_bucket: countBucket(
              this.environmentSecurityService.devicePairing.listDevices()
                .length,
            ),
            // Installed packages have no authoritative public telemetry catalog yet.
            private_plugins_bucket: countBucket(
              scanInstalledPluginInventory(pluginsDir).filter(
                (entry) => entry.state === 'valid',
              ).length,
            ),
            home_replaced: home.state === 'granted',
            branding_overridden:
              name !== 'Station' || !!logo || !!theme || !!welcome,
            // A saved layout may be a default copy, not evidence of customization.
            layouts_customized: 'unknown',
          };
        },
      });
      this.usageTelemetry = telemetry;
      // Assignment precedes this await so subsequent PUTs reach the live owner.
      await telemetry.loadDisclosureReceipt();
      this.orchestrationService.setUsageTelemetry(telemetry);
      this.eventBus.subscribe((frame) => {
        if (
          frame.event === SERVER_EVENTS.PLUGINS_INSTALLED ||
          frame.event === SERVER_EVENTS.PLUGINS_REMOVED
        ) {
          void telemetry
            .track(
              frame.event === SERVER_EVENTS.PLUGINS_INSTALLED
                ? 'plugin_installed'
                : 'plugin_removed',
              { plugin: 'custom' },
            )
            .catch((error) =>
              this.logger.warn('Plugin telemetry observation failed', {
                error: errorMessage(error),
              }),
            );
        }
      });
      return;
    }
    throw new Error(
      'App configuration changed before product telemetry initialization.',
    );
  }

  private async reloadDefaultAgentFromConfig(
    appConfig: AppConfig,
    composition?: PluginActivationComposition,
    settledConnections?: EngineConnections,
  ): Promise<void> {
    const builtinEngineBinding = await this.bindBuiltinEngine(
      appConfig,
      settledConnections ??
        (await this.enginesForBinding(
          appConfig,
          RELOAD_ENGINE_CHECK_TIMEOUT_MS,
        )),
    );
    try {
      await this.rebuildDefaultAgent(
        appConfig,
        builtinEngineBinding,
        composition,
      );
      this.agentLoaded('default');
    } catch (error) {
      // Its provider or model is the matter: the other Agents go on.
      if (!(error instanceof ManagedModelUnavailableError)) throw error;
      this.logger.error('Failed to load agent', { agent: 'station', error });
      for (const agents of [
        this.activeAgents,
        this.agentTools,
        this.agentHooksMap,
        this.agentFixedTokens,
        this.memoryAdapters,
      ] as Array<Map<string, unknown>>)
        agents.delete('default');
      this.agentLeftOut('default', error);
    }
  }

  private agentLoaded(slug: string): void {
    this.agentsLeftOut?.delete(slug);
    this.agentActivationFailures?.delete(slug === 'default' ? 'station' : slug);
  }

  private agentActivationFailure(slug: string) {
    // A reload may have loaded it before its next try.
    const key = slug === 'station' ? 'default' : slug;
    if (this.agentsLeftOut?.has(key) && this.activeAgents.has(key))
      this.agentLoaded(key);
    return this.agentActivationFailures?.get(slug);
  }

  /**
   * Says in an Agent's place why it isn't there, and tries it again. Only
   * the Assistant (`default`) is tried again whatever the matter is.
   */
  private agentLeftOut(slug: string, error: unknown): void {
    const model = error instanceof ManagedModelUnavailableError;
    if (slug !== 'default' && !model) return;
    this.agentActivationFailures ??= new Map();
    this.agentActivationFailures.set(slug === 'default' ? 'station' : slug, {
      reason: model
        ? `${error.message}${error.cause instanceof ProviderOutOfReachError ? ' It tries again by itself.' : ''}`
        : "Station couldn't start its Assistant. It tries again by itself.",
      at: new Date().toISOString(),
    });
    this.agentsLeftOut ??= new Set();
    this.agentsLeftOut.add(slug);
    this.leftOutRetryAttempt = 0;
    this.scheduleLeftOutRetry();
  }

  private scheduleLeftOutRetry(): void {
    clearTimeout(this.leftOutRetry);
    if (this.agentConfigurationMutationsClosed) return;
    const delay =
      LEFT_OUT_RETRY_DELAYS_MS[
        Math.min(this.leftOutRetryAttempt, LEFT_OUT_RETRY_DELAYS_MS.length - 1)
      ];
    this.leftOutRetry = setTimeout(() => void this.retryLeftOut(), delay);
    this.leftOutRetry.unref();
  }

  /** Whether nothing is left to build: it was loaded, removed or moved. */
  private leftOutIsSettled(slug: string): boolean {
    const metadata = this.agentMetadataMap.get(slug);
    return (
      this.activeAgents.has(slug) ||
      (slug === 'default'
        ? this.boundBuiltinEngine !== null
        : !metadata || hasNoStationEngineInstanceToBuild(metadata))
    );
  }

  /** Asks the provider of an Agent left out, and changes nothing. */
  private async askLeftOutProvider(slug: string): Promise<void> {
    const listProviderConnections = () =>
      this.providerService.listProviderConnections();
    const spec =
      slug === 'default'
        ? {
            model:
              resolveDefaultManagedModelHint(
                this.appConfig,
                listProviderConnections(),
              ) ?? '',
          }
        : await this.configLoader.loadAgent(slug);
    const patient = (catalog: BedrockModelCatalog | undefined) =>
      catalog && {
        answerWithinMs: catalog.answerWithinMs,
        resolveModelId: (modelId: string) =>
          catalog.resolveModelId(modelId, { patient: true }),
      };
    await resolveManagedModelBinding(spec, {
      appConfig: this.appConfig,
      modelCatalog: this.modelCatalog && {
        ...patient(this.modelCatalog)!,
        forRegion: (region) => patient(this.modelCatalog?.forRegion(region))!,
      },
      listProviderConnections,
    });
  }

  /** Builds each Agent left out alone; the others keep running as they are. */
  private async retryLeftOut(): Promise<void> {
    const attempt = this.leftOutRetryAttempt + 1;
    for (const slug of [...this.agentsLeftOut]) {
      try {
        // Chats and settings wait for the queue below, never for a provider.
        if (!this.leftOutIsSettled(slug)) await this.askLeftOutProvider(slug);
        await this.serializeAgentConfigurationAccess(async () => {
          if (this.leftOutIsSettled(slug)) return this.agentLoaded(slug);
          // A change is being loaded, and that builds the Agent as well.
          if (this.getStableAgentConfigurationRevision() === null) return;
          await this.rebuildAgentWithLateTools(slug);
          this.agentLoaded(slug);
          this.logger.info('Agent loaded after an earlier failure', {
            agent: slug,
          });
          this.emitAgentsChanged();
        });
      } catch (error) {
        this.logger.warn('An Agent left out is still unavailable', {
          agent: slug,
          error,
        });
        // The reason may be another one by now.
        this.agentLeftOut(slug, error);
      }
    }
    this.leftOutRetryAttempt = attempt;
    if (this.agentsLeftOut.size > 0) this.scheduleLeftOutRetry();
  }

  private async rebuildDefaultAgent(
    appConfig: AppConfig,
    builtinEngineBinding: BuiltinAgentEngineBinding | null,
    composition?: PluginActivationComposition,
  ): Promise<void> {
    await bootstrapRuntimeDefaultAgent({
      observeModelContext: (
        observation: import('../types.js').ModelGenerationObservation,
      ) => recordManagedModelContext(this.orchestrationEventStore, observation),
      appConfig,
      builtinEngineBinding,
      configLoader: composition
        ? this.configLoader.forPluginActivationComposition(composition)
        : this.configLoader,
      framework: this.framework,
      logger: this.logger,
      usageAggregator: this.usageAggregator,
      defaultSystemPrompt: DEFAULT_SYSTEM_PROMPT,
      autoApproveTools: SC_AUTO_APPROVED_TOOLS,
      replaceTemplateVariables: (text) =>
        replaceRuntimeTemplateVariables(text, appConfig),
      resolveDefaultModelHint: () =>
        resolveDefaultManagedModelHint(
          appConfig,
          this.providerService.listProviderConnections(),
        ),
      createModel: (spec) =>
        createRuntimeFrameworkModel(spec, {
          framework: this.framework,
          appConfig,
          projectHomeDir: this.configLoader.getProjectHomeDir(),
          modelCatalog: this.modelCatalog,
          listProviderConnections: () =>
            this.providerService.listProviderConnections(),
        }),
      loadAgentTools: async (slug, spec, provenanceGeneration) => [
        ...(await MCPManager.loadAgentTools(
          slug,
          spec,
          this.configLoader,
          this.mcpConfigs,
          this.mcpConnectionStatus,
          this.integrationMetadata,
          this.toolNameMapping,
          this.toolNameReverseMapping,
          this.logger,
          this.port,
          provenanceGeneration!,
          this.secretBindingAdministration,
          this.mcpCustody,
          true,
        )),
        // The built-in default bypasses persisted-agent framework loading.
        // Add only the private native tool here, never through MCP/public
        // configuration, and only once for this one default-agent path.
        createNativeOutputDeclarationTool(),
      ],
      guardTools: (tools) => this.guardDefaultAgentTools(tools),
      activeAgents: this.activeAgents,
      agentTools: this.agentTools,
      memoryAdapters: this.memoryAdapters,
      agentMetadataMap: this.agentMetadataMap,
      toolNameMapping: this.toolNameMapping,
      mcpToolProvenanceGeneration: this.mcpToolProvenanceGeneration,
      agentFixedTokens: this.agentFixedTokens,
      agentHooksMap: this.agentHooksMap,
      workItemCapture: new WorkItemCapture(
        this.orchestrationEventStore,
        createEventStoreWorkItemPrincipalLiveness(this.orchestrationEventStore),
      ),
      // archive#1834 review round 2: the same guardian composition
      // runtime-agent-builder gives every persisted agent.
      approvalGuardian: new ApprovalGuardianService({
        appConfig,
        framework: this.framework,
        listProviderConnections: () =>
          this.providerService.listProviderConnections(),
        logger: this.logger,
        modelCatalog: this.modelCatalog,
        projectHomeDir: this.configLoader.getProjectHomeDir(),
        readConversation: createGuardianConversationReader(
          this.orchestrationEventStore,
        ),
      }),
      resolveUnattendedGrant: this.resolveUnattendedGrant,
    });
  }

  private guardDefaultAgentTools(tools: any[]): any[] {
    const guarded = this.guardAgentGenerationTools('default', tools);
    return guarded;
  }

  private guardAgentGenerationTools(slug: string, tools: any[]): any[] {
    let guarded: any[] = [];
    guarded = guardRuntimeGenerationTools(
      tools,
      () =>
        this.getStableAgentConfigurationRevision() !== null &&
        isSameGeneration(this.agentTools.get(slug), guarded),
      (operation) => this.runToolWithCurrentConfiguration(operation),
    );
    return guarded;
  }

  private async runToolWithCurrentConfiguration<T>(
    operation: () => Promise<T>,
  ): Promise<T> {
    const revision = this.getStableAgentConfigurationRevision();
    if (revision === null) throw new RuntimeConfigurationConflictError();
    return this.commitAgentConfigurationRead(revision, operation);
  }

  private rebuildGlobalToolRegistry(): void {
    this.globalToolRegistry.clear();
    const ordered = [
      this.agentTools.get('default') ?? [],
      ...[...this.agentTools.entries()]
        .filter(([slug]) => slug !== 'default')
        .map(([, tools]) => tools),
    ];
    for (const tools of ordered)
      registerGlobalTools(this.globalToolRegistry, tools);
  }

  private async bootstrapVoiceAgent(): Promise<void> {
    // archive#1194 review round 2: station-voice is deliberately NEVER
    // rebound to an external engine (see `rebindBuiltinAgents`'s doc
    // comment) — this stays byte-identical to pre-#1194 behavior.
    await bootstrapRuntimeVoiceAgent({
      agentSpecs: this.agentSpecs.values(),
      configLoader: this.configLoader,
      createVoltAgentInstance: async (slug) => {
        this.runtimeVoiceAgentProvisioned = true;
        return this.createVoltAgentInstance(slug);
      },
      agentTools: this.agentTools,
      logger: this.logger,
    });
  }

  /**
   * Re-discover skills and rebuild all agents so skill assignments take effect.
   */
  async reloadSkillsAndAgents(): Promise<void> {
    await this.mutateAgentConfiguration(async () => {
      await reloadRuntimeSkillsAndAgents({
        skillService: this.skillService,
        configLoader: this.configLoader,
        storageAdapter: this.storageAdapter,
        activeAgents: this.activeAgents,
        logger: this.logger,
        createVoltAgentInstance: async (slug) =>
          this.createVoltAgentInstance(slug),
      });
      this.loadedPluginSkillSourceRevision =
        this.pluginSkillSourceRevision ?? 0;
    });
  }

  /**
   * Initialize the runtime.
   *
   * The in-flight promise is tracked so `shutdown()` can settle it first —
   * without that, a shutdown during boot (an app quit mid-launch, or a test
   * teardown after a cancelled case) leaves the orphaned initialization
   * racing the teardown: it reads a home directory the teardown already
   * deleted and its rejection surfaces in whatever context runs next
   * (archive#1019's `custom-writer not found` cross-test contamination).
   */
  async initialize(): Promise<void> {
    this.virtualApplicationLifetime.signal.throwIfAborted();
    this.virtualApplication?.stop();
    const virtualApplication = this.virtualApplicationConfiguration
      ? new VirtualApplicationIngress(
          this.virtualApplicationConfiguration.origin,
          readVerifiedPionApplicationRequest,
          readVerifiedNativePionApplicationRequest,
        )
      : undefined;
    this.virtualApplication = virtualApplication;
    const nativeProofFlag = process.env.STATION_NATIVE_DEVICE_PROOF_PILOT;
    const inFlight = this.runInitialize(nativeProofFlag);
    this.initializeInFlight = inFlight;
    try {
      await inFlight;
      this.virtualApplicationLifetime.signal.throwIfAborted();
      if (virtualApplication) {
        const application = virtualApplication.activate();
        this.virtualApplicationConfiguration!.ready(application);
        if (this.selfHostedBrokerConfiguration) {
          const broker = this.selfHostedBrokerConfiguration.create(application);
          this.selfHostedBroker = broker;
          // The broker is optional connectivity. Keep local Station ready
          // while its registration retries; shutdown joins this exact owner.
          void broker.start().catch(() => {
            if (this.selfHostedBrokerShutdown || application.signal.aborted)
              return;
            // The broker status observer owns a fixed-code reason. Raw
            // transport/provider errors must not enter a shared log.
            this.logger?.warn?.('Optional broker connector failed');
          });
        }
      }
      this.virtualApplicationLifetime.signal.throwIfAborted();
      if (this.accountSharingApplying) {
        // #4305: this boot started with the staged Settings change; keep it.
        this.accountSharingApplying = false;
        try {
          commitAccountSharingAtBoot(this.configLoader.getProjectHomeDir());
        } catch {
          this.logger?.warn?.(
            'Project sharing setting started but could not be committed; the next restart rolls it back',
          );
        }
      }
      this.recordRuntimeLifecycle('ready');
      // #3851: the server listens, but orchestration's session recovery
      // (which re-registers the turns it finds) runs unawaited from its
      // initialize. A persisted update when idle may read the running turns
      // only once that recovery settled, which it does whether it succeeded
      // or failed (the signal resolves in the recovery chain's `finally`).
      const recovery =
        this.orchestrationService?.whenSessionAttachmentSettled();
      if (recovery) {
        // A recovery that never settles (an adapter that hangs) would keep
        // update when idle off silently: say so once (round 4 item 4).
        const slow = setTimeout(
          () =>
            this.logger?.warn?.(
              'Session recovery has not settled after 5 minutes; a pending server update when idle waits for it',
            ),
          SESSION_RECOVERY_WARNING_MS,
        );
        slow.unref?.();
        // Shutdown clears it too (round 5 item 4).
        this.recoveryWarningTimer = slow;
        void recovery
          .then(() => {
            clearTimeout(slow);
            this.serverUpdate?.markReady();
          })
          .catch((error: unknown) => {
            clearTimeout(slow);
            this.logger?.warn?.('Server update readiness failed', {
              error: errorMessage(error),
            });
          });
      }
      void this.usageTelemetry?.stationStarted();
    } catch (error) {
      virtualApplication?.stop();
      const cleanupErrors: unknown[] = [];
      const retire = async (operation: () => void | Promise<void>) => {
        try {
          await operation();
        } catch (cause) {
          cleanupErrors.push(cause);
        }
      };
      await retire(async () => {
        await this.nativeRelayEnrollment?.close();
        this.nativeRelayEnrollment = undefined;
        this.nativeSurfaceRegistry?.close();
        this.nativeSurfaceRegistry = undefined;
      });
      await retire(() => {
        this.nativeDeviceProofPilot?.close();
        this.nativeDeviceProofPilot = undefined;
      });
      if (nativeProofFlag !== undefined && nativeProofFlag !== '0') {
        await retire(() => {
          this.applicationSessions?.close();
          this.applicationSessions = undefined;
        });
        await retire(async () => {
          // #3586: tokens stop reading the account store before it closes.
          // Set only after security initialized, so its device pairing exists.
          if (this.localAccounts)
            this.environmentSecurityService.devicePairing.setAccountDirectory(
              undefined,
            );
          await this.deploymentAuthentication?.service.close();
          this.deploymentAuthentication = undefined;
          this.localAccounts = undefined;
        });
        await retire(async () => {
          await this.projectRoomRuntime?.close();
          this.projectRoomRuntime = undefined;
          this.projectMembership?.close();
          this.projectMembership = undefined;
        });
      }
      await retire(() => this.retireSelfHostedBroker());
      if (
        this.failedInitializationOrchestration !== this.orchestrationService
      ) {
        this.failedInitializationOrchestration = this.orchestrationService;
        await retire(() => this.orchestrationService?.shutdown());
      }
      if (cleanupErrors.length)
        throw new AggregateError(
          [error, ...cleanupErrors],
          'Runtime startup cleanup was incomplete.',
        );
      throw error;
    } finally {
      if (this.initializeInFlight === inFlight) {
        this.initializeInFlight = null;
      }
    }
  }

  /** Whether a Task is shared. A read that fails says that it may be. */
  private taskReadByOthers(taskId: string): boolean {
    try {
      return (
        this.projectMembership?.sharedTasks.admission(taskId) !== undefined
      );
    } catch {
      return true;
    }
  }

  /**
   * Whether a person other than the owner belongs to this Project now. No
   * sharing means nobody does, and a read that fails is no yes.
   */
  private personMayReadProject(
    principalId: string,
    projectSlug: string,
  ): boolean {
    try {
      return (
        this.projectMembership?.service
          .admissionsForResolvedPrincipal(principalId)
          .some(
            ({ scope, member }) =>
              scope.localProjectSlug === projectSlug &&
              member.status === 'active' &&
              member.actions.includes('view'),
          ) ?? false
      );
    } catch {
      return false;
    }
  }

  /** Project membership, then the built-in account provider when configured. */
  private async loadProjectSharing(stationId: string): Promise<void> {
    if (this.projectSharingEnabled && !this.projectMembership) {
      this.projectMembership = createProjectMembershipRuntime(
        this.configLoader.getProjectHomeDir(),
        stationId,
        this.storageAdapter,
      );
    }
    if (!this.localAccountConfiguration || this.deploymentAuthentication)
      return;
    if (!this.projectMembership)
      throw new Error('Local account enrollment requires Project membership.');
    this.localAccounts = await loadLocalAccounts(
      this.localAccountConfiguration,
      {
        stationId,
        homeDirectory: this.configLoader.getProjectHomeDir(),
      },
      this.projectMembership.service,
      resolveStationBrowserOrigins({ port: this.port, host: this.host }),
      { memberPasskeys: this.memberPasskeysPreview },
    );
    this.deploymentAuthentication = this.localAccounts;
    // #3586: account-tied personal access tokens are checked against
    // this Station's own account standing; no other provider has one.
    this.environmentSecurityService.devicePairing.setAccountDirectory(
      this.localAccounts.accountDirectory,
    );
  }

  /**
   * The people facts behind "does this Station have another person?"
   * (`station-people.ts`), for the startup migration and the pairing inbox
   * alike. Membership that failed to load this boot throws, which the
   * shared rule reads as another person.
   */
  private stationPeopleSources(): StationPeopleSources {
    return (this.stationPeople ??= stationPeopleSources({
      home: this.configLoader.getProjectHomeDir(),
      chatMakers: () => this.orchestrationEventStore.recordedSessionOwnerIds(),
      chatsByMaker: () => this.orchestrationEventStore.recordedChatsByStarter(),
      membership: () => this.projectMembership?.service,
      localAccounts: () => this.localAccounts?.administration,
      groupPrincipalIds: () =>
        this.environmentSecurityService
          .knownGroupAssignments()
          .map((assignment) => assignment.principalId),
      failed: () => this.accountSharingStartupFailure !== undefined,
    }));
  }
  private stationPeople?: StationPeopleSources;
  /** Set while a personal Station runs; asks only while an answer is owed. */
  private readOwnLogin?: () => Promise<void>;

  /**
   * RD-2 one-time migration for devices paired before every device had a
   * principal (`runDeviceOwnerMigration`): stored facts and this host's own
   * Tailscale login only, before any listener serves. Membership that failed
   * to load this boot reads as unknown, which decides as if another person
   * exists.
   */
  private async reconcileDeviceOwners(): Promise<void> {
    // First: nothing on this start has settled or deleted a device yet.
    try {
      this.environmentSecurityService.devicePairing.noteForgottenDevices(() =>
        this.orchestrationEventStore.recordedDeviceChats(),
      );
    } catch (error) {
      // It only counts for `station doctor`; the next start tries again.
      this.logger.warn('Could not note the older devices with chats', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    await settleDeviceOwnersAtStartup({
      devicePairing: this.environmentSecurityService.devicePairing,
      ...this.stationPeopleSources(),
      // The one-time decision also counts disabled guest accounts.
      localAccountList: () => this.localAccounts?.administration.list() ?? [],
      hostTailnetLogin: () => readHostTailnetLogin(createTailscaleRunner()),
      logger: this.logger,
    });
    this.readOwnLogin = ownLoginReader(
      this.environmentSecurityService.devicePairing,
      () => readHostTailnetLogin(createTailscaleRunner()),
      Date.now,
      this.timers,
    );
    // A failure anywhere decides fail closed, and a decision whose write
    // failed still applies to this boot and is written again on the next
    // start (`settleDeviceOwnersAtStartup`).
  }

  /** #4305: what the account-sharing settings route reports. */
  private accountSharingState(): AccountSharingRuntimeState {
    return {
      lockedBy: this.accountSharingLockedBy,
      active: {
        projectSharing: !!this.projectMembership,
        localAccounts: !!this.localAccounts,
        externalProvider:
          !!this.deploymentAuthentication && !this.localAccounts,
        ...(this.deploymentAuthentication
          ? { publicOrigin: this.deploymentAuthentication.publicOrigin }
          : {}),
      },
      ...(this.accountSharingStartupFailure
        ? { startupFailure: this.accountSharingStartupFailure }
        : {}),
    };
  }

  private async runInitialize(
    nativeProofFlag: string | undefined,
  ): Promise<void> {
    const nativeProofEnabled = nativeDeviceProofPilotEnabled(nativeProofFlag);
    if (!nativeProofEnabled && this.nativeDeviceProofPilot) {
      this.nativeDeviceProofPilot.close();
      this.nativeDeviceProofPilot = undefined;
    }
    // A failed attempt retains its exact readers until both owners prove
    // retirement. No replacement Orchestration or listener is constructed first.
    await this.retireFailedSearch();
    // Identity/credential state is a startup invariant. Corrupt or unsafe
    // state prevents any listener from being configured.
    const identity = await this.environmentSecurityService.initialize();
    this.logManagedCredentialSuspension();
    this.stationEnvironmentId = identity.environmentId;
    // Not in the constructor: a history's entries name this Station.
    this.trackTaskLifecycleWrite(this.assignmentClaimUpdates, () =>
      this.taskGraphService.settleRecordedChanges(),
    );
    try {
      await this.loadProjectSharing(identity.environmentId);
    } catch (error) {
      // Deployment configuration still fails startup closed. A stored
      // Settings choice instead turns sharing off for this boot, so a choice
      // that cannot load never makes the Station unbootable (#4305).
      if (this.accountSharingLockedBy.length > 0) throw error;
      this.projectMembership?.close();
      this.projectMembership = undefined;
      this.projectSharingEnabled = false;
      this.localAccountConfiguration = undefined;
      const reason = `Project sharing could not start: ${errorMessage(error).slice(0, 400)}`;
      this.accountSharingStartupFailure = reason;
      this.logger?.warn?.('Project sharing from Settings did not start', {
        applying: this.accountSharingApplying,
      });
      if (this.accountSharingApplying) {
        this.accountSharingApplying = false;
        try {
          rollBackAccountSharingAtBoot(
            this.configLoader.getProjectHomeDir(),
            reason,
          );
        } catch {
          // The attempt mark stays; the next boot rolls it back instead.
        }
      }
    }
    await this.reconcileDeviceOwners();
    // Local accounts and a module are exclusive (checked in the constructor).
    if (
      !this.localAccountConfiguration &&
      this.authenticationConfiguration &&
      !this.deploymentAuthentication
    ) {
      this.deploymentAuthentication = await loadDeploymentAuthentication(
        this.authenticationConfiguration,
        {
          stationId: identity.environmentId,
          homeDirectory: this.configLoader.getProjectHomeDir(),
        },
      );
    }
    // Chat images from the host graduated while on by default: carry a saved
    // off choice into the setting before anything reads it for Settings. A
    // failed write keeps the choice anyway (the setting reads the saved
    // choice while its key is absent) and is tried again next start.
    try {
      await this.chatHostImages.migrateSavedPreviewChoice();
    } catch (error) {
      this.logger?.warn?.(
        'Chat images from the host: the saved choice was not written to Settings',
        { error },
      );
    }
    if (nativeProofEnabled && !this.nativeDeviceProofPilot) {
      this.nativeDeviceProofPilot = createNativeDeviceProofRuntime({
        flag: nativeProofFlag,
        homeDir: this.configLoader.getProjectHomeDir(),
        stationId: identity.environmentId,
        authentication: this.deploymentAuthentication?.service,
        virtualApplicationOrigin: this.virtualApplicationConfiguration?.origin,
        nativeApplication:
          this.selfHostedBrokerConfiguration?.nativeApplication,
        pairing: this.environmentSecurityService.devicePairing,
      });
    }
    const freshNativeFlag = process.env.STATION_NATIVE_ENROLLMENT_PILOT;
    if (
      freshNativeFlag !== undefined &&
      freshNativeFlag !== '0' &&
      freshNativeFlag !== '1'
    )
      throw new Error('STATION_NATIVE_ENROLLMENT_PILOT must be 0 or 1.');
    if (freshNativeFlag === '1' && !this.nativeRelayEnrollment) {
      if (
        !nativeProofEnabled ||
        !this.nativeDeviceProofPilot ||
        !this.deploymentAuthentication?.service.pendingEnrollmentCapabilities()
          .available ||
        !this.virtualApplicationConfiguration ||
        !this.selfHostedBrokerConfiguration?.nativeApplication
      )
        throw new Error(
          'Native enrollment requires the native Device pilot, a configured relay and a supported pending account provider.',
        );
      this.nativeSurfaceRegistry ??= new NativeSurfaceRegistry(
        this.configLoader.getProjectHomeDir(),
        identity.environmentId,
      );
      const journal = new NativeRelayEnrollmentJournal(
        join(
          this.configLoader.getProjectHomeDir(),
          'authentication',
          'native-relay-enrollment.sqlite',
        ),
        identity.environmentId,
      );
      const service = new NativeRelayEnrollmentService({
        stationId: identity.environmentId,
        origin: this.virtualApplicationConfiguration.origin,
        registry: this.nativeSurfaceRegistry,
        journal,
        pairing: this.environmentSecurityService.devicePairing,
        bindings: this.nativeDeviceProofPilot.bindings,
        authentication: this.deploymentAuthentication.service,
        signing: new ConnectionSigningKeyStore(
          this.configLoader.getProjectHomeDir(),
        ),
        operatorSecurity: this.environmentSecurityService,
      });
      try {
        await service.recoverBeforeAdmission();
        this.nativeRelayEnrollment = service;
      } catch (error) {
        await service.close();
        throw error;
      }
    } else if (this.nativeRelayEnrollment) {
      await this.nativeRelayEnrollment.recoverBeforeAdmission();
    }
    if (this.deploymentAuthentication && !this.applicationSessions) {
      this.applicationSessions = createApplicationSessionRuntime(
        this.configLoader.getProjectHomeDir(),
        identity.environmentId,
        this.deploymentAuthentication,
        (credential) =>
          this.environmentSecurityService.identifyDevice(credential),
        this.environmentSecurityService.devicePairing.resolvePendingRelayDevice.bind(
          this.environmentSecurityService.devicePairing,
        ),
        this.environmentSecurityService.devicePairing.resolveActiveRelayEnrollmentDevice.bind(
          this.environmentSecurityService.devicePairing,
        ),
        Date.now,
        (credential) =>
          this.environmentSecurityService.devicePairing.credentialAliasId(
            credential,
          ),
        {
          readSecureDeviceCookie: (request) =>
            parseSecureDeviceSessionCookie(
              request.headers.get('cookie') ?? undefined,
              (candidate) =>
                this.environmentSecurityService.identifyDevice(candidate) !==
                null,
            ),
          issueAlias: (parentCredential, deviceId, aliasId) =>
            this.environmentSecurityService.devicePairing.issueRelayCredentialAlias(
              parentCredential,
              deviceId,
              undefined,
              aliasId,
            ),
          revokeAlias: (deviceId, aliasId) =>
            this.environmentSecurityService.devicePairing.revokeRelayCredentialAlias(
              deviceId,
              aliasId,
            ),
        },
        readVerifiedNativeVirtualApplicationRequest,
        this.nativeDeviceProofPilot
          ? (request: Request) => {
              const current =
                this.nativeDeviceProofPilot?.authority.resolveCurrent(request);
              return current ? { device: current.device } : undefined;
            }
          : undefined,
      );
    }
    if (!this.relayEnrollment) {
      const allowedClientOrigins = [
        ...new Set([
          ...resolveStationBrowserOrigins({ port: this.port, host: this.host }),
          ...(this.deploymentAuthentication?.allowedBrowserOrigins ?? []),
        ]),
      ];
      this.relayEnrollment = await createRelayEnrollmentRuntime({
        home: this.configLoader.getProjectHomeDir(),
        stationId: identity.environmentId,
        requestOrigin:
          this.deploymentAuthentication?.publicOrigin ??
          allowedClientOrigins[0] ??
          `http://localhost:${this.port}`,
        allowedClientOrigins,
        authentication: this.deploymentAuthentication?.service,
        applicationSessions: this.applicationSessions,
        pairing: this.environmentSecurityService.devicePairing,
      });
    } else {
      await this.relayEnrollment.recoverBeforeAdmission();
    }
    await this.settleUnfinishedPluginChanges();
    const packageProjections = await this.pluginInstallationHost.reconcile();
    if (packageProjections.status === 'pending')
      this.logger.warn('Plugin catalog projection remains pending', {
        plugins: packageProjections.pending,
      });
    await this.sshEnvironmentService.initialize();
    let initialized: Awaited<ReturnType<typeof initializeRuntime>>;
    try {
      // Private SQLite takes ownership of old config-backed credential
      // evidence before any route can accept a full config update.
      await this.connectionService.migrateLegacyCredentialApplicationsAtStartup();
      // Compatibility writes are a configuration phase, not part of the
      // revision-fenced agent-construction phase inside initializeRuntime.
      // Third-party history is an ordinary setting (graduated 2026-12-18);
      // hosted Stations serve none of it. The retired preview's saved choice
      // is carried over once, before any route can read the setting.
      const externalSessionHistorySettings = isHostedTenantExecutionRequired()
        ? undefined
        : new ExternalSessionHistorySettingsStore({
            homeDir: this.configLoader.getProjectHomeDir(),
            logger: this.logger,
          });
      try {
        await externalSessionHistorySettings?.migrateFromPreview();
      } catch (error) {
        // The setting stays unwritten, so it reads as off; the next start
        // tries again.
        this.logger.warn(
          'Third-party history settings could not be carried over',
          { error: error instanceof Error ? error.message : String(error) },
        );
      }
      initialized = await initializeRuntime(
        createRuntimeInitializationDeps({
          stationAgentPromptPolicy: this.stationAgentPromptPolicy,
          externalSessionHistorySettings,
          attachedSessionSources: [
            this.claudeTranscriptSource,
            this.codexRolloutSource,
            new GrokSessionSource({ logger: this.logger }),
            this.openCodeSessionSource,
            // Opt-in (STATION_EXTERNAL_ACP_SESSIONS=1), list only: reads the
            // session lists the ACP capability probes already fetched.
            new AcpSessionListSource({
              listings: () => this.acpBridge?.sessionListings() ?? [],
            }),
          ],
          port: this.port,
          host: this.host,
          logger: this.logger,
          eventBus: this.eventBus,
          approvalRegistry: this.approvalRegistry,
          environmentSecurityService: this.environmentSecurityService,
          timers: this.timers,
          configLoader: this.configLoader,
          storageAdapter: this.storageAdapter,
          repositoryAcquisitions: this.repositoryAcquisitions,
          finishProjectCreations: () =>
            new ProjectCreationService(
              this.configLoader.getProjectHomeDir(),
              this.storageAdapter,
            ).finishInterrupted(
              requestedProjectPublisher(
                this.projectService,
                this.repositoryAcquisitions,
              ),
              (slug) => this.projectService.completeProject(slug),
            ),
          validateProjectTools: async (slug, spec, input) => {
            this.assertAgentMayWork(slug);
            const policy = new ToolLibraryService(
              this.configLoader.getProjectHomeDir(),
            );
            const projectSlug = input.metadata?.projectSlug;
            const project =
              typeof projectSlug === 'string'
                ? this.projectService.getProject(projectSlug)
                : spec.project
                  ? this.projectService.getProject(spec.project)
                  : undefined;
            policy.assertAgent(slug, spec, project?.id, [], project?.name);
          },
          // #2377 slice D: Station's own engine derives its station-control
          // caller from the same records as in-process Claude.
          stationControlCallerRecords: () =>
            this.orchestrationService
              ? createStationControlCallerRecordResolver(
                  this.stationControlRecordSources(),
                )
              : undefined,
          pluginGatewaySource: this.pluginGatewaySource,
          resolvePluginGateways: this.resolvePluginGateways,
          codexBoundToolsEnabled: () =>
            this.codexBoundToolsPreview?.select({
              enabled: () => true,
              disabled: () => false,
            }) ?? false,
          // The adapter's own admission question, so the families line in
          // the instructions and the credential's listing agree.
          codexToolFamiliesAdmitted: (threadId, eligible) =>
            this.codexAdapter.toolFamiliesAdmitted(threadId, eligible),
          resolveProjectToolServers: async (input) => {
            const slug = input.metadata?.projectSlug;
            if (typeof slug !== 'string' || !slug) return [];
            const project = this.projectService.getProject(slug);
            return resolveProjectMcpServers(
              project,
              this.knowledgeStoreProvider,
              this.configLoader.getProjectHomeDir(),
            );
          },
          skillService: this.skillService,
          feedbackService: this.feedbackService,
          voiceService: this.voiceService,
          acpBridge: this.acpBridge,
          resolveBuiltinEngineBinding: (appConfig) =>
            this.resolveBuiltinEngineBinding(appConfig),
          // ACP connections finish their first capability handshake in the
          // background. Re-resolve the reserved Station role once that live
          // evidence exists so a persisted OpenCode/Kiro choice does not stay
          // failed-safe on Station's native engine until another config write.
          onACPConnectionsReady: () => this.reloadDefaultAgent(),
          orchestrationEventStore: this.orchestrationEventStore,
          hostImagesEnabled: () => this.chatHostImages.enabled(),
          promptSuggestionsEnabled: () =>
            this.promptSuggestions?.enabled() ?? false,
          coordinatorSessionPreview: this.coordinatorSessionPreview,
          stationDefaultToolsPreview: this.stationDefaultToolsPreview,
          projectSessionContext: this.projectCoordination?.sessionContext,
          // A hosted tenant's people have their own way in.
          ...(isHostedTenantExecutionRequired()
            ? {}
            : {
                personMayReadProject: (principalId, projectSlug) =>
                  this.personMayReadProject(principalId, projectSlug),
                taskReadByOthers: (taskId) => this.taskReadByOthers(taskId),
              }),
          projectCoordinatorEffort: (projectSlug) => {
            if (this.projectCoordination?.enabled() !== true) return undefined;
            try {
              return this.storageAdapter.getProject(projectSlug)
                .coordinatorEffort;
            } catch {
              return undefined;
            }
          },
          openCodeNativeEnginePreview: this.openCodeNativeEnginePreview,
          durableAgentPreview: this.featurePreviews.bind({
            id: 'durable-station-agent',
            label: 'Crash-durable Station Agent',
            description:
              'Keep Station Agent text turns running after disconnect and resume recorded model and tool steps after restart. Stop still cancels.',
          }),
          credentialProfileRecoveryAdapter:
            this.connectionService.createCredentialProfileRecoveryAdapter(
              credentialRecoveryRuntimeConnectionId,
            ),
          getReviewedTariffConfiguration: this.getReviewedTariffConfiguration,
          usageAggregator: this.usageAggregator,
          // archive#3245 / #2568: see `orchestrationUsageRefFor`.
          orchestrationUsageRef: orchestrationUsageRefFor(
            () => this.orchestrationService,
          ),
          monitoringEmitter: this.monitoringEmitter,
          activeAgents: this.activeAgents,
          agentMetadataMap: this.agentMetadataMap,
          memoryAdapters: this.memoryAdapters,
          agentTools: this.agentTools,
          agentSpecs: this.agentSpecs,
          mcpConfigs: this.mcpConfigs,
          mcpCustody: this.mcpCustody,
          mcpConnectionStatus: this.mcpConnectionStatus,
          integrationMetadata: this.integrationMetadata,
          toolNameMapping: this.toolNameMapping,
          toolNameReverseMapping: this.toolNameReverseMapping,
          mcpToolProvenanceGeneration: this.mcpToolProvenanceGeneration,
          agentFixedTokens: this.agentFixedTokens,
          agentHooksMap: this.agentHooksMap,
          resolveUnattendedGrant: this.resolveUnattendedGrant,
          integrationSecretResolver: this.secretBindingAdministration,
          resolveAcpPreToolPolicy: (input) =>
            this.resolveExternalPreToolPolicy(input, 'self-reported'),
          preToolPolicyReplaced: (threadId) =>
            this.preToolPolicyGenerations.replaced(threadId),
          acpAgentTerminals: agentTerminalsFor({
            sessions: () => this.scopedTerminals.sessions,
            projectId: (slug) => {
              try {
                return this.storageAdapter.getProject(slug).id;
              } catch {
                return undefined;
              }
            },
          }),
          eventLog: this.eventLog,
          bedrockAdapter: this.bedrockAdapter,
          claudeAdapter: this.claudeAdapter,
          codexAdapter: this.codexAdapter,
          museAdapter: this.museAdapter,
          copilotSdkAdapter: this.copilotSdkAdapter,
          ollamaAdapter: this.ollamaAdapter,
          createVoltAgentInstance: async (slug) =>
            this.createVoltAgentInstance(slug),
          configureRoutes: (app, externalSessionHistory) => {
            this.configureRoutes(app, externalSessionHistory);
            this.virtualApplication?.bind(app);
          },
          beginToolServers: (appConfig) => this.beginToolServers(appConfig),
          captureAgentConfigurationRevisions: () =>
            this.captureAgentConfigurationRevisions(),
          registryTrustPolicyAuthority: this.registryTrustPolicyAuthority,
          onAgentConfigurationReady: (revisions) =>
            this.recordLoadedConfigurationRevisions(revisions),
          guardDefaultAgentTools: (tools) => this.guardDefaultAgentTools(tools),
          agentLeftOut: (slug, error) => this.agentLeftOut(slug, error),
          replaceTemplateVariables: (text, agentName) =>
            this.replaceTemplateVariables(text, agentName),
          createDefaultSkillRegistryProvider: async () => {
            const { FilesystemSkillRegistryProvider } = await import(
              '../../providers/registries/filesystem-skill-registry.js'
            );
            const { GitHubSkillRegistryProvider } = await import(
              '../../providers/registries/github-skill-registry.js'
            );
            const { MultiSourceSkillRegistryProvider } = await import(
              '../../providers/registries/multi-source-skill-registry.js'
            );
            return new MultiSourceSkillRegistryProvider([
              new FilesystemSkillRegistryProvider(),
              new GitHubSkillRegistryProvider(),
            ]);
          },
          runStartupMigrations: async (projectHomeDir) => {
            const { runStartupMigrations } = await import(
              '../../domain/migration.js'
            );
            await runStartupMigrations(projectHomeDir);
            // The Server log approvals in chat preview became the
            // `chatServerLogApproval` setting. An unreadable preview file
            // leaves the setting off.
            await liftChatServerLogApprovalChoice(
              projectHomeDir,
              this.configLoader,
            ).catch((error: unknown) => {
              this.logger.warn(
                'Could not carry the server log approval preview choice into its setting.',
                { error },
              );
            });
            // Until it is written down, a missing value reads as off; the
            // next start tries again.
            await settleOutsideConversationsChoice(
              projectHomeDir,
              this.configLoader,
            ).catch((error: unknown) => {
              this.logger.warn(
                'Could not write down whether to follow conversations outside projects.',
                { error },
              );
            });
          },
          startHealthChecks: () => this.startHealthChecks(),
          // archive#208: assign appConfig/framework/modelCatalog as soon as they're
          // resolved inside initializeRuntime() — before initializeRuntimeAgents()
          // or new VoltAgent(...)/configureRoutes() run and read `this.X` through
          // closures bound above at construction time. The tail assignments below
          // (lines following `initializeRuntime()`'s return) become a harmless,
          // redundant re-assignment of the same already-set values.
          onCoreConfigReady: (core) => {
            this.appConfig = core.appConfig;
            this.framework = core.framework as
              | VoltAgentFramework
              | StrandsFramework;
            this.modelCatalog = core.modelCatalog;
          },
          onOrchestrationServiceCreated: (service) => {
            this.failedInitializationOrchestration = undefined;
            this.orchestrationService = service;
          },
          onRouteServicesReady: async (services) => {
            this.orchestrationService = services.orchestrationService;
            this.nativeForkStoredReadBinder =
              services.nativeForkStoredReadBinder;
            // Route construction happens inside initializeRuntime before this
            // method returns. Publish the Dispatcher at that composition seam,
            // after its concrete orchestration Adapter exists and before any
            // route or capability can read runtime context.
            const briefTenantRegistry =
              loadHostedTenantRegistryFromEnvironment();
            if (
              !isHostedTenantExecutionRequired() &&
              process.platform !== 'win32'
            ) {
              const learningManifests = new ProjectManifestStore(
                this.configLoader.getProjectHomeDir(),
                this.storageAdapter,
              );
              const readLearningTaskSource = createCanonicalTaskSourceReader({
                isOperatorOwnerId: (id) =>
                  this.environmentSecurityService.isOperatorOwnedPrincipalId(
                    id,
                  ),
                readTask: (id) => this.taskGraphService.readTaskView(id),
                projects: () => this.projectService.listProjects(),
                shares: this.projectMembership?.sharedTasks,
                membership: this.projectMembership?.service,
                portableProjectId: (slug) => {
                  const manifest = learningManifests.readRecord(slug);
                  return manifest
                    ? parseProjectPortableIdentity(manifest).id
                    : undefined;
                },
              });
              const learningSessionSource =
                createStationControlCallerRecordResolver(
                  this.stationControlRecordSources(),
                );
              this.learningReview = composeLearningReviewRuntime(
                this.featurePreviews,
                {
                  home: this.configLoader.getProjectHomeDir(),
                  authority: `station:${this.environmentSecurityService.devicePairing.environmentId()}`,
                  projects: () => this.projectService.listProjects(),
                  readTask: (id) => this.taskGraphService.readTaskView(id),
                  memory: () => this.orchestrationEventStore?.taskMemoryStore(),
                  // v2 (RD-7): the operator (or history recorded under a
                  // device bound to them) reads every Project; any other
                  // person is held to Project roles, however they signed in.
                  mayReadProject: (projectId, actorId) =>
                    learningMayReadProject(projectId, actorId, {
                      isOperatorOwnedPrincipalId: (id) =>
                        this.environmentSecurityService.isOperatorOwnedPrincipalId(
                          id,
                        ),
                      membership: this.projectMembership?.service,
                    }),
                  mayReadTask: (taskId, actorId, shares) =>
                    readLearningTaskSource(taskId, actorId, {
                      operatorInPerson: actorId === LOCAL_OPERATOR_PRINCIPAL_ID,
                      shares,
                    }),
                  mayReadSession: (sessionId, actorId) =>
                    this.orchestrationService.canUserReadSession(
                      sessionId,
                      sessionReadAuthorityFromRequest(
                        actorId,
                        undefined,
                        undefined,
                      ),
                    ),
                  contributions: (projectId, ref, actorId) => {
                    const project = this.projectService
                      .listProjects()
                      .find((project) => project.id === projectId);
                    const store = this.orchestrationEventStore;
                    if (!project || !store) return [];
                    const authority = sessionReadAuthorityFromRequest(
                      actorId,
                      undefined,
                      undefined,
                    );
                    return store
                      .readRecentTaskLearningContributions([
                        project.id,
                        project.slug,
                      ])
                      .filter(
                        (row) =>
                          this.orchestrationService.canUserReadSession(
                            row.sessionId,
                            authority,
                          ) &&
                          row.contributions.some(
                            (value) =>
                              value.authority === ref.authority &&
                              value.kind === ref.kind &&
                              value.id === ref.id &&
                              value.revision === ref.revision,
                          ),
                      )
                      .map((row) => ({
                        turnRef: {
                          authority: `station:${this.environmentSecurityService.devicePairing.environmentId()}`,
                          kind: 'turn',
                          id: row.turnId,
                          revision: row.eventId,
                        },
                        activeRevisionRef: ref,
                        coordinate: {
                          sessionId: row.sessionId,
                          turnId: row.turnId,
                          conversationId:
                            store.conversationForSession(row.sessionId)
                              ?.conversationId ?? row.sessionId,
                        },
                      }));
                  },
                  captureRatingEvidence: () =>
                    this.feedbackService.captureRatingEvidence(),
                  projectForSession: (id) => {
                    const record = learningSessionSource(id);
                    return record?.projectIdSource === 'session-record'
                      ? record.localProjectId
                      : undefined;
                  },
                  messages: async (conversationId, agentSlug, actorId) => {
                    const authority = sessionReadAuthorityFromRequest(
                      actorId,
                      undefined,
                      undefined,
                    );
                    const sessions =
                      this.orchestrationService.conversationSessionIds(
                        conversationId,
                      );
                    if (
                      sessions.length > 64 ||
                      sessions.some(
                        (id) =>
                          !this.orchestrationService.canUserReadSession(
                            id,
                            authority,
                          ),
                      )
                    )
                      return [];
                    const reader = createConversationMessageReader({
                      getAdapter: (slug) =>
                        this.memoryAdapters.get(slug) ?? null,
                      authorityFor: () => authority,
                      sessionMessageReader: this.orchestrationService,
                      logger: this.logger,
                    });
                    return (
                      await reader.readConversationMessages(
                        new Request(
                          'http://station.internal/learning-evidence',
                        ),
                        agentSlug,
                        conversationId,
                        authority,
                      )
                    ).messages;
                  },
                },
              );
            }
            this.taskDispatcher = composeTaskDispatcher(
              this.taskGraphService,
              {
                orchestrationService: this.orchestrationService,
                assignmentClaimService: this.taskDispatchAssignmentClaims,
                resolveProjectWorkspace: this.resolveTaskDispatchWorkspace,
                // Epic #4003: the brief a dispatched Session's first turn
                // carries. The room runtime is composed later; read lazily.
                taskBrief: composeTaskBriefSource({
                  workingConfiguration:
                    this.projectWorkingConfiguration?.forTask,
                  learningContext: (task, owner) =>
                    this.learningReview?.forTask(task, owner) ??
                    Promise.resolve(undefined),
                  taskGraph: this.taskGraphService,
                  eventStore: this.orchestrationEventStore,
                  sessionReadModel: this.orchestrationService,
                  // The dispatched Session's owner reads its brief: the
                  // runtime routes' `readAuthorityForExecution`, with tenancy.
                  localProjectIdFor: (identity) =>
                    localProjectIdFor(this.projectService, identity),
                  readAuthorityForUser: (userId) => {
                    const execution = currentTenantExecutionContext();
                    return sessionReadAuthorityFromRequest(
                      userId,
                      execution ? { tenantId: execution.tenantId } : undefined,
                      briefTenantRegistry,
                    );
                  },
                  roomRuntime: () => this.projectTaskRoomRuntime,
                  // The same reader the routes get (`workItemObserver` in
                  // the route context), so dispatch and get_task_brief
                  // read the tracker one way.
                  workItemObserver: this.workItemObserver,
                  followUps: this.taskFollowUps,
                  logger: this.logger,
                  heldFrom: (target, viewer) =>
                    briefWithholds(
                      this.automationChatHoldForBrief,
                      target,
                      viewer,
                    ),
                }),
                // #4005: an engine-started Task Session runs as the Task's
                // Agent, resolved through the foreground `/chat` resolver so
                // it carries the binding its turns are checked against. Its
                // loopback reads run as server code, as `/chat`'s do.
                resolveAgentStart: (input) =>
                  runAsStationServer(() =>
                    resolveTaskDispatchAgentStart(
                      input,
                      this.orchestrationService,
                    ),
                  ),
                // #5068: the Project's Task model and effort, read at each
                // dispatch, while the `project-coordination` preview is on.
                projectTaskDefaults: (projectSlug) => {
                  if (this.projectCoordination?.enabled() !== true)
                    return undefined;
                  let project: ProjectConfig;
                  try {
                    project = this.storageAdapter.getProject(projectSlug);
                  } catch {
                    return undefined;
                  }
                  return {
                    ...(project.taskModel
                      ? { modelId: project.taskModel }
                      : {}),
                    ...(project.taskProviderId
                      ? { providerId: project.taskProviderId }
                      : {}),
                    ...(project.taskEffort
                      ? { effort: project.taskEffort }
                      : {}),
                  };
                },
                // A seeded dispatch records its Agent; refuse one this
                // Station does not have.
                assertAgentExists: (agentId) =>
                  runAsStationServer(() =>
                    assertTaskDispatchAgentExists(
                      agentId,
                      this.orchestrationService,
                    ),
                  ),
              },
              {
                prepareAgentStarted: (result) => {
                  if (!this.projectTaskRoomRuntime)
                    throw new Error('Task room publication is not ready');
                  return this.projectTaskRoomRuntime.prepareAgentStarted(
                    result,
                  );
                },
                // Route composition assigns this property before any user can
                // dispatch. Read it lazily so construction order cannot invent
                // a room or turn a provider start into a retryable failure.
                publishAgentStarted: (result) =>
                  this.projectTaskRoomRuntime?.publishAgentStarted(result),
              },
            );
            this.connectionService.setSmokeRunner((input) =>
              this.orchestrationService.runConnectionSmoke(input),
            );
            this.usageAggregator = services.usageAggregator;
            // archive#1879: register the `conversation-store` K2 adapter and
            // (flag-gated) ensure `root:conversations` — this is the earliest
            // point `knowledgeStoreProvider`, `orchestrationService`,
            // `memoryAdapters`, and `configLoader` all exist together
            // (module doc's onCoreConfigReady/onRouteServicesReady ordering
            // note; `this.appConfig` is set synchronously by
            // `onCoreConfigReady` above, which always runs first).
            // Sessions are read as the request's principal, never a fixed
            // reader: see `registerRuntimeConversationKnowledgeRoot`.
            await registerRuntimeConversationKnowledgeRoot({
              provider: this.knowledgeStoreProvider,
              persistence: this.storageAdapter,
              sessions: this.orchestrationService,
              fileStores: this.memoryAdapters,
              // Legacy file-memory conversations are keyed by the OS alias.
              fileMemoryUserId: () => getCachedUser().alias,
              canReadFileOwner: (requester, owner) =>
                this.environmentSecurityService.canSharePersonalConversation(
                  requester,
                  owner,
                ),
              projectHomeDir: this.configLoader.getProjectHomeDir(),
              knowledgeStoresEnabled: this.appConfig?.knowledgeStores,
            });
          },
          onVoltAgentCreated: (voltAgent) => {
            this.voltAgent = voltAgent;
          },
          onHttpServerCreated: (server) => {
            this.httpServer = server;
          },
        }),
      );
      bootProgress('earlier-work', { limitMs: 10 * 60_000 });
      await this.kitLifecycleReady;
    } catch (error) {
      return await this.cleanupFailedInitialization(error);
    }

    this.appConfig = initialized.appConfig;
    this.framework = initialized.framework;
    this.orchestrationService = initialized.orchestrationService;
    this.nativeForkStoredReadBinder = initialized.nativeForkStoredReadBinder;
    this.resourcePosture = initialized.resourcePosture;
    this.attachedSessionFollowService =
      initialized.attachedSessionFollowService;
    this.consoleBridgeService = initialized.consoleBridgeService;
    this.modelCatalog = initialized.modelCatalog;
    this.usageAggregator = initialized.usageAggregator;
    this.voltAgent = initialized.voltAgent;
    this.voiceWsAttached = initialized.voiceWsAttached;
    this.rebuildGlobalToolRegistry();
    this.lateToolServersReady = true;
    void this.lateToolServers.publish();
    this.builtinEngineRecheck.begin();

    const pluginEventSubscriptions =
      await this.pluginOperationalEventSubscriptions.start();
    if (pluginEventSubscriptions.kind === 'unavailable') {
      this.logger.error(
        'Plugin operational event subscriptions are unavailable; Station continues without plugin event delivery',
      );
    }

    // Consent first: the frame origin's managed admission (#4519) asks
    // Tailscale, and `station start` reads consent availability as soon as
    // the API answers.
    await this.startConsentListenerOrReport();
    await this.startMcpUiFrameServerIfConfigured();
    await this.startTaskRoomAcceptanceControlIfConfigured();
    this.discordGatewayService.start();
    await this.initializeUsageTelemetry();
    this.observeRuntimeConfigurationSources();
    // This is the last awaited startup step. Failed listeners/services above
    // cannot leave an accepted policy decision from an incomplete startup.
    if (initialized.registryPolicyApplication)
      await this.registryTrustPolicyAuthority!.publishApplied(
        initialized.registryPolicyApplication,
        initialized.appConfig.registryTrust,
      );

    // archive#1575: detected native engines (claude/codex CLIs) become registry
    // engine connections + default Agents without a Providers-UI trip.
    // Fire-and-forget with its own retry window: detection races startup
    // under load, and a lost race must not strand the registry empty. The
    // catalog reads the registry live, so adopted agents appear on the next
    // /api/agents request without a reload.
    // Retained rather than discarded (station#1815): shutdown releases this
    // home's runtime lease, and it may only do that once this window's last
    // registry write has finished or been cancelled.
    this.nativeEngineAdoptionSettled = adoptDetectedNativeEngines({
      configLoader: this.configLoader,
      logger: this.logger,
      timers: this.timers,
      signal: this.nativeEngineAdoptionAbort.signal,
      // The Copilot SDK engine is adopted only while its preview is on. It
      // shares the `copilot` CLI with the ACP built-in `copilot`, a separate
      // connection this never touches.
      previewCandidates: [
        {
          id: 'copilot-sdk',
          cli: 'copilot',
          allowed: () => this.copilotSdkAdapter.previewEnabled(),
        },
      ],
    }).catch((error: unknown) => {
      // Documented never to throw. If it ever does, the rejection is observed
      // HERE, where it can be attributed, rather than surfacing unowned on
      // some later tick against whatever is running then.
      this.logger.warn('Native engine adoption window failed', {
        error: errorMessage(error),
      });
    });

    // station#1586 (item 6): warm the Claude executable resolution and its
    // `claude --version` probe now, instead of inside whichever session
    // happens to be the first in this process. Readiness is otherwise
    // resolved only by the `/status` route, so a user who starts a session
    // before any surface fetched status paid the probe's 10s ceiling in their
    // first turn. Fire-and-forget, like the adoption above: the probe is
    // memoized per `command + args`, so a session starting while this is
    // still in flight awaits the same probe rather than spawning a second.
    //
    // Signalled like the adoption above (station#1586 M2). Read
    // `enginePrerequisitePrimingAbort`'s doc for what that does and does not
    // stop: it bounds this priming, not a probe child already spawned.
    //
    // Only for Claude Code when it is added and turned on: the probe runs the
    // program, and a program the person has not asked Station to use is not
    // started to warm anything.
    void this.primeClaudePrerequisitesWhenAddedAndOn();
  }

  /**
   * Warms Claude Code's prerequisite probe, but only when its engine
   * connection is added and turned on: the probe runs the program, and an
   * engine the person has not asked Station to use is not started to warm
   * anything. Never throws.
   */
  private async primeClaudePrerequisitesWhenAddedAndOn(): Promise<void> {
    try {
      if (!(await this.claudeIsAddedAndOn())) return;
      await primeEnginePrerequisites({
        adapters: [this.claudeAdapter],
        logger: this.logger,
        signal: this.enginePrerequisitePrimingAbort.signal,
      });
    } catch (error: unknown) {
      this.logger.warn('Claude prerequisite priming was skipped', {
        error: errorMessage(error),
      });
    }
  }

  /**
   * Whether the Claude Code engine connection is in the registry and not
   * turned off. Reads the registry and the saved switch only; starts nothing.
   */
  private async claudeIsAddedAndOn(): Promise<boolean> {
    const identities =
      await this.connectionService.listEngineConnectionIdentities();
    if (!identities.some((identity) => identity.engineId === 'claude'))
      return false;
    const settings = (await this.configLoader.loadAppConfig()).agentConnections
      ?.claude;
    return settings?.enabled !== false;
  }

  private async cleanupFailedInitialization(error: unknown): Promise<never> {
    if (this.runtimeSearch) {
      this.searchRetirementRequired = true;
      this.runtimeSearch.stop();
    }
    const failures = [error];
    const attempt = async (
      cleanup: (() => void | Promise<void>) | undefined,
    ): Promise<boolean> => {
      if (!cleanup) return true;
      try {
        await cleanup();
        return true;
      } catch (cleanupError) {
        failures.push(cleanupError);
        return false;
      }
    };

    // First, as in shutdown(). A retry builds its own: this one counts the
    // automations of the scheduler that goes away below.
    await attempt(() => this.keepAwake?.stop());
    this.keepAwake = undefined;
    this.failedInitializationOrchestration = this.orchestrationService;
    await attempt(() => this.orchestrationService?.shutdown());
    await attempt(() => this.retireFailedSearch());
    await attempt(() => this.sshEnvironmentService.shutdown());
    await attempt(() => this.discordGatewayService.stop());
    await attempt(() => this.pluginDraftService?.dispose());
    await attempt(() => this.lspCodeIntelligence?.pool.close());
    this.pluginDraftService = undefined;
    await attempt(() => engineSignIn()?.dispose());
    // #2443: route composition may have built these before the failure. The
    // same order as shutdown(): recordings, browsers, then device sessions (their
    // producers read the hub the toolchain stops), SSH device hosts, the
    // toolchain, and the live-surface registry once every producer stopped.
    const recordingsClosed = await attempt(
      () => this.taskRecordingsShutdown ?? this.taskRecordings?.dispose(),
    );
    this.taskRecordingsShutdown = undefined;
    if (recordingsClosed) this.taskRecordings = undefined;
    if (await attempt(() => this.browserService?.shutdown()))
      this.browserService = undefined;
    if (await attempt(() => this.deviceSessions?.dispose()))
      this.deviceSessions = undefined;
    if (await attempt(() => this.deviceHosts?.dispose()))
      this.deviceHosts = undefined;
    if (await attempt(() => this.deviceToolchainService?.shutdown()))
      this.deviceToolchainService = undefined;
    if (await attempt(() => this.liveSurfaceRegistry?.dispose()))
      this.liveSurfaceRegistry = undefined;
    await attempt(() => this.taskRoomAcceptanceControl?.close());
    this.taskRoomAcceptanceControl = undefined;
    const scheduler = this.schedulerService;
    if (await attempt(scheduler ? () => scheduler.stop() : undefined)) {
      if (this.schedulerService === scheduler)
        this.schedulerService = undefined;
    }
    const notifications = this.notificationService;
    if (
      await attempt(notifications ? () => notifications.shutdown() : undefined)
    ) {
      if (this.notificationService === notifications)
        this.notificationService = undefined;
    }
    const httpServer = this.httpServer;
    if (await attempt(httpServer ? () => httpServer.stop() : undefined)) {
      if (this.httpServer === httpServer) this.httpServer = undefined;
    }
    const voltAgent = this.voltAgent;
    await attempt(voltAgent ? () => voltAgent.shutdown() : undefined);
    await attempt(async () => {
      const outcome = await this.pluginOperationalEventSubscriptions.close();
      if (outcome.kind !== 'closed') {
        throw new Error(
          `Plugin operational event subscriptions did not close: ${outcome.kind}`,
        );
      }
    });

    if (failures.length > 1) {
      throw new AggregateError(
        failures,
        'Runtime initialization failed and service cleanup also failed',
      );
    }
    throw error;
  }

  private async retireFailedSearch(): Promise<void> {
    if (!this.searchRetirementRequired || !this.runtimeSearch) return;
    const owned = this.runtimeSearch;
    owned.stop();
    const result = await owned.retireAfterFailedInitialization();
    if (result.state !== 'closed')
      throw new Error('Failed runtime search readers are still retiring');
    if (this.runtimeSearch === owned) this.runtimeSearch = undefined;
    this.searchRetirementRequired = false;
  }

  /**
   * #4519: one line at startup naming what the managed limit suspends, so an
   * operator can tell why earlier devices stopped working. Nothing records
   * an earlier run's limit, so lifting it is not announced: without the
   * limit nothing is suspended and this logs nothing.
   */
  private logManagedCredentialSuspension(): void {
    if (
      !this.managedPolicy ||
      managedPolicyAllowsRemoteClients(this.managedPolicy.summary)
    )
      return;
    const inventory =
      this.environmentSecurityService.devicePairing.managedSuspensionInventory();
    this.logger.info(
      'Managed policy allows no remote clients; earlier remote credentials are suspended, not revoked',
      managedSuspensionLogContext(
        this.managedPolicy.summary.organization,
        inventory,
      ),
    );
  }

  /**
   * Dedicated MCP Apps sandbox-proxy origin. It starts on an ephemeral port by
   * default; MCP_UI_FRAME_PORT may pin one for deployments. A bind failure is
   * non-fatal and degrades to the opaque-origin native/static fallback.
   */
  private async startMcpUiFrameServerIfConfigured(): Promise<void> {
    const raw = process.env.MCP_UI_FRAME_PORT;
    const port = raw ? Number.parseInt(raw, 10) : 0;
    if (
      !Number.isInteger(port) ||
      port < 0 ||
      port > 65535 ||
      (raw !== undefined && port === 0)
    ) {
      this.logger.warn('Ignoring invalid MCP_UI_FRAME_PORT', { value: raw });
      return;
    }
    if (port === this.port) {
      this.logger.warn(
        'MCP_UI_FRAME_PORT must differ from the Station port; skipping frame origin',
        { port },
      );
      return;
    }
    // #4519: the frame origin is a listener too. Admission runs once it is
    // bound and before it serves anything; refused, it closes and startup
    // stops with the managed refusal.
    let frame: Awaited<ReturnType<typeof startMcpUiFrameServer>>;
    try {
      frame = await startMcpUiFrameServer({
        port,
        stationPort: this.port,
        stationHost: this.host,
        logger: this.logger,
        admit: ({ host, port: bound }) =>
          this.listenerAdmission.admit({
            name: 'MCP Apps frame',
            host,
            port: bound,
          }),
      });
    } catch (error) {
      if (error instanceof McpUiFrameAdmissionRefused) throw error.refusal;
      throw error;
    }
    this.mcpUiFrameServer = frame;
  }

  private async startTaskRoomAcceptanceControlIfConfigured(): Promise<void> {
    const socketPath = process.env.STATION_E2E_TASK_ROOM_CONTROL_SOCKET;
    if (!socketPath) return;
    if (!this.taskDispatcher || !this.projectTaskRoomRuntime)
      throw new Error('Task-room acceptance control dependencies unavailable');
    this.taskRoomAcceptanceControl = await startTaskRoomAcceptanceControl({
      socketPath,
      e2eSystemStatusReady: process.env.STATION_E2E_SYSTEM_STATUS_READY,
      publishAgentEdit: async (input) => {
        const dispatched = await this.taskDispatcher!.dispatch(input.taskId, {
          agentId: input.agentId,
          provider: 'task-dispatch',
          sourceSurface: 'e2e-task-room-control',
          fullAccessGrant: null,
          author: {
            kind: 'person',
            person: { id: LOCAL_OPERATOR_PRINCIPAL_ID },
          },
          ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
        });
        if (dispatched.kind !== 'dispatched')
          throw new Error(`Task dispatch was ${dispatched.kind}`);
        const association = dispatched.result;
        const edit =
          await this.projectTaskRoomRuntime!.publishAgentDocumentEdit({
            taskId: input.taskId,
            agentId: input.agentId,
            sessionId: association.session.threadId,
            provider: association.session.provider,
            desiredText: input.desiredText,
          });
        if (
          edit.kind !== 'committed' &&
          edit.kind !== 'duplicate' &&
          edit.kind !== 'unchanged'
        )
          throw new Error(
            `Agent document edit was ${edit.kind}${'reason' in edit && edit.reason ? `: ${edit.reason}` : ''}`,
          );
        return {
          kind: 'published',
          taskId: input.taskId,
          agentId: input.agentId,
          sessionId: edit.sessionId,
          runId: edit.runId,
          revision: edit.revision,
          text: edit.text,
        };
      },
      preparePerformanceCorpus: async (input) => {
        const graph = await this.taskGraphService.readTaskGraph(input.taskId);
        const binding = graph?.task.workspaceBinding;
        const workingDirectory = binding?.workingDirectory
          ? resolve(expandTilde(binding.workingDirectory))
          : undefined;
        if (
          binding?.availability !== 'available' ||
          typeof workingDirectory !== 'string' ||
          workingDirectory.length === 0
        )
          throw new Error('Task workspace is unavailable');
        const content = Array.from({ length: 100_000 }, (_, index) =>
          String(index % 10),
        ).join('\n');
        const path = 'plain-text-100k-lines-v1.txt';
        let rebuilt = input.phase === 'cold';
        try {
          const current = await this.fileTreeService.readFileWithin(
            workingDirectory,
            path,
          );
          if (input.phase === 'cold' || current !== content)
            this.fileTreeService.writeTextFileWithin(
              workingDirectory,
              path,
              content,
            );
        } catch {
          rebuilt = true;
          this.fileTreeService.writeTextFileWithin(
            workingDirectory,
            path,
            content,
          );
        }
        return {
          kind: 'prepared',
          path,
          corpusId: 'plain-text-100k-lines-v1',
          sha256: createHash('sha256').update(content).digest('hex'),
          lineCount: 100_000,
          rebuilt,
        };
      },
      seedPerformanceOperations: (input) =>
        this.projectTaskRoomRuntime!.seedPerformanceOperations(input),
    });
  }

  /**
   * archive#3677: bind the distinct-origin consent listener on the instance's
   * fifth first-class port (`STATION_CONSENT_PORT`, default `port + 3` — the
   * same derivation the terminal (+1) and voice (+2) listeners use).
   *
   * Failure policy (owner decision 3): approvals fail CLOSED, Station stays
   * usable. Every path that cannot bind records a truthful unavailable
   * reason on the channel service — which the approval routes surface as a
   * refusal — and never degrades open. This deliberately does NOT copy the
   * MCP frame proxy's silent `resolve(null)` optional-degrade shape.
   */
  /**
   * The enrollment service, or undefined where it must not exist (hosted
   * tenants, D11). Opening the store is deferred to first use, and a store
   * that cannot open privately fails that call closed; it never blocks startup.
   */
  private getOperatorPasskeys(): OperatorPasskeyEnrollmentService | undefined {
    if (this.operatorPasskeys) return this.operatorPasskeys;
    if (isHostedTenantExecutionRequired()) return undefined;
    this.operatorPasskeyRegistry = new LazyOperatorPasskeyRegistry(
      this.configLoader.getProjectHomeDir(),
    );
    const channel = this.consentChannel;
    this.operatorPasskeys = new OperatorPasskeyEnrollmentService({
      registry: this.operatorPasskeyRegistry,
      get origin() {
        return channel.trustedOrigin;
      },
      resolveDevice: (deviceId) => {
        const device = this.environmentSecurityService.devicePairing
          .listDevices()
          .find((item) => item.id === deviceId);
        return device && device.revokedAt === null
          ? { scope: device.scope }
          : null;
      },
      logger: this.logger,
    });
    return this.operatorPasskeys;
  }

  private getOperatorSessions(): OperatorSessionService | undefined {
    if (!this.getOperatorPasskeys() || !this.operatorPasskeyRegistry)
      return undefined;
    const channel = this.consentChannel;
    this.operatorSessions ??= new OperatorSessionService({
      registry: this.operatorPasskeyRegistry,
      get origin() {
        return channel.trustedOrigin;
      },
      identifyDevice: (credential) =>
        this.environmentSecurityService.identifyDevice(credential),
      epoch: () =>
        this.environmentSecurityService.pseudonymizePairingAuditSource(
          'operator-session-epoch.v1',
        ),
      available: () =>
        !isHostedTenantExecutionRequired() &&
        this.consentChannel.state().status === 'listening',
      logger: this.logger,
    });
    return this.operatorSessions;
  }

  /**
   * The person gate's rule, for the listener that gate doesn't stand before:
   * an account counts wherever its cookie is sent, except beside the
   * operator's own proof (their credential, or the browser on this computer).
   */
  private accountSignedInForConsent(request: Request): boolean {
    if (this.deploymentAuthentication?.service.hasCredential(request) !== true)
      return false;
    const security = this.environmentSecurityService;
    const own = (credential: string) =>
      security.verifyOperatorCredential(credential) ||
      security.credentialLocality(credential) === 'home-possession';
    // Several can arrive together: a jar is shared by every port of a host.
    const credential = parseDeviceSessionCookie(
      request.headers.get('cookie') ?? undefined,
      own,
    );
    return credential === undefined || !own(credential);
  }

  private async startConsentListenerOrReport(): Promise<void> {
    if (isHostedTenantExecutionRequired()) {
      // Same posture as the terminal listener above: hosted ingress is
      // authority-significant, and the consent port has no tenant mapping
      // yet — refuse rather than serve consent for the wrong tenant.
      this.consentChannel.markUnavailable(
        'Hosted tenant-isolated runtimes do not bind the consent listener yet; approvals are unavailable.',
      );
      consentListenerState.add(1, { state: 'unavailable' });
      this.logger.warn(
        'Consent listener not started on a hosted tenant runtime; approvals are unavailable',
      );
      return;
    }
    const raw = process.env.STATION_CONSENT_PORT;
    const port = raw !== undefined ? Number.parseInt(raw, 10) : this.port + 3;
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      this.consentChannel.markUnavailable(
        `Invalid consent port ${raw ?? port}; approvals are unavailable.`,
      );
      consentListenerState.add(1, { state: 'unavailable' });
      this.logger.error('Invalid consent port; approvals are unavailable', {
        value: raw ?? String(port),
      });
      return;
    }
    const started = await startConsentListener({
      app: createConsentApp({
        channel: this.consentChannel,
        credentials: this.environmentSecurityService,
        logger: this.logger,
        passkeys: this.getOperatorPasskeys(),
        sessions: this.getOperatorSessions(),
        accountSignedIn: (request) => this.accountSignedInForConsent(request),
      }),
      port,
      host: this.host,
      logger: this.logger,
    });
    if (started.status === 'listening') {
      this.consentListener = started.listener;
      this.consentChannel.markListening(started.listener.port);
      consentListenerState.add(1, { state: 'listening' });
      this.logger.info('Consent listener listening', {
        port: started.listener.port,
      });
      return;
    }
    this.consentChannel.markUnavailable(started.reason);
    consentListenerState.add(1, { state: 'unavailable' });
    this.logger.error(
      'Consent listener unavailable; approvals are unavailable until it binds',
      { reason: started.reason },
    );
  }

  /**
   * Configure all HTTP routes on the Hono app instance.
   * Extracted from the configureApp callback for readability.
   */
  private configureRoutes(
    app: StationHttpApp,
    externalSessionHistory: Parameters<
      InitializeRuntimeDeps['configureRoutes']
    >[1],
  ): void {
    app.use('*', async (_context, next) =>
      this.consentChannel.withPublication(next),
    );
    this.codexToolDispatch = async (request) => app.fetch(request);
    // The existing handshake environment identity qualifies these local owner
    // records; it is not a new logical Station or machine identity.
    this.runtimeSearch ??= createRuntimeSearch({
      stationId: this.stationEnvironmentId!,
      tasks: this.taskGraphService,
      transcripts: this.orchestrationService,
    });
    if (this.searchAdmissionStopped) this.runtimeSearch.stop();
    // A hosted deployment's machine is not its tenants' to keep awake.
    if (!isHostedTenantExecutionRequired() && !this.keepAwake) {
      this.keepAwake = new KeepAwake({ logger: this.logger });
      this.keepAwake.configure(this.appConfig);
      this.keepAwake.watch('chats', () =>
        this.orchestrationService.countWorkingSessions(),
      );
    }
    const localMedia = composeLocalMedia(this.configLoader.getProjectHomeDir());
    const {
      schedulerService,
      notificationService,
      kitLifecycleReady,
      projectTaskRoomRuntime,
      projectRoomRuntime,
      stopWorktreeSizes,
      browserService,
      taskRecordings,
      deviceToolchainService,
      deviceSessions,
      liveSurfaceRegistry,
      pluginDraftService,
      deviceHosts,
      agentActivityPublisher,
      notificationDeliveryRouter,
      serverUpdate,
      analyticsMaintenance,
    } = configureRuntimeRoutes({
      externalSessionHistory,
      bindPullRequestWatchPolicy: (policy) => {
        this.pullRequestWatchSlot.current = policy;
      },
      discordGateway: this.discordGatewayService,
      retainProjectRoomRuntime: (runtime) => {
        this.projectRoomRuntime = runtime;
      },
      relayInvitationOwner: this.relayInvitationOwner,
      projectMembership: this.projectMembership?.service,
      stationPeople: this.stationPeopleSources(),
      readOwnLogin: this.readOwnLogin,
      projectSharedTasks: this.projectMembership?.sharedTasks,
      ...(this.nativeDeviceProofPilot
        ? {
            nativeDeviceProofBindings: this.nativeDeviceProofPilot.bindings,
            nativeDeviceProofPilot: {
              ...this.nativeDeviceProofPilot.configuration,
              authority: this.nativeDeviceProofPilot.authority,
            },
          }
        : {}),
      deploymentAuthentication: this.deploymentAuthentication,
      localAccounts: this.localAccounts,
      accountSharing: () => this.accountSharingState(),
      accountSharingPreview: this.accountSharingSettingPreview,
      dynamicRoutesEnabled: this.dynamicRoutesEnabled,
      ...(this.hostReachabilityPreview
        ? { hostReachabilityPreview: this.hostReachabilityPreview }
        : {}),
      applicationSessions: this.applicationSessions,
      nativeRelayEnrollment: this.nativeRelayEnrollment,
      nativeSurfaceRegistry: this.nativeSurfaceRegistry,
      relayEnrollment: this.relayEnrollment,
      app,
      logger: this.logger,
      eventBus: this.eventBus,
      environmentSecurityService: this.environmentSecurityService,
      approvalRegistry: this.approvalRegistry,
      consentChannel: this.consentChannel,
      operatorPasskeys: this.getOperatorPasskeys(),
      operatorSessions: this.getOperatorSessions(),
      appConfig: this.appConfig,
      // Delta2 review H2: `appConfig` above is captured once, here, while
      // `this.appConfig` is REPLACED by every configuration reload
      // (`reloadDefaultAgent`, `reloadRuntimeAgents`). A route that must
      // agree with the agent the runtime just rebuilt has to read the field,
      // not the value it held at construction.
      getLiveAppConfig: () => this.appConfig,
      port: this.port,
      host: this.host,
      buildProvenanceSnapshot: this.buildProvenanceSnapshot,
      managedPolicy: this.managedPolicy,
      listenerAdmission: this.listenerAdmission,
      usageAggregator: this.usageAggregator,
      usageTelemetry: this.usageTelemetry,
      getUsageTelemetry: () => this.usageTelemetry,
      skillService: this.skillService,
      configLoader: this.configLoader,
      // #4774: the factory owns the assembly and the non-creating readers;
      // these are the inputs a Claude start reads. The two resolvers are
      // read when a preflight runs, not while routes are composed, so
      // composition touches no runtime field.
      readConfinementPreflight: createStationConfinementPreflight({
        claude: {
          processEnv: () => process.env,
          connectionLaunch: () => this.claudeConnectionLaunch(),
          loadConnectionSettings: () =>
            this.claudeAppHomeSettings.loadConnectionSettings(),
          stationHome: resolveHomeDir,
        },
      }),
      feedbackService: this.feedbackService,
      fileTreeService: this.fileTreeService,
      storageAdapter: this.storageAdapter,
      providerService: this.providerService,
      proposedChangeService: this.proposedChangeService,
      projectService: this.projectService,
      repositoryAcquisitions: this.repositoryAcquisitions,
      agentService: this.agentService,
      connectionService: this.connectionService,
      sshEnvironmentService: this.sshEnvironmentService,
      mcpService: this.mcpService,
      secretBindingAdministration: this.secretBindingAdministration,
      secretBindingIntegrationAdministration:
        this.secretBindingIntegrationAdministration,
      taskGraphService: this.taskGraphService,
      runtimeSearch: this.runtimeSearch,
      taskDispatcher: this.taskDispatcher,
      workItemObserver: this.workItemObserver,
      taskFollowUps: this.taskFollowUps,
      automationChatHoldForBrief: this.automationChatHoldForBrief,
      worktreeOutputSettlements: () => this.worktreeOutputSettlements,
      worktreeProvisioning: this.worktreeProvisioning,
      ptyAdapter: this.ptyAdapter,
      scopedTerminals: this.scopedTerminals,
      actionOperations: this.actionOperations,
      delegationAttemptClaims: this.delegationAttemptClaims,
      orchestrationService: this.orchestrationService,
      resourcePosture: this.resourcePosture,
      keepAwake: this.keepAwake,
      nativeForkStoredReadBinder: this.nativeForkStoredReadBinder,
      orchestrationEventStore: this.orchestrationEventStore,
      operationalEventPublisher: this.operationalEventPublisher,
      pluginInstallationHost: this.pluginInstallationHost,
      pluginOperationalEventSubscriptions:
        this.pluginOperationalEventSubscriptions,
      orchestrationStreamPresence: this.orchestrationStreamPresence,
      focusPresence: this.focusPresence,
      layoutService: this.layoutService,
      modelCatalog: this.modelCatalog,
      acpBridge: this.acpBridge,
      knowledgeService: this.knowledgeService,
      knowledgeStoreProvider: this.knowledgeStoreProvider,
      resolveEmbeddingProvider: () =>
        resolveRuntimeEmbeddingProvider(this.providerService),
      voiceService: this.voiceService,
      activeAgents: this.activeAgents,
      agentMetadataMap: this.agentMetadataMap,
      memoryAdapters: this.memoryAdapters,
      agentFixedTokens: this.agentFixedTokens,
      agentTools: this.agentTools,
      agentStats: this.agentStats,
      agentStatus: this.agentStatus,
      metricsLog: this.metricsLog,
      monitoringEvents: this.monitoringEvents,
      monitoringEmitter: this.monitoringEmitter,
      eventLogPath: this.eventLogPath,
      queryEventsFromDisk: (start, end, userId, options) =>
        this.eventLog.queryEvents(start, end, userId, options ?? {}),
      forgetMonitoredChats: (ids) => this.eventLog.forget(ids),
      checkOllamaAvailability,
      buildRuntimeContext: () => this.buildRuntimeContext(),
      builtinEngineUndecided: () => this.builtinEngineUndecided(),
      settleBuiltinEngine: () => this.settleBuiltinEngine(),
      getAgentConfigurationRevision: () =>
        this.getStableAgentConfigurationRevision(),
      getAgentConfigurationQueue: () => this.agentConfigurationMutationQueue,
      getAgentActivationFailure: (slug: string) =>
        this.agentActivationFailure(slug),
      reloadAgents: async () => this.reloadAgents(),
      applyAgentConfigurationMutation: (operation, options) =>
        this.applyAgentConfigurationMutation(operation, options),
      reloadDefaultAgent: async () => this.reloadDefaultAgent(),
      reloadSkillsAndAgents: async () => this.reloadSkillsAndAgents(),
      initialize: async () => this.initialize(),
      getVoltAgent: () => this.voltAgent,
      defaultAutoApprovedTools: SC_AUTO_APPROVED_TOOLS,
      createMemoryAdapter: (_slug: string) =>
        new FileMemoryAdapter({
          projectHomeDir: this.configLoader.getProjectHomeDir(),
          usageAggregator: this.usageAggregator,
        }),
      getMcpUiFrameOrigin: () => this.mcpUiFrameServer?.origin,
      getPluginFrameOrigin: () => this.mcpUiFrameServer?.origin,
      featurePreviews: this.featurePreviews,
      pluginBrowserRecovery: this.pluginBrowserRecovery,
      pluginOperationalContributions: this.pluginOperationalContributions,
      pluginGatewaySource: this.pluginGatewaySource,
      localV1GatewayPreview: this.localV1GatewayPreview,
      providerFailoverEnabled: this.providerFailoverEnabled,
      stationAgentPromptPolicy: this.stationAgentPromptPolicy,
      timers: this.timers,
      coordinatorSessionPreview: this.coordinatorSessionPreview,
      stationDefaultToolsPreview: this.stationDefaultToolsPreview,
      projectCoordination: this.projectCoordination,
      projectWorkingConfiguration: this.projectWorkingConfiguration,
      learningReview: this.learningReview,
      getReviewedTariffConfiguration: this.getReviewedTariffConfiguration,
      reviewedTariffsEnabled: this.reviewedTariffsEnabled,
      mediaTools: localMedia.mediaTools,
      walkthroughImportDependencies: {
        resolver: localMedia.mediaTools,
        transcriber: localMedia.transcriber,
      },
      rebindBuiltinAgents: () => this.rebindBuiltinAgents(),
      describePluginAgentEngineChoice: () =>
        this.describePluginAgentEngineChoice(),
    });
    this.schedulerService = schedulerService;
    this.keepAwake?.watch('automations', () => schedulerService.countRunning());
    this.keepAwake?.start();
    this.notificationService = notificationService;
    this.kitLifecycleReady = kitLifecycleReady;
    this.projectTaskRoomRuntime = projectTaskRoomRuntime;
    this.stopWorktreeSizes = stopWorktreeSizes;
    this.projectRoomRuntime = projectRoomRuntime;
    this.browserService = browserService;
    this.taskRecordings = taskRecordings;
    this.deviceToolchainService = deviceToolchainService;
    this.deviceSessions = deviceSessions;
    this.agentActivityPublisher = agentActivityPublisher;
    this.notificationDeliveryRouter = notificationDeliveryRouter;
    this.serverUpdate = serverUpdate;
    this.analyticsMaintenance = analyticsMaintenance;
    this.liveSurfaceRegistry = liveSurfaceRegistry;
    this.pluginDraftService = pluginDraftService;
    this.deviceHosts = deviceHosts;
  }

  /**
   * Build RuntimeContext for extracted route modules
   */
  private buildRuntimeContext(): RuntimeContext {
    const runtime = this;
    const loadProjectTools = createProjectNativeToolLoader({
      validateProjectTools: (slug, spec, project, servers) =>
        new ToolLibraryService(
          this.configLoader.getProjectHomeDir(),
        ).assertAgent(slug, spec, project.id, servers, project.name),
      agentSpecs: this.agentSpecs,
      getProject: (slug) => this.projectService.getProject(slug),
      listRoots: () => this.knowledgeStoreProvider.listRoots(),
      listAdapters: () => this.knowledgeStoreProvider.listAdapters(),
      hasAdditionalKnowledgeSources: (projectId) =>
        hasProjectS3Sources(this.configLoader.getProjectHomeDir(), projectId),
      loadTools: (slug, spec) =>
        this.framework.loadTools(slug, spec, {
          configLoader: this.configLoader,
          mcpConfigs: this.mcpConfigs,
          mcpCustody: this.mcpCustody,
          mcpConnectionStatus: this.mcpConnectionStatus,
          integrationMetadata: this.integrationMetadata,
          toolNameMapping: this.toolNameMapping,
          toolNameReverseMapping: this.toolNameReverseMapping,
          mcpToolProvenanceGeneration: this.mcpToolProvenanceGeneration,
          integrationSecretResolver: this.secretBindingAdministration,
          logger: this.logger,
          serverPort: this.port,
        }),
    });
    return createRuntimeContext({
      activeAgents: this.activeAgents,
      agentSpecs: this.agentSpecs,
      agentTools: this.agentTools,
      loadProjectTools: async (slug, projectSlug) => {
        const existing = await loadProjectTools(slug, projectSlug);
        const lsp = this.lspCodeIntelligence;
        if (!lsp) return existing;
        const scoped = loadLspTools(lsp.preview, lsp.pool);
        return scoped.length ? [...(existing ?? []), ...scoped] : existing;
      },
      memoryAdapters: this.memoryAdapters,
      mcpConnectionStatus: this.mcpConnectionStatus,
      integrationMetadata: this.integrationMetadata,
      toolNameMapping: this.toolNameMapping,
      toolNameReverseMapping: this.toolNameReverseMapping,
      globalToolRegistry: this.globalToolRegistry,
      agentFixedTokens: this.agentFixedTokens,
      agentStatus: this.agentStatus,
      agentHooksMap: this.agentHooksMap,
      approvalRegistry: this.approvalRegistry,
      configLoader: this.configLoader,
      // The projected read seam: the reserved Station identity's engine
      // binding lives in the runtime, not in its stored record (§7.1.1), so
      // every reader — including the tool-catalog route — must see it.
      loadProjectedAgent: (slug) => this.agentService.getAgent(slug),
      get appConfig() {
        return runtime.appConfig;
      },
      modelCatalog: this.modelCatalog,
      framework: this.framework,
      acpBridge: this.acpBridge,
      acpProviderSecretResolver: this.secretBindingAdministration,
      providerService: this.providerService,
      knowledgeService: this.knowledgeService,
      feedbackService: this.feedbackService,
      usageAggregator: this.usageAggregator,
      storageAdapter: this.storageAdapter,
      eventBus: this.eventBus,
      orchestrationEventStore: this.orchestrationEventStore,
      logger: this.logger,
      dispatchEvidenceSource: this.dispatchEvidenceSource(),
      fleetRouting: this.fleetRouting(),
      monitoringEvents: this.monitoringEvents,
      monitoringEmitter: this.monitoringEmitter,
      agentStats: this.agentStats,
      metricsLog: this.metricsLog,
      persistEvent: (event: any) => this.eventLog.persist(event),
      createBedrockModel: (spec: AgentSpec) =>
        createRuntimeFrameworkModel(spec, {
          framework: this.framework,
          appConfig: this.appConfig,
          projectHomeDir: this.configLoader.getProjectHomeDir(),
          modelCatalog: this.modelCatalog,
          listProviderConnections: () =>
            this.providerService.listProviderConnections(),
        }),
      replaceTemplateVariables: (text: string) =>
        this.replaceTemplateVariables(text),
      getNormalizedToolName: (name: string) =>
        MCPManager.getNormalizedToolName(name, this.toolNameReverseMapping),
      getOriginalToolName: (name: string) =>
        MCPManager.getOriginalToolName(name, this.toolNameMapping),
      getAgentConfigurationRevision: () =>
        this.getStableAgentConfigurationRevision(),
      agentConfigurationReload: () => this.pendingAgentReload(),
      assistantEngineState: () => ({
        undecided: this.builtinEngineUndecided(),
        choice: this.appConfig.builtinAgentEngineConnectionId,
        bound:
          this.agentMetadataMap.get('default')?.execution?.agentConnectionId,
        adoption: this.builtinAdoption,
        // The managed Assistant is built from these settings. It has no
        // ordinary entry in agentSpecs to compare across the wait.
        settings: {
          systemPrompt: this.appConfig.systemPrompt,
          templateVariables: this.appConfig.templateVariables,
          defaultModel: this.appConfig.defaultModel,
          defaultLLMProvider: this.appConfig.defaultLLMProvider,
          defaultApprovalMode: this.appConfig.defaultApprovalMode,
          approvalGuardian: this.appConfig.approvalGuardian,
          runtime: this.appConfig.runtime,
        },
      }),
      settleBuiltinEngine: () => this.settleBuiltinEngine(),
      waitForAgentTools: (slug: string) => this.lateToolServers.waitFor(slug),
      isRuntimeAgentCurrent: (slug: string, agent: unknown) =>
        this.isRuntimeAgentCurrent(slug, agent),
      isAgentConfigurationActivationPending: (slug: string) =>
        this.agentActivationsInFlight?.has(slug) === true ||
        this.agentsAwaitingReconciliation?.get(slug)?.expected === 'present',
      getAgentActivationFailure: (slug: string) =>
        this.agentActivationFailure(slug),
      commitAgentConfigurationRead: (expectedRevision, operation) =>
        this.commitAgentConfigurationRead(expectedRevision, operation),
      reloadAgents: () => this.reloadAgents(),
      applyAgentConfigurationMutation: (operation, options) =>
        this.applyAgentConfigurationMutation(operation, options),
      initialize: () => this.initialize(),
    });
  }

  /**
   * Start periodic health checks for all agents
   */
  private async startHealthChecks(): Promise<void> {
    this.stopHealthChecks = await startRuntimeHealthChecks({
      timers: this.timers,
      logger: this.logger,
      maintainOwnedWork: () =>
        this.orchestrationService?.maintainOwnedWork() ?? Promise.resolve(),
      runHealthChecks: async () => {
        if (!this.shutdownPromise) {
          try {
            await this.analyticsMaintenance?.(async () => {
              if (this.shutdownPromise) throw new Error('Runtime closing');
            });
          } catch {
            this.logger.warn('Analytics sync outbox expiry did not complete');
          }
        }
        return runRuntimeHealthChecks({
          activeAgents: this.activeAgents,
          agentSpecs: this.agentSpecs,
          memoryAdapters: this.memoryAdapters,
          mcpConnectionStatus: this.mcpConnectionStatus,
          integrationMetadata: this.integrationMetadata,
          monitoringEmitter: this.monitoringEmitter,
        });
      },
    });
    // archive#3218. The reactive watch (archive#3215) sees corruption a query
    // touches; this sees the pages nothing reads. It runs in a child process
    // because `PRAGMA quick_check` is synchronous and would otherwise stall
    // this loop for its whole duration. The SCHEDULE rides `this.timers`, so
    // the existing `shutdownRuntimeServices` clears it; the disposer is what
    // stops a probe that is already running, and `shutdown()` calls it.
    this.stopStoreIntegrityVerification = startStoreIntegrityVerification({
      timers: this.timers,
      databasePath: this.orchestrationDatabasePath,
      logger: this.logger,
    });
  }

  /**
   * Create a VoltAgent Agent instance from agent spec
   */
  private async createVoltAgentInstance(agentSlug: string): Promise<Agent> {
    return buildRuntimeAgentInstance(
      this.runtimeAgentBuilderContext(agentSlug, this.appConfig),
    );
  }

  private runtimeAgentBuilderContext(
    agentSlug: string,
    appConfig: AppConfig,
    composition?: PluginActivationComposition,
  ) {
    return {
      observeModelContext: (
        observation: import('../types.js').ModelGenerationObservation,
      ) => recordManagedModelContext(this.orchestrationEventStore, observation),
      pullRequestWatchPolicy: this.pullRequestWatchPolicy,
      autopilotActive: (invocation: import('../types.js').InvocationContext) =>
        this.orchestrationService?.isAutopilotActiveFor(
          invocation.sessionId ?? invocation.conversationId ?? '',
        ) === true,
      agentSlug,
      runtimeOwnedStation:
        agentSlug === 'station-voice' && this.runtimeVoiceAgentProvisioned,
      validateProjectTools: (
        slug: string,
        spec: AgentSpec,
        invocation?: import('../types.js').InvocationContext,
        additions: readonly string[] = [],
      ) => {
        // Only a call made during a turn. This also runs while Station builds
        // its agents, and a held Agent must still load so it can be resumed.
        if (invocation) this.assertAgentMayWork(slug);
        const foreground = currentNativeForegroundRelay()?.project;
        const sessionProject = invocation?.sessionId
          ? this.orchestrationEventStore.readConversationProjectSlug(
              invocation.sessionId,
            )
          : undefined;
        const effectiveSlug =
          foreground?.slug ?? sessionProject ?? spec.project;
        const project =
          typeof effectiveSlug === 'string'
            ? this.projectService.getProject(effectiveSlug)
            : undefined;
        if (foreground && foreground.id !== project?.id)
          throw new Error('Project changed.');
        const policy = new ToolLibraryService(
          this.configLoader.getProjectHomeDir(),
        );
        policy.assertAgent(slug, spec, project?.id, additions, project?.name);
      },
      appConfig,
      configLoader: composition
        ? this.configLoader.forPluginActivationComposition(composition)
        : this.configLoader,
      framework: this.framework,
      skillService: this.skillService,
      logger: this.logger,
      serverPort: this.port,
      integrationSecretResolver: this.secretBindingAdministration,
      mcpCustody: this.mcpCustody,
      modelCatalog: this.modelCatalog,
      usageAggregator: this.usageAggregator,
      listProviderConnections: () =>
        this.providerService.listProviderConnections(),
      dispatchEvidenceSource: this.dispatchEvidenceSource(),
      fleetRouting: this.fleetRouting(),
      approvalRegistry: this.approvalRegistry,
      mcpConfigs: this.mcpConfigs,
      retiredMcpConfigs: this.retiredMcpConfigs,
      mcpConnectionStatus: this.mcpConnectionStatus,
      integrationMetadata: this.integrationMetadata,
      toolNameMapping: this.toolNameMapping,
      toolNameReverseMapping: this.toolNameReverseMapping,
      mcpToolProvenanceGeneration: this.mcpToolProvenanceGeneration,
      memoryAdapters: this.memoryAdapters,
      agentFixedTokens: this.agentFixedTokens,
      agentTools: this.agentTools,
      globalToolRegistry: this.globalToolRegistry,
      agentHooksMap: this.agentHooksMap,
      agentSpecs: this.agentSpecs,
      isAgentHooksCurrent: (
        slug: string,
        hooks: ReturnType<typeof createAgentHooks>,
      ) =>
        this.getStableAgentConfigurationRevision() !== null &&
        isSameGeneration(this.agentHooksMap.get(slug), hooks),
      resolveUnattendedGrant: this.resolveUnattendedGrant,
      workItemCapture: new WorkItemCapture(
        this.orchestrationEventStore,
        createEventStoreWorkItemPrincipalLiveness(this.orchestrationEventStore),
      ),
      readGuardianConversation: createGuardianConversationReader(
        this.orchestrationEventStore,
      ),
      guardTools: (tools: any[]) =>
        this.guardAgentGenerationTools(agentSlug, tools),
      replaceTemplateVariables: (text: string, agentName?: string) =>
        this.replaceTemplateVariables(text, agentName),
    };
  }

  /**
   * Live evidence for Dispatch candidate grading (archive#1426): backs
   * `AgentCreationConfig.dispatchEvidenceSource`/`RuntimeContext.dispatchEvidenceSource`
   * with `this.connectionService` so `createConfiguredDispatchModel` grades
   * every candidate off the connection's actual current
   * `ConnectionEvidenceLevel`, instead of a hardcoded constant.
   *
   * Fix round (SF-5): resolves ALL requested connection ids from ONE
   * `listConnections()` discovery pass (which includes health probes),
   * never one pass per connection id — a naive per-id `getConnection()` call
   * would re-run that full discovery once per Dispatch candidate.
   */
  private dispatchEvidenceSource(): DispatchEvidenceSource {
    return {
      modelConnectionFailover: {
        enabled: () =>
          this.providerFailoverEnabled() &&
          !!currentAuthorizedTurnCorrelation(),
        candidates: (primaryId) =>
          this.providerService.resolveModelFailovers(primaryId),
        accepted: (primaryId, { connection, modelId }) => {
          const turn = currentAuthorizedTurnCorrelation();
          if (!turn) return;
          const recorded = this.orchestrationService.publishDurableStationEvent(
            {
              eventId: crypto.randomUUID(),
              createdAt: new Date().toISOString(),
              provider: 'station-agent',
              threadId: turn.sessionId,
              turnId: turn.turnId,
              method: 'runtime.warning',
              severity: 'warning',
              code: 'model_connection_failover',
              message: 'An alternate Model Connection accepted the request.',
              details: {
                primaryId,
                connectionId: connection.id,
                providerType: connection.type,
                modelId,
              },
            },
          );
          if (!recorded)
            this.logger.warn(
              'Model connection failover event could not be stored',
              {
                threadId: turn.sessionId,
                turnId: turn.turnId,
                connectionId: connection.id,
              },
            );
        },
      },
      getConnectionReadinessEvidence: async (connectionIds) => {
        const wanted = new Set(connectionIds);
        const evidence = new Map<string, ConnectionReadinessEvidence>();
        if (wanted.size === 0) return evidence;
        const connections = await this.connectionService.listConnections();
        for (const connection of connections) {
          if (wanted.has(connection.id) && connection.readinessEvidence) {
            evidence.set(connection.id, connection.readinessEvidence);
          }
        }
        return evidence;
      },
      // archive#1430: backs `structured-tools` derivation with the
      // deterministic model-inventory accessor rather than the
      // route-populated cache — see `ConnectionService.getModelToolSurface`.
      getModelToolSurface: (bindings) =>
        this.connectionService.getModelToolSurface(bindings),
    };
  }

  /**
   * Fleet routing wiring (archive#1398): peer candidates plus the
   * local, hash-chained routing-receipt log.
   *
   * Constructed lazily per call rather than cached because a peer credential
   * can be provisioned or revoked at any moment, and a cached candidate
   * source would keep routing to a peer whose credential the operator has
   * already removed. The per-call cost is one small JSON read; the
   * peer-manifest fetches behind it are already TTL-batched by
   * `createTtlCachedCandidateResolver`.
   *
   * `environmentId` comes from this Station's own handshake record — the
   * same identity every peer authenticates against — so a receipt can never
   * disagree with the identity the machine presents.
   */
  private fleetRouting(): DispatchFleetRouting | undefined {
    const environmentId = this.stationEnvironmentId;
    if (!environmentId) return undefined;
    const projectHomeDir = this.configLoader.getProjectHomeDir();
    const receiptLog = new FleetRoutingReceiptLog(projectHomeDir);
    return {
      environmentId,
      resolveCandidates: async () =>
        new FleetCandidateService({
          ...(this.fleetProbes() ? { probes: this.fleetProbes()! } : {}),
          peers: {
            listFleetPeers: () => {
              const store = new PeerCredentialStore(projectHomeDir);
              return store
                .list()
                .map((peer) => store.get(peer.environmentId))
                .filter((peer): peer is NonNullable<typeof peer> => !!peer)
                .map((peer) => ({
                  environmentId: peer.environmentId,
                  apiBase: peer.apiBase,
                  scope: peer.scope,
                  label: peer.label,
                  credential: peer.credential,
                }));
            },
          },
        }).resolve(),
      appendReceipt: (envelope) => receiptLog.append(envelope),
      observer: new FleetDispatchActionOperationObserver(this.actionOperations),
    };
  }

  /**
   * The one long-lived probe cache (archive#1398).
   *
   * `fleetRouting()` rebuilds `FleetCandidateService` on every resolution on
   * purpose (a revoked peer credential must take effect immediately), so the
   * probe service CANNOT live there: a per-call cache would be empty on every
   * look, schedule a probe every window, and never read one back — an
   * unbounded stream of completions against peers that never upgraded a
   * single candidate. It is held here, for the life of the runtime, so
   * `observe()` can actually answer.
   *
   * `undefined` — no probing at all — unless the operator enables the
   * runtime-consumed Feature Preview. Its consumer is bound during runtime
   * composition so the UI can expose it before fleet routing first runs.
   */
  private fleetProbes(): FleetProbeService | undefined {
    return this.fleetConsumerProbesPreview.select({
      enabled: () => {
        this.fleetProbeService ??= new FleetProbeService({
          logger: this.logger,
        });
        return this.fleetProbeService;
      },
      disabled: () => undefined,
    });
  }

  /**
   * The composition-time binding for the fleet routing consumer. Keeping the
   * definition beside the selector it supplies means this preview exists only
   * while this runtime consumer is built into Station.
   */
  private bindFleetConsumerProbesPreview(): void {
    this.fleetConsumerProbesPreview = this.featurePreviews.bind({
      id: 'fleet-consumer-probes',
      label: 'Fleet consumer probes',
      description:
        'Probe a peer-contributed model before routing work to it. This can spend a completion on another Station.',
    });
  }

  /**
   * #3628: the person's coordinator chat. Bound here rather than with the
   * routes because the Session tool grant (the agent resolver and the Claude
   * adapter) is composed in this constructor. Hosted Stations have none.
   */
  private bindCoordinatorSessionPreview(): void {
    if (
      !servesCoordinatorSession({
        hosted: loadHostedTenantRegistryFromEnvironment() !== undefined,
      })
    )
      return;
    this.coordinatorSessionPreview = this.featurePreviews.bind({
      id: 'coordinator-session',
      label: 'Coordinator chat',
      description:
        'Make one chat your personal agent, woken when work you can read needs you, fails or finishes. Each wake is a model call; on an engine with Station tools it acts with your permissions.',
    });
  }

  private coordinatorSessionEnabled(): boolean {
    return (
      this.coordinatorSessionPreview?.select({
        enabled: () => true,
        disabled: () => false,
      }) === true
    );
  }

  /** The in-process Station Control caller records (Claude, Codex, learning). */
  private stationControlRecordSources() {
    return stationControlCallerRecordSources({
      orchestrationService: {
        resolveSessionActingPrincipal: (threadId) =>
          this.orchestrationService.resolveSessionActingPrincipal(threadId),
        delegatedAppearanceOwner: (threadId) =>
          this.orchestrationService.delegatedAppearanceOwner?.(threadId),
        stationControlOwnTaskGrant: (threadId) =>
          this.orchestrationService.stationControlOwnTaskGrant(threadId),
        firstStartedMetadataOfThread: (threadId) =>
          this.orchestrationService.firstStartedMetadataOfThread(threadId),
        isTurnNarrowed: (threadId) =>
          this.orchestrationService.isTurnNarrowed(threadId),
      },
      eventStore: this.orchestrationEventStore,
      getProject: (slug) => this.storageAdapter.getProject(slug),
      coordinatorEnabled: () => this.coordinatorSessionEnabled(),
    });
  }

  /** Whether the Claude adapter adds coordinator tools to this Session. */
  private isClaudeCoordinatorSession(threadId: string): boolean {
    if (!this.coordinatorSessionEnabled()) return false;
    const principal =
      this.orchestrationService?.resolveSessionActingPrincipal(threadId);
    if (!principal || principal.source !== 'session-owner') return false;
    const conversationId =
      this.orchestrationEventStore.conversationForSession(threadId)
        ?.conversationId ?? threadId;
    return (
      this.orchestrationEventStore
        .coordinatorStore()
        .designationForConversation(conversationId)?.actor.userId ===
      principal.id
    );
  }

  private composeProjectCoordination(): ProjectCoordinationRuntime {
    return composeProjectCoordinationRuntime({
      knowledge: this.knowledgeService,
      preview: this.featurePreviews.bind({
        id: 'project-coordination',
        label: 'Project memory, models and usage',
        description:
          'Add the Project memory index to new Sessions, choose coordinator and Task models, and review Project usage.',
      }),
      projectHomeDir: this.configLoader.getProjectHomeDir(),
      getProject: (slug) => {
        try {
          return this.storageAdapter.getProject(slug);
        } catch {
          return undefined;
        }
      },
    });
  }

  /**
   * Chat images from the host, graduated from the `chat-host-images`
   * preview: one setting for every consumer — turn capture and the agent
   * instruction (orchestration), the per-session engine TMPDIR, decided when
   * an engine starts (`session-tmpdir.ts`), and the catalog entry clients
   * released before the graduation, and a chat on this Station seen from
   * another, still read to show stored copies.
   */
  private composeChatHostImagesSetting(): void {
    const setting = new ChatHostImagesSetting({
      readAppConfig: () => this.configLoader.readAppConfigSync(),
      savedPreviewChoice: () =>
        this.featurePreviews.savedChoice(CHAT_HOST_IMAGES_PREVIEW_ID),
      forgetSavedPreviewChoice: () =>
        this.featurePreviews.forgetGraduatedChoice(CHAT_HOST_IMAGES_PREVIEW_ID),
      mutateAppConfig: (mutate) => this.configLoader.mutateAppConfig(mutate),
      logger: this.logger,
    });
    this.chatHostImages = setting;
    this.featurePreviews.keepGraduated({
      id: CHAT_HOST_IMAGES_PREVIEW_ID,
      label: 'Chat images from the host',
      description:
        'Now a Station setting in Settings → Agent runs. This switch can no longer be changed.',
      enabled: () => setting.enabled(),
    });
    installSessionTmpDirPolicy(() => setting.enabled());
  }

  /**
   * #4303: member passkeys for local accounts. One selector, read by the
   * local-account provider on every passkey request and by its descriptor on
   * every sign-in page load. Bound whether or not local accounts are on, so
   * the operator can discover it before enabling either.
   */
  private bindMemberPasskeysPreview(): void {
    this.memberPasskeysPreview = this.featurePreviews.bind({
      id: 'member-passkeys',
      label: 'Member passkeys',
      description:
        'Let invited people using Station accounts create an account, sign in and recover with passkeys at the configured sign-in address.',
    });
  }

  /**
   * #4305: the Settings control for Project sharing with local accounts. It
   * gates the operator route and its section only. Deployment variables and
   * an already committed stored choice keep working when it is off, so
   * turning the preview off never signs invited people out.
   */
  private bindAccountSharingSettingPreview(): void {
    this.accountSharingSettingPreview = this.featurePreviews.bind({
      id: 'project-sharing-setting',
      label: 'Project sharing setting',
      description:
        'Turn on Project sharing with local accounts in Settings → Advanced → System. Applying the change restarts Station.',
    });
  }

  private replaceTemplateVariables(text: string, _agentName?: string): string {
    return replaceRuntimeTemplateVariables(text, this.appConfig);
  }

  /**
   * Switch to a different agent (for CLI usage)
   */
  async switchAgent(targetSlug: string): Promise<Agent> {
    return this.mutateAgentConfiguration(() =>
      switchRuntimeAgent({
        targetSlug,
        activeAgents: this.activeAgents,
        voltAgent: this.voltAgent,
        logger: this.logger,
        createVoltAgentInstance: async (slug) =>
          this.createVoltAgentInstance(slug),
      }),
    );
  }

  private mutateAgentConfiguration<T>(operation: () => Promise<T>): Promise<T> {
    if (this.agentConfigurationMutationsClosed) {
      return Promise.reject(
        new Error('Runtime configuration mutations are closed.'),
      );
    }
    const run = async () => {
      this.agentConfigurationRevision += 1;
      try {
        return await operation();
      } finally {
        this.agentConfigurationRevision += 1;
      }
    };
    return this.serializeAgentConfigurationAccess(run);
  }

  private serializeAgentConfigurationAccess<T>(
    operation: () => Promise<T>,
  ): Promise<T> {
    if (this.agentConfigurationMutationsClosed) {
      return Promise.reject(
        new Error('Runtime configuration operations are closed.'),
      );
    }
    const result = this.agentConfigurationMutationQueue.then(
      operation,
      operation,
    );
    this.agentConfigurationMutationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * Durable agent writes serialize with each other but do not wait behind a
   * slow background runtime rebuild. Runtime reloads fence publication with
   * agentConfigurationPersistenceRevision, so a write that overlaps a reload
   * invalidates that staged generation and queues another reconciliation.
   */
  private serializeAgentConfigurationPersistence<T>(
    operation: () => Promise<T>,
  ): Promise<T> {
    if (this.agentConfigurationMutationsClosed) {
      return Promise.reject(
        new Error('Runtime configuration operations are closed.'),
      );
    }
    const queue = this.agentConfigurationPersistenceQueue ?? Promise.resolve();
    const result = queue.then(operation, operation);
    this.agentConfigurationPersistenceQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * Get an agent by slug
   */
  getAgent(slug: string): Agent | undefined {
    return this.activeAgents.get(slug);
  }

  /**
   * #6019: where the pinned local listener is and which identity it proves,
   * for the readiness line a supervising desktop app reads. Absent while the
   * `pinned-local-host` preview is off or the listener is not up.
   */
  pinnedLocalHostEndpoint(): { tlsPort: number; pin: string } | undefined {
    const listener = pinnedHostListenerFor(this.configLoader);
    const tlsPort = listener.port();
    const pin = listener.pin();
    return tlsPort !== undefined && pin !== undefined
      ? { tlsPort, pin }
      : undefined;
  }

  connectDesktopRestart(drain: () => void): void {
    if (!this.shutdownPromise) this.serverUpdate?.connectDesktop(drain);
  }

  /** Live voice calls; a supervisor drain waits for them to end. */
  activeVoiceSessionCount(): number {
    return this.voiceService?.getActiveCount() ?? 0;
  }

  /**
   * List all loaded agents
   */
  listAgents(): string[] {
    return Array.from(this.activeAgents.keys());
  }

  /**
   * Shutdown the runtime
   */
  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;

    // Reserve the shutdown before stopping producers or waiting for boot.
    let resolveAttempt!: (shutdown: Promise<void>) => void;
    const attempt = new Promise<void>((resolve) => {
      resolveAttempt = resolve;
    }).catch((error) => {
      this.shutdownPromise = null;
      throw error;
    });
    this.shutdownPromise = attempt;
    resolveAttempt(this.runShutdown());
    return attempt;
  }

  private async runShutdown(): Promise<void> {
    this.keepAwake?.stop();
    this.stopWorktreeSizes?.();
    this.stopWorktreeSizes = undefined;
    this.stopConversationTitleGeneration?.();
    this.stopConversationTitleGeneration = undefined;
    this.promptSuggestions?.stop();
    if (this.taskRecordings && !this.taskRecordingsShutdown) {
      this.taskRecordingsShutdown = this.taskRecordings.dispose();
      void this.taskRecordingsShutdown.catch(() => {});
    }
    this.uninstallCatalogAddressPolicy?.();
    this.uninstallCatalogAddressPolicy = undefined;
    sharedUntrustedContentLedger.attachDurableMarks(undefined);
    // Begin broker retirement without delaying ordinary teardown on its I/O.
    // The aggregate cleanup joins it before this home can be released.
    void this.retireSelfHostedBroker();
    this.virtualApplicationLifetime?.abort();
    this.virtualApplication?.stop();
    this.nativeDeviceProofPilot?.close();
    this.nativeDeviceProofPilot = undefined;

    this.searchAdmissionStopped = true;
    this.runtimeSearch?.stop();
    // Settle any pending native-engine adoption window before timers are
    // cleared, so its promise cannot strand on a cleared timeout (archive#1575).
    // Optional-chained: prototype-built test doubles (Object.create) have no
    // constructor-initialized fields, and shutdown must never throw for them.
    this.nativeEngineAdoptionAbort?.abort();
    // Same moment, same reason (station#1586 M2), same optional chaining for
    // prototype-built doubles: the boot-time prerequisite priming must settle
    // rather than outlive the runtime.
    this.enginePrerequisitePrimingAbort?.abort();
    // Nothing connects again; custody closes what is still connecting.
    this.lateToolServersReady = false;
    this.lateToolServers?.connections.stop();
    // Stop an in-flight store probe before waiting for initialization because
    // the probe owns a child process and graceful shutdown ends in process.exit.
    this.stopStoreIntegrityVerification?.();
    // Settle any in-flight initialize() before tearing down — its rejection
    // is expected here (we are shutting down under it) and must not escape
    // as an unhandled rejection attributed to someone else.
    if (this.initializeInFlight) {
      await this.initializeInFlight.catch(() => {});
    }
    this.stopObservingRuntimeConfigurationSources();
    clearTimeout(this.leftOutRetry);
    this.agentConfigurationMutationsClosed = true;
    await this.shutdownAfterConfigurationDrain();
  }

  private retireSelfHostedBroker(): Promise<void> {
    if (this.selfHostedBrokerShutdown) return this.selfHostedBrokerShutdown;
    const broker = this.selfHostedBroker;
    if (!broker) return Promise.resolve();
    try {
      this.selfHostedBrokerShutdown = broker.shutdown().then(() => {
        if (this.selfHostedBroker === broker) this.selfHostedBroker = undefined;
      });
    } catch (error) {
      this.selfHostedBrokerShutdown = Promise.reject(error);
    }
    // Keep failures observable at the aggregate join, never unhandled between
    // starting retirement and finishing the other runtime cleanup.
    void this.selfHostedBrokerShutdown.catch(() => {});
    return this.selfHostedBrokerShutdown;
  }

  private trackTaskLifecycleWrite(
    pending: Set<Promise<void>>,
    operation: () => Promise<void>,
  ): void {
    const task = Promise.resolve()
      .then(operation)
      .catch((error) => {
        this.logger.warn('Task lifecycle write failed', {
          error: errorMessage(error),
        });
      });
    pending.add(task);
    void task.then(
      () => pending.delete(task),
      () => pending.delete(task),
    );
  }

  private retryDeferredTaskWorktreeFinalizations(): void {
    if (this.taskWorktreeRetryAdmissionClosed) return;
    this.trackTaskLifecycleWrite(this.taskWorktreeRetries, () =>
      this.taskGraphService.retryDeferredTaskWorktreeFinalizations(),
    );
  }

  private async drainTaskLifecycleWrites(
    pending: Set<Promise<void>> | undefined,
    deadline: number,
    name: string,
  ): Promise<void> {
    if (!pending?.size) return;
    const settled = await awaitSettlementWithin(
      Promise.allSettled(pending),
      Math.max(0, deadline - performance.now()),
    );
    if (!settled) {
      throw new Error(
        `Station shutdown timed out waiting for ${name}; the Station home lease remains held.`,
      );
    }
  }

  private async settleSessionExitWrites(
    taskLifecycleDeadline: number,
  ): Promise<void> {
    this.stopTaskLifecycleEvents?.();
    this.stopTaskLifecycleEvents = undefined;
    const sessionExitWrites = await Promise.allSettled([
      this.drainTaskLifecycleWrites(
        this.sessionExitFinalizations,
        taskLifecycleDeadline,
        'Session exit finalizations',
      ),
      this.drainTaskLifecycleWrites(
        this.assignmentClaimUpdates,
        taskLifecycleDeadline,
        'assignment claim updates',
      ),
    ]);
    const pendingWriterFailures = sessionExitWrites.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (pendingWriterFailures.length > 0) {
      throw new AggregateError(
        pendingWriterFailures,
        'Runtime shutdown cleanup was incomplete.',
      );
    }
  }

  private async shutdownAfterConfigurationDrain(): Promise<void> {
    this.recordRuntimeLifecycle('stopping');
    this.taskWorktreeRetryAdmissionClosed = true;
    const taskLifecycleDeadline = performance.now() + this.drainGraceMs();
    const [taskWorktreeRetries, configuration] = await Promise.allSettled([
      this.drainTaskLifecycleWrites(
        this.taskWorktreeRetries,
        taskLifecycleDeadline,
        'deferred Task worktree retries',
      ),
      this.drainConfigurationQueues(),
    ]);
    if (taskWorktreeRetries.status === 'rejected')
      throw taskWorktreeRetries.reason;
    if (configuration.status === 'rejected') throw configuration.reason;
    const mcpUiFrameServer = this.mcpUiFrameServer;
    const consentListener = this.consentListener;
    const failures: unknown[] = [];
    try {
      await (this.taskRecordingsShutdown ?? this.taskRecordings?.dispose());
      this.taskRecordings = undefined;
    } catch (error) {
      failures.push(error);
    } finally {
      this.taskRecordingsShutdown = undefined;
    }
    try {
      await this.nativeRelayEnrollment?.close();
      this.nativeRelayEnrollment = undefined;
      this.nativeSurfaceRegistry?.close();
      this.nativeSurfaceRegistry = undefined;
    } catch (error) {
      failures.push(error);
    }
    try {
      this.relayEnrollment?.close();
      this.relayEnrollment = undefined;
    } catch (error) {
      failures.push(error);
    }
    try {
      this.applicationSessions?.close();
      this.applicationSessions = undefined;
    } catch (error) {
      failures.push(error);
    }
    try {
      this.operatorPasskeyRegistry?.close();
      this.operatorPasskeyRegistry = undefined;
      this.operatorPasskeys = undefined;
      this.operatorSessions = undefined;
    } catch (error) {
      failures.push(error);
    }
    try {
      await this.projectRoomRuntime?.close();
      this.projectRoomRuntime = undefined;
      this.projectMembership?.close();
      this.projectMembership = undefined;
    } catch (error) {
      failures.push(error);
    }
    try {
      // #3586: tokens stop reading the account store before it closes.
      // Set only after security initialized, so its device pairing exists.
      if (this.localAccounts)
        this.environmentSecurityService.devicePairing.setAccountDirectory(
          undefined,
        );
      await this.deploymentAuthentication?.service.close();
      this.deploymentAuthentication = undefined;
      this.localAccounts = undefined;
    } catch (error) {
      failures.push(error);
    }
    // Ends beside the teardown below and is joined after all of it: it only
    // reads the Task file and answers nobody any more, so neither the stores
    // nor the home lease wait for a reader that is slow to end.
    const searchRetirement = this.runtimeSearch?.close();
    try {
      await this.browserService?.shutdown();
      this.browserService = undefined;
    } catch (error) {
      failures.push(error);
    }
    try {
      // Sessions first: their producers read the hub the toolchain stops.
      await this.deviceSessions?.dispose();
      this.deviceSessions = undefined;
      await this.agentActivityPublisher?.stop();
      this.agentActivityPublisher = undefined;
      this.notificationDeliveryRouter?.stop();
      this.notificationDeliveryRouter = undefined;
      this.serverUpdate?.stop();
      this.serverUpdate = undefined;
      clearTimeout(this.recoveryWarningTimer);
      this.recoveryWarningTimer = undefined;
    } catch (error) {
      failures.push(error);
    }
    try {
      await this.deviceHosts?.dispose();
      this.deviceHosts = undefined;
    } catch (error) {
      failures.push(error);
    }
    try {
      await this.deviceToolchainService?.shutdown();
      this.deviceToolchainService = undefined;
    } catch (error) {
      failures.push(error);
    }
    try {
      // Last: every producer above (browsers, device sessions) is stopped.
      await this.liveSurfaceRegistry?.dispose();
      this.liveSurfaceRegistry = undefined;
    } catch (error) {
      failures.push(error);
    }
    try {
      await this.discordGatewayService?.stop();
    } catch (error) {
      failures.push(error);
    }
    try {
      await this.lspCodeIntelligence?.pool.close();
    } catch (error) {
      failures.push(error);
    }
    try {
      this.pluginDraftService?.dispose();
      this.pluginDraftService = undefined;
    } catch (error) {
      failures.push(error);
    }
    try {
      // A running engine sign-in owns a child process or a host terminal.
      engineSignIn()?.dispose();
    } catch (error) {
      failures.push(error);
    }
    let sessionExitWritersPending = false;
    try {
      const optionalNetworkShutdownTasks = [
        this.usageTelemetry
          ? {
              name: 'usage telemetry',
              shutdown: (signal: AbortSignal) =>
                this.usageTelemetry?.shutdown(signal),
            }
          : undefined,
        configuredTelemetryShutdownTask(),
      ].filter((task) => task !== undefined);
      await shutdownRuntimeServices({
        logger: this.logger,
        timers: this.timers,
        stopHealthChecks: this.stopHealthChecks,
        schedulerService: this.schedulerService,
        orchestrationService: this.orchestrationService,
        settleSessionExitWrites: async () => {
          try {
            await this.settleSessionExitWrites(taskLifecycleDeadline);
          } catch (error) {
            sessionExitWritersPending = true;
            throw error;
          }
        },
        attachedSessionFollowService: this.attachedSessionFollowService,
        consoleBridgeService: this.consoleBridgeService,
        httpServer: this.httpServer,
        voltAgent: this.voltAgent,
        mcpConfigs: this.mcpConfigs,
        retiredMcpConfigs: this.retiredMcpConfigs,
        mcpCustody: this.mcpCustody,
        activeAgents: this.activeAgents,
        acpBridge: this.acpBridge,
        connectionService: this.connectionService,
        modelCatalog: this.modelCatalog,
        feedbackService: this.feedbackService,
        notificationService: this.notificationService,
        voiceService: this.voiceService,
        mcpUiFrameServer: mcpUiFrameServer
          ? {
              close: async () => {
                await mcpUiFrameServer.close();
                this.mcpUiFrameServer = null;
              },
            }
          : undefined,
        consentListener: consentListener
          ? {
              close: async () => {
                await consentListener.close();
                this.consentListener = null;
                this.consentChannel.markUnavailable(
                  'Station is shutting down.',
                );
              },
            }
          : undefined,
        terminalSessions: this.scopedTerminals.sessions,
        monitoringEmitter: this.monitoringEmitter,
        sshEnvironmentService: this.sshEnvironmentService,
        // Deliberately not handed over (station#1815): this loader is the
        // adoption window's write handle, so it is disposed below, after the
        // window has settled — never in the middle of teardown while a
        // registry write may still be running through it.
        configLoader: undefined,
        optionalNetworkShutdownTasks,
      });
    } catch (error) {
      if (sessionExitWritersPending) {
        if (failures.length === 0) throw error;
        throw new AggregateError(
          [...failures, error],
          'Runtime shutdown cleanup was incomplete.',
        );
      }
      failures.push(error);
    }
    try {
      const subscriptions =
        await this.pluginOperationalEventSubscriptions.close();
      if (subscriptions.kind !== 'closed') {
        failures.push(
          new Error(
            `Plugin operational event subscriptions did not close: ${subscriptions.kind}`,
          ),
        );
      }
    } catch (error) {
      failures.push(error);
    }
    try {
      await disposeRetainedPreparedPluginProviders();
    } catch (error) {
      failures.push(error);
    }
    try {
      await disposeAllPluginPublicServerModules();
    } catch (error) {
      failures.push(error);
    }
    try {
      await this.taskRoomAcceptanceControl?.close();
      this.taskRoomAcceptanceControl = undefined;
    } catch (error) {
      failures.push(error);
    }
    try {
      const roomClose = await this.projectTaskRoomRuntime?.close();
      if (roomClose && roomClose.kind !== 'closed')
        failures.push(
          new Error(
            `Project/Task room runtime did not close: ${roomClose.kind}`,
          ),
        );
      this.projectTaskRoomRuntime = undefined;
    } catch (error) {
      failures.push(error);
    }
    try {
      // Never wired into shutdownRuntimeServices - leaves the orchestration
      // SQLite connection (and its file handle on projectHomeDir) open past
      // shutdown indefinitely. POSIX tolerates deleting a directory with an
      // open file inside it, which hid this; Windows does not.
      const closed = this.orchestrationEventStore.close();
      if (closed.kind !== 'closed')
        throw new Error(
          `Orchestration EventStore did not close: ${closed.kind}`,
        );
    } catch (error) {
      failures.push(error);
    }
    try {
      await this.selfHostedBrokerShutdown;
    } catch (error) {
      failures.push(error);
    }
    // LAST, and only here (station#1815). Everything above is teardown the
    // adoption window cannot affect and which must happen whether or not the
    // window settles — `station stop` SIGKILLs 5 s after SIGTERM, and while
    // this wait sat at the TOP of teardown a stop inside the adoption window
    // meant none of it ran at all. The two steps that DO depend on the window
    // are the two below, so they are the only ones behind the wait.
    //
    // One dependency in the other direction, which an earlier version of this
    // comment claimed away (round-4 verifier): `shutdownRuntimeServices`
    // above CLEARS `this.timers`, the same array the adoption window pushes
    // its inter-attempt timer into. That is a no-op today only because
    // `shutdown()` aborts the window before any of this is reached and the
    // window's own abort listener clears its timer, so the array holds an
    // already-cleared handle. Move or drop that abort and every shutdown
    // burns the whole budget and reports the window as still running.
    if (await this.settleNativeEngineAdoption()) {
      try {
        await this.configLoader.dispose();
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 0) {
        try {
          this.stationHomeRuntimeLease?.release();
        } catch (error) {
          failures.push(error);
        }
      }
    }
    if (searchRetirement && (await searchRetirement).state !== 'closed')
      failures.push(new Error('Task search reader shutdown pending'));
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(
        failures,
        'Runtime shutdown cleanup was incomplete.',
      );
    }
  }

  /**
   * Wait for the aborted native-engine adoption window to finish.
   *
   * True when it did; false when the budget ran out first, which is a
   * DISCLOSED outcome and not a failure. An earlier revision made it one, on
   * the argument that expiry meant a wedged writer. That argument was wrong:
   * the write can legitimately outlast any budget this shutdown can claim
   * (see `NATIVE_ENGINE_ADOPTION_SHUTDOWN_BUDGET_MS`), so reporting expiry as
   * a failure would have made an ordinary contended write exit non-zero —
   * station#1814's shape, on the shutdown path.
   *
   * What expiry costs, exactly: the loader is left open and the home runtime
   * lease is left held, because both are claims this runtime can no longer
   * make. Retention is narrower than the symptom it is often mistaken for.
   * It stops `acquireStationHomeMaintenanceLease` admitting a backup or
   * restore in the seconds before this process exits. It does NOT stop the
   * writer — nothing here can — so a caller that removes this home the moment
   * `shutdown()` resolves can still see the write land on top of it, which is
   * the `ENOENT: rename` from #1791. The lease is a statement about
   * ownership, not a fence around the writer.
   */
  private async settleNativeEngineAdoption(): Promise<boolean> {
    const pending = this.nativeEngineAdoptionSettled;
    if (!pending) return true;
    const budgetMs = this.nativeEngineAdoptionSettleBudgetMs();
    if (await awaitSettlementWithin(pending, budgetMs)) return true;
    this.logger?.warn?.(
      'Native engine adoption was still running when shutdown ran out of ' +
        'time for it; the Station home runtime lease and the configuration ' +
        'loader were left in place because a registry write may still be ' +
        'using them. This is contention or a wedge — from here the two are ' +
        'indistinguishable — and the lease record is reaped by the next ' +
        'lease scan after this process is gone.',
      {
        budgetMs,
        // Which home, on a host running several instances. Both are already
        // resolved by this point; neither is derived here.
        homeDir: this.configLoader?.getProjectHomeDir?.(),
        environmentId: this.stationEnvironmentId ?? undefined,
        leaseOwnerId: this.stationHomeRuntimeLease?.ownerId,
      },
    );
    return false;
  }

  private recordRuntimeLifecycle(phase: 'ready' | 'stopping'): void {
    if (!this.stationEnvironmentId) return;
    const outcome = this.operationalEventPublisher.append(
      createRuntimeLifecycleOperationalEvent({
        phase,
        environmentId: this.stationEnvironmentId,
        version: packageJson.version,
      }),
    );
    if (outcome.kind === 'appended' || outcome.kind === 'duplicate') return;
    try {
      this.logger.warn(
        'Operational runtime lifecycle event was not persisted',
        {
          phase,
          outcome: outcome.kind,
        },
      );
    } catch {
      // Diagnostics are observer-only and cannot change runtime lifecycle.
    }
  }
}
