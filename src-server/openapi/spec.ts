import { z } from 'zod';
import { type ZodTypeAny as ZodV3TypeAny, z as zV3 } from 'zod/v3';
import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  agentCreateSchema,
  agentUpdateSchema,
  appConfigUpdateSchema,
  integrationSchema,
  localSkillCreateSchema,
  localSkillUpdateSchema,
  pluginInstallSchema,
  pluginOverridesSchema,
  pluginPreviewSchema,
  pluginRecoverySchema,
  pluginValidateSchema,
  registryInstallSchema,
  skillImportSchema,
  skillOutcomeSchema,
} from '../routes/schemas/schemas.js';

type HttpMethod = 'delete' | 'get' | 'post' | 'put';

type Operation = {
  operationId: string;
  requestBodySchema?: unknown;
  responseBodySchema?: unknown;
  summary: string;
  tags: string[];
  /**
   * Statuses this operation actually answers with, beyond the 200/400/500
   * every operation shares. Documenting only the shared three made the
   * generated document describe responses the routes do not have and omit the
   * ones they do — a partial import's 207, a command clash's 409 (review
   * finding 7).
   */
  responses?: Record<number, string>;
};

const JSON_CONTENT_TYPE = 'application/json';
const integrationUpdateSchema = integrationSchema.partial();
const unavailableFixSchema = z.object({
  kind: z.enum([
    'model-connection',
    'engine-disabled',
    'cli-missing',
    'connection-broken',
    'agent-configuration',
    'unknown',
    'policy',
    'none',
  ]),
  target: z.string().optional(),
});
const enrichedAgentSchema = z
  .object({ unavailableFix: unavailableFixSchema.optional() })
  .passthrough();
const agentCatalogResponseSchema = z.object({
  success: z.literal(true),
  data: z.array(enrichedAgentSchema),
});
const appConfigResponseSchema = zV3
  .object({
    success: zV3.literal(true),
    data: zV3
      .object({
        agentConnections: zV3
          .record(
            zV3
              .object({
                config: zV3
                  .object({
                    envConfigured: zV3.array(zV3.string()).optional(),
                    binaryPath: zV3.string().optional(),
                  })
                  .passthrough()
                  .optional(),
              })
              .passthrough(),
          )
          .optional(),
      })
      .passthrough(),
  })
  .passthrough();

const engineInventoryResponseSchema = zV3
  .object({
    success: zV3.literal(true),
    data: zV3.array(
      zV3
        .object({
          config: zV3
            .object({
              envConfigured: zV3.array(zV3.string()).optional(),
              binaryPath: zV3.string().optional(),
            })
            .passthrough(),
          addedBy: zV3
            .literal('station')
            .optional()
            .describe(
              'Absent for an explicit Add or an older Station that did not record who added it.',
            ),
        })
        .passthrough(),
    ),
  })
  .passthrough();

const FIRST_PASS_PATHS: Record<
  string,
  Partial<Record<HttpMethod, Operation>>
