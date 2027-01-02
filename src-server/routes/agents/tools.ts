/**
 * Tool Routes - MCP tool management
 */

import { principalIdMatchesKind } from '@kontourai/station-contracts/principal';
import {
  TOOL_SERVER_CHANGED_CODE,
  TOOL_SERVER_CHANGED_MESSAGE,
  type ToolDef,
  type ToolServerEventStreamFrame,
} from '@kontourai/station-contracts/tool';
import {
  secureReferenceNames,
  toolServerConfigIssue,
  toolServerLaunchReadFields,
  toolServerSecureEnvironmentNames,
} from '@kontourai/station-contracts/tool-server-arguments';
import { LegacyTrustReviewRequiredError } from '@kontourai/station-shared/integration-trust-overlay';
import {
  canonicalDisabledMcpTools,
  mcpToolDisabled,
  originalMcpToolName,
} from '@kontourai/station-shared/mcp-tool-selection';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import {
  markIntegrationEnabledExplicit,
  wasIntegrationEnabledExplicit,
} from '../../domain/config-loader-storage.js';
import { isRuntimeManagedIntegrationId } from '../../runtime/bootstrap/station-control-runtime-env.js';
import {
  extractMCPAppsToolMetadata,
  MCPAppsToolAccessError,
} from '../../runtime/mcp/mcp-apps-metadata.js';
import { resolveMCPToolUIRef } from '../../runtime/mcp/mcp-ui-resolver.js';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { requestMayBeAnAgent } from '../../security/coding-authority.js';
import { normalizePersistedToolServerReason } from '../../security/tool-server-reason.js';
import {
  toolServerExecutionReview,
  toolServerRevision,
} from '../../security/tool-server-review.js';
import {
  type ApprovalOutcome,
  ApprovalRegistry,
} from '../../services/approvals/approval-registry.js';
import { IntegrationIconAssets } from '../../services/plugins/integration-icon-assets.js';
import {
  MCPServerDisabledError,
  type MCPService,
  MCPToolDisabledError,
  type ToolServerAccountActor,
  ToolServerChangedError,
  ToolServerWriteRefused,
} from '../../services/plugins/mcp-service.js';
import { parseRequestedOAuthScopes } from '../../services/plugins/tool-server-oauth.js';
import {
  integrationIconAssetReads,
  mcpUiRenderPermissionAllows,
  mcpUiRenderPermissionRevokes,
  mcpUiResourceReadTotal,
  mcpUiToolCallRequestOpened,
  mcpUiToolCallRequestResolved,
  mcpUiToolCallTotal,
  toolDefinitionOps,
  toolServerCredentialWrites,
} from '../../telemetry/metrics.js';
import { stationControlToolCatalog } from '../../tools/station-control-mcp-server.js';
import { stationDocsToolCatalog } from '../../tools/station-docs-tools.js';
import { stationKnowledgeToolCatalog } from '../../tools/station-knowledge-mcp-server.js';
import { resolveHomeDir } from '../../utils/paths.js';
import { normalizeToolName } from '../../utils/tool-name-normalizer.js';
import {
  appResourceSchema,
  errorMessage,
  getBody,
  integrationEnabledSchema,
  integrationSchema,
  integrationToolsApplySchema,
  integrationUpdateSchema,
  param,
  validate,
} from '../schemas/schemas.js';
import {
  reviewedDefinition,
  reviewedEnvironment,
  reviewKey,
} from '../schemas/tool-server-intake.js';
import { demandSseResponse } from '../sse-response.js';
import {
  changesAny,
  launchesCommand,
  refuseUngrantedCommandChoice,
  submitsAnyEntry,
} from '../working-directory-authority.js';

async function readIntakeJson(c: Context): Promise<unknown> {
  const body = await readBoundedRequestBody(c.req.raw, 64 * 1024);
  return body.status === 'ok' ? JSON.parse(body.body) : undefined;
}

/**
 * Optional collaborators for the MCP-UI tool-call proxy (S2 approval+audit).
 * Absent in legacy/test wiring → the proxy keeps its original direct behavior.
 */
export interface McpUiCallDeps {
  appDataPreview?: import('../../services/feature-previews/feature-preview-registry.js').FeaturePreviewSelector;
  authorizeOperator?: (c: Context) => Promise<void>;
  /** Injectable for local icon route tests; production defaults to Station home. */
  integrationIconAssets?: Pick<IntegrationIconAssets, 'resolve'>;
  /**
   * Registry that opens an inbox approval and resolves to the human decision.
   * When present, an `approvalPolicy: 'require'` call BLOCKS on it before the
   * tool runs ("never direct execution").
   *
   * `registerForOutcome`, not `register`: the boolean form cannot tell a
   * refusal from an unanswered request, and this route has to say which to
   * the panel that made the call.
   */
  approvalRegistry?: Pick<ApprovalRegistry, 'registerForOutcome'>;
  /**
   * Attach an approved MCP-UI tool call's result as Flow evidence when the
   * call's session is bound to a run. Best-effort: never blocks the result.
   * The composition must read the session (and so attach evidence) only as
   * the calling request's principal, since the thread id comes from the
   * caller, and must skip the attach rather than fail when that principal
   * cannot be resolved.
   */
  attachMcpUiEvidence?: (input: {
    threadId: string;
    serverId: string;
    toolName: string;
    arguments: Record<string, unknown>;
    result: unknown;
  }) => Promise<void>;
  /**
   * Per-server MCP-UI render permission (S2, allow + revoke). When present, a
   * server whose render is explicitly revoked resolves to `render_revoked` and
   * its UI never renders. Absent ⇒ legacy open behavior (everything renders).
   */
  isRenderRevoked?: (serverId: string) => boolean;
  /** Set the per-server render decision (false ⇒ revoke, true ⇒ re-allow). */
  setRenderAllowed?: (serverId: string, allow: boolean) => void | Promise<void>;
  /**
   * Request-authorized host delivery for model-visible read-only App tools.
   * Undefined means this tool has no specialized host initializer and may use
   * the ordinary app-visible MCP call path. The browser body never supplies
   * authority; production derives it from this exact Request.
   */
  readInitialMcpAppResult?: (input: {
    serverId: string;
    toolName: string;
    arguments: Record<string, unknown>;
    request: Request;
  }) => Promise<unknown | undefined>;
  /**
   * #3279: the calling request's own `PrincipalRef.id` for connected-account
   * actions, when that principal may own an account (the same id an
   * authorized turn records as its session owner). `undefined` otherwise; a
   * person-owned integration then refuses rather than guessing.
   */
  resolveAccountPrincipalId?: (c: Context) => string | undefined;
  /**
   * #3483: the authenticated request principal, for attributing permission
   * changes. Unlike the account owner above it answers for hosted requests.
   */
  resolveRequestPrincipalId?: (c: Context) => string | undefined;
}

