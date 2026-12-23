import type { ACPEngineSetupEntry } from '@kontourai/station-contracts/acp';
import {
  createIntegration,
  deleteIntegration,
  getIntegration,
  listIntegrations,
  listPlugins,
  PluginCollectionHttpError,
} from '@kontourai/station-sdk/client';
import { z } from 'zod';

import {
  pluginValidateResult,
  refusePluginValidateSource,
} from '../services/plugins/plugin-validate-source.js';
import type { StationControlToolRegistry } from './station-control-mcp-server.js';
import {
  api,
  controlRequestOptions,
  jsonToolResult,
  navigateTo,
  resolveControlApiBase,
  toToolEnvelope as toPlatformEnvelope,
} from './station-control-shared.js';

/**
 * archive#167: `list_integrations`/`get_integration`/`create_integration`/
 * `delete_integration` run through `@kontourai/station-sdk/client`'s
 * canonical `client/integrations.ts` fetchers instead of this file's own
 * inline `api()` calls, the same approach as
 * `station-control-agent-tools.ts`. `apiBase` is resolved on every call;
 * see `controlApiBase` below (archive#1195).
 *
 * `list_registry_integrations`/`install_registry_integration` are left on
 * the pre-#167 `api()` passthrough: no canonical `@kontourai/station-sdk/client`
 * fetcher exists for `GET /api/registry/integrations` or
 * `POST /api/registry/integrations/install` (the archive#167 audit's
 * triplication table only named the 6 bare `/integrations` operations for
 * `client/integrations.ts` — the only registry-integrations consumer today,
 * `packages/sdk/src/query-domains/catalogRequests.ts`, resolves its own
 * `apiBase` via the React-coupled `_getApiBase()` singleton and is not part
 * of the portable `client/**` surface). Documented, narrow exception, same
 * class as `station-control-agent-tools.ts`'s `get_agent` and
 * `station-control-catalog-tools.ts`'s `uninstall_skill`.
 *
 * `list_providers`, `create_provider`, `install_plugin`,
 * `check_plugin_updates`, `update_plugin`, `remove_plugin` stay on `api()` —
 * none are in the archive#167 audit's triplication table (providers/plugins have
 * their own separate CLI-gap findings, not duplication).
 */
// archive#1195: resolved fresh on every call (see station-control-shared.ts's
// `api()` doc comment) -- a module-load-time freeze here would be wrong once
// these same tool registrations are reachable from Station's own long-lived
// process (station-control-mcp-route.ts), not only a freshly-spawned stdio
// child whose env was already correct before the module ever loaded.
function controlApiBase(): string {
  return resolveControlApiBase();
}

async function listPluginEnvelope() {
  try {
    return {
      plugins: await listPlugins(controlApiBase(), controlRequestOptions()),
    };
  } catch (error) {
    if (error instanceof PluginCollectionHttpError) return error.envelope;
    throw error;
  }
}

/**
 * The agent and conversation a proposing call came from. Stamped by
 * `mcp-manager.ts` for Station's own agents (overwriting anything the model
 * wrote); an external engine may supply or omit it. The route honours it
 * only for Station's internal caller class, and only as display provenance.
 */
const sourceContextSchema = z
  .object({
    agentSlug: z.string().min(1).max(128).optional(),
    conversationId: z.string().min(1).max(256).optional(),
    attestation: z.string().min(1).max(128).optional(),
  })
  .strict()
  .optional();

/**
 * Says plainly what happened: a proposal exists, nothing was changed. The
 * route's own envelope is kept whole so a refusal (cap, unknown plugin, bad
 * source) reads exactly as the route wrote it.
 */
function proposalToolResult(
  response: unknown,
  kind: 'install' | 'update' | 'remove',
) {
  const envelope = (response ?? {}) as {
    success?: boolean;
    deduplicated?: boolean;
    proposal?: { id?: string };
  };
  const changed =
    kind === 'install'
      ? { installed: false }
      : kind === 'update'
        ? { updated: false }
        : { removed: false };
  if (envelope.success !== true) return { ...changed, ...envelope };
  return {
    ...changed,
    ...envelope,
    message: envelope.deduplicated
      ? 'This change was already proposed and is still open. A person completes it from Apps › Library; nothing was changed.'
      : 'Proposed. A person sees this in Needs attention and completes it from Apps › Library; nothing was changed yet. Tell them what you proposed and why.',
  };
}