> = {
  '/config/app': {
    get: {
      operationId: 'getAppConfig',
      responseBodySchema: appConfigResponseSchema,
      summary: 'Get application configuration',
      tags: ['config'],
    },
    put: {
      operationId: 'updateAppConfig',
      requestBodySchema: appConfigUpdateSchema,
      responseBodySchema: appConfigResponseSchema,
      summary: 'Update application configuration',
      tags: ['config'],
      responses: {
        403: 'The setting is locked by managed policy or the caller lacks engine sign-in or command authority.',
      },
    },
  },
  '/agents': {
    get: {
      operationId: 'listAgents',
      responseBodySchema: agentCatalogResponseSchema,
      summary: 'List enriched agents',
      tags: ['agents'],
    },
    post: {
      operationId: 'createAgent',
      requestBodySchema: agentCreateSchema,
      summary: 'Create an agent',
      tags: ['agents'],
    },
  },
  '/api/connections/agents': {
    get: {
      operationId: 'listEngineConnections',
      responseBodySchema: engineInventoryResponseSchema,
      summary: 'List added engine connections',
      tags: ['connections'],
    },
  },
  '/agents/{slug}': {
    put: {
      operationId: 'updateAgent',
      requestBodySchema: agentUpdateSchema,
      summary: 'Update an agent',
      tags: ['agents'],
    },
    delete: {
      operationId: 'deleteAgent',
      summary: 'Delete an agent',
      tags: ['agents'],
    },
  },
  '/integrations': {
    get: {
      operationId: 'listIntegrations',
      summary: 'List integrations',
      tags: ['integrations'],
    },
    post: {
      operationId: 'createIntegration',
      requestBodySchema: integrationSchema,
      summary: 'Create or update an integration',
      tags: ['integrations'],
    },
  },
  '/integrations/{id}': {
    get: {
      operationId: 'getIntegration',
      summary: 'Get an integration',
      tags: ['integrations'],
    },
    put: {
      operationId: 'updateIntegration',
      requestBodySchema: integrationUpdateSchema,
      summary: 'Update an integration',
      tags: ['integrations'],
    },
    delete: {
      operationId: 'deleteIntegration',
      summary: 'Delete an integration',
      tags: ['integrations'],
    },
  },
  '/integrations/{id}/reconnect': {
    post: {
      operationId: 'reconnectIntegration',
      summary: 'Reconnect an integration',
      tags: ['integrations'],
    },
  },
  '/api/skills': {
    get: {
      operationId: 'listSkills',
      summary: 'List installed skills',
      tags: ['skills'],
    },
  },
  '/api/skills/{name}': {
    get: {
      operationId: 'getSkill',
      summary: 'Get a skill (resolves a legacy identifier)',
      tags: ['skills'],
    },
    put: {
      operationId: 'updateSkill',
      requestBodySchema: localSkillUpdateSchema,
      summary: 'Update a local skill, including its command and variables',
      tags: ['skills'],
      responses: {
        409: 'Read-only skill, or a command word another skill already holds',
      },
    },
    delete: {
      operationId: 'deleteSkill',
      summary: 'Remove an installed skill',
      tags: ['skills'],
    },
  },
  '/api/skills/local': {
    post: {
      operationId: 'createLocalSkill',
      requestBodySchema: localSkillCreateSchema,
      summary: 'Create a local skill package',
      tags: ['skills'],
      responses: {
        201: 'Created',
        409: 'A command word another skill already holds',
      },
    },
  },
  '/api/skills/import': {
    post: {
      operationId: 'importSkills',
      requestBodySchema: skillImportSchema,
      summary: 'Import markdown files as local skills',
      tags: ['skills'],
      responses: {
        201: 'Every file imported',
        207: 'Per-file results; at least one file did not import',
      },
    },
  },
  '/api/skills/{name}/run': {
    post: {
      operationId: 'trackSkillRun',
      summary: 'Track a skill run',
      tags: ['skills'],
      responses: {
        404: 'No skill answers to that name or legacy identifier',
        503: 'Usage counters are unreadable; they were left untouched',
      },
    },
  },
  '/api/skills/{name}/outcome': {
    post: {
      operationId: 'recordSkillOutcome',
      requestBodySchema: skillOutcomeSchema,
      summary: 'Record skill outcome quality',
      tags: ['skills'],
      responses: {
        404: 'No skill answers to that name or legacy identifier',
        503: 'Usage counters are unreadable; they were left untouched',
      },
    },
  },
  '/api/registry/plugins': {
    get: {
      operationId: 'listRegistryPlugins',
      summary: 'List available registry plugins',
      tags: ['registry'],
    },
  },
  '/api/registry/plugins/installed': {
    get: {
      operationId: 'listInstalledRegistryPlugins',
      summary: 'List installed registry plugins',
      tags: ['registry'],
    },
  },
  '/api/registry/plugins/install': {
    post: {
      operationId: 'installRegistryPlugin',
      requestBodySchema: registryInstallSchema,
      summary: 'Install a plugin from the registry',
      tags: ['registry'],
      responses: {
        202: 'Installed; runtime activation, withdrawn plugin command effects still winding down, or a withdrawal that could not be recorded (commandEffectsUnavailable)',
        409: 'Registry trust or reviewed installation state refused; inspect and review again',
      },
    },
  },
  '/api/registry/plugins/{id}': {
    delete: {
      operationId: 'uninstallRegistryPlugin',
      summary: 'Uninstall a registry plugin',
      tags: ['registry'],
      responses: {
        202: 'Removed; runtime activation, withdrawn plugin command effects still winding down, or a withdrawal that could not be recorded (commandEffectsUnavailable)',
      },
    },
  },
  '/api/plugins': {
    get: {
      operationId: 'listPlugins',
      summary: 'List installed plugins',
      tags: ['plugins'],
    },
  },
  '/api/plugins/preview': {
    post: {
      operationId: 'previewPluginInstall',
      requestBodySchema: pluginPreviewSchema,
      summary: 'Preview a plugin before install',
      tags: ['plugins'],
      responses: {
        409: 'Registry trust or reviewed installation state refused; inspect and review again',
      },
    },
  },
  '/api/plugins/validate': {
    post: {
      operationId: 'validatePlugin',
      requestBodySchema: pluginValidateSchema,
      summary:
        'Check a local plugin folder for authoring errors without installing, copying, or building it (local absolute paths only)',
      tags: ['plugins'],
    },
  },
  '/api/plugins/install': {
    post: {
      operationId: 'installPlugin',
      requestBodySchema: pluginInstallSchema,
      summary: 'Install a plugin from a source',
      tags: ['plugins'],
      responses: {
        202: 'Installed over an existing plugin; runtime activation, withdrawn plugin command effects still winding down, or a withdrawal that could not be recorded (commandEffectsUnavailable)',
        409: 'Registry trust or reviewed installation state refused; inspect and review again',
      },
    },
  },
  '/api/plugins/check-updates': {
    get: {
      operationId: 'checkPluginUpdates',
      summary: 'Check installed plugins for updates',
      tags: ['plugins'],
    },
  },
  '/api/plugins/{name}/recovery-preview': {
    get: {
      operationId: 'previewPluginRecovery',
      summary:
        'Inspect retained plugin recovery and fresh permission requirements',
      tags: ['plugins'],
      responses: {
        409: 'Installation or registry trust cannot be recovered in its current state',
        503: 'Permission storage is unavailable',
      },
    },
  },
  '/api/plugins/{name}/recover': {
    post: {
      operationId: 'recoverPlugin',
      requestBodySchema: pluginRecoverySchema,
      summary:
        'Recover a retained plugin with freshly reviewed permission revisions',
      tags: ['plugins'],
      responses: {
        202: 'Recovery accepted; runtime activation, withdrawn plugin command effects still winding down, or a withdrawal that could not be recorded (commandEffectsUnavailable)',
        409: 'Recovery, permission or registry trust revision refused; review again',
        503: 'Permission storage is unavailable',
      },
    },
  },
  '/api/plugins/{name}/update': {
    post: {
      operationId: 'updatePlugin',
      summary: 'Update an installed plugin',
      tags: ['plugins'],
      responses: {
        202: 'Updated; runtime activation, withdrawn plugin command effects still winding down, or a withdrawal that could not be recorded (commandEffectsUnavailable)',
        409: 'Registry trust or reviewed installation state refused; inspect and review again',
      },
    },
  },
  '/api/plugins/{name}': {
    delete: {
      operationId: 'deletePlugin',
      summary: 'Delete an installed plugin',
      tags: ['plugins'],
      responses: {
        202: 'Removed; runtime activation, withdrawn plugin command effects still winding down, or a withdrawal that could not be recorded (commandEffectsUnavailable)',
      },
    },
  },
  '/api/plugins/{name}/command-effects': {
    post: {
      operationId: 'admitPluginCommandEffect',
      summary: 'Admit one plugin palette command effect for a browser document',
      tags: ['plugins'],
      responses: {
        403: 'Plugin commands are unavailable on hosted deployments',
        404: 'The plugin is absent or not visible to the caller',
        409: 'Refused: expired request, changed generation, undeclared or unavailable command, unmet requirement, capacity, or a cancelled or conflicting request',
        503: 'Plugin command effects or permissions are unavailable',
      },
    },
  },
  '/api/plugins/command-effects/settlements': {
    post: {
      operationId: 'settlePluginCommandEffects',
      summary:
        'Record how a browser document settled its plugin command effects',
      tags: ['plugins'],
      responses: {
        403: 'Plugin commands are unavailable on hosted deployments',
        409: 'At least one item conflicts with an earlier terminal outcome',
        503: 'Plugin command effects are unavailable',
      },
    },
  },
  '/api/plugins/command-effects/withdrawals': {
    get: {
      operationId: 'listPluginCommandWithdrawals',
      summary:
        'List open plugin command withdrawals, then the most recent closed ones (operator only)',
      tags: ['plugins'],
      responses: {
        403: 'Only the Station operator can read withdrawals',
        503: 'Plugin command effects are unavailable',
      },
    },
  },
  '/api/plugins/command-effects/uncaptured': {
    get: {
      operationId: 'listUncapturedPluginCommandEffects',
      summary:
        'List outstanding plugin command effects no withdrawal captured (operator only)',
      tags: ['plugins'],
      responses: {
        403: 'Only the Station operator can read outstanding effects',
        503: 'Plugin command effects are unavailable',
      },
    },
  },
  '/api/plugins/command-effects/effects/{effectId}/abandon': {
    post: {
      operationId: 'abandonPluginCommandEffect',
      summary:
        'Abandon an aged outstanding effect no withdrawal captured (operator only)',
      tags: ['plugins'],
      responses: {
        403: 'Only the Station operator can abandon effects',
        404: 'Outstanding effect not found',
        409: 'The effect is captured by a withdrawal (resolve it instead) or is still too recent',
        503: 'Plugin command effects are unavailable',
      },
    },
  },
  '/api/plugins/command-effects/withdrawals/{id}': {
    get: {
      operationId: 'getPluginCommandWithdrawal',
      summary: 'Read a plugin command effect withdrawal (operator only)',
      tags: ['plugins'],
      responses: {
        403: 'Only the Station operator can read withdrawals',
        404: 'Withdrawal not found',
        503: 'Plugin command effects are unavailable',
      },
    },
  },
  '/api/plugins/command-effects/withdrawals/{id}/resolve': {
    post: {
      operationId: 'resolvePluginCommandWithdrawal',
      summary: 'Accept an indeterminate withdrawal (operator only)',
      tags: ['plugins'],
      responses: {
        403: 'Only the Station operator can resolve withdrawals',
        404: 'Withdrawal not found',
        409: 'The withdrawal is not indeterminate',
        503: 'Plugin command effects are unavailable',
      },
    },
  },
  '/api/plugins/reload': {
    post: {
      operationId: 'reloadPlugins',
      summary: 'Reload installed plugin providers',
      tags: ['plugins'],
    },
  },
  '/api/plugins/{name}/providers': {
    get: {
      operationId: 'getPluginProviders',
      summary: 'Get provider state for a plugin',
      tags: ['plugins'],
    },
  },
  '/api/plugins/{name}/overrides': {
    get: {
      operationId: 'getPluginOverrides',
      summary: 'Get plugin override state',
      tags: ['plugins'],
    },
    put: {
      operationId: 'updatePluginOverrides',
      requestBodySchema: pluginOverridesSchema,
      summary: 'Update plugin override state',
      tags: ['plugins'],
    },
  },
};

