import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import {
  deliversAuthoredToolServers,
  resolveEngineCapabilityMatrix,
} from '@kontourai/station-contracts/engine-capability-matrix';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { OwnAccessView } from '@kontourai/station-contracts/tool-library';
import { mcpToolDisabled } from '@kontourai/station-shared/mcp-tool-selection';
import type { Context } from 'hono';
import { readIntegrationInstanceId } from '../../domain/config-loader-storage.js';
import { getIntegrationRegistryProvider } from '../../providers/registries/registry.js';
import type { AgentStewardshipRouteDeps } from '../../routes/agent-stewardship.js';
import { isNonPersonCaller } from '../../routes/plugins/plugin-person-approval.js';
import { captureConfigurationMutation } from '../../routes/system/configuration-activation.js';
import {
  type ToolLibraryActor,
  type ToolLibraryRouteDeps,
} from '../../routes/tool-library.js';
import { refuseUngrantedCommandChoice } from '../../routes/working-directory-authority.js';
import { runtimeRequestPrincipalMayAccessHttpRoute } from '../../security/runtime-request-security.js';
import { AgentStewardshipRefusal } from '../../services/agents/agent-stewardship-store.js';
import { NO_ENGINE_CHECKS } from '../../services/connections/no-engine-checks.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import { installRegistryIntegration } from '../../services/plugins/install-registry-integration.js';
import { toolLibraryCatalog } from '../../services/plugins/tool-library-catalog.js';
import {
  type AgentToolSourceIntent,
  assertToolSourceAvailable,
  attachAskFirstToolSource,
  guardUnreviewedToolGrants,
  reviewAgentToolSources,
  ToolLibraryRefusal,
  ToolLibraryService,
  ToolLibrarySourceRefusal,
} from '../../services/plugins/tool-library-service.js';
import type { ProjectMembershipAuthority } from '../../services/projects/project-membership-service.js';
import { ProjectMembershipRefusal } from '../../services/projects/project-membership-store.js';
import { resolveProjectMcpServers } from '../../services/projects/project-tools.js';
import { isRuntimeManagedIntegrationId } from '../bootstrap/station-control-runtime-env.js';
import type { ConfigureRuntimeRoutesContext } from './runtime-routes.js';

/**
 * The Project file lease reports any error thrown inside it as a storage
 * failure. Carry a deliberate refusal out as data and throw it afterwards, so
 * the person is told they may not, not that Station is unavailable.
 */
async function refusalsThrough<A extends unknown[], T>(
  lease: (
    run: (...args: A) => Promise<{ value: T } | { refusal: Error }>,
  ) => Promise<{ value: T } | { refusal: Error }>,
  operation: (...args: A) => Promise<T>,
): Promise<T> {
  const result = await lease(async (...args) => {
    try {
      return { value: await operation(...args) };
    } catch (error) {
      if (
        error instanceof ToolLibraryRefusal ||
        error instanceof AgentStewardshipRefusal ||
        error instanceof ProjectMembershipRefusal
      )
        return { refusal: error };
      throw error;
    }
  });
  if ('refusal' in result) throw result.refusal;
  return result.value;
}