export function registerPlatformTools(server: StationControlToolRegistry) {
  server.tool(
    'list_engine_setup',
    'Read engine detection, saved connections, setupPath and handshake/tool-channel evidence. Personal preview only; the person completes setup. No home edits or OAuth secrets in chat.',
    {},
    async () => jsonToolResult(await api('/api/acp/setup')),
  );
  server.tool(
    'open_engine_setup',
    'Open a list_engine_setup entry for the person; navigation only. If refused, give setupPath. Re-check after their return.',
    { id: z.string().min(1).max(128) },
    async ({ id }) => {
      const catalog: { success: boolean; data?: ACPEngineSetupEntry[] } =
        await api('/api/acp/setup');
      if (catalog.success !== true) return jsonToolResult(catalog);
      const entry = catalog.data?.find((item) => item.id === id);
      if (!entry)
        return jsonToolResult({
          success: false,
          error:
            'Engine not found. Read list_engine_setup and use an id it returns.',
        });
      return jsonToolResult({
        ...(await navigateTo(entry.setupPath)),
        setupPath: entry.setupPath,
        nextAction: entry.nextAction,
        message:
          'Complete setup in Station, then return to this chat so I can check the result.',
      });
    },
  );
  server.tool(
    'list_integrations',
    'List configured MCP tool servers',
    {},
    async () =>
      jsonToolResult(
        await toPlatformEnvelope(
          listIntegrations(controlApiBase(), controlRequestOptions()),
        ),
      ),
  );

  server.tool(
    'get_integration',
    'Get integration details',
    { id: z.string() },
    async ({ id }) =>
      jsonToolResult(
        await toPlatformEnvelope(
          getIntegration(controlApiBase(), id, controlRequestOptions()),
        ),
      ),
  );

  server.tool(
    'create_integration',
    'Create a new MCP tool server integration',
    {
      id: z.string().describe('Unique identifier'),
      displayName: z.string().optional(),
      description: z.string().optional(),
      transport: z.enum(['stdio', 'sse', 'streamable-http']).default('stdio'),
      command: z.string().optional().describe('For stdio: command to run'),
      args: z
        .array(z.string())
        .optional()
        .describe('For stdio: command arguments'),
      endpoint: z.string().optional().describe('For sse/http: server URL'),
      env: z
        .record(z.string(), z.string())
        .optional()
        .describe('Environment variables'),
    },
    async (params) =>
      jsonToolResult(
        await toPlatformEnvelope(
          createIntegration(
            controlApiBase(),
            { ...params, kind: 'mcp' },
            controlRequestOptions(),
          ),
        ),
      ),
  );

  server.tool(
    'delete_integration',
    'Remove an integration',
    { id: z.string() },
    async ({ id }) =>
      jsonToolResult(
        await toPlatformEnvelope(
          deleteIntegration(controlApiBase(), id, controlRequestOptions()),
        ),
      ),
  );

  server.tool(
    'list_registry_integrations',
    'Browse available integrations from the registry',
    {},
    async () => jsonToolResult(await api('/api/registry/integrations')),
  );

  server.tool(
    'install_registry_integration',
    'Install an integration from the registry',
    { id: z.string() },
    async ({ id }) =>
      jsonToolResult(
        await api('/api/registry/integrations/install', {
          method: 'POST',
          body: JSON.stringify({ id }),
        }),
      ),
  );

  server.tool(
    'list_providers',
    'List LLM/embedding provider connections',
    {},
    async () => jsonToolResult(await api('/api/providers')),
  );

  server.tool(
    'create_provider',
    'Add a new provider connection',
    {
      type: z
        .string()
        .describe('Provider type: bedrock, ollama, openai-compat'),
      name: z.string(),
      config: z
        .record(z.string(), z.any())
        .describe('Provider-specific config (region, baseUrl, apiKey, etc.)'),
    },
    async (params) =>
      jsonToolResult(
        await api('/api/providers', {
          method: 'POST',
          body: JSON.stringify({
            ...params,
            id: crypto.randomUUID(),
            enabled: true,
            capabilities: ['llm'],
          }),
        }),
      ),
  );

  server.tool('list_plugins', 'List installed plugins', {}, async () =>
    jsonToolResult(await listPluginEnvelope()),
  );

  server.tool(
    'install_plugin',
    // archive#4288. It no longer installs, and the description no longer says
    // it does: a tool advertising a capability it cannot perform is its own
    // defect, and this one could not perform it honestly. #2323 S5 keeps it
    // refusing rather than turning it into a proposing alias: an agent that
    // called a tool named "install" and got success would report the plugin
    // installed. It now names the tool that does what it can: propose.
    'Cannot install plugins. Use propose_plugin_install; a person reviews the preview and approves installation.',
    {
      source: z.string().describe('Source: local path, git URL or npm package'),
    },
    async ({ source }) =>
      // The alternative was a preview-then-install two-step, and it is the
      // wrong shape. `POST /install` takes the operator's decision as a
      // parameter: the derived permission set, the digest of the reviewed
      // bytes, the dependency ids. An agent can read all three back from
      // `POST /preview` and echo them into the install — which produces a
      // record saying an operator decided, when no operator saw anything.
      // That is a label nothing derives, on the one surface where a reader
      // has to be able to trust the word. There is no honest way for a tool
      // with no human in its loop to hold a decision, so it says so and names
      // where the decision can actually be taken. (#2323 S5: the route now
      // refuses this caller class too, so the refusal no longer rests on
      // this tool alone.)
      // #2795: nothing was installed, so the result is an MCP error — the
      // raw invoke route and every host then read it as the refusal it is,
      // not as a successful call.
      jsonToolResult(
        {
          installed: false,
          source,
          reason: 'operator-approval-required',
          message:
            `Station did not install ${source}. A plugin install is approved by a person before anything is written. ` +
            'Call propose_plugin_install with this source and a rationale: the person sees the proposal in Needs attention, ' +
            'reviews the preview (permissions and the parts that run in Station’s own page), and installs it from there.',
        },
        { failed: true },
      ),
  );

  server.tool(
    'propose_plugin_install',
    // #2323 S5. The agent's half of "agent proposes, person installs". It
    // records an ask and nothing else: the person completes it through the
    // ordinary preview → consent → install flow, and nothing this returns
    // can be echoed into `/install` as a decision.
    'Propose installation in Needs attention; installs nothing. A person reviews the preview and installs. Accepts git URLs or absolute local folders; validate_plugin first for local folders.',
    {
      source: z
        .string()
        .min(1)
        .describe('Absolute plugin folder (plugin.json) or git URL'),
      rationale: z
        .string()
        .min(1)
        .max(2000)
        .describe('Install rationale for the person'),
      _sourceContext: sourceContextSchema,
    },
    async ({ source, rationale, _sourceContext }) =>
      jsonToolResult(
        proposalToolResult(
          await api('/api/plugin-proposals', {
            method: 'POST',
            body: JSON.stringify({
              kind: 'install',
              source: source.trim(),
              rationale,
              ...(_sourceContext ? { _sourceContext } : {}),
            }),
          }),
          'install',
        ),
      ),
  );

  server.tool(
    'validate_plugin',
    // #2323 S1. The authoring half of the install story: an agent that wrote
    // a plugin can check it here before asking a person to install it. The
    // route returns diagnostics and a contribution summary and nothing an
    // install could consume as a decision (no content digest, no grant
    // revision), so this does not reopen the door `install_plugin` closes.
    // It is auto-approved as read-only, so it takes LOCAL folders only: a git
    // URL would make it a network fetch on an agent's say-so. The route
    // refuses those too; refusing here as well means no request is made.
    'Validate an absolute local plugin folder: manifest, Workspace Panes, prompt safety and installed conflicts. Returns diagnostics; no dependencies, install or build. Refuses git URLs/network paths. A person installs one from Apps › Library. Format: station-docs `plugin-authoring`.',
    {
      source: z
        .string()
        .min(1)
        .describe('Absolute plugin folder (plugin.json)'),
    },
    async ({ source }) => {
      // The route's own refusal, applied here so a refused source makes no
      // request at all; same codes and the same result shape either way.
      // Trimmed first, as the route's request schema trims, so a padded
      // source gets the route's code rather than a tool-only one.
      const trimmed = source.trim();
      const refused = refusePluginValidateSource(trimmed);
      if (refused) {
        return jsonToolResult(pluginValidateResult(trimmed, [refused]));
      }
      return jsonToolResult(
        await api('/api/plugins/validate', {
          method: 'POST',
          body: JSON.stringify({ source: trimmed }),
        }),
      );
    },
  );

  server.tool(
    'check_plugin_updates',
    'Check for available plugin updates',
    {},
    async () => jsonToolResult(await api('/api/plugins/check-updates')),
  );

  server.tool(
    'update_plugin',
    // #2323 S5 (owner decision 3): an update pulls new code into Station, so
    // it is a person's decision like an install. This records a proposal;
    // `POST /api/plugins/:name/update` refuses this caller class.
    'Propose a plugin update in Needs attention. Updates nothing yet; a person runs it in Apps › Library.',
    {
      name: z.string().describe('Plugin name'),
      rationale: z
        .string()
        .min(1)
        .max(2000)
        .optional()
        .describe('Update rationale'),
      _sourceContext: sourceContextSchema,
    },
    async ({ name, rationale, _sourceContext }) =>
      jsonToolResult(
        proposalToolResult(
          await api('/api/plugin-proposals', {
            method: 'POST',
            body: JSON.stringify({
              kind: 'update',
              pluginName: name,
              rationale:
                rationale?.trim() || 'An agent asked to update this plugin.',
              ...(_sourceContext ? { _sourceContext } : {}),
            }),
          }),
          'update',
        ),
      ),
  );

  server.tool(
    'remove_plugin',
    // #2323 S5 (owner decision 3): same path as update.
    'Propose plugin removal in Needs attention. Removes nothing; a person confirms in Apps.',
    {
      name: z.string().describe('Plugin name'),
      rationale: z
        .string()
        .min(1)
        .max(2000)
        .optional()
        .describe('Removal rationale'),
      _sourceContext: sourceContextSchema,
    },
    async ({ name, rationale, _sourceContext }) =>
      jsonToolResult(
        proposalToolResult(
          await api('/api/plugin-proposals', {
            method: 'POST',
            body: JSON.stringify({
              kind: 'remove',
              pluginName: name,
              rationale:
                rationale?.trim() || 'An agent asked to remove this plugin.',
              ...(_sourceContext ? { _sourceContext } : {}),
            }),
          }),
          'remove',
        ),
      ),
  );
}