export function buildOpenApiSpec() {
  const schemas = collectSchemas();

  return {
    openapi: '3.1.0',
    info: {
      title: 'Station API',
      version: '0.1.0',
      description:
        'Generated OpenAPI for the first-pass Station portability route set.',
    },
    paths: Object.fromEntries(
      Object.entries(FIRST_PASS_PATHS).map(
        ([path, operations]): [string, PathItem] => {
          const item: PathItem = Object.fromEntries(
            Object.entries(operations).map(([method, operation]) => [
              method,
              buildOperation(operation),
            ]),
          );
          // Derived from the template itself rather than hand-listed per
          // operation, so a templated path can never ship without the required
          // parameter an OpenAPI validator demands — including the pre-existing
          const parameters = pathParameters(path);
          if (parameters.length > 0) item.parameters = parameters;
          return [path, item];
        },
      ),
    ),
    components: {
      schemas,
    },
  };
}

function buildOperation(operation: Operation) {
  return {
    operationId: operation.operationId,
    summary: operation.summary,
    tags: operation.tags,
    ...(operation.requestBodySchema
      ? {
          requestBody: {
            required: true,
            content: {
              [JSON_CONTENT_TYPE]: {
                schema: schemaRef(operation.requestBodySchema),
              },
            },
          },
        }
      : {}),
    responses: {
      200: {
        description: 'Success',
        ...(operation.responseBodySchema
          ? {
              content: {
                [JSON_CONTENT_TYPE]: {
                  schema: schemaRef(operation.responseBodySchema),
                },
              },
            }
          : {}),
      },
      400: {
        description: 'Validation or request error',
      },
      500: {
        description: 'Server error',
      },
      ...Object.fromEntries(
        Object.entries(operation.responses ?? {}).map(
          ([status, description]) => [status, { description }],
        ),
      ),
    },
  };
}