/**
 * Why a gated MCP-UI tool call did not run, in words the person looking at the
 * panel can act on.
 *
 * This used to be one sentence — "The MCP-UI tool call was denied or timed
 * out" — for outcomes the registry already tells apart. Someone rejecting the
 * call and nobody answering it are different situations: the first means stop
 * asking, the second means answer the approval and try again. The registry
 * emits `denied` and `expired` as distinct lifecycle statuses; the route now
 * keeps that distinction instead of reading a collapsed boolean.
 *
 * Every entry stays a 403: the call was equally not permitted to run in all
 * four cases, so the status is not what distinguishes them — the message is.
 */
const MCP_UI_APPROVAL_REFUSALS: Readonly<
  Record<Exclude<ApprovalOutcome, 'approved'>, string>
> = {
  denied:
    'The MCP-UI tool call was denied in the approval inbox. It will not run unless it is approved there.',
  expired:
    'The MCP-UI tool call was never answered, and its approval request expired. Run it again and approve it in the inbox while it is open.',
  cancelled:
    'The MCP-UI tool call was cancelled before anyone answered its approval request, usually because the Station runtime shut down. Run it again.',
  unbound:
    'The MCP-UI tool call could not be sent for approval, because this call is not bound to a session that can approve it. Open the panel from a conversation and try again.',
};

function integrationReadProjection(
  def: Awaited<ReturnType<MCPService['getIntegration']>>,
) {
  const {
    env,
    secretEnv,
    storedEnvNames,
    secretEnvRefs,
    headers: _headers,
    executionReviewRequired: _executionReviewRequired,
    command: _command,
    args: _args,
    endpoint,
    oauthClient,
    ...safe
  } = def;
  // Like `secretEnvRefs`, the client-secret binding id is read through the
  // secret-binding route; a write never carries it.
  const { clientSecretRef: _clientSecretRef, ...publicOAuthClient } =
    oauthClient ?? {};
  const probe = safe.probe
    ? {
        ...safe.probe,
        ...(safe.probe.error
          ? { error: normalizePersistedToolServerReason(safe.probe.error) }
          : {}),
        ...(safe.probe.authorization && 'reason' in safe.probe.authorization
          ? {
              authorization: {
                ...safe.probe.authorization,
                reason: normalizePersistedToolServerReason(
                  safe.probe.authorization.reason,
                ),
              },
            }
          : {}),
      }
    : undefined;
  const endpointSafe =
    endpoint && toolServerConfigIssue({ endpoint }) === undefined;
  return {
    ...safe,
    ...toolServerLaunchReadFields(def),
    ...(endpointSafe ? { endpoint } : {}),
    ...(Object.keys(publicOAuthClient).length > 0
      ? { oauthClient: publicOAuthClient }
      : {}),
    ...(safe.disabledTools
      ? {
          disabledTools: canonicalDisabledMcpTools(
            safe.id,
            safe.id === 'station-control'
              ? stationControlToolCatalog().map((tool) => tool.name)
              : safe.id === 'station-knowledge'
                ? stationKnowledgeToolCatalog().map((tool) => tool.name)
                : (probe?.toolNames ?? []).map((name) =>
                    originalMcpToolName(safe.id, name),
                  ),
            safe.disabledTools,
          ),
        }
      : {}),
    ...(probe ? { probe } : {}),
    // CI-R7: derived from the registered-id gate, not from `kind` (which is
    // `'mcp'` for both built-ins). A client uses it to stop offering a delete
    // the runtime undoes on its next start.
    builtin: isRuntimeManagedIntegrationId(safe.id),
    secureArgumentNames: toolServerSecureEnvironmentNames(def),
    secretEnvKeys: [
      ...new Set([
        ...(storedEnvNames ?? Object.keys(env ?? {})),
        ...Object.keys(secretEnvRefs ?? {}),
      ]),
    ].sort(),
    requiresEnvSecrets: Boolean(
      (env && Object.keys(env).length > 0) ||
        (storedEnvNames && storedEnvNames.length > 0) ||
        Object.keys(secretEnvRefs ?? {}).length > 0,
    ),
  };
}

/** The fields whose values reach a launched tool server's environment. */
const ENV_FIELDS = ['env', 'secretEnv'] as const;

const eventPollInput = z.strictObject({
  name: z.string().min(1).max(256),
  cursor: z.string().min(1).max(4096).nullable(),
  arguments: z.record(z.string(), z.json()).optional(),
  maxEvents: z.number().int().min(1).max(100).optional(),
  maxAgeMs: z.number().int().positive().optional(),
});

const eventStreamInput = eventPollInput.omit({ maxEvents: true }).extend({
  heartbeatMs: z.number().int().min(5000).max(30_000).optional(),
});

