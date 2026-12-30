import type { EventEmitter } from 'node:events';
import { join } from 'node:path';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { EngineConnectionId } from '@kontourai/station-contracts/agent-identity';
import { agentHoldMessage } from '@kontourai/station-contracts/agent-stewardship';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type { MCPLocalConnectionCustody } from '@kontourai/station-shared/mcp';
import type { FileMemoryAdapter } from '../../adapters/file/memory-adapter.js';
import { NodePtyAdapter } from '../../adapters/node-pty-adapter.js';
import {
  assertEngineConnectionRegistrable,
  loadOrCreateAgentRegistry,
  registerEngineConnection,
  saveNativeEngineConnection,
  unregisterEngineConnection,
} from '../../domain/agent-registry.js';
import type { ConfigLoader } from '../../domain/config-loader.js';
import { FileStorageAdapter } from '../../domain/file-storage-adapter.js';
import { createLocalKnowledgeSourceObservationPolicy } from '../../knowledge-store/knowledge-source-observation-policy.js';
import { KnowledgeStoreProvider } from '../../knowledge-store/knowledge-store-provider.js';
import { MonitoringEmitter } from '../../monitoring/emitter.js';
import { claudeLoginChangedAt } from '../../providers/auth/claude-auth.js';
import { codexLoginChangedAt } from '../../providers/auth/codex-auth.js';
import {
  createProviderAdapterRegistry,
  providerAdapterLaunchabilitySource,
} from '../../providers/registries/registry.js';
import {
  engineHostAuthPolicy,
  managedEngineRefusalFor,
} from '../../security/managed-engine-limits.js';
import { ACPManager } from '../../services/acp/acp-bridge.js';
import { engineLaunchFactsFor } from '../../services/acp/acp-engine-descriptors.js';
import { onEngineAccountChanged } from '../../services/acp/engine-auth-status.js';
import {
  EngineCredentials,
  registerEngineCredentials,
} from '../../services/acp/engine-credentials.js';
import { AgentService } from '../../services/agents/agent-service.js';
import { AgentStewardshipStore } from '../../services/agents/agent-stewardship-store.js';
import { SkillService } from '../../services/agents/skill-service.js';
import type { ApprovalRegistry } from '../../services/approvals/approval-registry.js';
import { ConnectionService } from '../../services/connections/connection-service.js';
import { FileConnectionSmokeEvidenceStore } from '../../services/connections/connection-smoke-evidence-store.js';
import { ProviderService } from '../../services/connections/provider-service.js';
import { RuntimeAuthHealthMonitor } from '../../services/connections/runtime-auth-health-monitor.js';
import {
  EngineHostAuthService,
  registerEngineHostAuth,
} from '../../services/engine-host-auth/service.js';
import {
  ManagedInstaller,
  registerManagedInstaller,
} from '../../services/engines/managed-install.js';
import { MANAGED_INSTALL_DEFINITIONS } from '../../services/engines/managed-install-pins.js';
import { registerManagedRuntimeInstalls } from '../../services/engines/managed-runtime-installs.js';
import { FeedbackService } from '../../services/feedback/feedback-service.js';
import { resolveCanonicalSkillSources } from '../../services/flow/flow-agents-skills-source.js';
import { KnowledgeService } from '../../services/knowledge/knowledge-service.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import type { EventStore } from '../../services/orchestration/event-store.js';
import { AgentPluginLoader } from '../../services/plugins/agent-plugin-loader.js';
import { MCPService } from '../../services/plugins/mcp-service.js';
import { scanPluginCommandSkills } from '../../services/plugins/plugin-command-skill-source.js';
import { FileTreeService } from '../../services/projects/file-tree-service.js';
import { LayoutService } from '../../services/projects/layout-service.js';
import { ProjectManifestStore } from '../../services/projects/project-manifest-store.js';
import { ProjectPlaces } from '../../services/projects/project-places.js';
import { ProjectService } from '../../services/projects/project-service.js';
import { stationShortNames } from '../../services/projects/project-short-names.js';
import { ProposedChangeService } from '../../services/projects/proposed-change-service.js';
import {
  FileSecretBindingAdministration,
  SecretBindingIntegrationService,
} from '../../services/secrets/secret-binding-administration.js';
import type { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import { SshEnvironmentService } from '../../services/ssh/ssh-environment-service.js';
import { errorMessage } from '../../utils/error-message.js';
import { NovaSonicProvider } from '../../voice/providers/nova-sonic.js';
import { VoiceSessionService } from '../../voice/voice-session.js';
import {
  type ToolServerConnectionStatus,
  toolServerConnectionsFor,
} from '../mcp/tool-server-connections.js';
import type { IAgentHooks } from '../types.js';
import { createPersonalRuntimeRequestGuard } from './runtime-tenant-context.js';

type ToolNameMapping = Map<
  string,
  {
    original: string;
    normalized: string;
    server: string | null;
    tool: string;
  }
>;

interface RuntimeServiceBootstrapContext {
  projectHomeDir: string;
  port: number;
  host?: string;
  logger: any;
  configLoader: ConfigLoader;
  agentPluginLoader?: AgentPluginLoader;
  approvalRegistry: ApprovalRegistry;
  eventBus: EventBus;
  orchestrationEventStore: EventStore;
  /** Asked only while a Project is made: the Tasks open after this. */
  tasks: () => readonly { projectId: string }[];
  environmentSecurityService: Pick<
    EnvironmentSecurityService,
    | 'verifyCredential'
    | 'resolveGrantedScope'
    // #3586: the terminal WebSocket refuses account-bound devices and tokens.
    | 'identifyDevice'
    | 'authorizeCredential'
    | 'credentialLocality'
  >;
  monitoringEvents: EventEmitter;
  memoryAdapters: Map<string, FileMemoryAdapter>;
  activeAgents: Map<string, any>;
  agentMetadataMap: Map<string, any>;
  agentSpecs: Map<string, AgentSpec>;
  agentTools: Map<string, any[]>;
  agentHooks: Map<string, IAgentHooks>;
  mcpConfigs: Map<string, any>;
  mcpCustody: MCPLocalConnectionCustody;
  mcpConnectionStatus: Map<string, ToolServerConnectionStatus>;
  integrationMetadata: Map<
    string,
    { type: string; transport?: string; toolCount?: number }
  >;
  toolNameMapping: ToolNameMapping;
  resetAllRuntimeProjections: (reset: () => void) => Promise<void>;
  usageAggregatorRef: { get: () => any };
  persistEvent: (event: any) => Promise<void>;
  bootstrapVoiceAgent: () => Promise<void>;
  resolveVectorDbProvider: () => any;
  resolveEmbeddingProvider: () => any;
}

interface RuntimeServiceBootstrapFactories {
  createStorageAdapter?: (projectHomeDir: string) => any;
  createAgentService?: (...args: any[]) => any;
  createSkillService?: (...args: any[]) => any;
  createMcpService?: (...args: any[]) => any;
  createLayoutService?: (...args: any[]) => any;
  createProjectService?: (...args: any[]) => any;
  createProviderService?: (...args: any[]) => any;
  createProposedChangeService?: (projectHomeDir: string) => any;
  createKnowledgeService?: (...args: any[]) => any;
  createKnowledgeStoreProvider?: (storageAdapter: any) => any;
  createFileTreeService?: () => any;
  createPtyAdapter?: () => any;
  createVoiceService?: (options: any) => any;
  createMonitoringEmitter?: (
    events: EventEmitter,
    persist: (event: any) => Promise<void>,
  ) => any;
  createACPManager?: (...args: any[]) => any;
  createConnectionService?: (...args: any[]) => any;
  createFeedbackService?: (projectHomeDir: string) => any;
  createSshEnvironmentService?: (projectHomeDir: string) => any;
}

export function createRuntimeServiceBundle(
  context: RuntimeServiceBootstrapContext,
  factories: RuntimeServiceBootstrapFactories = {},
) {
  const storageAdapter =
    factories.createStorageAdapter?.(context.projectHomeDir) ??
    new FileStorageAdapter(
      context.configLoader.getProjectHomeDir(),
      undefined,
      context.orchestrationEventStore.sharedComputeGenerations(),
    );
  const agentPluginLoader = context.agentPluginLoader;
  let connectionService: ConnectionService | undefined;
  // The default ConnectionService owns this monitor and disposes it with the
  // runtime. A custom factory owns any monitor it chooses to construct.
  const runtimeAuthHealthMonitor = factories.createConnectionService
    ? undefined
    : new RuntimeAuthHealthMonitor(context.eventBus, {
        persistPath: join(context.projectHomeDir, 'runtime-auth-health.json'),
        routeOf: (threadId, eventId) =>
          context.orchestrationEventStore.readModelRouteAt(threadId, eventId),
        accountKeyOf: (threadId) =>
          context.orchestrationEventStore.readSessionAccountKey(threadId),
        loginChangedAt: async (engine) =>
          engine === 'claude'
            ? claudeLoginChangedAt()
            : engine === 'codex'
              ? codexLoginChangedAt()
              : undefined,
      });
  const getEngineReadiness = async (engineConnectionId: string) => {
    if (engineConnectionId === 'default') {
      return {
        available: context.activeAgents.has('default'),
        ...(context.activeAgents.has('default')
          ? {}
          : {
              reason:
                'Station default Agent is not registered with the managed runtime.',
            }),
      };
    }
    const connection =
      await connectionService?.getConnection(engineConnectionId);
    if (connection?.kind !== 'agent') return { available: false };
    const managedRefusal = managedEngineRefusalFor(connection.type);
    if (managedRefusal) {
      return { available: false, reason: managedRefusal.message };
    }
    if (!connection.enabled) {
      const name = connection.name.trim() || 'This agent’s engine';
      return { available: false, reason: `${name} is turned off.` };
    }
    if (connection.status === 'ready') return { available: true };
    const reason = connection.config.readinessReason;
    return {
      available: false,
      reason: typeof reason === 'string' && reason.trim() ? reason : undefined,
    };
  };

  const agentService =
    factories.createAgentService?.(
      context.configLoader,
      storageAdapter,
      context.activeAgents,
      context.agentMetadataMap,
      context.agentSpecs,
      context.logger,
      () => loadOrCreateAgentRegistry(context.configLoader),
      getEngineReadiness,
    ) ??
    new AgentService(
      context.configLoader,
      storageAdapter,
      context.activeAgents,
      context.agentMetadataMap,
      context.agentSpecs,
      context.logger,
      () => loadOrCreateAgentRegistry(context.configLoader),
      getEngineReadiness,
    );

  const skillService =
    factories.createSkillService?.(context.configLoader, context.logger) ??
    new SkillService(context.configLoader, context.logger, {
      // Canonical Flow Agents skills (deliver, plan-work, verify-work, …)
      // from the installed package become browsable/assignable Station
      // skills — a read-only source adapter, no copied content (S3 item 3).
      ...(agentPluginLoader
        ? {
            experienceSource: (identity, effect, permission) =>
              agentPluginLoader.withSkillExperience(
                identity,
                effect,
                permission,
              ),
          }
        : {}),
      experienceInventory: () =>
        agentPluginLoader?.listSkillExperiences() ??
        Promise.resolve({ experiences: [], diagnostics: [] }),
      canonicalSources: (composition) => [
        ...resolveCanonicalSkillSources(),
        ...(agentPluginLoader?.skillSources(composition) ?? []),
      ],
      pluginCommandSource: (projectHomeDir, takenNames) =>
        scanPluginCommandSkills(projectHomeDir, context.logger, takenNames).map(
          (skill) => ({ ...skill, resources: [] }),
        ),
    });

  const secretBindingAdministration = new FileSecretBindingAdministration(
    context.projectHomeDir,
    {
      logger: context.logger,
      onIntegrationValuesChanged: (integrationIds) => {
        const connections = toolServerConnectionsFor(context.mcpCustody);
        for (const id of integrationIds) connections.renew(id);
      },
    },
  );
  const secretBindingIntegrationAdministration =
    new SecretBindingIntegrationService(
      secretBindingAdministration,
      context.configLoader,
      context.logger,
      async (id, operation) => {
        const result = await context.mcpCustody.mutate(id, operation);
        context.mcpConfigs.delete(id);
        return result;
      },
    );

  const mcpService =
    factories.createMcpService?.(
      context.configLoader,
      context.mcpConfigs,
      context.mcpConnectionStatus,
      context.integrationMetadata,
      context.agentTools,
      context.toolNameMapping,
      context.logger,
    ) ??
    new MCPService(
      context.configLoader,
      context.mcpConfigs,
      context.mcpConnectionStatus,
      context.integrationMetadata,
      context.agentTools,
      context.toolNameMapping,
      context.logger,
      context.resetAllRuntimeProjections,
      context.port,
      secretBindingAdministration,
      secretBindingAdministration,
      context.mcpCustody,
    );

  const layoutService =
    factories.createLayoutService?.(context.configLoader, context.logger) ??
    new LayoutService(context.configLoader, context.logger);

  const projectService =
    factories.createProjectService?.(storageAdapter) ??
    new ProjectService(
      storageAdapter,
      // archive#1499: every NEW project gets a manifest sidecar, so the legacy
      // `workingDirectory`-only path shrinks monotonically instead of becoming
      // a permanent second mode (portable-project-identity.md §5).
      new ProjectManifestStore(context.projectHomeDir, storageAdapter),
      // #2144 slice 2: the worktree directory preflights judge the mode a
      // chat will actually start in, so they need this Station's default.
      // Loaded per call, not captured, for the same reason the resolver's
      // wiring is: an operator's edit applies to the next save.
      async () =>
        (await context.configLoader.loadAppConfig()).defaultWorkspaceIsolation,
      stationShortNames({
        homeDir: context.projectHomeDir,
        events: context.orchestrationEventStore,
        tasks: context.tasks,
        report: (message, meta) => context.logger.warn(message, meta),
      }),
      new ProjectPlaces(context.projectHomeDir, () =>
        storageAdapter.listProjects(),
      ),
    );

  const providerService =
    factories.createProviderService?.(storageAdapter, () =>
      context.configLoader.loadAppConfig(),
    ) ??
    new ProviderService(storageAdapter, () =>
      context.configLoader.loadAppConfig(),
    );

  const proposedChangeService =
    factories.createProposedChangeService?.(context.projectHomeDir) ??
    new ProposedChangeService(context.projectHomeDir);

  const knowledgeService =
    factories.createKnowledgeService?.(
      () => context.resolveVectorDbProvider(),
      () => context.resolveEmbeddingProvider(),
      context.projectHomeDir,
      storageAdapter,
    ) ??
    new KnowledgeService(
      () => context.resolveVectorDbProvider(),
      () => context.resolveEmbeddingProvider(),
      context.projectHomeDir,
      storageAdapter,
    );

  // Ordinary store routes are independent of knowledgeStores. Construction
  // registers Station-owned adapters without creating roots; the later
  // conversation-root bootstrap owns the flag's narrower initialization policy.
  const knowledgeStoreProvider =
    factories.createKnowledgeStoreProvider?.(storageAdapter) ??
    new KnowledgeStoreProvider(
      storageAdapter,
      createLocalKnowledgeSourceObservationPolicy({
        stationHome: context.configLoader.getProjectHomeDir(),
        persistence: storageAdapter,
        security: context.environmentSecurityService,
        isPersonalRequest: createPersonalRuntimeRequestGuard(),
      }),
    );

  const fileTreeService =
    factories.createFileTreeService?.() ?? new FileTreeService();
  const ptyAdapter = factories.createPtyAdapter?.() ?? new NodePtyAdapter();
  // #6397: voice runs an Agent without crossing the turn admission.
  const agentHoldReason = (slug: string) =>
    agentHoldMessage(
      new AgentStewardshipStore(
        context.configLoader.getProjectHomeDir(),
      ).record(slug),
    );
  const voiceService =
    factories.createVoiceService?.({
      providerFactory: () => new NovaSonicProvider({ region: 'us-east-1' }),
      agentTools: context.agentTools,
      agentSpecs: context.agentSpecs,
      agentHooks: context.agentHooks,
      voiceAgentSlug: 'station-voice',
      onFirstSession: () => context.bootstrapVoiceAgent(),
      voiceTurnRuns: context.orchestrationEventStore.voiceTurnRunAuthority(),
      agentHoldReason,
    }) ??
    new VoiceSessionService({
      providerFactory: () => new NovaSonicProvider({ region: 'us-east-1' }),
      agentTools: context.agentTools,
      agentSpecs: context.agentSpecs,
      agentHooks: context.agentHooks,
      voiceAgentSlug: 'station-voice',
      onFirstSession: () => context.bootstrapVoiceAgent(),
      voiceTurnRuns: context.orchestrationEventStore.voiceTurnRunAuthority(),
      agentHoldReason,
    });

  const monitoringEmitter =
    factories.createMonitoringEmitter?.(
      context.monitoringEvents,
      context.persistEvent,
    ) ?? new MonitoringEmitter(context.monitoringEvents, context.persistEvent);

  // archive#1403: ACP probes prepare their own connection-scoped private workspace
  // beneath Station home. Pass the authority root, not a launch cwd; the
  // probe keeps an explicitly configured connection cwd ahead of this seam.
  const acpManagedWorkspaceHome = context.configLoader.getProjectHomeDir();
  // Before any engine spawns: every ACP launch reads its stored keys here.
  registerEngineCredentials(new EngineCredentials(acpManagedWorkspaceHome));
  // Engines Station installs itself (pinned, with consent) and the vault it
  // signs them in from. Both before any engine spawns: a managed connection
  // resolves its runtime at launch, and its probe answers the token request.
  const managedInstaller = new ManagedInstaller(
    acpManagedWorkspaceHome,
    MANAGED_INSTALL_DEFINITIONS,
  );
  registerManagedInstaller(managedInstaller);
  registerManagedRuntimeInstalls(managedInstaller);
  registerEngineHostAuth(
    new EngineHostAuthService({
      homeDir: acpManagedWorkspaceHome,
      policy: engineHostAuthPolicy,
      launchFacts: engineLaunchFactsFor,
      audit: (event) =>
        context.logger?.info?.('Engine host-auth', { ...event }),
    }),
  );

  const acpBridge =
    factories.createACPManager?.(
      context.logger,
      acpManagedWorkspaceHome,
      context.eventBus,
    ) ??
    new ACPManager(context.logger, acpManagedWorkspaceHome, context.eventBus);
  // The periodic probe round reads the live ACP switch each tick.
  acpBridge.setSwitchReader?.(
    async () =>
      (await context.configLoader.loadAppConfig()).agentConnections?.acp
        ?.enabled !== false,
  );

  const engineChecks = new FileConnectionSmokeEvidenceStore(
    context.projectHomeDir,
  );
  onEngineAccountChanged((connectionId) => {
    engineChecks.forget(connectionId).catch((error: unknown) => {
      context.logger.warn('An old engine check could not be removed', {
        connectionId,
        error: errorMessage(error),
      });
    });
  });

  connectionService = factories.createConnectionService
    ? factories.createConnectionService(
        providerService,
        () => createProviderAdapterRegistry().list(),
        async () => {
          const config = await context.configLoader.loadACPConfig();
          return config.connections;
        },
        () => acpBridge.getStatus(),
        () => context.configLoader.loadAppConfig(),
        (updates: any) => context.configLoader.updateAppConfig(updates),
        context.orchestrationEventStore.createCredentialApplicationFactory(),
        undefined,
        undefined,
        [
          providerService,
          context.configLoader,
          providerAdapterLaunchabilitySource,
        ].filter(
          (source): source is ProviderService | ConfigLoader =>
            typeof source?.getLaunchabilityRevision === 'function' &&
            typeof source?.onLaunchabilityChange === 'function',
        ),
        (mutate: (current: Readonly<AppConfig>) => Partial<AppConfig>) =>
          context.configLoader.mutateAppConfig(mutate),
        {
          load: () => loadOrCreateAgentRegistry(context.configLoader),
          register: (id: EngineConnectionId) =>
            registerEngineConnection(context.configLoader, id),
          unregister: (id: EngineConnectionId) =>
            unregisterEngineConnection(context.configLoader, id),
          saveNative: (
            id: EngineConnectionId,
            writeSettings: () => Promise<void>,
          ) =>
            saveNativeEngineConnection(context.configLoader, id, writeSettings),
          assertRegistrable: (id: EngineConnectionId) =>
            assertEngineConnectionRegistrable(context.configLoader, id),
        },
      )
    : new ConnectionService(
        providerService,
        () => createProviderAdapterRegistry().list(),
        async () => {
          const config = await context.configLoader.loadACPConfig();
          return config.connections;
        },
        () => acpBridge.getStatus(),
        () => context.configLoader.loadAppConfig(),
        (updates) => context.configLoader.updateAppConfig(updates),
        context.orchestrationEventStore.createCredentialApplicationFactory(),
        runtimeAuthHealthMonitor,
        engineChecks,
        [
          providerService,
          context.configLoader,
          providerAdapterLaunchabilitySource,
        ].filter(
          (source): source is ProviderService | ConfigLoader =>
            typeof source?.getLaunchabilityRevision === 'function' &&
            typeof source?.onLaunchabilityChange === 'function',
        ),
        (mutate) => context.configLoader.mutateAppConfig(mutate),
        {
          load: () => loadOrCreateAgentRegistry(context.configLoader),
          register: (id: EngineConnectionId) =>
            registerEngineConnection(context.configLoader, id),
          unregister: (id: EngineConnectionId) =>
            unregisterEngineConnection(context.configLoader, id),
          saveNative: (
            id: EngineConnectionId,
            writeSettings: () => Promise<void>,
          ) =>
            saveNativeEngineConnection(context.configLoader, id, writeSettings),
          assertRegistrable: (id: EngineConnectionId) =>
            assertEngineConnectionRegistrable(context.configLoader, id),
        },
      );

  if (!connectionService) {
    throw new Error('Connection service factory did not return a service.');
  }
  // Every writer of an engine's proxy route (the connection route, the app
  // config route behind `station config set` and Station Control's
  // `update_config`) reaches the config loader, so the proxy is asked for the
  // engine's format there, once, for whichever writer it was.
  const routeGuardedService = connectionService;
  context.configLoader.setAppConfigWriteGuard?.((before, after) =>
    routeGuardedService.assertEngineRoutesAnswer(
      before.agentConnections,
      after.agentConnections,
    ),
  );

  const feedbackService =
    factories.createFeedbackService?.(context.projectHomeDir) ??
    new FeedbackService(context.projectHomeDir);

  const sshEnvironmentService =
    factories.createSshEnvironmentService?.(context.projectHomeDir) ??
    new SshEnvironmentService(context.projectHomeDir);

  return {
    storageAdapter,
    agentService,
    skillService,
    mcpService,
    layoutService,
    projectService,
    providerService,
    proposedChangeService,
    knowledgeService,
    knowledgeStoreProvider,
    fileTreeService,
    ptyAdapter,
    voiceService,
    monitoringEmitter,
    acpBridge,
    connectionService,
    feedbackService,
    sshEnvironmentService,
    secretBindingAdministration,
    secretBindingIntegrationAdministration,
  };
}