interface PathParameter {
  name: string;
  in: 'path';
  required: true;
  schema: { type: 'string' };
}

type PathItem = {
  parameters?: PathParameter[];
} & Partial<Record<HttpMethod, ReturnType<typeof buildOperation>>>;

/** The `{name}`-style segments of a path template, as OpenAPI parameters. */
function pathParameters(path: string): PathParameter[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((match) => ({
    name: match[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
}

function collectSchemas() {
  const entries = {
    AppConfigResponse: appConfigResponseSchema,
    AppConfigUpdate: appConfigUpdateSchema,
    AgentCreate: agentCreateSchema,
    AgentCatalogResponse: agentCatalogResponseSchema,
    EngineInventoryResponse: engineInventoryResponseSchema,
    AgentUpdate: agentUpdateSchema,
    Integration: integrationSchema,
    IntegrationUpdate: integrationUpdateSchema,
    PluginInstall: pluginInstallSchema,
    PluginOverrides: pluginOverridesSchema,
    PluginPreview: pluginPreviewSchema,
    PluginRecovery: pluginRecoverySchema,
    PluginValidate: pluginValidateSchema,
    RegistryInstall: registryInstallSchema,
    SkillCreate: localSkillCreateSchema,
    SkillImport: skillImportSchema,
    SkillOutcome: skillOutcomeSchema,
    SkillUpdate: localSkillUpdateSchema,
  } as const;

  return Object.fromEntries(
    Object.entries(entries).map(([name, schema]) => [
      name,
      // The catalog response is a passthrough projection. Keep the registry
      // heterogeneous at this OpenAPI boundary rather than forcing every
      // registered schema through the narrower object-union inference.
      zodToJsonSchema(schema as unknown as ZodV3TypeAny, {
        basePath: ['#', 'components', 'schemas', name],
      }),
    ]),
  );
}

function schemaRef(schema: unknown) {
  const lookup = new Map<unknown, string>([
    [appConfigResponseSchema, 'AppConfigResponse'],
    [appConfigUpdateSchema, 'AppConfigUpdate'],
    [agentCreateSchema, 'AgentCreate'],
    [agentCatalogResponseSchema, 'AgentCatalogResponse'],
    [engineInventoryResponseSchema, 'EngineInventoryResponse'],
    [agentUpdateSchema, 'AgentUpdate'],
    [integrationSchema, 'Integration'],
    [integrationUpdateSchema, 'IntegrationUpdate'],
    [pluginInstallSchema, 'PluginInstall'],
    [pluginOverridesSchema, 'PluginOverrides'],
    [pluginPreviewSchema, 'PluginPreview'],
    [pluginRecoverySchema, 'PluginRecovery'],
    [pluginValidateSchema, 'PluginValidate'],
    [registryInstallSchema, 'RegistryInstall'],
    [localSkillCreateSchema, 'SkillCreate'],
    [skillImportSchema, 'SkillImport'],
    [skillOutcomeSchema, 'SkillOutcome'],
    [localSkillUpdateSchema, 'SkillUpdate'],
  ]);

  const name = lookup.get(schema);
  if (!name) {
    throw new Error('Unknown schema reference requested for OpenAPI build');
  }

  return { $ref: `#/components/schemas/${name}` };
}
