import type { ACPConfig } from '@kontourai/station-contracts/acp';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type { BuiltinAgentEngineBinding } from '@kontourai/station-contracts/engine-capability-matrix';
import { isAcpFamilyEngine } from '@kontourai/station-contracts/provider';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { tenantExecutionContextFromSession } from '@kontourai/station-contracts/tenancy';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import { Agent, VoltAgent } from '@voltagent/core';
import { FileMemoryAdapter } from '../../adapters/file/memory-adapter.js';
import type { ReviewedTariffConfigurationService } from '../../analytics/reviewed-tariff-config.js';
import type {
  OrchestrationUsageRef,
  UsageAggregator,
} from '../../analytics/usage-aggregator.js';
import {
  BedrockUsagePricingSnapshotCapture,
  type UsagePricingSnapshotCapture,
} from '../../analytics/usage-pricing-snapshot-capture.js';
import {
  type EngineAgentCatalog,
  loadOrCreateAgentRegistry,
  reconcilePluginEngineConnections,
} from '../../domain/agent-registry.js';
import { DEFAULT_SYSTEM_PROMPT } from '../../domain/config-loader.js';
import { readIntegrationInstanceId } from '../../domain/config-loader-storage.js';
import type { FileStorageAdapter } from '../../domain/file-storage-adapter.js';
import type { MonitoringEmitter } from '../../monitoring/emitter.js';
import type { ProviderSessionStartInput } from '../../providers/adapter-shape.js';
import type { AcpAdapterOptions } from '../../providers/adapters/acp-adapter.js';
import {
  AcpAdapter,
  acpConnectionDefaultCwd,
} from '../../providers/adapters/acp-adapter.js';
import type { BedrockAdapter } from '../../providers/adapters/bedrock-adapter.js';
import type { ClaudeAdapter } from '../../providers/adapters/claude-adapter.js';
import type { CodexAdapter } from '../../providers/adapters/codex-adapter.js';
import type { CopilotSdkAdapter } from '../../providers/adapters/copilot-sdk-adapter.js';
import type { MuseAdapter } from '../../providers/adapters/muse-adapter.js';
import type { OllamaAdapter } from '../../providers/adapters/ollama-adapter.js';
import { OpenCodeAdapter } from '../../providers/adapters/opencode-adapter.js';
import {
  createRegistryAwareHasAgent,
  StationAgentAdapter,
} from '../../providers/adapters/station-agent-adapter.js';
import { hasBedrockConnection } from '../../providers/llm/bedrock-credentials.js';
import { BedrockLLMProvider } from '../../providers/llm/bedrock-llm-provider.js';
import {
  BedrockModelCatalog,
  PROVIDER_SILENT_AFTER_MS,
} from '../../providers/llm/bedrock-models.js';
import {
  isBedrockRegionId,
  resolveBedrockRegion,
} from '../../providers/llm/bedrock-region.js';
import { BuiltinACPConnectionRegistryProvider } from '../../providers/llm/defaults.js';
import { resolveRegistrySource } from '../../providers/registries/default-registry.js';
import { JsonManifestRegistryProvider } from '../../providers/registries/json-manifest-registry.js';
import { registerManifestRegistryProvider } from '../../providers/registries/register-manifest-registry.js';
import {
  createProviderAdapterRegistry,
  listProviders,
  registerACPConnectionRegistryProvider,
  registerProviderAdapters,
  registerSkillRegistryProvider,
} from '../../providers/registries/registry.js';
import type { AttachedSessionSource } from '../../providers/sessions/attached-session-source.js';
import { selectCredentialFromSettings } from '../../routes/connections/app-home.js';
import type { ExternalSessionHistoryRouteDeps } from '../../routes/external-session-history.js';
import {
  attachVoiceWebSocket,
  pinnedVoiceUpgrade,
} from '../../routes/operations/voice.js';
import { allowedAddressStoreFor } from '../../security/allowed-addresses.js';
import { loadConfinedNetworkPlan } from '../../security/confinement/confinement-provider.js';
import {
  createRuntimeNativeForkReadAdmissionDomain,
  type NativeForkReadAdmissionDomain,
} from '../../security/native-fork-read-admission.js';
import { RuntimeAuthFailureLimiter } from '../../security/runtime-request-security.js';
import { stationOriginPolicy } from '../../security/station-browser-origins.js';
import type { ACPManager } from '../../services/acp/acp-bridge.js';
import { getAgentPolicyService } from '../../services/agents/agent-policy-service.js';
import { publicIdentityAgentSetView } from '../../services/agents/runtime-agent-identity.js';
import { ApprovalGuardianService } from '../../services/approvals/approval-guardian.js';
import type { ApprovalRegistry } from '../../services/approvals/approval-registry.js';
import { createGuardianConversationReader } from '../../services/approvals/guardian-conversation.js';
import { TurnPatchComments } from '../../services/checkpoints/turn-patch-comments.js';
import { lanDiscoveryFor } from '../../services/connections/lan-discovery.js';
import { lanListenersFor } from '../../services/connections/lan-listener.js';
import { pinnedHostListenerFor } from '../../services/connections/pinned-host-listener.js';
import { ConsoleBridgeService } from '../../services/evidence/console-bridge-service.js';
import { configurePlatformMutationGate } from '../../services/evidence/platform-mutation-gate.js';
import { VeritasReadinessService } from '../../services/evidence/veritas-readiness-service.js';
import { WorkflowSidecarService } from '../../services/evidence/workflow-sidecar-service.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import type { FeedbackService } from '../../services/feedback/feedback-service.js';
import { FlowRunService } from '../../services/flow/flow-run-service.js';
import { mayGoByNumber } from '../../services/identity/chat-of-number.js';
import {
  isOperatorOwner,
  ownerIsAsked,
  registerOperatorOwnerSource,
} from '../../services/identity/operator-owner.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import {
  createEnvironmentRuntimeResourcePostureProbe,
  type RuntimeResourcePostureProbe,
} from '../../services/infra/resource-posture.js';
import { enforcedWorkloadLimits } from '../../services/infra/workload-resources.js';
import { createAdoptedChildExecutionBindingResolver } from '../../services/orchestration/adopted-child-execution-binding.js';
import {
  AttachedSessionFollowService,
  attachedSessionsOutsideProjectsEnabled,
  resolveAttachedProjectRoots,
} from '../../services/orchestration/attached-session-follow-service.js';
import type { CredentialProfileRecoveryAdapter } from '../../services/orchestration/credential-recovery-module.js';
import { EventBus } from '../../services/orchestration/event-bus.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import type { ExternalSessionHistorySettingsStore } from '../../services/orchestration/external-session-history-settings.js';
import type { MCPToolProvenanceGeneration } from '../../services/orchestration/mcp-tool-provenance.js';
import {
  type InterruptedTurnMemoryAdapter,
  OrchestrationService,
} from '../../services/orchestration/orchestration-service.js';
import {
  builtinStationAgentSpec,
  createSessionAgentResolver,
} from '../../services/orchestration/session-agent-resolution.js';
import type {
  RegistryTrustPolicyApplication,
  RegistryTrustPolicyAuthority,
} from '../../services/plugins/registry-trust-policy.js';
import { createProjectChatDefaultsService } from '../../services/projects/project-chat-defaults.js';
import { ProjectResourceResolver } from '../../services/projects/project-resource-resolver.js';
import { observeCwdShadow } from '../../services/projects/project-resource-shadow.js';
import type { ProjectSessionContextSource } from '../../services/projects/project-session-context-source.js';
import { createProjectSessionDirectoryResolver } from '../../services/projects/project-session-directory.js';
import { resolveProjectWorkspacePath } from '../../services/projects/project-workspace-path.js';
import { GitHubPullRequestProvider } from '../../services/pull-requests/github-pull-request-provider.js';
import { GitLabPullRequestProvider } from '../../services/pull-requests/gitlab-pull-request-provider.js';
import { NativeDeclaredPullRequestResolver } from '../../services/pull-requests/native-declared-pull-request-resolver.js';
import type { IntegrationSecretResolver } from '../../services/secrets/secret-binding-administration.js';
import type { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import { registerObservableGauges } from '../../telemetry/metrics.js';
import { applyConfiguredLogLevel, type Logger } from '../../utils/logger.js';
import type { VoiceSessionService } from '../../voice/voice-session.js';
import type { AgentHooksDeps } from '../agents/agent-hooks.js';
import { stationAgentRuntimeOwner } from '../agents/durable-agent-owner.js';
import { configureDurableAgentRecovery } from '../agents/durable-agent-recovery.js';
import { createFeedbackAnalyzer } from '../agents/feedback-analysis-agent.js';
import type { StagedPreToolPolicyEvaluator } from '../agents/pre-tool-policy.js';
import { initializeRuntimeAgents } from '../agents/runtime-agent-registry.js';
import {
  bootstrapRuntimeDefaultAgent,
  materializeBuiltinIntegrations,
} from '../agents/runtime-default-agent.js';
import { recordManagedModelContext } from '../context-efficiency-runtime.js';
import type { RuntimeEventLog } from '../conversation/runtime-event-log.js';
import { safeSanitizeUIBlockEventProvenance } from '../conversation/ui-block-provenance.js';
import { withPrivateOrchestrationAdapter } from '../frameworks/orchestration-adapter-registry.js';
import type { StrandsFramework } from '../frameworks/strands-adapter.js';
import { VoltAgentFramework } from '../frameworks/voltagent-adapter.js';
import * as MCPManager from '../mcp/mcp-manager.js';
import {
  coordinatorGeneration,
  mintStationControlMcpHeaderAuth,
  revokeStationControlMcpToken,
} from '../mcp/station-control-mcp-token.js';
import type { ToolServerConnectionStatus } from '../mcp/tool-server-connections.js';
import { NATIVE_OUTPUT_DECLARATION_TOOL } from '../native-output-declaration.js';
import { loadRuntimePluginAssets } from '../plugins/runtime-plugin-assets.js';
import {
  createRuntimeFrameworkModel,
  resolveDefaultManagedModelHint,
} from '../plugins/runtime-provider-resolution.js';
import { SC_AUTO_APPROVED_TOOLS } from '../tools/runtime-control-tools.js';
import type { IAgentFramework } from '../types.js';
import {
  createEventStoreWorkItemPrincipalLiveness,
  WorkItemCapture,
} from '../work-item-capture.js';
import { acpResumeCursorSupport } from './acp-resume-cursor-support.js';
import { composeAgentExecutionConfigLoader } from './agent-execution-config-loader.js';
import {
  scheduleRuntimeEngineSpawnTmpReaping,
  scheduleRuntimePluginUpdateCheck,
  startRuntimeACPConnections,
} from './runtime-background-tasks.js';
import { withStationShutdownOwnership } from './runtime-signal-ownership.js';
import {
  checkOllamaAvailability,
  prepareRuntimeStartup,
} from './runtime-startup.js';
import {
  isHostedTenantExecutionRequired,
  loadHostedTenantRegistryFromEnvironment,
} from './runtime-tenant-context.js';
import { composeStationHttpApp } from './station-http-composition.js';
import {
  type StationHttpServer,
  stationHttpServer,
} from './station-http-server.js';
import { bootProgress } from './supervisor-link.js';
import { installManagedVoltAgentObservability } from './voltagent-observability.js';

type RuntimeFramework = VoltAgentFramework | StrandsFramework;

export interface InitializeRuntimeDeps {
  repositoryAcquisitions?: Pick<
    import('../../services/projects/repository-acquisition-service.js').RepositoryAcquisitionService,
    'reconcileInterrupted'
  >;
  finishProjectCreations?: () => Promise<void>;
  getReviewedTariffConfiguration?: () =>
    | ReviewedTariffConfigurationService
    | undefined;
  validateProjectTools?: (
    slug: string,
    spec: AgentSpec,
    input: ProviderSessionStartInput,
  ) => Promise<void>;
  resolveProjectToolServers?: (
    input: import('@kontourai/station-contracts/provider').ProviderSessionStartInput,
  ) => Promise<readonly string[]>;
  pluginGatewaySource?: (
    slug: string,
    id: string,
  ) => Promise<
    | import('../../services/plugins/plugin-tool-gateway.js').PluginGatewaySource
    | undefined
  >;
  resolvePluginGateways?: import('../../services/plugins/plugin-tool-gateway.js').ResolvePluginGateways;
  /** `codex-bound-browser-device-tools` Feature Preview, read per Session start. */
  codexBoundToolsEnabled?: () => boolean;
  /** #2376 slice 3: `CodexAdapter.toolFamiliesAdmitted`, read per Session start. */
  codexToolFamiliesAdmitted?: (
    threadId: string,
    eligible?: boolean,
  ) => Promise<boolean>;
  /**
   * #2377 slice D: the station-control caller records for Station's own
   * engine, read lazily per call (`StationAgentAdapter`).
   */
  stationControlCallerRecords?: () =>
    | import('../mcp/station-control-caller.js').StationControlCallerRecordResolver
    | undefined;
  attachedSessionSources?: AttachedSessionSource[];
  /** Absent on hosted Stations, which serve no third-party history. */
  externalSessionHistorySettings?: ExternalSessionHistorySettingsStore;
  port: number;
  host?: string;
  logger: Logger;
  eventBus: EventBus;
  approvalRegistry: ApprovalRegistry;
  environmentSecurityService: Pick<
    EnvironmentSecurityService,
    | 'verifyCredential'
    | 'authorizeCredential'
    | 'resolveGrantedScope'
    // #3586: the voice WebSocket refuses account-bound devices and tokens.
    | 'identifyDevice'
    | 'canSharePersonalConversation'
    | 'accessState'
    | 'personalConversationOwnerIds'
    | 'deviceHoldsFullAccess'
    | 'onlyOwnersSoFar'
    // #3429: this Station's Environment, which a continued attached
    // conversation records as its execution binding.
    | 'readExistingRecord'
    // #2377 slice D: the voice socket's credential resolves to its person.
    | 'verifyOperatorCredential'
    | 'credentialLocality'
    | 'credentialHasOwnerStanding'
    // RD-2: every stored-owner comparison asks the operator's devices.
    | 'isOperatorOwnedPrincipalId'
    | 'devicePairing'
  >;
  timers: NodeJS.Timeout[];
  configLoader: {
    loadAppConfig: () => Promise<AppConfig>;
    loadPluginOverrides: () => Promise<Record<string, unknown>>;
    loadACPConfig: () => Promise<unknown>;
    getProjectHomeDir: () => string;
    loadIntegration: (id: string) => Promise<ToolDef>;
    /** archive#895 wave A: resolve an on-disk agent's spec for session-agent capability resolution. */
    loadAgent: (slug: string) => Promise<AgentSpec>;
    /** archive#3063: boot-time built-in integration materialization. */
    saveIntegration: (id: string, def: ToolDef) => Promise<void>;
    hasIntegration: (id: string) => Promise<boolean>;
    /** Agent-record enumeration for boot-time engine adoption. */
    listAgents: EngineAgentCatalog['listAgents'];
    mutateAgent: (slug: string, updater: (current: any) => any) => Promise<any>;
  };
  storageAdapter: FileStorageAdapter;
  skillService: {
    listSkillExperiences?: import('../../services/orchestration/skill-experience-runtime.js').SkillExperienceSource['listSkillExperiences'];
    withSkillExperience?: import('../../services/orchestration/skill-experience-runtime.js').SkillExperienceSource['withSkillExperience'];
    enableExperienceExecution?: () => void;
    discoverSkills: (...args: any[]) => Promise<void>;
    /** archive#895 wave A: resolve a skill id to its installed on-disk directory. */
    getSkill: (
      id: string,
      bindings?: AgentSpec['skillBindings'],
    ) => Promise<{ path?: string }>;
  };
  feedbackService: FeedbackService;
  voiceService: VoiceSessionService;
  acpBridge: ACPManager;
  /**
   * archive#1194 (epic archive#1191, slice B): resolves the built-in default
   * agent's engine binding from the LIVE ready-connections list — optional
   * so installations/tests that don't wire it see no behavior change
   * (`undefined` binding == Station's own engine, byte-identical).
   */
  resolveBuiltinEngineBinding?: (
    appConfig: AppConfig,
  ) => Promise<BuiltinAgentEngineBinding | null>;
  /** Reconcile the built-in role after background ACP readiness settles. */
  onACPConnectionsReady?: () => void | Promise<void>;
  orchestrationEventStore: EventStore;
  /** Chat images from the host, read at each consuming branch by orchestration. */
  hostImagesEnabled?: () => boolean;
  promptSuggestionsEnabled?: () => boolean;
  /** #3628: absent on a hosted Station, where no chat is a coordinator. */
  coordinatorSessionPreview?: FeaturePreviewSelector;
  /** #6067: default orchestration tools; absent on a hosted Station. */
  stationDefaultToolsPreview?: FeaturePreviewSelector;
  stationAgentPromptPolicy?: ConstructorParameters<
    typeof VoltAgentFramework
  >[0];
  /** #5062/#5065: the Project brief and memory every new Session starts from. */
  projectSessionContext?: ProjectSessionContextSource;
  personMayReadProject?: (principalId: string, projectSlug: string) => boolean;
  taskReadByOthers?: (taskId: string) => boolean;
  /** #5068: a Project's coordinator effort, while its preview is on. */
  projectCoordinatorEffort?: (projectSlug: string) => string | undefined;
  /**
   * `opencode-native-engine`: whether new chats on an OpenCode connection
   * run on the `opencode` engine, and whether it may use OpenCode 2's own
   * server. Read at every claim, start, resume and server spawn.
   */
  openCodeNativeEnginePreview?: FeaturePreviewSelector;
  durableAgentPreview?: FeaturePreviewSelector;
  credentialProfileRecoveryAdapter?: CredentialProfileRecoveryAdapter;
  usageAggregator?: UsageAggregator;
  /** archive#3245: lifetime analytics' read of the orchestration substrate. */
  orchestrationUsageRef?: OrchestrationUsageRef;
  monitoringEmitter?: MonitoringEmitter;
  activeAgents: Map<string, Agent>;
  agentMetadataMap: Map<string, unknown>;
  memoryAdapters: Map<string, unknown>;
  agentTools: Map<string, unknown>;
  agentSpecs: Map<string, AgentSpec>;
  mcpConfigs: Map<string, unknown>;
  mcpCustody: import('@kontourai/station-shared/mcp').MCPLocalConnectionCustody;
  /** Start connecting every Agent's tool servers, before any is built. */
  beginToolServers?: (appConfig: AppConfig) => Promise<unknown>;
  mcpConnectionStatus: Map<string, ToolServerConnectionStatus>;
  integrationMetadata: Map<
    string,
    { type: string; transport?: string; toolCount?: number }
  >;
  toolNameMapping: Map<string, unknown>;
  toolNameReverseMapping: Map<string, string>;
  mcpToolProvenanceGeneration: MCPToolProvenanceGeneration;
  /** archive#1834: hook-construction inputs for the default agent's tool gate. */
  agentFixedTokens?: Map<
    string,
    { systemPromptTokens: number; mcpServerTokens: number }
  >;
  agentHooksMap?: Map<string, unknown>;
  /** Shared bootstrap resolver for exact unattended-tool grants. */
  resolveUnattendedGrant?: AgentHooksDeps['resolveUnattendedGrant'];
  integrationSecretResolver?: IntegrationSecretResolver;
  resolveAcpPreToolPolicy?: (
    input: ProviderSessionStartInput,
  ) => Promise<StagedPreToolPolicyEvaluator | undefined>;
  /** Whether an external session's own Agent changed after its policy was bound. */
  preToolPolicyReplaced?: (threadId: string) => Promise<boolean>;
  /** #3994: an ACP agent's terminals as command terminal sessions. */
  acpAgentTerminals?: AcpAdapterOptions['agentTerminals'];
  modelCatalog?: BedrockModelCatalog;
  framework?: RuntimeFramework;
  voltAgent?: VoltAgent;
  eventLog: RuntimeEventLog;
  bedrockAdapter: BedrockAdapter;
  claudeAdapter: ClaudeAdapter;
  codexAdapter: CodexAdapter;
  museAdapter: MuseAdapter;
  copilotSdkAdapter: CopilotSdkAdapter;
  ollamaAdapter: OllamaAdapter;
  createVoltAgentInstance: (slug: string) => Promise<Agent>;
  configureRoutes: (
    app: any,
    externalSessionHistory?: ExternalSessionHistoryRouteDeps,
  ) => void;
  captureAgentConfigurationRevisions?: () => {
    provider: number;
    appConfig: number;
    selectedPackageFingerprint?: string;
  };
  registryTrustPolicyAuthority?: RegistryTrustPolicyAuthority;
  onAgentConfigurationReady?: (revisions: {
    provider: number;
    appConfig: number;
    selectedPackageFingerprint?: string;
  }) => void;
  guardDefaultAgentTools?: (tools: any[]) => any[];
  /** An Agent (`default` is the Assistant) could not be built. */
  agentLeftOut?: (slug: string, error: unknown) => void;
  replaceTemplateVariables: (text: string, agentName?: string) => string;
  createDefaultSkillRegistryProvider: () => Promise<unknown>;
  runStartupMigrations: (projectHomeDir: string) => Promise<void>;
  startHealthChecks: () => Promise<void>;
  /**
   * Invoked as soon as `appConfig`/`framework`/`modelCatalog` are resolved —
   * *before* `initializeRuntimeAgents()` or `new VoltAgent(...)` run. Lets
   * `StationRuntime` assign its own fields early so closures bound at
   * construction time (e.g. `createVoltAgentInstance`, `configureRoutes`)
   * never observe them as `undefined` mid-initialize (archive#208).
   */
  onCoreConfigReady: (core: {
    appConfig: AppConfig;
    framework: IAgentFramework;
    modelCatalog: BedrockModelCatalog;
  }) => void;
  /** Transfers cleanup custody before initialization can subscribe or fail. */
  onOrchestrationServiceCreated?: (service: OrchestrationService) => void;
  /** Publishes services captured by route registration before the HTTP server mounts routes. */
  onRouteServicesReady: (services: {
    orchestrationService: OrchestrationService;
    nativeForkStoredReadBinder?: NativeForkReadAdmissionDomain['bindAtConversationMount'];
    usageAggregator?: UsageAggregator;
  }) => void | Promise<void>;
  onVoltAgentCreated: (voltAgent: VoltAgent) => void;
  /**
   * Transfers stop custody of Station's API server before it starts, so a
   * later initialization failure (or shutdown) closes its listeners.
   */
  onHttpServerCreated?: (server: StationHttpServer) => void;
}

interface InitializeRuntimeResult {
  nativeForkStoredReadBinder: NativeForkReadAdmissionDomain['bindAtConversationMount'];
  registryPolicyApplication?: RegistryTrustPolicyApplication;
  appConfig: AppConfig;
  framework: RuntimeFramework;
  orchestrationService: OrchestrationService;
  resourcePosture: RuntimeResourcePostureProbe;
  attachedSessionFollowService: AttachedSessionFollowService;
  consoleBridgeService: ConsoleBridgeService;
  modelCatalog: BedrockModelCatalog;
  usageAggregator?: UsageAggregator;
  voltAgent: VoltAgent;
  voiceWsAttached: boolean;
}

/**
 * Starts boot-time background work whose lifetime must not depend on ACP
 * readiness. Keep this as the runtime-initialize seam: ACP config or registry
 * failures are detached and logged by `startRuntimeACPConnections`, while the
 * engine-spawn reaper is armed synchronously for every boot.
 */
export function initializeRuntimeBackgroundTasks(
  deps: Pick<
    InitializeRuntimeDeps,
    'timers' | 'logger' | 'configLoader' | 'acpBridge' | 'onACPConnectionsReady'
  >,
): void {
  const { timers, logger, configLoader, acpBridge, onACPConnectionsReady } =
    deps;

  scheduleRuntimeEngineSpawnTmpReaping({ timers, logger });
  startRuntimeACPConnections({
    loadACPConfig: async () => (await configLoader.loadACPConfig()) as any,
    loadRegisteredRuntimeConnectionIds: async () => {
      const registry = await loadOrCreateAgentRegistry(configLoader as any);
      return new Set(registry.engineConnections.map(({ id }) => String(id)));
    },
    loadACPSwitchOn: async () =>
      (await configLoader.loadAppConfig()).agentConnections?.acp?.enabled !==
      false,
    acpBridge,
    logger,
    onReady: onACPConnectionsReady,
  });
}

export async function initializeRuntime(
  deps: InitializeRuntimeDeps,
): Promise<InitializeRuntimeResult> {
  const {
    port,
    host,
    logger,
    eventBus,
    approvalRegistry,
    timers,
    configLoader,
    storageAdapter,
    skillService,
    feedbackService,
    voiceService,
    acpBridge,
    orchestrationEventStore,
    usageAggregator,
    orchestrationUsageRef,
    monitoringEmitter,
    activeAgents,
    agentMetadataMap,
    memoryAdapters,
    agentTools,
    mcpConfigs,
    mcpConnectionStatus,
    integrationMetadata,
    toolNameMapping,
    toolNameReverseMapping,
    eventLog,
    bedrockAdapter,
    claudeAdapter,
    codexAdapter,
    museAdapter,
    copilotSdkAdapter,
    ollamaAdapter,
    createVoltAgentInstance,
    configureRoutes,
    replaceTemplateVariables,
    createDefaultSkillRegistryProvider,
    runStartupMigrations,
    startHealthChecks,
    onCoreConfigReady,
    onRouteServicesReady,
    onVoltAgentCreated,
    onHttpServerCreated,
  } = deps;

  logger.debug('Initializing Station Runtime...');

  const appConfig = await configLoader.loadAppConfig();
  // The orchestration service starts before the model catalog is composed.
  // Keep this tiny forwarding seam stable, then install the real catalog
  // authority below before adapter streams can emit usage events.
  let usagePricingSnapshotCapture: UsagePricingSnapshotCapture | undefined;
  // The persisted `runtime` setting is the only runtime selector (#3909).
  const runtime = appConfig.runtime || 'voltagent';
  const framework: RuntimeFramework =
    runtime === 'strands'
      ? new (
          await import('../frameworks/strands-adapter.js')
        ).StrandsFramework()
      : new VoltAgentFramework(deps.stationAgentPromptPolicy);

  logger.info('App config loaded', {
    region: appConfig.region,
    model: appConfig.defaultModel,
    runtime,
  });

  applyConfiguredLogLevel(appConfig.logLevel, logger);

  const getAcpConnections = async () =>
    ((await configLoader.loadACPConfig()) as ACPConfig).connections;
  const acpAdapterOptions = {
    onChatStart: (id, failure) => acpBridge.recordChatStart(id, failure),
    logger,
    resolveToolServer: (id) =>
      configLoader.loadIntegration(id).catch(() => null),
    resolvePluginGateways: deps.resolvePluginGateways,
    resolvePreToolPolicy: deps.resolveAcpPreToolPolicy,
    agentTerminals: deps.acpAgentTerminals,
    // archive#1684: the wire-safe substitution for the built-in
    // station-control server on the ACP channel (see
    // acp-mcp-passthrough.ts's header comment). Same per-session,
    // 12-hour-TTL, station-control-scoped token the Codex closure in
    // station-runtime.ts mints — differing only in the channel it is
    // carried on: the URL is built WITHOUT a token
    // (`buildStationControlMcpHeaderUrl`) because the credential rides an
    // `Authorization: Bearer` header instead. `port` is this instance's
    // actually-bound port, the same value the station-control MCP route is
    // served on. The adapter calls this only after its own live
    // `mcpCapabilities.http` gate says yes.
    //
    // The mint itself is `mintStationControlMcpHeaderAuth` rather than an
    // inline body (review fix): an inline closure here was the one
    // production site for the per-session/revocable/bounded-TTL properties
    // and no test could reach it.
    mintStationControlMcpAuth: (
      threadId,
      tenantExecutionContext,
      generation,
      allowedTools,
    ) => {
      const conversationId =
        orchestrationEventStore.conversationForSession(threadId)
          ?.conversationId ?? threadId;
      return mintStationControlMcpHeaderAuth(
        port,
        threadId,
        tenantExecutionContext,
        'station-control',
        generation !== undefined,
        generation === undefined
          ? undefined
          : () => coordinatorGeneration(conversationId) === generation,
        // #6067: the default orchestration set's bound.
        allowedTools,
      );
    },
    mintStationKnowledgeMcpAuth: (
      threadId,
      tenantExecutionContext,
      generation,
    ) => {
      const conversationId =
        orchestrationEventStore.conversationForSession(threadId)
          ?.conversationId ?? threadId;
      return mintStationControlMcpHeaderAuth(
        port,
        threadId,
        tenantExecutionContext,
        'station-knowledge',
        generation !== undefined,
        generation === undefined
          ? undefined
          : () => coordinatorGeneration(conversationId) === generation,
      );
    },
    revokeStationControlMcpAuth: (threadId: string, serverId) =>
      revokeStationControlMcpToken(threadId, serverId),
  } satisfies Omit<AcpAdapterOptions, 'getConnections'>;
  const acpAdapter = new AcpAdapter({
    ...acpAdapterOptions,
    getConnections: getAcpConnections,
  });
  // Always registered: a chat that started on `opencode` keeps it after the
  // preview is turned off, and then runs over ACP (ruling R2). The preview
  // decides which provider a new OpenCode chat gets (`claimsAcpConnection`)
  // and whether OpenCode 2's own server may run.
  const openCodeAdapter = new OpenCodeAdapter({
    getConnections: getAcpConnections,
    acp: acpAdapterOptions,
    nativeEnabled: () =>
      deps.openCodeNativeEnginePreview?.select({
        enabled: () => true,
        disabled: () => false,
      }) === true,
  });
  let stationAgentsReady = false;
  let releaseResumes!: () => void;
  const usageLimitResumeReady = new Promise<void>((resolve) => {
    releaseResumes = resolve;
  });
  const durableOwner = stationAgentRuntimeOwner(
    configLoader.getProjectHomeDir(),
  );
  const stationAgentAdapter = StationAgentAdapter.forLocalRuntime(port, {
    durable: {
      enabled: durableOwner.enabled,
      owns: durableOwner.owns,
      snapshot: (threadId, turnId) => {
        const value = durableOwner.read(threadId, turnId);
        return value && { ...value.turn, settledAt: value.settledAt };
      },
      frame: durableOwner.readFrame,
      approval: (threadId, turnId, id) =>
        durableOwner
          .approvals(threadId, turnId)
          .find((value) => value.id === id),
      approvals: durableOwner.approvals,
      publish: (event) =>
        orchestrationService.publishDurableStationEvent(event),
      cancel: (threadId, turnId) => durableOwner.cancel(threadId, turnId),
      pause: () => durableOwner.pause(),
      activeTurn: (threadId) =>
        durableOwner
          .list()
          .find(
            (value) =>
              value.state === 'running' &&
              value.spec.key.conversationId === threadId,
          )?.spec.key.invocationId,
      retained: (threadId) =>
        durableOwner
          .list()
          .some((value) => value.spec.key.conversationId === threadId),
    },
    // archive#1049: the active set alone under-recognizes agents the real
    // chat route can still report on (a persisted agent whose model failed
    // to resolve at registration is "known" to /chat, which returns a
    // specific 409 — not "unknown"). This is a strict widening (accept-more,
    // never accept-less), so it is safe for BOTH paths that reach this gate:
    // managed chat (which runs through orchestration unconditionally, ADR
    // 0014) AND the `delegateTask` Station-agent branch (provider
    // 'station-agent').
    // archive#1992: the active set keys the built-in default agent under the
    // internal runtime key 'default' (runtime-default-agent.ts), while every
    // caller reaching this gate uses the public slug 'station' — and the
    // registry-declared default agent has no persisted file for the loader
    // fallback to find. View the set through public identity so 'station'
    // resolves; the reserved internal key stays unrecognized.
    hasAgent: createRegistryAwareHasAgent(
      publicIdentityAgentSetView(activeAgents),
      (agentId) => configLoader.loadAgent(agentId),
    ),
    isAgentRegistryReady: () => stationAgentsReady,
    approvalRegistry,
    eventBus,
    ...(deps.stationControlCallerRecords
      ? { stationControlCallerRecords: deps.stationControlCallerRecords }
      : {}),
  });
  // `copilotSdkAdapter` is always registered; it selects the
  // `copilot-sdk-engine` preview at every entry point that starts work
  // (copilot-sdk-adapter.ts).
  registerProviderAdapters(
    [
      claudeAdapter,
      codexAdapter,
      museAdapter,
      copilotSdkAdapter,
      acpAdapter,
      openCodeAdapter,
      stationAgentAdapter,
    ],
    { builtin: true, source: 'station-core' },
  );
  registerACPConnectionRegistryProvider(
    new BuiltinACPConnectionRegistryProvider(),
    'core',
    true,
  );

  const flowRunService = new FlowRunService();
  const hostedTenantRegistry = loadHostedTenantRegistryFromEnvironment();
  const publicAdapterRegistry = createProviderAdapterRegistry();
  const coordinatorEnabled = () =>
    deps.coordinatorSessionPreview?.select({
      enabled: () => true,
      disabled: () => false,
    }) === true;
  // archive#895 wave A: resolve per-agent capability delivery (ACP tool servers,
  // Claude skills) into a session's ResolvedAgentDefinition before dispatch.
  // Fail-open closures, mirroring the ClaudeAdapter skills wiring above:
  // an unknown agent/tool-server/skill degrades to "not resolved", never a
  // session-start failure.
  const loadSessionAgentSpec = (slug: string) =>
    configLoader.loadAgent(slug).catch(() => null);
  // #6067: read at each start and each resolution, never cached.
  const stationDefaultToolsEnabled = () =>
    deps.stationDefaultToolsPreview?.select({
      enabled: () => true,
      disabled: () => false,
    }) === true;
  const resolveSessionAgent = createSessionAgentResolver({
    stationDefaultToolsEnabled,
    validateProjectTools: deps.validateProjectTools,
    resolveProjectToolServers: deps.resolveProjectToolServers,
    pluginGatewaySource: deps.pluginGatewaySource,
    codexBoundToolsEnabled: deps.codexBoundToolsEnabled,
    codexToolFamiliesAdmitted: deps.codexToolFamiliesAdmitted,
    loadAgentSpec: loadSessionAgentSpec,
    toolServerInstanceId: (id) =>
      readIntegrationInstanceId(configLoader.getProjectHomeDir(), id),
    resolveToolServer: (id) =>
      configLoader.loadIntegration(id).catch(() => null),
    resolveSkillDir: async (id, bindings) => {
      try {
        const skill = await skillService.getSkill(id, bindings);
        return skill.path || null;
      } catch {
        return null;
      }
    },
    logger,
    // #3628: read at each Session start, so a designation reaches the
    // coordinator's next Session (and a successor Session of it).
    isCoordinatorSession: (threadId) => {
      if (!coordinatorEnabled()) return false;
      try {
        const conversationId =
          orchestrationEventStore.conversationForSession(threadId)
            ?.conversationId ?? threadId;
        return (
          orchestrationEventStore
            .coordinatorStore()
            .designationForConversation(conversationId) !== undefined
        );
      } catch {
        return false;
      }
    },
    coordinatorGenerationForSession: (threadId) =>
      coordinatorGeneration(
        orchestrationEventStore.conversationForSession(threadId)
          ?.conversationId ?? threadId,
      ),
  });
  // archive#1745: the `providerRegistrationSettled` barrier that used to be
  // built here is gone. Plugin-contributed adapters still do not exist in
  // `publicAdapterRegistry` until `loadRuntimePluginAssets` (below) has run,
  // several awaits AFTER `orchestrationService.initialize()` — but nothing
  // now takes an irreversible action on that registry read. The orphan
  // question is projected at read time and carried on the wire as
  // `OrchestrationSessionSummary.answerability` (ADR 0012), so a late-
  // registering plugin's sessions simply read as answerable again on the
  // next read, with no ordering for anyone to get wrong and no repair to
  // run. The barrier's incidental blast radius went with it:
  // `recoveryCoordinator.reconcile()` is no longer delayed behind plugin
  // asset loading it never depended on.
  const adoptionLedger = orchestrationEventStore.createAdoptionLedger();
  // The same probe owns foreground engine admission, scheduler admission, and
  // the system-status projection. The observation is diagnostics-only;
  // orchestration retains this controller solely for its engine-start lease.
  const resourcePosture = createEnvironmentRuntimeResourcePostureProbe();
  // Private owner point-read seam for native declared PR outputs. It is
  // intentionally distinct from the public Pull Requests route, whose
  // context resolver requires a pushed branch/base for interactive actions.
  const nativeDeclaredPullRequestResolver =
    new NativeDeclaredPullRequestResolver({
      providers: () => [
        new GitHubPullRequestProvider(),
        new GitLabPullRequestProvider(),
      ],
    });
  // #2540: idle-engine parking. A non-negative integer overrides the
  // threshold in milliseconds; `0` turns parking off.
  const idleSessionParkAfterMs = parseNonNegativeIntegerEnv(
    process.env.STATION_IDLE_SESSION_PARK_AFTER_MS,
  );
  const nativeForkStoredReadDomain = createRuntimeNativeForkReadAdmissionDomain(
    deps.environmentSecurityService,
  );
  const turnPatchComments = new TurnPatchComments(
    configLoader.getProjectHomeDir(),
  );
  // RD-2: what one of the operator's devices made stays the operator's;
  // every stored-owner comparison asks this one source. Personal only: a
  // hosted Station has no operator's devices.
  registerOperatorOwnerSource(
    hostedTenantRegistry
      ? undefined
      : {
          isOperatorOwned: (principalId) =>
            deps.environmentSecurityService.isOperatorOwnedPrincipalId(
              principalId,
            ),
          isOpen: (principalId) =>
            deps.environmentSecurityService.devicePairing.isOpenPrincipalId(
              principalId,
            ),
          isAnothers: (principalId) =>
            deps.environmentSecurityService.devicePairing.isAnothersPrincipalId(
              principalId,
            ),
          operatorOwnedIds: () =>
            deps.environmentSecurityService.devicePairing.operatorOwnedPrincipalIds(),
          isStationConnection: (deviceId) =>
            deps.environmentSecurityService.devicePairing.isStationConnection(
              deviceId,
            ),
        },
  );
  const chatFiles = new FileMemoryAdapter({
    projectHomeDir: configLoader.getProjectHomeDir(),
  });
  const orchestrationService = new OrchestrationService({
    // For a run for someone who is not the owner: an Agent on Station's own
    // engine reaches the computer when it has any loaded tool besides the
    // output declaration every Agent carries; not loaded cannot be told.
    agentReachesComputer: (agentSlug) => {
      const tools = agentTools.get(agentSlug);
      if (!Array.isArray(tools)) return undefined;
      return tools.some(
        (tool) =>
          (tool as { name?: unknown } | undefined)?.name !==
          NATIVE_OUTPUT_DECLARATION_TOOL,
      );
    },
    chatOfNumber: (conversationId, personId) =>
      mayGoByNumber(chatFiles, conversationId, personId),
    deleteSessionPatchComments: (scope) =>
      turnPatchComments.deleteSession(scope),
    recoverDurableTurn: (input) => durableOwner.recover(input),
    durableTurnGoesOn: (threadId, turnId) =>
      durableOwner.goesOn(threadId, turnId),
    accessState: (principalId) =>
      deps.environmentSecurityService.accessState(principalId),
    ...(deps.preToolPolicyReplaced
      ? { preToolPolicyReplaced: deps.preToolPolicyReplaced }
      : {}),
    nativeForkStoredReadVerifier: nativeForkStoredReadDomain.verifyForService,
    promptSuggestionsEnabled: deps.promptSuggestionsEnabled,
    ...(deps.hostImagesEnabled
      ? { hostImagesEnabled: deps.hostImagesEnabled }
      : {}),
    ...(deps.projectSessionContext
      ? { projectSessionContext: deps.projectSessionContext }
      : {}),
    ...(deps.personMayReadProject
      ? { personMayReadProject: deps.personMayReadProject }
      : {}),
    ...(deps.taskReadByOthers
      ? { taskReadByOthers: deps.taskReadByOthers }
      : {}),
    ...(deps.projectCoordinatorEffort
      ? { projectCoordinatorEffort: deps.projectCoordinatorEffort }
      : {}),
    ...(idleSessionParkAfterMs !== undefined ? { idleSessionParkAfterMs } : {}),
    // #1796: revoking a device's full access re-confines the sessions its
    // grant unconfined, from their next turn.
    isFullAccessGrantorCurrent: (deviceId) =>
      deps.environmentSecurityService.deviceHoldsFullAccess(deviceId),
    unnamedFullAccessIsOwners: () =>
      deps.environmentSecurityService.onlyOwnersSoFar(),
    // #4769: read at each start that requires confinement, so a changed
    // policy applies from the next such start.
    confinedNetworkPolicy: () =>
      loadConfinedNetworkPlan(() => configLoader.loadAppConfig()),
    // Bedrock and Ollama are Station-engine model-provider implementations,
    // not public engine connections. Keep them available for dispatch without
    // publishing them through the registry that feeds New Chat inventory.
    adapterRegistry: withPrivateOrchestrationAdapter(publicAdapterRegistry, [
      bedrockAdapter,
      ollamaAdapter,
    ]),
    eventBus,
    eventStore: orchestrationEventStore,
    // The budget an engine is told about is the one its scope enforces.
    workloadEngineLimits: (sessionId) => enforcedWorkloadLimits(sessionId),
    pricingSnapshotCapture: {
      capture: async (input) => {
        const reviewed = deps.getReviewedTariffConfiguration?.();
        if (reviewed) {
          const snapshot = await reviewed.capture(input);
          if (snapshot && deps.getReviewedTariffConfiguration?.() === reviewed)
            return snapshot;
        }
        return usagePricingSnapshotCapture?.capture(input);
      },
    },
    turnDeduplicator: orchestrationEventStore.createTurnDeduplicator(),
    // #764: a user-requested continuation of a stopped ACP conversation must
    // know BEFORE the child start whether the connection's observed
    // initialize handshake advertised `loadSession`; without it the resume
    // cursor path is a start the ACP adapter must fail-closed (A3), leaving
    // a durable reservation the supervision read then has to look through.
    // `undefined` (no handshake evidence, or a non-ACP provider) keeps the
    // cursor path — the adapter's own ruling stays authoritative there.
    // #764: derivation extracted (and unit-tested) in
    // acp-resume-cursor-support.ts — keyed on the observed handshake, not on
    // the presence of capabilities.
    resumeCursorSupport: acpResumeCursorSupport(acpBridge),
    // #3290: an ACP thread has an approval knob only on a connection whose
    // approval rules Station sets at launch.
    acpApprovalControl: (connectionId) =>
      acpBridge.approvalControl(connectionId),
    isAcpConnectionConfigured: async (connectionId) =>
      (await getAcpConnections()).some(
        (connection) => connection.id === connectionId,
      ),
    adoptionLedger,
    credentialProfileRecoveryAdapter: deps.credentialProfileRecoveryAdapter,
    requireTenantExecutionContext: isHostedTenantExecutionRequired,
    validateRecoveredTenantExecutionContext: (context) => {
      if (!hostedTenantRegistry) return context;
      if (
        !context ||
        !hostedTenantRegistry.tenants.some(
          (tenant) => tenant.id === context.tenantId,
        )
      ) {
        return undefined;
      }
      return tenantExecutionContextFromSession(context);
    },
    personalConversationAccess: {
      canRead: (requesterId, ownerId) =>
        deps.environmentSecurityService.canSharePersonalConversation(
          requesterId,
          ownerId,
        ),
      ownerIds: (requesterId) =>
        deps.environmentSecurityService.personalConversationOwnerIds(
          requesterId,
        ),
      ownedByOperator: isOperatorOwner,
      ownerIsAsked,
    },
    flowRunService,
    resourcePosture,
    listProjects: () => storageAdapter.listProjects(),
    readCurrentEnvironmentId: async () =>
      (await deps.environmentSecurityService.readExistingRecord())
        .environmentId,
    // #3429: a continued attached conversation runs as its engine's own
    // Agent on this Station's Environment, so the dock can open it.
    resolveAdoptedChildExecutionBinding:
      createAdoptedChildExecutionBindingResolver({
        configLoader,
        readEnvironmentId: async () =>
          (await deps.environmentSecurityService.readExistingRecord())
            .environmentId,
      }),
    // #2873: where an ACP connection would start a session that has no
    // directory of its own, read from the same config the adapter reads, so
    // a scoped dispatch is decided on the directory it will run in.
    resolveConnectionDefaultCwd: async (provider, connectionId) => {
      if (!isAcpFamilyEngine(provider)) return undefined;
      const connection = (
        (await configLoader.loadACPConfig()) as ACPConfig
      ).connections.find((candidate) => candidate.id === connectionId);
      return connection ? acpConnectionDefaultCwd(connection) : undefined;
    },
    readAddedEngineName: async (connectionId) =>
      ((await configLoader.loadACPConfig()) as ACPConfig).connections.find(
        (candidate) => candidate.id === connectionId,
      )?.name,
    resolveProjectSessionDirectory: createProjectSessionDirectoryResolver(
      configLoader.getProjectHomeDir(),
      storageAdapter,
    ),
    readProjectParallelWriterPolicy: async (slug) => {
      const policies = (await configLoader.loadAppConfig())
        .projectParallelWriterPolicies;
      return policies && Object.hasOwn(policies, slug)
        ? policies[slug]
        : undefined;
    },
    // #2144 slice 2. Loaded per call, not captured: the operator's edit to
    // this Station's default applies to the next chat, not the next restart.
    resolveStationDefaultWorkspaceIsolation: async () =>
      (await configLoader.loadAppConfig()).defaultWorkspaceIsolation,
    // #2409: what a Default approval pick resolves to on the server. Loaded
    // per call for the same reason as the workspace default above.
    resolveStationDefaultApprovalMode: async () =>
      (await configLoader.loadAppConfig()).defaultApprovalMode,
    // #4389: where a new chat with no Project runs; loaded per call too.
    resolveNoProjectChatFolder: async () =>
      (await configLoader.loadAppConfig()).noProjectChatFolder,
    // A Project's new-chat approval layer and its last-used record, over the
    // same Project store and home the project routes read.
    projectChatDefaults: createProjectChatDefaultsService(
      configLoader.getProjectHomeDir(),
      storageAdapter,
    ),
    usageLimitResumeReady,
    // #3157: read when a usage-limit resume is armed and when it is due.
    resolveUsageLimitAutoResume: async () =>
      (await configLoader.loadAppConfig()).usageLimitAutoResume,
    nativeDeclaredPullRequestResolver,
    // archive#1501: shadow `resolveProjectResource` against the
    // session-cwd seam over REAL traffic before slice 3c flips it. Dispatched
    // and discarded on purpose — `observeCwdShadow` never resolves, rejects,
    // or delays a session start (project-resource-shadow.ts decision 1).
    observeCwdShadow: (sample) => {
      observeCwdShadow(sample, {
        logger,
        // The seam reads THIS home's project store; so must the shadow.
        homeDir: configLoader.getProjectHomeDir(),
      }).catch(() => {
        // `observeCwdShadow` already swallows the resolution's own failures;
        // this catches the observer machinery itself (a metric or logger
        // throw) so a shadow can never surface as an unhandled rejection.
      });
    },
    veritasReadinessService: new VeritasReadinessService(),
    agentPolicyService: getAgentPolicyService(logger),
    workflowSidecarService: new WorkflowSidecarService({ logger }),
    resolveSessionAgent,
    coordinatorEnabled,
    stationDefaultToolsEnabled,
    coordinatorGenerationForSession: (threadId) =>
      coordinatorGeneration(
        orchestrationEventStore.conversationForSession(threadId)
          ?.conversationId ?? threadId,
      ),
    loadAgentPresentation: async (slug) => {
      const spec =
        (await loadSessionAgentSpec(slug)) ?? builtinStationAgentSpec(slug);
      return spec
        ? { name: spec.name, ...(spec.icon ? { icon: spec.icon } : {}) }
        : undefined;
    },
    // archive#2959: per-agent turn-stall window override. Unlike
    // `resolveSessionAgent` above, applies to every provider — not gated by
    // `sessionDeliveryChannels`/`ENGINE_CAPABILITY_MATRICES`.
    loadAgentExecutionConfig: composeAgentExecutionConfigLoader(configLoader),
    // What a session on an engine connection would be given, from the same
    // saved settings its environment is built from: the active saved account
    // (the registry the resolver reads) and, for the default account, the
    // namespace it runs in. Read per call, never captured.
    readCredentialSelection: async (connectionId) =>
      selectCredentialFromSettings(
        connectionId,
        (await configLoader.loadAppConfig()).agentConnections?.[connectionId],
      ),
    monitoringEmitter,
    // archive#4080: the interrupted-turn consumer's ONLY use of this
    // map is the narrow `InterruptedTurnMemoryAdapter` seam — see
    // `OrchestrationServiceOptions.memoryAdapters`'s doc for why
    // orchestration accepts it structurally rather than typed as
    // `FileMemoryAdapter`. `FileMemoryAdapter` implements every member of
    // that seam (`addMessage`/`getMessages`/`getConversation`), so this cast
    // is a narrowing, not a fabrication.
    memoryAdapters: memoryAdapters as unknown as Map<
      string,
      InterruptedTurnMemoryAdapter
    >,
    logger,
  });
  deps.onOrchestrationServiceCreated?.(orchestrationService);
  if (
    deps.skillService.withSkillExperience &&
    deps.skillService.listSkillExperiences &&
    orchestrationService.registerSkillExperienceSource({
      listSkillExperiences: () => deps.skillService.listSkillExperiences!(),
      withSkillExperience: (identity, effect, permission) =>
        deps.skillService.withSkillExperience!(identity, effect, permission),
    })
  )
    deps.skillService.enableExperienceExecution?.();

  if (deps.durableAgentPreview)
    configureDurableAgentRecovery({
      owner: durableOwner,
      adapter: stationAgentAdapter,
      orchestration: orchestrationService,
      preview: deps.durableAgentPreview,
      conversationIdentity: (sessionId) =>
        orchestrationEventStore.conversationForSession(sessionId)
          ?.conversationId ?? sessionId,
      approvalRegistry,
      agentHooks: deps.agentHooksMap,
      agentSpecs: deps.agentSpecs,
      toolNameMapping,
      logger,
    });
  orchestrationService.initialize();

  // archive#1501, seam S5 (`docs/design/portable-project-identity.md`
  // §2.2.1): where the attached-session reverse map's candidate roots come
  // from. The archive#1462 tie-break itself is untouched, and
  // `resolveAttachedProjectRoots` (which owns the never-drop-a-candidate rule
  // and carries its rationale) is the only thing this wiring decides.
  const attachedProjectResourceResolver = new ProjectResourceResolver({
    homeDir: configLoader.getProjectHomeDir(),
  });
  const archiveSettings = deps.externalSessionHistorySettings;
  const attachedSessionFollowService = new AttachedSessionFollowService({
    sources: deps.attachedSessionSources ?? [],
    adapterRegistry: publicAdapterRegistry,
    eventStore: orchestrationEventStore,
    adoptionLedger,
    eventBus,
    logger,
    invalidateSessionOwner: (threadId) =>
      orchestrationService.invalidateSessionOwner(threadId),
    canBindNewAttachedSubject: (threadId) =>
      orchestrationService.canBindNewAttachedSubject(threadId),
    listProjects: () => storageAdapter.listProjects(),
    // #3386: the operator's "Conversations outside projects" setting.
    outsideProjectsEnabled: () =>
      attachedSessionsOutsideProjectsEnabled(() =>
        configLoader.loadAppConfig(),
      ),
    resolveProjectRoots: () =>
      resolveAttachedProjectRoots(storageAdapter.listProjects(), (slug) =>
        resolveProjectWorkspacePath(slug, {
          resolver: attachedProjectResourceResolver,
        }),
      ),
  });

  // Platform-mutation gate (S3 item 4): mutating station-control tool calls
  // in a policy-opted workspace are audited (canonical `platform.mutation`
  // events + Flow evidence when a gated run is active) and profile-gated.
  // Non-opted workspaces see zero behavior change.
  configurePlatformMutationGate({
    policyService: getAgentPolicyService(logger),
    flowRunService,
    emitEvent: (event) => {
      // archive#1399 fix round 2, B3 (writer-inventory ratchet): a
      // `platform.mutation` event's own construction never sets
      // `method: 'tool.completed'`, so this is a no-op today — routed
      // through the safe sanitizer anyway so every `appendEvent`/
      // `appendEventIfAbsent` call site in the tree is uniformly covered,
      // with no per-file exemption for the writer-inventory test to keep
      // correct as this closure evolves.
      const sanitized = safeSanitizeUIBlockEventProvenance(
        event,
        (message, meta) => logger.warn(message, meta),
      );
      orchestrationEventStore.appendEvent(sanitized);
      // Emit what was stored (docs/design/event-content-spill.md).
      eventBus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
        event:
          orchestrationEventStore.storedLiveEvent(
            sanitized.threadId,
            sanitized.eventId,
          ) ?? sanitized,
      });
    },
    logger,
  });

  // Console bridge (S4 item 1): when configured via STATION_CONSOLE_HUB_URL
  // and/or STATION_CONSOLE_FILE_SINK, Station's canonical session/run events
  // are derived into deterministic `kontour.console.event` records and
  // delivered to the Kontour Console hub and/or workspace `.kontour/events/`
  // files. Off by default (start() is a no-op without config); fail-soft —
  // Console being down never affects sessions. Retained (not fire-and-forget)
  // and returned below so `shutdownRuntimeServices` can `stop()` it (review
  // fix, HIGH, archive#1093 Part B fix round) — its coalescing worker now
  // owns a real timer that must be disposed on shutdown, not just abandoned.
  const consoleBridgeService = new ConsoleBridgeService({
    eventBus,
    eventStore: orchestrationEventStore,
    logger,
  });
  consoleBridgeService.start();

  // Falls back to the bundled starter manifest when nothing is configured, so a
  // fresh install can browse and install working examples without first being
  // told to point at a registry.
  const registrySource = resolveRegistrySource(appConfig.registryUrl);
  if (registrySource) {
    const registryProvider = new JsonManifestRegistryProvider(
      registrySource.source,
      configLoader.getProjectHomeDir(),
      undefined,
      logger,
      { bundled: registrySource.origin === 'bundled' },
    );
    registerManifestRegistryProvider(registryProvider);
    logger.info('JSON manifest registry configured', {
      url: registrySource.source,
      origin: registrySource.origin,
    });
  }

  // archive#1557: the catalogue and the LLM provider must use the region the
  // chat turn will use, resolved once (`providers/llm/bedrock-region.ts`).
  const bedrockRegionResolution = resolveBedrockRegion({
    configRegion: appConfig.region,
    env: process.env,
  });
  // A malformed AWS_REGION is discarded by the resolver, but a malformed
  // STORED region is not — silently dropping a setting the user saved is its
  // own dishonesty, so it reaches `BedrockModelCatalog`, whose constructor
  // throws. That throw names neither the field nor where the value came from,
  // which turns a one-character typo in a hand-edited config into an
  // unexplained failure to start (round-3 review, L8). Fail with the fact.
  if (!isBedrockRegionId(bedrockRegionResolution.region)) {
    throw new Error(
      `Station cannot start: the AWS region "${bedrockRegionResolution.region}" is not a valid region id. ` +
        `It came from ${
          bedrockRegionResolution.source === 'config'
            ? 'the "region" setting in your Station config'
            : `the ${bedrockRegionResolution.envVar} environment variable`
        }. Expected a form like "us-east-1".`,
    );
  }
  const bedrockRegion = bedrockRegionResolution.region;
  const modelCatalog = new BedrockModelCatalog(bedrockRegion);
  usagePricingSnapshotCapture = new BedrockUsagePricingSnapshotCapture(
    modelCatalog,
    bedrockRegion,
  );
  bedrockAdapter.configureLaunchability({
    modelCatalog,
    llm: new BedrockLLMProvider({ region: bedrockRegion }),
    isSetUp: () =>
      hasBedrockConnection(storageAdapter.listProviderConnections()),
  });
  logger.debug('Bedrock model catalog initialized');

  bootProgress('apps');
  await loadRuntimePluginAssets({
    packageMcpJournal:
      orchestrationEventStore.createPackageMcpAdmissionJournal(),
    logger,
    projectHomeDir: configLoader.getProjectHomeDir(),
    loadPluginOverrides: () => configLoader.loadPluginOverrides(),
  });

  // Plugin/native Adapter identity exists only after the asset composition

  // archive#208: hand appConfig/framework/modelCatalog to StationRuntime immediately —
  // initializeRuntimeAgents() (below) and new VoltAgent(...)/configureRoutes()
  // both need them mid-flight, through closures bound at StationRuntime
  // construction time, well before initializeRuntime() itself returns.
  onCoreConfigReady({ appConfig, framework, modelCatalog });

  bootProgress('projects', { limitMs: 5 * 60_000 });
  const nextUsageAggregator = await prepareRuntimeStartup({
    projectHomeDir: configLoader.getProjectHomeDir(),
    appConfig,
    storageAdapter,
    configLoader,
    skillService,
    logger,
    timers,
    createUsageAggregator: usageAggregator ? () => usageAggregator : undefined,
    orchestrationUsageRef,
    runStartupMigrations,
    repositoryAcquisitions: deps.repositoryAcquisitions,
    finishProjectCreations: deps.finishProjectCreations,
    checkOllamaAvailability:
      process.env.STATION_E2E_FIRST_RUN === '1'
        ? async () => false
        : checkOllamaAvailability,
    registerSkillRegistryProvider,
    createDefaultSkillRegistryProvider,
  });

  // The HTTP server mounts routes when it starts. Publish every service that
  // configureRoutes captures before then.
  await onRouteServicesReady({
    orchestrationService,
    nativeForkStoredReadBinder:
      nativeForkStoredReadDomain.bindAtConversationMount,
    usageAggregator: nextUsageAggregator,
  });

  // archive#3063: the ONE unconditional materialization of the built-in
  // integration files (`station-control`, `station-docs`) per process
  // lifetime — at boot, before the first agent construction resolves either
  // id. The persisted shape is instance-independent (no dist path, no port —
  // see `createRuntimeSelfIntegration`), so on a converged home the
  // byte-identical save skip makes this a zero-write no-op, and a home
  // carrying the pre-#3063 identity-baked files is rewritten once to the
  // stable form. Reload paths (`bootstrapRuntimeDefaultAgent`) deliberately
  // never rewrite an existing file — a reload that mutates its own watched
  // inputs is the archive#1588/#3063 reload-loop anti-pattern.
  await materializeBuiltinIntegrations(deps.configLoader);

  // Asks no engine, so none can hold Station up. One nobody has chosen yet is
  // found, and recorded, once Station is open.
  const builtinEngineBinding =
    await deps.resolveBuiltinEngineBinding?.(appConfig);
  const registryPolicyApplication =
    await deps.registryTrustPolicyAuthority?.captureApplication();
  const configurationBefore = deps.captureAgentConfigurationRevisions?.();
  // #4521: before the first agent exists, which would otherwise build
  // VoltAgent's remote-exporting default for itself.
  const managedVoltAgentObservability = installManagedVoltAgentObservability();
  bootProgress('agents');
  await deps.beginToolServers?.(appConfig);
  // The start waits only briefly for a provider that does not answer. The
  // request goes on, and Agents left out are built when it is answered.
  const usualWait = modelCatalog.answerWithinMs;
  modelCatalog.answerWithinMs = PROVIDER_SILENT_AFTER_MS;
  const agents = await initializeRuntimeAgents({
    configLoader: deps.configLoader as any,
    logger,
    bootstrapDefaultAgent: async () =>
      (await bootstrapRuntimeDefaultAgent({
        observeModelContext: (observation) =>
          recordManagedModelContext(orchestrationEventStore, observation),
        appConfig,
        builtinEngineBinding,
        configLoader: deps.configLoader as any,
        framework,
        logger,
        usageAggregator: nextUsageAggregator,
        defaultSystemPrompt: DEFAULT_SYSTEM_PROMPT,
        autoApproveTools: SC_AUTO_APPROVED_TOOLS,
        replaceTemplateVariables,
        resolveDefaultModelHint: () =>
          resolveDefaultManagedModelHint(
            appConfig,
            storageAdapter.listProviderConnections(),
          ),
        createModel: async (spec) =>
          createRuntimeFrameworkModel(spec, {
            framework,
            appConfig,
            projectHomeDir: configLoader.getProjectHomeDir(),
            modelCatalog,
            listProviderConnections: () =>
              storageAdapter.listProviderConnections(),
          }),
        loadAgentTools: async (slug, spec, provenanceGeneration) =>
          MCPManager.loadAgentTools(
            slug,
            spec,
            deps.configLoader as any,
            mcpConfigs as any,
            mcpConnectionStatus,
            integrationMetadata,
            toolNameMapping as any,
            toolNameReverseMapping,
            logger,
            port,
            provenanceGeneration!,
            deps.integrationSecretResolver,
            deps.mcpCustody,
            true,
          ),
        guardTools: deps.guardDefaultAgentTools,
        activeAgents: activeAgents as any,
        agentTools: agentTools as any,
        memoryAdapters: memoryAdapters as any,
        agentMetadataMap: agentMetadataMap as any,
        toolNameMapping: toolNameMapping as any,
        mcpToolProvenanceGeneration: deps.mcpToolProvenanceGeneration,
        agentFixedTokens: deps.agentFixedTokens,
        agentHooksMap: deps.agentHooksMap as any,
        workItemCapture: new WorkItemCapture(
          orchestrationEventStore,
          createEventStoreWorkItemPrincipalLiveness(orchestrationEventStore),
        ),
        resolveUnattendedGrant: deps.resolveUnattendedGrant,
        // archive#1834: the same guardian composition
        // runtime-agent-builder gives every persisted agent.
        approvalGuardian: new ApprovalGuardianService({
          appConfig,
          framework,
          listProviderConnections: () =>
            storageAdapter.listProviderConnections(),
          logger,
          modelCatalog,
          projectHomeDir: configLoader.getProjectHomeDir(),
          readConversation: createGuardianConversationReader(
            orchestrationEventStore,
          ),
        }),
      }).catch((error: unknown) => {
        // Chats and every other Agent work without it, so Station starts.
        if (!deps.agentLeftOut) throw error;
        logger.error('Failed to load agent', { agent: 'station', error });
        deps.agentLeftOut('default', error);
        return {};
      })) as Record<string, Agent>,
    createVoltAgentInstance,
    agentLeftOut: deps.agentLeftOut,
    activeAgents: activeAgents as any,
    agentMetadataMap: agentMetadataMap as any,
  });
  modelCatalog.answerWithinMs = usualWait;
  const configurationAfter = deps.captureAgentConfigurationRevisions?.();
  if (
    configurationBefore &&
    configurationAfter &&
    (configurationBefore.provider !== configurationAfter.provider ||
      configurationBefore.appConfig !== configurationAfter.appConfig ||
      configurationBefore.selectedPackageFingerprint !==
        configurationAfter.selectedPackageFingerprint)
  ) {
    throw new Error(
      'Runtime configuration changed while startup agents were being constructed.',
    );
  }
  if (configurationBefore) {
    deps.onAgentConfigurationReady?.(configurationBefore);
  }
  stationAgentsReady = true;

  const discovery = lanDiscoveryFor(configLoader);
  const lanListeners = lanListenersFor(configLoader);
  await lanListeners.configure(appConfig);
  await discovery.configure(appConfig);
  // #6654: Station owns its HTTP app and server. VoltAgent runs agent turns
  // only; it mounts no route and never starts or stops this server.
  const httpServer = stationHttpServer(
    {
      port,
      ...(host ? { hostname: host } : {}),
      configure: (app) =>
        composeStationHttpApp(app, (routes) =>
          configureRoutes(
            routes,
            archiveSettings
              ? {
                  follow: attachedSessionFollowService,
                  settings: archiveSettings,
                }
              : undefined,
          ),
        ),
    },
    undefined,
    discovery,
    lanListeners,
    pinnedHostListenerFor(configLoader),
  );

  const voltAgent = withStationShutdownOwnership(
    () =>
      new VoltAgent({
        agents,
        logger: logger as any,
        ...(managedVoltAgentObservability
          ? { observability: managedVoltAgentObservability }
          : {}),
      }),
  );
  onVoltAgentCreated(voltAgent);
  await voltAgent.ready;
  if (voltAgent.initError) throw voltAgent.initError;
  onHttpServerCreated?.(httpServer);
  bootProgress('opening-the-page');
  await httpServer.start();

  registerObservableGauges({
    activeAgents: () => activeAgents.size,
    mcpConnections: () => mcpConnectionStatus.size,
  });

  await eventLog.loadRecentEvents();
  await startHealthChecks();

  // #2377 slice D: Station's own utility work, on the default agent's model
  // with no tools (it acts for no person, so it has no station-control caller).
  feedbackService.setOwnersChat(
    (conversationId) =>
      (!orchestrationService.sessionHasNamedOwner(conversationId) ||
        isOperatorOwner(
          orchestrationService.sessionRecordedOwnerId(conversationId),
        )) &&
      !orchestrationService.ownerWritesInSomebodyElses(
        conversationId,
        LOCAL_OPERATOR_PRINCIPAL_ID,
      ),
  );
  feedbackService.setAnalyzeCallback(
    createFeedbackAnalyzer({
      framework,
      resolveSpec: () =>
        deps.agentSpecs.get('default') ?? deps.agentSpecs.values().next().value,
      createModel: (spec) =>
        createRuntimeFrameworkModel(spec, {
          framework,
          appConfig,
          projectHomeDir: configLoader.getProjectHomeDir(),
          modelCatalog,
          listProviderConnections: () =>
            storageAdapter.listProviderConnections(),
        }),
    }),
  );
  feedbackService.start();

  // Plugin-contributed ACP entries are durable identities before any probe;
  // readiness can change later but never manufactures/removes a default.
  await reconcilePluginEngineConnections(
    configLoader as any,
    listProviders('acpConnections').flatMap((entry: any) =>
      (entry.provider.getConnections?.() ?? []).map((connection: any) => ({
        id: connection.id,
        plugin: entry.source,
      })),
    ),
  );
  initializeRuntimeBackgroundTasks({
    timers,
    logger,
    configLoader,
    acpBridge,
    onACPConnectionsReady: deps.onACPConnectionsReady,
  });

  scheduleRuntimePluginUpdateCheck({
    timers,
    projectHomeDir: configLoader.getProjectHomeDir(),
    eventBus,
    logger,
  });

  // Bind the dedicated listener only after every awaited initialization step
  // succeeds, so a rejected startup cannot strand the global voice-port guard.
  attachVoiceWebSocket(port + 2, voiceService, host, {
    // Who may, and who it is: decided by the request that fetched the ticket
    // (`voiceTicketFor` in runtime-routes.ts).
    redeemTicket: (ticket) => voiceService.tickets.redeem(ticket)?.principal,
    limiter: new RuntimeAuthFailureLimiter(),
    // Station's own origins decide the loopback socket, and the operator's
    // added addresses are read from the same store the HTTP gate reads, so a
    // page on one is refused at the upgrade for a loopback or an off-host
    // peer alike, and an address added later applies at once.
    browserOrigins: stationOriginPolicy({
      port,
      host,
      pairingOnly: () =>
        allowedAddressStoreFor(configLoader.getProjectHomeDir()).origins(),
    }),
    audit: (record) => logger.warn('Voice authentication denied', record),
  });
  // #6019: the Station app on the pinned local listener reaches voice there.
  pinnedHostListenerFor(configLoader).setVoiceUpgrade(
    pinnedVoiceUpgrade(voiceService),
  );
  // Keep external history scans off the initial readiness path (archive#1997).
  attachedSessionFollowService.start(5_000);
  logger.debug('Station Runtime initialized', { port });
  // An overdue turn can start an engine. Only release it once startup has
  // finished loading Agents and every awaited initialization step succeeded.
  releaseResumes();

  return {
    registryPolicyApplication,
    nativeForkStoredReadBinder:
      nativeForkStoredReadDomain.bindAtConversationMount,
    appConfig,
    framework,
    orchestrationService,
    resourcePosture,
    attachedSessionFollowService,
    consoleBridgeService,
    modelCatalog,
    usageAggregator: nextUsageAggregator,
    voltAgent,
    voiceWsAttached: true,
  };
}

function parseNonNegativeIntegerEnv(
  value: string | undefined,
): number | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}
