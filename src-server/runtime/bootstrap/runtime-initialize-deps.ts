import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type { BuiltinAgentEngineBinding } from '@kontourai/station-contracts/engine-capability-matrix';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import type { Agent } from '@voltagent/core';
import type {
  OrchestrationUsageRef,
  UsageAggregator,
} from '../../analytics/usage-aggregator.js';
import type { EngineAgentCatalog } from '../../domain/agent-registry.js';
import type { FileStorageAdapter } from '../../domain/file-storage-adapter.js';
import type { MonitoringEmitter } from '../../monitoring/emitter.js';
import type { ProviderSessionStartInput } from '../../providers/adapter-shape.js';
import type { AcpAdapterOptions } from '../../providers/adapters/acp-adapter.js';
import type { BedrockAdapter } from '../../providers/adapters/bedrock-adapter.js';
import type { ClaudeAdapter } from '../../providers/adapters/claude-adapter.js';
import type { CodexAdapter } from '../../providers/adapters/codex-adapter.js';
import type { CopilotSdkAdapter } from '../../providers/adapters/copilot-sdk-adapter.js';
import type { MuseAdapter } from '../../providers/adapters/muse-adapter.js';
import type { OllamaAdapter } from '../../providers/adapters/ollama-adapter.js';
import type { BedrockModelCatalog } from '../../providers/llm/bedrock-models.js';
import type { AttachedSessionSource } from '../../providers/sessions/attached-session-source.js';
import type { ACPManager } from '../../services/acp/acp-bridge.js';
import type { SkillService } from '../../services/agents/skill-service.js';
import type { ApprovalRegistry } from '../../services/approvals/approval-registry.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import type { FeedbackService } from '../../services/feedback/feedback-service.js';
import type { CredentialProfileRecoveryAdapter } from '../../services/orchestration/credential-recovery-module.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import type { EventStore } from '../../services/orchestration/event-store.js';
import type { MCPToolProvenanceGeneration } from '../../services/orchestration/mcp-tool-provenance.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import type { RegistryTrustPolicyAuthority } from '../../services/plugins/registry-trust-policy.js';
import type { ProjectSessionContextSource } from '../../services/projects/project-session-context-source.js';
import type { IntegrationSecretResolver } from '../../services/secrets/secret-binding-administration.js';
import type { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import type { Logger } from '../../utils/logger.js';
import type { VoiceSessionService } from '../../voice/voice-session.js';
import type { AgentHooksDeps } from '../agents/agent-hooks.js';
import type { StagedPreToolPolicyEvaluator } from '../agents/pre-tool-policy.js';
import type { RuntimeEventLog } from '../conversation/runtime-event-log.js';
import type { ToolServerConnectionStatus } from '../mcp/tool-server-connections.js';
import type { IAgentFramework } from '../types.js';
import type { InitializeRuntimeDeps } from './runtime-initialize.js';

type RuntimeIntegrationMetadata = Map<
  string,
  { type: string; transport?: string; toolCount?: number }
>;

type ToolNameMapping = Map<
  string,
  {
    original: string;
    normalized: string;
    server: string | null;
    tool: string;
  }
>;

interface RuntimeInitializationContext {
  getReviewedTariffConfiguration?: InitializeRuntimeDeps['getReviewedTariffConfiguration'];
  validateProjectTools?: InitializeRuntimeDeps['validateProjectTools'];
  resolveProjectToolServers?: InitializeRuntimeDeps['resolveProjectToolServers'];
  pluginGatewaySource?: InitializeRuntimeDeps['pluginGatewaySource'];
  resolvePluginGateways?: InitializeRuntimeDeps['resolvePluginGateways'];
  codexBoundToolsEnabled?: InitializeRuntimeDeps['codexBoundToolsEnabled'];
  codexToolFamiliesAdmitted?: InitializeRuntimeDeps['codexToolFamiliesAdmitted'];
  stationControlCallerRecords?: InitializeRuntimeDeps['stationControlCallerRecords'];
  attachedSessionSources?: AttachedSessionSource[];
  externalSessionHistorySettings?: InitializeRuntimeDeps['externalSessionHistorySettings'];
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
  repositoryAcquisitions?: InitializeRuntimeDeps['repositoryAcquisitions'];
  finishProjectCreations?: InitializeRuntimeDeps['finishProjectCreations'];
  skillService: SkillService;
  feedbackService: FeedbackService;
  voiceService: VoiceSessionService;
  acpBridge: ACPManager;
  /**
   * archive#1194 (epic archive#1191, slice B): resolves the built-in default
   * agent's engine binding from the LIVE ready-connections list — optional,
   * Undefined means Station's own engine.
   */
  resolveBuiltinEngineBinding?: (
    appConfig: AppConfig,
  ) => Promise<BuiltinAgentEngineBinding | null>;
  onACPConnectionsReady?: () => void | Promise<void>;
  orchestrationEventStore: EventStore;
  /** Chat images from the host, the setting station-runtime composes. */
  hostImagesEnabled?: () => boolean;
  promptSuggestionsEnabled?: () => boolean;
  coordinatorSessionPreview?: FeaturePreviewSelector;
  /** #6067: default orchestration tools (`station-default-tools`). */
  stationDefaultToolsPreview?: FeaturePreviewSelector;
  stationAgentPromptPolicy?: InitializeRuntimeDeps['stationAgentPromptPolicy'];
  /** #5062/#5065: the Project brief and memory every new Session starts from. */
  projectSessionContext?: ProjectSessionContextSource;
  personMayReadProject?: (principalId: string, projectSlug: string) => boolean;
  taskReadByOthers?: (taskId: string) => boolean;
  projectCoordinatorEffort?: (projectSlug: string) => string | undefined;
  /** The `opencode-native-engine` Feature Preview selector. */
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
  beginToolServers?: InitializeRuntimeDeps['beginToolServers'];
  mcpConnectionStatus: Map<string, ToolServerConnectionStatus>;
  integrationMetadata: RuntimeIntegrationMetadata;
  toolNameMapping: ToolNameMapping;
  mcpToolProvenanceGeneration: MCPToolProvenanceGeneration;
  /** archive#1834: hook-construction inputs for the default agent's tool gate. */
  agentFixedTokens?: Map<
    string,
    { systemPromptTokens: number; mcpServerTokens: number }
  >;
  agentHooksMap?: Map<string, unknown>;
  resolveUnattendedGrant?: AgentHooksDeps['resolveUnattendedGrant'];
  integrationSecretResolver?: IntegrationSecretResolver;
  resolveAcpPreToolPolicy?: (
    input: ProviderSessionStartInput,
  ) => Promise<StagedPreToolPolicyEvaluator | undefined>;
  /** Whether an external session's own Agent changed after its policy was bound. */
  preToolPolicyReplaced?: (threadId: string) => Promise<boolean>;
  /** #3994: an ACP agent's terminals as command terminal sessions. */
  acpAgentTerminals?: AcpAdapterOptions['agentTerminals'];
  toolNameReverseMapping: Map<string, string>;
  eventLog: RuntimeEventLog;
  bedrockAdapter: BedrockAdapter;
  claudeAdapter: ClaudeAdapter;
  codexAdapter: CodexAdapter;
  museAdapter: MuseAdapter;
  copilotSdkAdapter: CopilotSdkAdapter;
  ollamaAdapter: OllamaAdapter;
  createVoltAgentInstance: (slug: string) => Promise<Agent>;
  configureRoutes: InitializeRuntimeDeps['configureRoutes'];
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
  agentLeftOut?: (slug: string, error: unknown) => void;
  replaceTemplateVariables: (text: string, agentName?: string) => string;
  checkBedrockCredentials: () => Promise<boolean>;
  createDefaultSkillRegistryProvider: () => Promise<unknown>;
  runStartupMigrations: (projectHomeDir: string) => Promise<void>;
  startHealthChecks: () => Promise<void>;
  onCoreConfigReady: (core: {
    appConfig: AppConfig;
    framework: IAgentFramework;
    modelCatalog: BedrockModelCatalog;
  }) => void;
  onOrchestrationServiceCreated?: (service: OrchestrationService) => void;
  onRouteServicesReady: (services: {
    orchestrationService: OrchestrationService;
    nativeForkStoredReadBinder?: import('../../security/native-fork-read-admission.js').NativeForkReadAdmissionDomain['bindAtConversationMount'];
    usageAggregator?: UsageAggregator;
  }) => void | Promise<void>;
  onVoltAgentCreated: (voltAgent: import('@voltagent/core').VoltAgent) => void;
  onHttpServerCreated?: (
    server: import('./station-http-server.js').StationHttpServer,
  ) => void;
}

export function createRuntimeInitializationDeps(
  context: RuntimeInitializationContext,
): InitializeRuntimeDeps {
  return {
    attachedSessionSources: context.attachedSessionSources ?? [],
    externalSessionHistorySettings: context.externalSessionHistorySettings,
    port: context.port,
    host: context.host,
    logger: context.logger,
    eventBus: context.eventBus,
    approvalRegistry: context.approvalRegistry,
    environmentSecurityService: context.environmentSecurityService,
    timers: context.timers,
    configLoader: context.configLoader,
    storageAdapter: context.storageAdapter,
    repositoryAcquisitions: context.repositoryAcquisitions,
    finishProjectCreations: context.finishProjectCreations,
    validateProjectTools: context.validateProjectTools,
    resolveProjectToolServers: context.resolveProjectToolServers,
    pluginGatewaySource: context.pluginGatewaySource,
    resolvePluginGateways: context.resolvePluginGateways,
    codexBoundToolsEnabled: context.codexBoundToolsEnabled,
    codexToolFamiliesAdmitted: context.codexToolFamiliesAdmitted,
    stationControlCallerRecords: context.stationControlCallerRecords,
    skillService: context.skillService,
    feedbackService: context.feedbackService,
    voiceService: context.voiceService,
    acpBridge: context.acpBridge,
    resolveBuiltinEngineBinding: context.resolveBuiltinEngineBinding,
    onACPConnectionsReady: context.onACPConnectionsReady,
    orchestrationEventStore: context.orchestrationEventStore,
    hostImagesEnabled: context.hostImagesEnabled,
    promptSuggestionsEnabled: context.promptSuggestionsEnabled,
    coordinatorSessionPreview: context.coordinatorSessionPreview,
    stationDefaultToolsPreview: context.stationDefaultToolsPreview,
    stationAgentPromptPolicy: context.stationAgentPromptPolicy,
    projectSessionContext: context.projectSessionContext,
    personMayReadProject: context.personMayReadProject,
    taskReadByOthers: context.taskReadByOthers,
    projectCoordinatorEffort: context.projectCoordinatorEffort,
    openCodeNativeEnginePreview: context.openCodeNativeEnginePreview,
    durableAgentPreview: context.durableAgentPreview,
    credentialProfileRecoveryAdapter: context.credentialProfileRecoveryAdapter,
    getReviewedTariffConfiguration: context.getReviewedTariffConfiguration,
    usageAggregator: context.usageAggregator,
    orchestrationUsageRef: context.orchestrationUsageRef,
    monitoringEmitter: context.monitoringEmitter,
    activeAgents: context.activeAgents,
    agentMetadataMap: context.agentMetadataMap,
    memoryAdapters: context.memoryAdapters,
    agentTools: context.agentTools,
    agentSpecs: context.agentSpecs,
    mcpConfigs: context.mcpConfigs,
    mcpCustody: context.mcpCustody,
    beginToolServers: context.beginToolServers,
    mcpConnectionStatus: context.mcpConnectionStatus,
    integrationMetadata: context.integrationMetadata,
    toolNameMapping: context.toolNameMapping,
    mcpToolProvenanceGeneration: context.mcpToolProvenanceGeneration,
    toolNameReverseMapping: context.toolNameReverseMapping,
    agentFixedTokens: context.agentFixedTokens,
    agentHooksMap: context.agentHooksMap,
    resolveUnattendedGrant: context.resolveUnattendedGrant,
    integrationSecretResolver: context.integrationSecretResolver,
    resolveAcpPreToolPolicy: context.resolveAcpPreToolPolicy,
    preToolPolicyReplaced: context.preToolPolicyReplaced,
    acpAgentTerminals: context.acpAgentTerminals,
    eventLog: context.eventLog,
    bedrockAdapter: context.bedrockAdapter,
    claudeAdapter: context.claudeAdapter,
    codexAdapter: context.codexAdapter,
    museAdapter: context.museAdapter,
    copilotSdkAdapter: context.copilotSdkAdapter,
    ollamaAdapter: context.ollamaAdapter,
    createVoltAgentInstance: context.createVoltAgentInstance,
    configureRoutes: context.configureRoutes,
    captureAgentConfigurationRevisions:
      context.captureAgentConfigurationRevisions,
    registryTrustPolicyAuthority: context.registryTrustPolicyAuthority,
    onAgentConfigurationReady: context.onAgentConfigurationReady,
    guardDefaultAgentTools: context.guardDefaultAgentTools,
    agentLeftOut: context.agentLeftOut,
    replaceTemplateVariables: context.replaceTemplateVariables,
    checkBedrockCredentials: context.checkBedrockCredentials,
    createDefaultSkillRegistryProvider:
      context.createDefaultSkillRegistryProvider,
    runStartupMigrations: context.runStartupMigrations,
    startHealthChecks: context.startHealthChecks,
    onCoreConfigReady: context.onCoreConfigReady,
    onOrchestrationServiceCreated: context.onOrchestrationServiceCreated,
    onRouteServicesReady: context.onRouteServicesReady,
    onVoltAgentCreated: context.onVoltAgentCreated,
    onHttpServerCreated: context.onHttpServerCreated,
  };
}