export function createToolRoutes(
  mcpService: MCPService,
  reinitialize: () => Promise<void>,
  mcpUiCallDeps: McpUiCallDeps = {},
) {
  const app = new Hono();
  // #3483: who a definition write is attributed to, when known.
  const attribution = (c: Context, input: Partial<ToolDef>) => {
    const changedBy = mcpUiCallDeps.resolveRequestPrincipalId?.(c);
    const explicitFields: Array<
      'contentTrust' | 'permissions' | 'trustReadOnlyHints'
    > = [];
    if (Object.hasOwn(input, 'contentTrust'))
      explicitFields.push('contentTrust');
    if (Object.hasOwn(input, 'untrustedContentPermissions'))
      explicitFields.push('permissions');
    if (Object.hasOwn(input, 'trustReadOnlyHints'))
      explicitFields.push('trustReadOnlyHints');
    return [
      {
        ...(changedBy ? { changedBy } : {}),
        personChange: true as const,
        explicitFields,
      },
    ] as const;
  };
  app.use('*', async (c, next) => {
    const path = c.req.path.replace(/^\/integrations/, '') || '/';
    const management =
      (c.req.method === 'POST' && (path === '/' || path === '/reviewed')) ||
      (['PUT', 'DELETE'].includes(c.req.method) && /^\/[^/]+$/.test(path)) ||
      (c.req.method === 'POST' &&
        /^\/[^/]+\/(?:enabled|tools\/apply|reconnect|trust-review|environment)$/.test(
          path,
        ));
    if (management && mcpUiCallDeps.authorizeOperator) {
      try {
        await mcpUiCallDeps.authorizeOperator(c);
      } catch {
        return c.json(
          {
            success: false,
            ...(/^\/[^/]+\/(?:enabled|reconnect)$/.test(path)
              ? { persisted: false }
              : {}),
            error: 'Only the Station operator can configure sources.',
          },
          403,
        );
      }
    }
    await next();
  });
  // #3483: the per-engine coverage of the untrusted-content permission.
  const coverageOf = (
    def: Parameters<MCPService['engineCoverage']>[0],
    secrets: boolean,
  ) => {
    const engineCoverage = mcpService.engineCoverage?.(def, secrets);
    return engineCoverage ? { engineCoverage } : {};
  };
  const iconAssets =
    mcpUiCallDeps.integrationIconAssets ??
    new IntegrationIconAssets(resolveHomeDir());

  /**
   * The caller as a connected-account actor. Only the principal comes from
   * request authority; the body may choose `owner` and a narrowing Project.
   */
  function accountActor(
    c: Context,
    body: Record<string, unknown> = {},
  ): ToolServerAccountActor | undefined {
    const principalId = mcpUiCallDeps.resolveAccountPrincipalId?.(c);
    if (!principalId) return undefined;
    const owner = body.owner;
    if (owner !== undefined && owner !== 'self' && owner !== 'instance')
      throw new Error('owner must be self or instance');
    const projectSlug = body.projectSlug;
    if (projectSlug !== undefined && typeof projectSlug !== 'string')
      throw new Error('projectSlug must be a string');
    return {
      principalId,
      ...(owner ? { owner } : {}),
      ...(projectSlug ? { projectSlug } : {}),
    };
  }

  async function persistAndActivate(
    id: string,
    persist: () => Promise<ToolDef>,
  ): Promise<
    | { applied: true; def: ToolDef }
    | { applied: false; status: 400; error: string }
    | { applied: true; status: 202; def: ToolDef; data: unknown }
  > {
    const previous = await mcpService.getIntegration(id);
    const def = await persist();
    try {
      await reinitialize();
      return { applied: true, def };
    } catch (activationError) {
      try {
        const rollback = { ...previous };
        if (!wasIntegrationEnabledExplicit(previous)) delete rollback.enabled;
        await mcpService.saveIntegration(rollback);
        await reinitialize();
        return {
          applied: false,
          status: 400,
          error: `Change was not applied; runtime activation failed and the persisted configuration was rolled back: ${errorMessage(activationError)}`,
        };
      } catch (rollbackError) {
        const recovery = await mcpService.resetRuntimeState();
        const persisted = await mcpService.getIntegration(id).catch(() => def);
        return {
          applied: true,
          status: 202,
          def: persisted,
          data: {
            ...integrationReadProjection(persisted),
            live: recovery.rebuilt,
            restartRequired: !recovery.rebuilt,
            restartRequiredScope: recovery.rebuilt ? undefined : recovery.scope,
            localCleanup: recovery.localCleanup,
            activationError: errorMessage(activationError),
            reconciliationError: errorMessage(rollbackError),
          },
        };
      }
    }
  }

  // Same-origin artwork endpoint. The integration id selects a bounded local
  // directory; the resolver validates realpath containment, byte size and magic.
  app.get('/:id/icon', async (c) => {
    const id = param(c, 'id');
    const result = await iconAssets.resolve(id);
    integrationIconAssetReads.add(1, { result: result.status });
    if (result.status !== 'found') {
      return c.body(null, 404, {
        'Cache-Control': 'private, max-age=0',
        'X-Content-Type-Options': 'nosniff',
      });
    }
    if (c.req.header('if-none-match') === result.asset.etag) {
      return c.body(null, 304, {
        ETag: result.asset.etag,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      });
    }
    return c.body(new Uint8Array(result.asset.body), 200, {
      'Content-Type': result.asset.contentType,
      'Content-Length': String(result.asset.body.byteLength),
      ETag: result.asset.etag,
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    });
  });

  // List all available tools (GET /tools)
  app.get('/', async (c) => {
    try {
      toolDefinitionOps.add(1, { op: 'list' });
      const [tools, agentMap, catalog] = await Promise.all([
        mcpService.listIntegrations(),
        mcpService.getToolAgentMap(),
        Promise.resolve(mcpService.getMCPToolCatalog()),
      ]);
      const stationTools = stationControlToolCatalog();
      const data = tools.map((t) => {
        const entries =
          t.id === 'station-control'
            ? stationTools
            : t.id === 'station-knowledge'
              ? stationKnowledgeToolCatalog()
              : t.id === 'station-docs'
                ? stationDocsToolCatalog()
                : [
                    ...(t.probe?.toolNames ?? []).map((name) => ({
                      name: originalMcpToolName(t.id, name),
                      description: undefined,
                    })),
                    ...(t.probe?.tools ?? []),
                    ...catalog
                      .filter((tool) => tool.serverId === t.id)
                      .map((tool) => ({
                        name:
                          tool.toolName ??
                          originalMcpToolName(t.id, tool.originalName),
                        description: tool.description,
                        group:
                          typeof tool._meta?.['ai.kontour/tool-group'] ===
                          'string'
                            ? tool._meta['ai.kontour/tool-group']
                            : undefined,
                      })),
                  ];
        const byName = new Map<string, (typeof entries)[number]>();
        for (const tool of entries)
          byName.set(tool.name, { ...byName.get(tool.name), ...tool });
        const rows = [...byName.values()];
        return {
          ...t,
          ...(t.disabledTools
            ? {
                disabledTools: canonicalDisabledMcpTools(
                  t.id,
                  rows.map((tool) => tool.name),
                  t.disabledTools,
                ),
              }
            : {}),
          builtin: isRuntimeManagedIntegrationId(t.id),
          origin: isRuntimeManagedIntegrationId(t.id)
            ? { kind: 'station', registryName: 'Station' }
            : t.origin,
          usedBy: agentMap[t.id] || [],
          connected:
            mcpService.getConnectionStatus('default', t.id)?.connected ?? false,
          tools: rows.map((tool) => ({
            ...tool,
            classificationSource: isRuntimeManagedIntegrationId(t.id)
              ? 'station'
              : 'publisher',
            name: normalizeToolName(`${t.id}_${tool.name}`),
            toolName: tool.name,
            disabled: mcpToolDisabled(t.id, tool.name, t.disabledTools),
          })),
          renderAllowed: mcpUiCallDeps.isRenderRevoked
            ? !mcpUiCallDeps.isRenderRevoked(t.id)
            : true,
          ...coverageOf(t, t.requiresEnvSecrets === true),
        };
      });
      return c.json({ success: true, data });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.post('/reviewed', async (c) => {
    try {
      const parsed = reviewedDefinition.safeParse(await readIntakeJson(c));
      if (!parsed.success)
        return c.json(
          { success: false, error: 'Enter a valid tool server configuration.' },
          400,
        );
      const { secureArgumentNames, ...definition } = parsed.data;
      const references = secureReferenceNames(definition.args ?? []);
      if (
        secureArgumentNames?.some((name) => !references.includes(name)) ||
        toolServerConfigIssue({
          ...definition,
          secureEnvNames: secureArgumentNames,
        })
      )
        return c.json(
          { success: false, error: 'Enter a valid tool server configuration.' },
          400,
        );
      if (launchesCommand(definition)) {
        const refused = refuseUngrantedCommandChoice(c);
        if (refused) return refused;
      }
      const def: ToolDef = {
        ...definition,
        ...(secureArgumentNames?.length
          ? { requiredEnvNames: [...new Set(secureArgumentNames)] }
          : {}),
        kind: 'mcp',
        enabled: false,
        executionReviewRequired: true,
      };
      await mcpService.saveIntegration(def, { createOnly: true });
      return c.json(
        {
          success: true,
          data: {
            ...integrationReadProjection(def),
            instanceId: mcpService.installedInstanceId(def.id),
            executionReview: mcpService.executionReview(def),
          },
        },
        201,
      );
    } catch {
      return c.json(
        {
          success: false,
          error:
            'Could not add the tool server. Check that its name is available.',
        },
        409,
      );
    }
  });

  app.post('/:id/environment', async (c) => {
    try {
      const parsed = reviewedEnvironment.safeParse(await readIntakeJson(c));
      if (!parsed.success)
        return c.json(
          { success: false, error: 'Enter valid secure environment fields.' },
          400,
        );
      const cmdRefused = refuseUngrantedCommandChoice(c);
      if (cmdRefused) return cmdRefused;
      const id = param(c, 'id');
      const { executionReview, launch, values, removeKeys, moveArguments } =
        parsed.data;
      const instanceId = mcpService.installedInstanceId(id);
      const current = await mcpService.getIntegration(id);
      if (moveArguments) {
        if (!instanceId || !launchesCommand(current))
          return c.json(
            { success: false, error: 'Select a saved local tool server.' },
            400,
          );
        const moved = await mcpService.moveIntegrationArguments(
          current,
          executionReview,
          moveArguments,
        );
        return c.json({
          success: true,
          data: {
            ...integrationReadProjection(moved.def),
            instanceId,
            executionReview: moved.executionReview,
          },
        });
      }
      const reviewedLaunch = { ...current, ...launch };
      if (
        !instanceId ||
        !launchesCommand(reviewedLaunch) ||
        toolServerConfigIssue({
          ...reviewedLaunch,
          headers: undefined,
          secureEnvNames: toolServerSecureEnvironmentNames({
            ...current,
            secretEnv: values,
            removeSecretEnvKeys: removeKeys,
          }),
        })
      )
        return c.json(
          {
            success: false,
            error: 'Enter a valid local tool server configuration.',
          },
          400,
        );
      await mcpService.saveIntegration(
        {
          ...reviewedLaunch,
          enabled: false,
          probe: undefined,
          executionReviewRequired: true,
          secretEnv: values,
          removeSecretEnvKeys: removeKeys,
        },
        { expectedReview: executionReview },
      );
      const env = { ...current.env, ...values };
      for (const name of removeKeys ?? []) delete env[name];
      const def = await mcpService.getIntegration(id);
      return c.json({
        success: true,
        data: {
          ...integrationReadProjection(def),
          instanceId,
          executionReview: toolServerExecutionReview(
            { ...reviewedLaunch, env },
            instanceId,
          ),
        },
      });
    } catch {
      return c.json(
        {
          success: false,
          error:
            'Could not save the secure fields. Review the saved tool server again.',
        },
        409,
      );
    }
  });

  // Create/update an integration (POST /integrations)
  app.post('/', validate(integrationSchema), async (c) => {
    try {
      const input = getBody(c) as ToolDef;
      // A tool server's command, arguments and environment decide what
      // Station will spawn and with what in its environment (the child gets
      // `env` and the resolved secret env, mcp-manager.ts
      // `withResolvedMCPEnvironment`), so setting any of them takes the
      // authority to choose a command. No key list: any value can steer a
      // launched program (NODE_OPTIONS, PATH, LD_PRELOAD, ...).
      const stored = await mcpService
        .getIntegration(input.id)
        .catch(() => undefined);
      if (
        changesAny(input, undefined, ['command', 'args']) ||
        (submitsAnyEntry(input, ENV_FIELDS) &&
          launchesCommand({ ...stored, ...input }))
      ) {
        const commandRefused = refuseUngrantedCommandChoice(c);
        if (commandRefused) return commandRefused;
      }
      const { env, ...safe } = input;
      delete safe.storedEnvNames;
      if (env)
        toolServerCredentialWrites.add(Object.keys(env).length, {
          operation: 'create',
        });
      await mcpService.saveIntegration(
        {
          ...safe,
          ...(env ? { secretEnv: env } : {}),
          enabled: false,
        } as ToolDef,
        { ...attribution(c, input)[0], createOnly: true },
      );
      return c.json({ success: true });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  // Get single integration (GET /integrations/:id)
  app.get('/:id', async (c) => {
    try {
      const def = await mcpService.getIntegration(param(c, 'id'));
      return c.json({
        success: true,
        data: {
          ...integrationReadProjection(def),
          revision: toolServerRevision(def),
          instanceId: mcpService.installedInstanceId?.(def.id),
          executionReview: mcpService.executionReview?.(def),
          ...coverageOf(
            def,
            Boolean(
              (def.env && Object.keys(def.env).length) ||
                def.storedEnvNames?.length ||
                Object.keys(def.secretEnvRefs ?? {}).length,
            ),
          ),
        },
      });
    } catch (error: unknown) {
      // #3483: shown for review without its unreviewed settings; it stays
      // unloaded until a person decides.
      if (error instanceof LegacyTrustReviewRequiredError) {
        const review = await mcpService
          .integrationTrustReview(param(c, 'id'))
          .catch(() => undefined);
        if (review)
          return c.json({
            success: true,
            data: {
              ...integrationReadProjection({
                ...review.definition,
                enabled: false,
              }),
              trustReview: { fields: review.fields },
            },
          });
      }
      return c.json({ success: false, error: errorMessage(error) }, 404);
    }
  });

  // #3483: keep or reset legacy trust settings. The management guard above
  // admits only the operator; the receipt needs the authenticated person.
  app.post('/:id/trust-review', async (c) => {
    const body = await c.req.json().catch(() => undefined);
    const decision = (body as { decision?: unknown } | undefined)?.decision;
    if (decision !== 'keep' && decision !== 'reset')
      return c.json(
        { success: false, error: 'decision must be keep or reset' },
        400,
      );
    const by = mcpUiCallDeps.resolveRequestPrincipalId?.(c);
    if (!by || !principalIdMatchesKind(by, 'human'))
      return c.json(
        {
          success: false,
          error: 'Only a signed-in person can review these settings.',
        },
        403,
      );
    try {
      await mcpService.decideIntegrationTrustReview(
        param(c, 'id'),
        decision,
        by,
      );
      return c.json({ success: true });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 409);
    }
  });

  async function eventRead(
    c: Context,
    read: (refusal: () => Promise<Response | undefined>) => Promise<Response>,
  ) {
    const authorizeOperator = mcpUiCallDeps.authorizeOperator;
    if (!authorizeOperator) return c.notFound();
    c.header('Cache-Control', 'private, no-store');
    const refusal = async () => {
      try {
        await authorizeOperator(c);
      } catch {
        return c.json(
          {
            success: false,
            error: 'Only the Station operator can check events.',
          },
          403,
        );
      }
    };
    const denied = await refusal();
    if (denied) return denied;
    const response = await read(refusal).catch(() =>
      c.json(
        {
          success: false,
          error: 'Could not read events from this tool server.',
        },
        502,
      ),
    );
    return (await refusal()) ?? response;
  }

  app.post('/:id/events/discover', (c) =>
    eventRead(c, async () => {
      const data = await mcpService.discoverMCPEvents(param(c, 'id'));
      return c.json({ success: true, data });
    }),
  );

  app.post('/:id/events/poll', (c) =>
    eventRead(c, async (refusal) => {
      const body = await readBoundedRequestBody(c.req.raw, 16 * 1024);
      if (body.status === 'too-large')
        return c.json(
          { success: false, error: 'Event filters exceed 16 KiB.' },
          413,
        );
      let input: unknown;
      try {
        if (body.status === 'ok') input = JSON.parse(body.body);
      } catch {
        return c.json(
          { success: false, error: 'Invalid event poll request.' },
          400,
        );
      }
      const parsed = eventPollInput.safeParse(input);
      if (!parsed.success)
        return c.json(
          { success: false, error: 'Invalid event poll request.' },
          400,
        );
      const denied = await refusal();
      if (denied) return denied;
      const data = await mcpService.pollMCPEvents(
        param(c, 'id'),
        parsed.data,
        c.req.raw.signal,
      );
      return c.json({ success: true, data });
    }),
  );

  app.post('/:id/events/stream', (c) =>
    eventRead(c, async (refusal) => {
      const body = await readBoundedRequestBody(c.req.raw, 16 * 1024);
      if (body.status === 'too-large')
        return c.json(
          { success: false, error: 'Event filters exceed 16 KiB.' },
          413,
        );
      let input: unknown;
      try {
        if (body.status === 'ok') input = JSON.parse(body.body);
      } catch {
        return c.json(
          { success: false, error: 'Invalid event stream request.' },
          400,
        );
      }
      const parsed = eventStreamInput.safeParse(input);
      if (!parsed.success)
        return c.json(
          { success: false, error: 'Invalid event stream request.' },
          400,
        );
      const denied = await refusal();
      if (denied) return denied;

      // Hono restores the middleware's route match before the stream is read.
      const serverId = param(c, 'id');
      const disconnected = new AbortController();
      const signal = AbortSignal.any([
        c.req.raw.signal,
        disconnected.signal,
        AbortSignal.timeout(60_000),
      ]);
      type Delivery = {
        frame: ToolServerEventStreamFrame;
        assertCurrent?: () => void;
        acknowledge: () => void;
      };
      const frames = new TransformStream<Delivery, Delivery>(
        undefined,
        { highWaterMark: 0 },
        { highWaterMark: 0 },
      );
      const reader = frames.readable.getReader();
      const writer = frames.writable.getWriter();
      const cancelRead = () => {
        void reader.cancel().catch(() => {});
      };
      signal.addEventListener('abort', cancelRead, { once: true });

      const publish = async (
        frame: ToolServerEventStreamFrame,
        assertCurrent?: () => void,
      ) => {
        signal.throwIfAborted();
        let acknowledge!: () => void;
        const consumed = new Promise<void>((resolve) => {
          acknowledge = resolve;
        });
        const releaseOnAbort = () => acknowledge();
        signal.addEventListener('abort', releaseOnAbort, { once: true });
        try {
          await writer.write({
            frame,
            assertCurrent,
            acknowledge,
          });
          await consumed;
          signal.throwIfAborted();
        } finally {
          signal.removeEventListener('abort', releaseOnAbort);
        }
      };
      const produce = async () => {
        let active = false;
        let ended = false;
        try {
          await mcpService.readMCPEventStream(
            serverId,
            parsed.data,
            async (frame, assertCurrent) => {
              signal.throwIfAborted();
              if (ended) return;
              await publish(frame, assertCurrent);
              active ||= frame.type === 'active';
              ended = frame.type === 'ended';
            },
            signal,
          );
          if (!ended && !signal.aborted)
            await publish({
              type: 'ended',
              reason: active ? 'complete' : 'unavailable',
            });
        } catch {
          if (!ended && !signal.aborted)
            await publish({ type: 'ended', reason: 'unavailable' }).catch(
              () => {},
            );
        } finally {
          await writer.close().catch(() => {});
          signal.removeEventListener('abort', cancelRead);
        }
      };

      let started = false;
      const encoder = new TextEncoder();
      return demandSseResponse(
        c,
        new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              let acknowledge: (() => void) | undefined;
              try {
                signal.throwIfAborted();
                if (!started) {
                  if (await refusal()) throw new Error('Operator required');
                  signal.throwIfAborted();
                  started = true;
                  void produce();
                }
                const { done, value } = await reader.read();
                if (done) {
                  controller.close();
                  return;
                }
                acknowledge = value.acknowledge;
                if (await refusal()) throw new Error('Operator required');
                signal.throwIfAborted();
                value.assertCurrent?.();
                const { frame } = value;
                controller.enqueue(
                  encoder.encode(
                    `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`,
                  ),
                );
              } catch {
                disconnected.abort();
                controller.close();
              } finally {
                acknowledge?.();
              }
            },
            cancel() {
              disconnected.abort();
            },
          },
          { highWaterMark: 0 },
        ),
      );
    }),
  );

  app.get('/:serverId/ui-tools', async (c) => {
    const catalog = await mcpService.getOpenMCPUIToolCatalog(
      param(c, 'serverId'),
    );
    const tools = catalog.available
      ? catalog.tools.flatMap((tool) => {
          if (
            !tool ||
            typeof tool !== 'object' ||
            !('originalName' in tool) ||
            typeof tool.originalName !== 'string'
          )
            return [];
          const uri = extractMCPAppsToolMetadata(tool).resourceUri;
          return uri && uri.length <= 2048 && /^ui:\/\/[^\s]+$/.test(uri)
            ? [tool.originalName]
            : [];
        })
      : [];
    return c.json({ success: true, data: tools });
  });

  // Resolve a canonical MCP UI layout ref (GET /integrations/:serverId/ui/:toolName)
  // Degraded resolutions (missing server/tool/resource) are successful answers
  // to the resolve question, so they return 200 with the state in data.status.
  app.get('/:serverId/ui/:toolName', async (c) => {
    try {
      const ref = `${param(c, 'serverId')}/${param(c, 'toolName')}`;
      const data = await resolveMCPToolUIRef(mcpService, ref, 'default', {
        isRenderRevoked: mcpUiCallDeps.isRenderRevoked,
        openOnly: c.req.header('x-station-mcp-transcript') === 'preview',
      });
      return c.json({ success: true, data });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  // Read the resolved UI resource's content (GET /integrations/:serverId/ui/:toolName/resource).
  // Re-resolves the ref to pin serverId and read ONLY the tool's declared
  // `_meta.ui.resourceUri` — the client never supplies a URI, so there is no
  // arbitrary-resource read surface. Powers the sandboxed MCP-UI host render.
  app.get('/:serverId/ui/:toolName/resource', async (c) => {
    const serverId = param(c, 'serverId');
    try {
      const ref = `${serverId}/${param(c, 'toolName')}`;
      const resolution = await resolveMCPToolUIRef(mcpService, ref, 'default', {
        isRenderRevoked: mcpUiCallDeps.isRenderRevoked,
        openOnly: c.req.header('x-station-mcp-transcript') === 'preview',
      });
      if (resolution.status !== 'success' || !resolution.resourceUri) {
        mcpUiResourceReadTotal.add(1, {
          server: serverId,
          result: resolution.status,
        });
        return c.json(
          {
            success: false,
            error: resolution.reason || 'MCP UI resource is not resolvable',
            status: resolution.status,
          },
          404,
        );
      }
      const data = await mcpService.readMCPUIResource(
        serverId,
        resolution.resourceUri,
        c.req.header('x-station-mcp-transcript') === 'preview',
      );
      mcpUiResourceReadTotal.add(1, { server: serverId, result: 'success' });
      return c.json({ success: true, data });
    } catch (error: unknown) {
      mcpUiResourceReadTotal.add(1, { server: serverId, result: 'error' });
      return c.json({ success: false, error: errorMessage(error) }, 502);
    }
  });

  // Read an mcp-ui.dev embedded UI resource (GET /integrations/:serverId/ui/:toolName/embedded).
  // For servers that ship the older mcp-ui.dev convention — the UI is returned
  // INSIDE a tool result rather than declared via SEP-1865 `_meta.ui.resourceUri`
  // — there is no static resource to `resources/read`. So this CALLS the tool
  // (fixed empty args, pinned to :serverId) and extracts the embedded `ui://`
  // resource. The UI only reaches here for a read-only-pinned component, so the
  // call is the operator-asserted display fetch.
  app.get('/:serverId/ui/:toolName/embedded', async (c) => {
    const serverId = param(c, 'serverId');
    try {
      // Render permission (S2): the embedded path renders a server's UI without
      // going through the resolver, so gate it explicitly. Default allowed.
      if (mcpUiCallDeps.isRenderRevoked?.(serverId)) {
        mcpUiResourceReadTotal.add(1, {
          server: serverId,
          result: 'render_revoked',
          dialect: 'mcp-ui-embedded',
        });
        return c.json(
          {
            success: false,
            error:
              'Rendering is disabled for this MCP server; re-enable it in settings.',
            status: 'render_revoked',
          },
          403,
        );
      }
      const data = await mcpService.readMCPUIResourceFromTool(
        serverId,
        param(c, 'toolName'),
      );
      mcpUiResourceReadTotal.add(1, {
        server: serverId,
        result: 'success',
        dialect: 'mcp-ui-embedded',
      });
      return c.json({ success: true, data });
    } catch (error: unknown) {
      mcpUiResourceReadTotal.add(1, {
        server: serverId,
        result: 'error',
        dialect: 'mcp-ui-embedded',
      });
      return c.json({ success: false, error: errorMessage(error) }, 502);
    }
  });

  // Proxy a UI-initiated MCP tool call (POST /integrations/:serverId/ui/call).
  // The connection is pinned to :serverId, so a UI can only call that server's
  // own tools — never pivot to another server.
  //
  // Gating keys on the layout's `approvalPolicy` (sent by the host bridge), NOT
  // on session presence — MCP-UI panels render in layout tabs without a thread:
  //   - 'read-only' → never executes a tool (spec-compliant error).
  //   - 'require'   → BLOCKS on an inbox approval before executing; deny/expiry
  //                   returns an error. This is the "never direct execution"
  //                   path: the iframe simply awaits its standard tool result.
  //   - otherwise   → direct call (legacy behavior; the client may still prompt).
  // An optional `threadId` is pure enrichment: it lets an approved call attach a
  // Flow-evidence receipt when the session is bound to a run.
  app.post('/:serverId/ui/call', async (c) => {
    const serverId = param(c, 'serverId');
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        tool?: unknown;
        arguments?: Record<string, unknown>;
        approvalPolicy?: unknown;
        threadId?: unknown;
        sessionId?: unknown;
      };
      if (typeof body.tool !== 'string' || body.tool.length === 0) {
        mcpUiToolCallTotal.add(1, { server: serverId, result: 'invalid' });
        return c.json(
          { success: false, error: 'A non-empty "tool" name is required' },
          400,
        );
      }
      const toolName = body.tool;
      const args = body.arguments ?? {};
      const approvalPolicy =
        typeof body.approvalPolicy === 'string'
          ? body.approvalPolicy
          : undefined;
      const threadId =
        typeof body.threadId === 'string' && body.threadId.length > 0
          ? body.threadId
          : undefined;

      if (approvalPolicy === 'read-only') {
        mcpUiToolCallTotal.add(1, { server: serverId, result: 'denied' });
        return c.json(
          {
            success: false,
            error:
              'Tool calls are not permitted for a read-only MCP-UI component',
          },
          403,
        );
      }

      if (approvalPolicy === 'require' && mcpUiCallDeps.approvalRegistry) {
        const approvalId = ApprovalRegistry.generateId('mcp-ui');
        mcpUiToolCallRequestOpened.add(1, { server: serverId, tool: toolName });
        const outcome = await mcpUiCallDeps.approvalRegistry.registerForOutcome(
          approvalId,
          {
            metadata: {
              source: 'runtime',
              title: `MCP-UI: ${toolName}`,
              toolName,
              tool: toolName,
              server: serverId,
              agentName: serverId,
              description: `An MCP-UI panel from ${serverId} requests calling ${toolName}.`,
              ...(threadId ? { conversationId: threadId } : {}),
            },
          },
        );
        mcpUiToolCallRequestResolved.add(1, {
          server: serverId,
          tool: toolName,
          decision: outcome,
        });
        if (outcome !== 'approved') {
          // `result: 'denied'` stays coarse here on purpose — this counter
          // records that the proxy refused the call, which is true of all
          // four outcomes. Which outcome it was lives on the counter above.
          mcpUiToolCallTotal.add(1, { server: serverId, result: 'denied' });
          return c.json(
            { success: false, error: MCP_UI_APPROVAL_REFUSALS[outcome] },
            403,
          );
        }
      }

      const data = await mcpService.callMCPUITool(serverId, toolName, args);
      mcpUiToolCallTotal.add(1, { server: serverId, result: 'success' });

      // Best-effort Flow-evidence receipt; never fails the tool result.
      if (threadId && mcpUiCallDeps.attachMcpUiEvidence) {
        try {
          await mcpUiCallDeps.attachMcpUiEvidence({
            threadId,
            serverId,
            toolName,
            arguments: args,
            result: data,
          });
        } catch {
          // evidence is non-blocking — swallow
        }
      }
      return c.json({ success: true, data });
    } catch (error: unknown) {
      if (
        error instanceof MCPAppsToolAccessError ||
        error instanceof MCPServerDisabledError ||
        error instanceof MCPToolDisabledError
      ) {
        mcpUiToolCallTotal.add(1, {
          server: serverId,
          result: 'visibility_denied',
        });
        return c.json({ success: false, error: error.message }, 403);
      }
      mcpUiToolCallTotal.add(1, { server: serverId, result: 'error' });
      return c.json({ success: false, error: errorMessage(error) }, 502);
    }
  });

  // Initial App data is a host-owned, fixed-path read. Unlike /ui/call it
  // accepts no body-selected tool or arguments: the pane descriptor already
  // captured both, and only a tool that declares readOnlyHint may be invoked.
  app.post('/:serverId/ui/:toolName/initial-result', async (c) => {
    const serverId = param(c, 'serverId');
    const toolName = param(c, 'toolName');
    try {
      if (mcpUiCallDeps.isRenderRevoked?.(serverId)) {
        return c.json(
          { success: false, error: 'Initial result unavailable' },
          403,
        );
      }
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json(
          { success: false, error: 'Object arguments are required' },
          400,
        );
      }
      // The path fixes the server/tool; only descriptor-captured arguments are
      // accepted, never a body-selected tool or approval policy.
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).length !== 1 ||
        !Object.hasOwn(body, 'arguments')
      ) {
        return c.json(
          { success: false, error: 'Object arguments are required' },
          400,
        );
      }
      const candidate = (body as { arguments?: unknown }).arguments;
      if (
        !candidate ||
        typeof candidate !== 'object' ||
        Array.isArray(candidate)
      ) {
        return c.json(
          { success: false, error: 'Object arguments are required' },
          400,
        );
      }
      const args = candidate as Record<string, unknown>;
      const catalog = await mcpService.getMCPUIToolCatalog(serverId);
      const tool = catalog.available
        ? (catalog.tools.find((candidate) => {
            const record = candidate as Record<string, unknown>;
            return (
              record.originalName === toolName || record.toolName === toolName
            );
          }) as Record<string, unknown> | undefined)
        : undefined;
      const annotations = tool?.annotations as
        | Record<string, unknown>
        | undefined;
      if (!tool || annotations?.readOnlyHint !== true) {
        return c.json(
          {
            success: false,
            error:
              'Initial result is unavailable for this read-only MCP App tool',
          },
          404,
        );
      }
      const authorizedInitial = await mcpUiCallDeps.readInitialMcpAppResult?.({
        serverId,
        toolName,
        arguments: args,
        request: c.req.raw,
      });
      const result =
        authorizedInitial !== undefined
          ? authorizedInitial
          : await mcpService.callMCPUITool(serverId, toolName, args);
      if (Buffer.byteLength(JSON.stringify(result), 'utf8') > 128 * 1024) {
        return c.json(
          { success: false, error: 'Initial result unavailable' },
          503,
        );
      }
      return c.json({ success: true, data: result });
    } catch {
      return c.json(
        { success: false, error: 'Initial result unavailable' },
        503,
      );
    }
  });

  // Set a server's MCP-UI render permission (POST /integrations/:serverId/ui/permissions).
  // Body: `{ allowRender: boolean }`. allowRender=false revokes rendering for
  // this server (its UI resolves to `render_revoked`); true clears the revoke
  // back to the open default. A deliberate operator setting — not an approval.
  app.post('/:serverId/ui/permissions', async (c) => {
    const serverId = param(c, 'serverId');
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        allowRender?: unknown;
      };
      if (typeof body.allowRender !== 'boolean') {
        return c.json(
          { success: false, error: 'A boolean "allowRender" is required' },
          400,
        );
      }
      await mcpUiCallDeps.setRenderAllowed?.(serverId, body.allowRender);
      if (body.allowRender) {
        mcpUiRenderPermissionAllows.add(1, { server: serverId });
      } else {
        mcpUiRenderPermissionRevokes.add(1, { server: serverId });
      }
      return c.json({
        success: true,
        data: { renderAllowed: body.allowRender },
      });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  // Update integration (PUT /integrations/:id)
  app.put('/:id', validate(integrationUpdateSchema), async (c) => {
    try {
      const id = param(c, 'id');
      const { expectedRevision, ...update } = getBody(c) as Partial<ToolDef> & {
        expectedRevision?: string;
      };
      // Secret submission is merge-based: submitted env keys upsert, omitted
      // keys remain unchanged, and `{ env: {} }` is a no-op. Deletion is only
      // through `removeSecretEnvKeys`, which names every key to remove.
      if (Object.hasOwn(update, 'env')) {
        toolServerCredentialWrites.add(Object.keys(update.env ?? {}).length, {
          operation: 'upsert',
        });
        update.secretEnv = update.env;
        delete update.env;
      }
      const existing = await mcpService.getIntegration(id);
      if (
        expectedRevision !== undefined &&
        toolServerRevision(existing) !== expectedRevision
      )
        throw new ToolServerChangedError();
      if (update.enabled !== false) delete update.enabled;
      const next = { ...existing, ...update };
      if (update.transport && update.transport !== existing.transport) {
        if (update.transport === 'stdio' && !Object.hasOwn(update, 'endpoint'))
          delete next.endpoint;
        if (update.transport !== 'stdio') {
          if (!Object.hasOwn(update, 'command')) delete next.command;
          if (!Object.hasOwn(update, 'args')) delete next.args;
        }
      }
      const environmentChanged =
        submitsAnyEntry(update, ENV_FIELDS) ||
        Boolean(update.removeSecretEnvKeys?.length);
      const launchChanged =
        changesAny(update, existing, [
          'command',
          'args',
          'endpoint',
          'transport',
          'oauthClient',
        ]) || environmentChanged;
      if (launchChanged) update.enabled = false;
      if (
        changesAny(update, existing, ['command', 'args']) ||
        // A record that holds a command but did not launch it (a URL
        // transport) starts launching it: that is choosing the command.
        (launchesCommand(next) && !launchesCommand(existing)) ||
        (environmentChanged && launchesCommand(next))
      ) {
        const commandRefused = refuseUngrantedCommandChoice(c);
        if (commandRefused) return commandRefused;
      }
      if (
        launchChanged &&
        toolServerConfigIssue({
          ...next,
          headers: undefined,
          secureEnvNames: toolServerSecureEnvironmentNames(next),
        })
      )
        return c.json(
          {
            success: false,
            error: 'Enter a valid credential-free tool server configuration.',
          },
          400,
        );
      // GET intentionally redacts env, so an ordinary edit round-trip omits it.
      // Omission and partial submission preserve untouched stored secrets.
      const merged: ToolDef = { ...next, ...update, id };
      if (launchChanged) {
        delete merged.probe;
        merged.executionReviewRequired = true;
      }
      if (Object.hasOwn(update, 'enabled')) {
        markIntegrationEnabledExplicit(merged);
      }
      if (
        !Object.hasOwn(update, 'enabled') &&
        !wasIntegrationEnabledExplicit(existing)
      ) {
        delete merged.enabled;
      }
      // #3483: the config writer records untrusted-content permission
      // changes; the authenticated request principal is who made them.
      const [author] = attribution(c, update);
      await mcpService.saveIntegration(merged, {
        ...author,
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
      });
      return c.json({
        success: true,
        ...(launchChanged && { data: { enabled: false } }),
      });
    } catch (error: unknown) {
      if (error instanceof ToolServerChangedError)
        return c.json(
          {
            success: false,
            code: TOOL_SERVER_CHANGED_CODE,
            error: TOOL_SERVER_CHANGED_MESSAGE,
          },
          409,
        );
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  // Delete integration (DELETE /integrations/:id)
  app.delete('/:id', async (c) => {
    try {
      const id = param(c, 'id');
      // CI-R7: the runtime re-registers its own tool servers on every start,
      // so this delete removed the directory and the row came back on the
      // next reload — the caller was told an irreversible action succeeded
      // and nothing had happened. Refuse it, and name why.
      if (isRuntimeManagedIntegrationId(id)) {
        return c.json(
          {
            success: false,
            error:
              'This tool server is built into Station and is re-created every time it starts, so it cannot be deleted. Disable it instead.',
          },
          409,
        );
      }
      await mcpService.deleteIntegration(id);
      return c.json({ success: true });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  // Reconnect integration (POST /integrations/:id/reconnect)
  app.post('/:id/reconnect', async (c) => {
    let phase: 'checking' | 'probing' | 'activating' = 'checking';
    try {
      toolDefinitionOps.add(1, { op: 'reconnect' });
      const id = param(c, 'id');
      const body = await c.req.json().catch(() => ({}));
      const reviewed = z
        .object({ executionReview: reviewKey.optional() })
        .safeParse(body);
      if (!reviewed.success)
        return c.json(
          {
            success: false,
            persisted: false,
            error: 'Review the saved tool server again.',
          },
          400,
        );
      const current = await mcpService.getIntegration(id);
      if (launchesCommand(current) && !isRuntimeManagedIntegrationId(id)) {
        const refused = refuseUngrantedCommandChoice(c, { persisted: false });
        if (refused) return refused;
      }
      phase = 'probing';
      const def = await mcpService.probeIntegration(
        id,
        accountActor(c),
        reviewed.data.executionReview,
      );
      phase = 'activating';
      if (def.enabled !== false) await reinitialize();
      return c.json({ success: true, data: integrationReadProjection(def) });
    } catch (error: unknown) {
      if (
        phase === 'checking' ||
        (phase === 'probing' && error instanceof ToolServerWriteRefused)
      )
        return c.json(
          { success: false, persisted: false, error: errorMessage(error) },
          400,
        );
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  const validateToggle = validate(integrationEnabledSchema, {
    writeRefusal: true,
  });
  app.post('/:id/enabled', validateToggle, async (c) => {
    let saving = false;
    try {
      const id = param(c, 'id');
      const body = getBody(c) as {
        enabled?: unknown;
        executionReview?: string;
      };
      if (typeof body.enabled !== 'boolean')
        throw new Error('enabled must be boolean');
      if (
        body.enabled &&
        !isRuntimeManagedIntegrationId(id) &&
        launchesCommand(await mcpService.getIntegration(id))
      ) {
        const refused = refuseUngrantedCommandChoice(c, { persisted: false });
        if (refused) return refused;
      }
      const result = await persistAndActivate(id, () => {
        saving = true;
        return mcpService.setEnabled(
          id,
          body.enabled as boolean,
          body.executionReview,
        );
      });
      if (!result.applied) {
        return c.json(
          { success: false, error: result.error, persisted: false },
          result.status,
        );
      }
      if ('status' in result && result.status === 202) {
        return c.json({ success: true, data: result.data }, 202);
      }
      return c.json({
        success: true,
        data: integrationReadProjection(result.def),
      });
    } catch (error: unknown) {
      return c.json(
        {
          success: false,
          error: errorMessage(error),
          ...(!saving || error instanceof ToolServerWriteRefused
            ? { persisted: false }
            : {}),
        },
        400,
      );
    }
  });

  app.post('/:id/app-resource', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const enabled = () =>
      mcpUiCallDeps.appDataPreview?.select({
        enabled: () => true,
        disabled: () => false,
      }) === true;
    if (!enabled())
      return c.json(
        {
          success: false,
          code: 'feature_preview_disabled',
          previewId: 'connected-app-data',
          settingsPath:
            '/settings?view=feature-previews&highlight=feature-previews',
          error:
            'Enable Connected app data in Settings → Advanced → Feature previews.',
        },
        404,
      );
    const actor = accountActor(c);
    if (!actor || requestMayBeAnAgent(c.req.raw))
      return c.json(
        { success: false, error: 'A personal Station account is required.' },
        403,
      );
    const result = appResourceSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!result.success)
      return c.json(
        { success: false, error: 'Expected a source, resource and action.' },
        400,
      );
    try {
      const data = await mcpService.readAppResource(
        param(c, 'id'),
        actor.principalId,
        result.data,
        c.req.raw.signal,
        enabled,
      );
      if (!enabled() || accountActor(c)?.principalId !== actor.principalId)
        throw new Error();
      return c.json({ success: true, data });
    } catch {
      return c.json(
        { success: false, error: 'Could not read the connected resource.' },
        502,
      );
    }
  });

  app.post('/:id/oauth/authorize', async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        mode?: unknown;
      } & Record<string, unknown>;
      if (body.mode !== 'local' && body.mode !== 'remote')
        throw new Error('mode must be local or remote');
      const data = await mcpService.startOAuth(
        param(c, 'id'),
        body.mode,
        accountActor(c, body),
        body.scopes === undefined
          ? {}
          : { scopes: parseRequestedOAuthScopes(body.scopes) },
      );
      return c.json({ success: true, data });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  app.post('/:id/oauth/callback', async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        callbackUrl?: unknown;
      } & Record<string, unknown>;
      if (typeof body.callbackUrl !== 'string')
        throw new Error('callbackUrl must be a string');
      const def = await mcpService.finishOAuth(
        param(c, 'id'),
        body.callbackUrl,
        accountActor(c, body),
      );
      // A person's first connection may record the tool catalog Agents load
      // that integration's tools from; reload so they appear.
      if (def.credentialOwnership && def.enabled !== false)
        await reinitialize().catch(() => undefined);
      return c.json({ success: true, data: integrationReadProjection(def) });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  // #3279: the caller's own account state (owner and availability only).
  app.get('/:id/account', async (c) => {
    try {
      const projectSlug = c.req.query('projectSlug');
      const data = await mcpService.getAccountStatus(
        param(c, 'id'),
        accountActor(c, projectSlug ? { projectSlug } : {}),
      );
      return c.json({ success: true, data });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  app.delete('/:id/account', async (c) => {
    try {
      const projectSlug = c.req.query('projectSlug');
      const data = await mcpService.disconnectAccount(
        param(c, 'id'),
        accountActor(c, projectSlug ? { projectSlug } : {}),
      );
      return c.json({ success: true, data });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  app.post(
    '/:id/tools/apply',
    validate(integrationToolsApplySchema),
    async (c) => {
      try {
        const body = getBody(c) as { disabledTools?: unknown };
        if (
          !Array.isArray(body.disabledTools) ||
          !body.disabledTools.every((v) => typeof v === 'string')
        ) {
          throw new Error('disabledTools must be an array of strings');
        }
        const id = param(c, 'id');
        const result = await persistAndActivate(id, () =>
          mcpService.applyDisabledTools(id, body.disabledTools as string[]),
        );
        if (!result.applied) {
          return c.json(
            { success: false, error: result.error, persisted: false },
            result.status,
          );
        }
        if ('status' in result && result.status === 202) {
          return c.json({ success: true, data: result.data }, 202);
        }
        return c.json({
          success: true,
          data: integrationReadProjection(result.def),
        });
      } catch (error: unknown) {
        return c.json({ success: false, error: errorMessage(error) }, 400);
      }
    },
  );

  return app;
}