export function runtimeToolLibraryDependencies(
  context: ConfigureRuntimeRoutesContext,
  authority: (request: Request) => ProjectMembershipAuthority,
  stewardship?: AgentStewardshipRouteDeps,
) {
  const service = new ToolLibraryService(
    context.configLoader.getProjectHomeDir(),
  );
  async function assertProjectSources(
    project: { id: string; name: string },
    ids: readonly string[],
  ): Promise<void> {
    try {
      service.assertSources(project.id, ids, project.name);
    } catch (error) {
      if (!(error instanceof ToolLibrarySourceRefusal)) throw error;
      const tool = await context.configLoader
        .loadIntegration(error.sourceId)
        .catch(() => null);
      throw new ToolLibrarySourceRefusal(
        project.name,
        error.sourceId,
        tool?.displayName,
      );
    }
  }
  const heldProjects = new WeakMap<
    Request,
    { projectId: string; principalId: string }
  >();
  async function guarded<T>(
    c: Context,
    captured: ToolLibraryActor,
    operation: () => Promise<T>,
  ): Promise<T> {
    heldProjects.set(c.req.raw, {
      projectId: captured.project!.id,
      principalId: captured.access.principalId,
    });
    try {
      return await operation();
    } finally {
      heldProjects.delete(c.req.raw);
    }
  }
  async function actor(
    c: Context,
    projectSlug?: string,
    projectAlreadyGuarded = false,
  ): Promise<ToolLibraryActor> {
    if (isNonPersonCaller(c.req.raw))
      throw new ToolLibraryRefusal('forbidden', 'Open Tools as a person.');
    const access = authority(c.req.raw);
    const current = await access.current();
    let operator = false;
    try {
      await access.operator();
      operator = current.principal.id === LOCAL_OPERATOR_PRINCIPAL_ID;
    } catch {
      /* Project authority is checked independently below. */
    }
    const admissions = operator
      ? []
      : projectAlreadyGuarded
        ? (context.projectMembership?.admissionsForResolvedPrincipal(
            current.principal.id,
          ) ?? [])
        : ((await context.projectMembership?.readableProjectAdmissions(
            access,
          )) ?? []);
    const mayChange = runtimeRequestPrincipalMayAccessHttpRoute(
      c.req.raw,
      context.environmentSecurityService,
      { method: 'POST', path: '/api/tool-library/requests' },
    );
    const projects: OwnAccessView['projects'] = operator
      ? context.projectService.listProjects().map((project) => ({
          id: project.id,
          slug: project.slug,
          name: project.name,
          role: 'operator',
          canManageAgents: mayChange,
          canManageTools: mayChange,
          canExecute: true,
        }))
      : admissions.map(({ scope, member }) => ({
          id: scope.localProjectId,
          slug: scope.localProjectSlug,
          name: context.projectService.getProject(scope.localProjectSlug).name,
          role: member.role,
          canManageAgents:
            mayChange && (member.role === 'admin' || member.role === 'owner'),
          canManageTools: mayChange && member.role === 'owner',
          canExecute: false,
        }));
    const project = projectSlug
      ? projects.find((row) => row.slug === projectSlug)
      : undefined;
    if (projectSlug && !project)
      throw new ToolLibraryRefusal(
        'forbidden',
        'Project access is unavailable.',
      );
    return {
      access: {
        principalId: current.principal.id,
        name: current.principal.display,
        station: {
          name: hostname(),
          operator,
          canInstallTools: operator && !refuseUngrantedCommandChoice(c),
        },
        projects,
      },
      project: project
        ? { id: project.id, slug: project.slug, name: project.name }
        : undefined,
      canManageAgents: project
        ? project.canManageAgents
        : operator && mayChange,
      canManagePolicy: project ? project.canManageTools : operator,
    };
  }
  const sources = () =>
    toolLibraryCatalog(
      context.configLoader.getProjectHomeDir(),
      context.mcpService,
    );
  async function reviewToolSource(
    id: string,
    connectionId: string | undefined,
    project?: { id: string; slug: string },
    needsAsk = true,
    unchangedToolAgent?: string,
  ): Promise<{ instance: string; name: string }> {
    const home = context.configLoader.getProjectHomeDir();
    const observed = readIntegrationInstanceId(home, id);
    const source = (await sources()).find(
      (row) => row.id === id && row.kind === 'integration',
    );
    assertToolSourceAvailable(
      source,
      !project || service.allows(project.id, id),
    );
    const definition = await context.mcpService.getIntegration(id);
    const engine =
      connectionId && connectionId !== 'station'
        ? (
            await context.connectionService.listRuntimeConnections(
              NO_ENGINE_CHECKS,
            )
          ).find((row) => row.id === connectionId)
        : undefined;
    const matrix = resolveEngineCapabilityMatrix(connectionId, engine);
    const engineId = matrix.engineId;
    // An engine-only edit never grants a new source or persists a file
    // instance id. Installed plugin sources are bound to their generation.
    const gateway =
      unchangedToolAgent &&
      !needsAsk &&
      ['codex', 'claude', 'acp', 'opencode', 'station'].includes(engineId)
        ? await context.pluginGatewaySource?.(unchangedToolAgent, id)
        : undefined;
    const engineName = engine?.name ?? engineDisplayLabel(engineId) ?? 'Engine';
    if (
      (connectionId && connectionId !== 'station' && !engine) ||
      !deliversAuthoredToolServers(matrix) ||
      engine?.enabled === false ||
      definition.kind !== 'mcp' ||
      definition.enabled === false ||
      definition.probe?.ok === false ||
      (needsAsk && engineId !== 'station' && engineId !== 'claude') ||
      (engineId !== 'station' &&
        definition.env &&
        Object.keys(definition.env).length > 0 &&
        !gateway) ||
      (engineId !== 'station' &&
        definition.credentialOwnership &&
        (!['claude', 'codex'].includes(engineId) ||
          !['sse', 'streamable-http'].includes(definition.transport ?? '')))
    )
      throw new ToolLibraryRefusal(
        'conflict',
        needsAsk
          ? `${engineName} can't run this tool server with Ask me first.`
          : `${engineName} can't run this tool server.`,
      );
    if (gateway && !observed)
      return { instance: gateway.generation, name: source.name };
    const instance =
      observed ?? (await context.configLoader.integrationInstanceId(id));
    if (
      readIntegrationInstanceId(home, id) !== instance ||
      (project &&
        context.projectService.getProject(project.slug).id !== project.id)
    )
      throw new ToolLibraryRefusal(
        'conflict',
        "The tool server or this agent's project changed. Open the agent again.",
      );
    return { instance, name: source.name };
  }

  const dependencies: ToolLibraryRouteDeps = {
    service,
    actor,
    revalidate: (c, captured) =>
      actor(
        c,
        captured.project?.slug,
        heldProjects.get(c.req.raw)?.projectId === captured.project?.id &&
          heldProjects.get(c.req.raw)?.principalId ===
            captured.access.principalId,
      ),
    sources,
    async discover(actor, source) {
      if (source.origin?.kind === 'station') return source;
      const current = await context.mcpService.getIntegration(source.id);
      if (current.enabled === false)
        throw new ToolLibraryRefusal('forbidden', 'This source is disabled.');
      const checked = await context.mcpService.probeIntegration(source.id, {
        principalId: actor.access.principalId,
        projectSlug: actor.project?.slug,
      });
      if (!checked.probe?.ok)
        throw new ToolLibraryRefusal(
          'unavailable',
          'Could not refresh actions. Check the connection.',
        );
      return {
        ...source,
        tools: (checked.probe.tools ?? []).map((tool) => ({
          ...tool,
          classificationSource: 'publisher' as const,
          disabled: mcpToolDisabled(
            source.id,
            tool.name,
            checked.disabledTools ?? [],
          ),
        })),
      };
    },
    engines: async () => [
      { id: 'station', name: 'Station', engineId: 'station' },
      ...(
        await context.connectionService.listRuntimeConnections(NO_ENGINE_CHECKS)
      )
        .filter((row) => row.enabled !== false && row.id !== 'station')
        .map((row) => ({
          id: row.id,
          name: row.name || row.id,
          engineId: resolveEngineCapabilityMatrix(row.id, row).engineId,
        })),
    ],
    ...(stewardship ? { stewardship } : {}),
    async withinProject(c, captured, operation, action) {
      if (!captured.project)
        throw new ToolLibraryRefusal('forbidden', 'Choose a Project.');
      if (!captured.access.station.operator) {
        const membership = context.projectMembership;
        if (!membership)
          throw new ToolLibraryRefusal(
            'unavailable',
            'Project sharing is unavailable.',
          );
        const { slug, id } = captured.project;
        return refusalsThrough(
          (run) =>
            membership.withAgentAdministration(
              slug,
              id,
              captured.access.principalId,
              authority(c.req.raw),
              run,
              action,
            ),
          () => guarded(c, captured, operation),
        );
      }
      const revision = context.storageAdapter.projectRevision(
        captured.project.slug,
      );
      if (!revision.withCurrentRead)
        throw new ToolLibraryRefusal(
          'unavailable',
          'Project state is unavailable.',
        );
      const withCurrentRead = revision.withCurrentRead;
      return refusalsThrough(
        (run) => withCurrentRead((project) => run(project.id)),
        async (projectId) => {
          const fresh = await actor(c, captured.project!.slug);
          if (
            projectId !== captured.project!.id ||
            fresh.access.principalId !== captured.access.principalId
          )
            throw new ToolLibraryRefusal('conflict', 'Project access changed.');
          return guarded(c, captured, operation);
        },
      );
    },
    async install(c, source) {
      const current = await actor(c);
      if (!current.access.station.canInstallTools)
        throw new ToolLibraryRefusal(
          'forbidden',
          'Only the Station operator can add sources.',
        );
      if (source.kind === 'plugin')
        throw new ToolLibraryRefusal(
          'conflict',
          'Review the plugin permissions before adding it.',
        );
      if (!source.installed) {
        const result = await installRegistryIntegration(
          getIntegrationRegistryProvider(),
          context.configLoader,
          source.id,
          source.origin?.registryId,
        );
        if (!result.success)
          throw new ToolLibraryRefusal(
            'unavailable',
            result.message || 'Installation did not finish.',
          );
      }
      // Enabling a local command is an operator decision. Account sign-in is separate.
      const fresh = await actor(c);
      if (!fresh.access.station.canInstallTools)
        throw new ToolLibraryRefusal('forbidden', 'Operator access changed.');
      await context.mcpService.setEnabled(source.id, true);
      const checked = await context.mcpService.probeIntegration(source.id, {
        principalId: current.access.principalId,
      });
      if (checked.probe?.ok === false) return;
      await context.reloadAgents();
    },
    listAgents: () => context.agentService.listAgents(),
    getAgent: (slug) => context.agentService.getAgent(slug),
    async attachSource(slug, source, actor, authorize) {
      const home = context.configLoader.getProjectHomeDir();
      const checkInstance = () => {
        if (readIntegrationInstanceId(home, source.id) !== source.instanceId)
          throw new ToolLibraryRefusal(
            'conflict',
            'The installed tool server changed. Open it again.',
          );
      };
      if (isRuntimeManagedIntegrationId(source.id))
        throw new ToolLibraryRefusal(
          'forbidden',
          'Built-in servers use their own access rules.',
        );
      checkInstance();
      const def = await context.mcpService.getIntegration(source.id);
      if (
        def.kind !== 'mcp' ||
        def.enabled === false ||
        def.probe?.ok === false
      )
        throw new ToolLibraryRefusal(
          'forbidden',
          'Turn on and check the tool server first.',
        );

      const observed = await context.agentService.getAgent(slug);
      const connectionId = observed.execution?.agentConnectionId;
      const engine =
        connectionId && connectionId !== 'station'
          ? (
              await context.connectionService.listRuntimeConnections(
                NO_ENGINE_CHECKS,
              )
            ).find((row) => row.id === connectionId)
          : undefined;
      const engineId =
        connectionId && connectionId !== 'station'
          ? engine && resolveEngineCapabilityMatrix(engine.id, engine).engineId
          : 'station';
      if (
        (engineId !== 'station' && engineId !== 'claude') ||
        engine?.enabled === false ||
        (engineId === 'claude' &&
          ((def.env && Object.keys(def.env).length > 0) ||
            (def.credentialOwnership &&
              def.transport !== 'sse' &&
              def.transport !== 'streamable-http')))
      )
        throw new ToolLibraryRefusal(
          'conflict',
          'This engine cannot deliver this tool server with Ask me first.',
        );

      const result = await captureConfigurationMutation(
        context.applyAgentConfigurationMutation,
        async (begin) => {
          await authorize();
          return context.configLoader.mutateAgent(slug, (current) => {
            if (
              current.project !== actor.project?.slug ||
              (current.execution?.agentConnectionId ?? 'station') !==
                (connectionId ?? 'station')
            )
              throw new ToolLibraryRefusal(
                'forbidden',
                'This agent’s project or engine changed. Open it again.',
              );
            if (actor.project)
              service.assertSources(actor.project.id, [source.id]);
            checkInstance();
            const updated = attachAskFirstToolSource(current, source);
            if (updated) begin();
            return updated;
          });
        },
        { resolveAgentSlug: () => slug, activationMode: 'defer' },
      );
      return result.value ? 'attached' : 'already-attached';
    },
    async saveAgent(slug, draft, project, authorize) {
      const engines =
        await context.connectionService.listRuntimeConnections(
          NO_ENGINE_CHECKS,
        );
      if (
        draft.engineId !== 'station' &&
        !engines.some(
          (engine) => engine.id === draft.engineId && engine.enabled !== false,
        )
      )
        throw new ToolLibraryRefusal(
          'forbidden',
          'Choose an available engine.',
        );
      const chosenEngine =
        draft.engineId === 'station'
          ? 'station'
          : resolveEngineCapabilityMatrix(
              draft.engineId,
              engines.find((row) => row.id === draft.engineId),
            ).engineId;
      if (chosenEngine !== 'station') {
        const selected = await sources();
        const definitions = new Map(
          await Promise.all(
            selected
              .filter(
                (source) =>
                  source.personalAccount &&
                  draft.tools.mcpServers.includes(source.id),
              )
              .map(
                async (source) =>
                  [
                    source.id,
                    await context.mcpService.getIntegration(source.id),
                  ] as const,
              ),
          ),
        );
        if (
          selected.some(
            (source) =>
              source.personalAccount &&
              draft.tools.mcpServers.includes(source.id) &&
              (!['claude', 'codex'].includes(chosenEngine) ||
                !['sse', 'streamable-http'].includes(
                  definitions.get(source.id)?.transport ?? '',
                )),
          )
        )
          throw new ToolLibraryRefusal(
            'conflict',
            'Personal tool accounts require Station, or a remote HTTP/SSE source with Claude Code or Codex.',
          );
      }
      if (
        draft.tools.askBeforeUse?.length &&
        !['station', 'claude'].includes(chosenEngine)
      )
        throw new ToolLibraryRefusal(
          'conflict',
          `${engineDisplayLabel(chosenEngine) ?? 'This engine'} can't ask before running a tool. Choose Station or Claude Code.`,
        );
      const publicSlug = slug ?? `project-agent-${randomUUID()}`;
      const connectionId =
        chosenEngine === 'station'
          ? undefined
          : engineConnectionId(draft.engineId);
      const spec = {
        slug: publicSlug,
        name: draft.name,
        description: draft.description,
        prompt: draft.prompt,
        project: project.slug,
        audience: {
          version: 'station.agent-audience/v1',
          kind: 'project-permission',
          permission: 'view',
        },
        execution: {
          ...(connectionId && { agentConnectionId: connectionId }),
          approvalMode: 'ask',
        },
        tools: { ...draft.tools, mcpMode: 'replace', browser: false },
        skills: [],
        commands: {},
      } satisfies AgentSpec & { slug: string };
      await captureConfigurationMutation(
        context.applyAgentConfigurationMutation,
        async (begin) => {
          await authorize();
          const currentProject = context.projectService.getProject(
            project.slug,
          );
          if (currentProject.id !== project.id)
            throw new ToolLibraryRefusal(
              'forbidden',
              'This project changed. Open it again.',
            );
          await assertProjectSources(currentProject, draft.tools.mcpServers);
          const exists = (await context.agentService.listAgents()).some(
            (row) => row.slug === publicSlug,
          );
          const previous = exists
            ? await context.agentService.getAgent(publicSlug)
            : undefined;
          const tools = await reviewAgentToolSources(
            previous?.tools,
            spec.tools,
            draft,
            (id) =>
              reviewToolSource(
                id,
                connectionId,
                project,
                chosenEngine === 'station' ||
                  chosenEngine === 'claude' ||
                  !!spec.tools.askBeforeUse?.length,
              ),
            {
              revalidate: true,
              requireConsent: true,
              defaultAsk:
                chosenEngine === 'station' || chosenEngine === 'claude',
            },
          );
          await authorize();
          begin();
          if (previous) {
            await context.agentService.updateAgent(
              publicSlug,
              {
                ...spec,
                tools,
                commands: previous.commands,
                skills: previous.skills,
              },
              { reviewedToolSources: true },
            );
          } else {
            await context.agentService.createAgent({ ...spec, tools });
          }
        },
        { resolveAgentSlug: () => publicSlug, activationMode: 'defer' },
      );
      return publicSlug;
    },
    async account(_c, actor, sourceId, action, callbackUrl) {
      const owner = {
        principalId: actor.access.principalId,
        projectSlug: actor.project!.slug,
      };
      if (action === 'status')
        return context.mcpService.getAccountStatus(sourceId, owner);
      if (action === 'authorize')
        return context.mcpService.startOAuth(sourceId, 'remote', owner);
      if (!callbackUrl)
        throw new ToolLibraryRefusal(
          'conflict',
          'Provide the returned sign-in URL.',
        );
      await context.mcpService.finishOAuth(sourceId, callbackUrl, owner);
      await context.reloadAgents();
      return { connected: true };
    },
    changed: () => context.reloadAgents(),
  };
  return {
    ...dependencies,
    async reviewSource(...args: Parameters<typeof reviewToolSource>) {
      return (await reviewToolSource(...args)).instance;
    },
    async reviewAgentTools(
      c: Context,
      previous: AgentSpec | undefined,
      candidate: Pick<AgentSpec, 'execution' | 'name' | 'project'> & {
        tools: NonNullable<AgentSpec['tools']>;
      },
      intent?: AgentToolSourceIntent,
      revalidate?: boolean,
      unchangedToolAgent?: string,
    ) {
      let effectiveServers = candidate.tools.mcpServers;
      if (revalidate && candidate.project) {
        const access = await actor(c, candidate.project);
        if (!access.canManageAgents || !access.project)
          throw new ToolLibraryRefusal(
            'forbidden',
            'Agent edit access is required.',
          );
        const project = context.projectService.getProject(access.project.slug);
        const inherited = await resolveProjectMcpServers(
          project,
          context.knowledgeStoreProvider,
          context.configLoader.getProjectHomeDir(),
        );
        if (
          project.id !== access.project.id ||
          context.projectService.getProject(project.slug).id !== project.id
        )
          throw new ToolLibraryRefusal(
            'forbidden',
            "This agent's project changed. Open the agent again.",
          );
        effectiveServers = [
          ...new Set([...candidate.tools.mcpServers, ...inherited]),
        ].filter((id) => id !== 'station-control');
        await assertProjectSources(project, effectiveServers);
      }
      const trusted = guardUnreviewedToolGrants(
        {
          ...candidate.tools,
          mcpServerInstances: previous?.tools?.mcpServerInstances,
        },
        effectiveServers,
      );
      const needsAsk =
        !!trusted.askBeforeUse?.length ||
        candidate.tools.mcpServers.some(
          (id) => !previous?.tools?.mcpServers?.includes(id),
        );
      const connectionId = candidate.execution?.agentConnectionId;
      if (
        revalidate &&
        needsAsk &&
        connectionId &&
        connectionId !== 'station'
      ) {
        const selected = (
          await context.connectionService.listRuntimeConnections(
            NO_ENGINE_CHECKS,
          )
        ).find((engine) => engine.id === connectionId);
        const kind =
          selected &&
          resolveEngineCapabilityMatrix(selected.id, selected).engineId;
        if (kind !== 'station' && kind !== 'claude') {
          const name =
            selected?.name ?? engineDisplayLabel(connectionId) ?? 'Engine';
          throw new ToolLibraryRefusal(
            'conflict',
            `${name} can't ask before running a tool. Change the tool servers set to Ask me first, or keep the current engine.`,
          );
        }
      }
      return reviewAgentToolSources(
        previous?.tools,
        candidate.tools,
        intent,
        async (id) => {
          const access = await actor(c, candidate.project);
          if (!access.canManageAgents)
            throw new ToolLibraryRefusal(
              'forbidden',
              'Agent edit access is required.',
            );
          const source = await reviewToolSource(
            id,
            connectionId,
            access.project,
            needsAsk,
            unchangedToolAgent,
          );
          const current = await actor(c, candidate.project);
          if (
            !current.canManageAgents ||
            current.access.principalId !== access.access.principalId ||
            current.project?.id !== access.project?.id
          )
            throw new ToolLibraryRefusal(
              'forbidden',
              'Agent edit access changed.',
            );
          return source;
        },
        { revalidate },
      );
    },
  };
}
