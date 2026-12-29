import { STATION_READINESS_STATUSES } from '@kontourai/station-contracts/environment-security';
import { z } from 'zod/v3';
import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  agentCreateSchema,
  agentUpdateSchema,
  appConfigUpdateSchema,
  appResourceSchema,
  integrationSchema,
  localSkillCreateSchema,
  localSkillUpdateSchema,
  pluginInstallSchema,
  pluginInterruptedChangeSchema,
  pluginOverridesSchema,
  pluginPreviewSchema,
  pluginRecoverySchema,
  pluginValidateSchema,
  registryInstallSchema,
  skillImportSchema,
  skillOutcomeSchema,
} from '../routes/schemas/schemas.js';

export const httpMethods = [
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'head',
  'options',
] as const;

type HttpMethod = (typeof httpMethods)[number];

type Operation = {
  operationId: string;
  parameters?: {
    name: string;
    in: 'query';
    required?: boolean;
    description?: string;
    schema:
      | { type: 'string' }
      | { type: 'integer'; minimum: number; maximum: number };
  }[];
  requestBodySchema?: unknown;
  responseBodySchema?: unknown;
  summary: string;
  tags: (keyof typeof TOPICS)[];
  description?: string;
  created?: boolean;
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
  .object({
    slug: z.string().describe('Use this identifier in agent paths.'),
    name: z.string().optional(),
    available: z.boolean().optional(),
    unavailableReason: z.string().optional(),
    unavailableFix: unavailableFixSchema.optional(),
  })
  .passthrough();
const agentCatalogResponseSchema = z
  .object({
    success: z.literal(true),
    data: z.array(enrichedAgentSchema),
  })
  .passthrough();
const appConfigResponseSchema = z
  .object({
    success: z.literal(true),
    data: z
      .object({
        agentConnections: z
          .record(
            z
              .object({
                config: z
                  .object({
                    envConfigured: z.array(z.string()).optional(),
                    binaryPath: z.string().optional(),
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

const engineInventoryResponseSchema = z
  .object({
    success: z.literal(true),
    data: z.array(
      z
        .object({
          config: z
            .object({
              envConfigured: z.array(z.string()).optional(),
              binaryPath: z.string().optional(),
            })
            .passthrough(),
          addedBy: z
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

const peerReadinessResponse = z.object({
  success: z.literal(true),
  data: z.object({
    environmentId: z.string(),
    apiBase: z.string(),
    updatedAt: z.number().int(),
    readiness: z.object({
      status: z.enum(STATION_READINESS_STATUSES),
      reason: z.literal('identity-mismatch').optional(),
      checkedAt: z.number().int().describe('Unix time in milliseconds'),
    }),
  }),
});

const updateStateSchema = z
  .object({
    supported: z
      .boolean()
      .describe('Whether this service can stage and apply updates.'),
    currentVersion: z.string().nullable(),
    progress: z.object({ state: z.string() }).passthrough(),
    applyWhenIdle: z
      .object({
        version: z.string(),
        waitingForTurns: z.number().int().nonnegative().optional(),
      })
      .passthrough()
      .nullable(),
  })
  .passthrough();

const identitySchema = z
  .object({
    instanceId: z.string().describe('Local instance name.'),
    bootId: z.string().describe('Changes each time the server starts.'),
    sha: z.string().describe('Source revision reported by this server.'),
  })
  .passthrough();

const TOPICS = {
  server:
    'Check which Station answered and whether it is ready to identify itself.',
  agents:
    'Find available agents and edit their definitions. Use the slug from the catalog in agent paths.',
  connections: 'Inspect the engines this Station can use to run agents.',
  config:
    'Read and update settings on this Station. Managed policy may lock individual settings.',
  skills: 'Create reusable instructions, import Markdown and record usage.',
  integrations:
    'Manage tool servers and reconnect an integration after its settings change.',
  registry:
    'Browse the plugin catalog and manage installations from the registry.',
  plugins:
    'Preview permissions before installing. Check provider state after an update or recovery.',
  projects: 'Find Projects and the tasks you can open on this Station.',
  sessions: 'Find work sessions to follow from this device.',
  'fleet and remote work':
    'Inspect paired Stations and delegated work. Execution and inference have separate grants.',
  'people and sharing':
    'Read a room with your own membership. Access to a Project does not grant permission to run work on a peer.',
};

const REVIEWED_PATHS: Record<string, Partial<Record<HttpMethod, Operation>>> = {
  '/api/system/identity': {
    get: {
      operationId: 'getServerIdentity',
      summary: 'Identify this Station and its current boot',
      description:
        'Compare the instance, boot ID and revision with the server you intended to reach. A restart changes the boot ID.',
      tags: ['server'],
      responseBodySchema: identitySchema,
      responses: { 503: 'Station cannot provide a complete identity yet.' },
    },
  },
  '/api/system/status': {
    get: {
      operationId: 'getServerStatus',
      summary: 'Inspect server setup and runtime status',
      tags: ['server'],
    },
  },
  '/api/system/core-update/state': {
    get: {
      operationId: 'getServerUpdateState',
      summary: 'Read server update progress without starting a check',
      description:
        'When supported is true, progress reports the service update and applyWhenIdle records any pending restart. A built-in server updates with Desktop.',
      tags: ['server'],
      responseBodySchema: updateStateSchema,
    },
  },
  '/api/projects': {
    get: {
      operationId: 'listProjects',
      summary: 'List visible Projects',
      tags: ['projects'],
    },
  },
  '/api/tasks': {
    get: {
      operationId: 'listTasks',
      summary: 'List tasks on this Station',
      description:
        'Optionally filter by projectId and limit the response to 1–100 tasks.',
      tags: ['projects'],
      parameters: [
        { name: 'projectId', in: 'query', schema: { type: 'string' } },
        {
          name: 'limit',
          in: 'query',
          schema: { type: 'integer', minimum: 1, maximum: 100 },
        },
      ],
    },
  },
  '/api/tasks/{taskId}/review': {
    get: {
      operationId: 'getTaskReview',
      summary: 'Read the review for a task',
      tags: ['projects'],
    },
  },
  '/api/orchestration/sessions': {
    get: {
      operationId: 'listSessions',
      summary: 'List work sessions visible to the caller',
      tags: ['sessions'],
    },
  },
  '/api/orchestration/delegations': {
    get: {
      operationId: 'listDelegations',
      summary: 'List delegated work',
      description:
        'Use environmentId to select a remote Station. The receiving Station owns execution.',
      tags: ['fleet and remote work'],
      parameters: [
        { name: 'environmentId', in: 'query', schema: { type: 'string' } },
        {
          name: 'limit',
          in: 'query',
          schema: { type: 'integer', minimum: 1, maximum: 100 },
        },
      ],
      responses: { 503: 'Delegated task inventory is unavailable.' },
    },
  },
  '/api/environments/peers': {
    get: {
      operationId: 'listPeers',
      summary: 'List paired Stations',
      tags: ['fleet and remote work'],
    },
  },
  '/api/environments/peers/readiness': {
    get: {
      operationId: 'checkPeerReadiness',
      summary: 'Check a saved Station connection (Station Fleet preview)',
      description:
        'With Station Fleet enabled, use both values from the same entry in `GET /api/environments/peers`. The sending Station checks the saved address without forwarding credentials. A successful check reports reachability, even if the peer is offline. If the identity changed, verify the address with its owner.',
      tags: ['fleet and remote work'],
      parameters: [
        {
          name: 'environmentId',
          in: 'query',
          required: true,
          description: 'Saved Station identifier',
          schema: { type: 'string' },
        },
        {
          name: 'updatedAt',
          in: 'query',
          required: true,
          description:
            'Saved connection timestamp in milliseconds, copied from the peer list',
          schema: {
            type: 'integer',
            minimum: 0,
            maximum: Number.MAX_SAFE_INTEGER,
          },
        },
      ],
      responseBodySchema: peerReadinessResponse,
      responses: {
        403: 'Managing connections requires access:manage.',
        404: 'Station Fleet is disabled or this server lacks connection checks.',
        409: 'The connection changed. Read the peer list again.',
        429: 'Other checks are running. Wait for Retry-After before checking again.',
      },
    },
  },
  '/api/projects/{slug}/room': {
    get: {
      operationId: 'getProjectRoom',
      summary: 'Read the default room for a Project',
      tags: ['people and sharing'],
    },
  },
  '/api/tasks/{taskId}/room': {
    get: {
      operationId: 'getTaskRoom',
      summary: 'Read the room for a task',
      tags: ['people and sharing'],
    },
  },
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
      summary: 'List agents and their availability',
      description:
        'Includes saved agents that could not start. Check availability before choosing an agent for a conversation.',
      tags: ['agents'],
    },
    post: {
      operationId: 'createAgent',
      created: true,
      responses: { 202: 'Agent saved. Runtime activation is pending.' },
      requestBodySchema: agentCreateSchema,
      summary: 'Create an agent',
      tags: ['agents'],
    },
  },
  '/api/agents': {
    get: {
      operationId: 'listAgentAvailability',
      responseBodySchema: agentCatalogResponseSchema,
      summary: 'Check agent availability and suggested fixes',
      description:
        'Use this catalog for engine-specific checks. An unavailable agent may need a model connection or a change to its engine settings.',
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
      responses: { 202: 'Change saved. Runtime activation is pending.' },
      requestBodySchema: agentUpdateSchema,
      summary: 'Update an agent',
      tags: ['agents'],
    },
    delete: {
      operationId: 'deleteAgent',
      responses: { 202: 'Change saved. Runtime activation is pending.' },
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
  '/integrations/{id}/app-resource': {
    post: {
      operationId: 'readConnectedAppResource',
      summary:
        'Check or read the personal JSON resource configured for trusted apps',
      tags: ['integrations'],
      requestBodySchema: appResourceSchema,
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
      created: true,
      requestBodySchema: localSkillCreateSchema,
      summary: 'Create a local skill package',
      tags: ['skills'],
      responses: {
        409: 'A command word another skill already holds',
      },
    },
  },
  '/api/skills/import': {
    post: {
      operationId: 'importSkills',
      created: true,
      requestBodySchema: skillImportSchema,
      summary: 'Import Markdown files as local skills',
      description:
        'A 201 means every file imported. On 207, inspect data.results for each filename and retry only the failed files.',
      tags: ['skills'],
      responses: {
        207: 'Per-file results; at least one file did not import',
      },
    },
  },
  '/api/skills/{name}/run': {
    post: {
      operationId: 'trackSkillRun',
      summary: 'Record a skill run',
      description:
        'Updates the usage counter. This call does not execute the skill.',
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
      description:
        'Preview the source first with `POST /api/plugins/preview`. If the review is stale, preview again before retrying.',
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
  '/api/plugins/{name}/confirm-interrupted-change': {
    post: {
      operationId: 'confirmInterruptedPluginChange',
      requestBodySchema: pluginInterruptedChangeSchema,
      summary:
        'Confirm that no other Station is still changing a plugin (operator only)',
      tags: ['plugins'],
      responses: {
        409: 'A process that may be changing the plugin is running, or the change is not the one shown',
      },
    },
  },
  '/api/plugins/{name}/files-put-aside': {
    delete: {
      operationId: 'deletePluginFilesPutAside',
      summary:
        'Delete the earlier files Station put aside when it changed a plugin (operator only)',
      tags: ['plugins'],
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

export function buildOpenApiSpec(
  introduction = 'This reference covers selected HTTP operations on one Station server.',
) {
  const schemas = collectSchemas();

  return {
    openapi: '3.1.0',
    info: {
      title: 'Station API',
      version: '0.1.0',
      description: [
        introduction,
        '**Start here** — read `GET /api/system/identity` to check your target, then `GET /agents` to see which agents are available.',
        '**Access** — open API docs from the desktop tray to use a browser session. API clients send a scoped credential in the `Authorization: Bearer …` header. Keep credentials out of URLs.',
        '**Errors** — sign in again on 401. On 403, check the grant and server policy. A 404 can mean the resource is hidden or this Station lacks the feature.',
      ].join('\n\n'),
    },
    servers: [{ url: '/', description: 'This Station' }],
    tags: Object.entries(TOPICS).map(([name, description]) => ({
      name,
      description,
    })),
    paths: Object.fromEntries(
      Object.entries(REVIEWED_PATHS).map(
        ([path, operations]): [string, PathItem] => {
          const item: PathItem = Object.fromEntries(
            Object.entries(operations).map(([method, operation]) => [
              method,
              buildOperation(operation),
            ]),
          );
          // Derived from the template itself rather than hand-listed per
          // operation, so a templated path can never ship without the required
          // parameter an OpenAPI validator demands.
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
  const success = {
    description: operation.created ? 'Created' : 'Success',
    ...(operation.responseBodySchema
      ? {
          content: {
            [JSON_CONTENT_TYPE]: {
              schema: schemaRef(operation.responseBodySchema),
            },
          },
        }
      : {}),
  };
  return {
    operationId: operation.operationId,
    ...(operation.parameters ? { parameters: operation.parameters } : {}),
    summary: operation.summary,
    ...(operation.description ? { description: operation.description } : {}),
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
      ...(operation.created ? { 201: success } : { 200: success }),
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

const schemaEntries = {
  PeerReadinessResponse: peerReadinessResponse,
  ServerIdentity: identitySchema,
  ServerUpdateState: updateStateSchema,
  AppConfigResponse: appConfigResponseSchema,
  AppConfigUpdate: appConfigUpdateSchema,
  AgentCreate: agentCreateSchema,
  AgentCatalogResponse: agentCatalogResponseSchema,
  EngineInventoryResponse: engineInventoryResponseSchema,
  AgentUpdate: agentUpdateSchema,
  AppResource: appResourceSchema,
  Integration: integrationSchema,
  IntegrationUpdate: integrationUpdateSchema,
  PluginInstall: pluginInstallSchema,
  PluginInterruptedChange: pluginInterruptedChangeSchema,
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

function collectSchemas() {
  return Object.fromEntries(
    Object.entries(schemaEntries).map(([name, schema]) => [
      name,
      zodToJsonSchema(schema, {
        basePath: ['#', 'components', 'schemas', name],
      }),
    ]),
  );
}

function schemaRef(schema: unknown) {
  const name = Object.entries(schemaEntries).find(
    ([, value]) => value === schema,
  )?.[0];
  if (!name) {
    throw new Error('Unknown schema reference requested for OpenAPI build');
  }

  return { $ref: `#/components/schemas/${name}` };
}
