import { createHash } from 'node:crypto';
import { MANAGED_POLICY_CAPABILITY_DISABLED_CODE } from '@kontourai/station-contracts/managed-policy';
import type {
  PluginInstallationRevision,
  PluginManifest,
} from '@kontourai/station-contracts/plugin';
import {
  isSafeToolServerId,
  withoutToolBindingReferences,
} from '@kontourai/station-contracts/tool';
import { toolServerConfigIssue } from '@kontourai/station-contracts/tool-server-arguments';
import { readIntegrationInstanceId } from '../../domain/config-loader-storage.js';
import { toolServerExecutionReview } from '../../security/tool-server-review.js';
import { recordIntegrationOrigin } from '../../services/plugins/integration-origin.js';
import type { PackageMcpAdmissionJournal } from '../../services/plugins/package-mcp-admission.js';
import { ensurePluginInstallTrustMigration } from '../../services/plugins/plugin-install-trust-migration.js';
import type { PluginInstallationHost } from '../../services/plugins/plugin-installation-service.js';
import { PluginInstallationPending } from '../../services/plugins/plugin-installation-service.js';
import { observePluginGrantRevisions } from '../../services/plugins/plugin-permissions.js';
import {
  isRegistryAcquisitionRefusal,
  registryAcquisitionRefusalDetails,
  registryAcquisitionRefusalStatus,
} from '../../services/plugins/registry-acquisition.js';
import type { RegistryTrustPolicyAuthority } from '../../services/plugins/registry-trust-policy.js';
import { isRecord } from '../../utils/is-record.js';
import { capturePluginConfigurationMutation } from './plugin-configuration-activation.js';
import {
  installAgentEngineChoice,
  type PluginAgentEngineChoiceDeps,
} from './plugin-install-routes.js';
/**
 * Registry Routes — browse, install, and uninstall agents and tools
 * from pluggable registry providers.
 */

import { isAbsolute, join, relative, sep } from 'node:path';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { unregisterPluginEngineConnections } from '../../domain/agent-registry.js';
import type { ConfigLoader } from '../../domain/config-loader.js';
import { PROTOTYPE_AFFECTING_KEYS } from '../../domain/skill-paths.js';
import { AgentCatalogOwnershipRefusal } from '../../providers/registries/agent-registry-provider.js';
import { UnsupportedRegistrySkillFormatError } from '../../providers/registries/github-skill-registry.js';
import { mcpSubregistryIntegrationProviders } from '../../providers/registries/mcp-subregistry-provider.js';
import {
  assertRegisteredAgentOwnership,
  getAgentRegistryProvider,
  getIntegrationRegistryProvider,
  integrationCatalogManagedDenial,
} from '../../providers/registries/registry.js';
import {
  ManagedRegistryRefusal,
  RegistryCatalogRefusal,
  RegistrySourceInputError,
  readRegistryCatalogSelection,
  registrySourceManager,
  registrySourceSupplies,
} from '../../providers/registries/registry-source-manager.js';
import type { AgentConfigurationMutationRunner } from '../../runtime/types.js';
import { localSkillRevisionFromDirectory } from '../../services/agents/skill-revision.js';
import type { SkillService } from '../../services/agents/skill-service.js';
import {
  type StationKitMutationCandidate,
  type StationKitMutationRequest,
} from '../../services/kits/kit-observability-host.js';
import { StationKitObservabilityRegistry } from '../../services/kits/kit-observability-registry.js';
import { DistributionProfileService } from '../../services/plugins/distribution-profile-service.js';
import { settlePluginCommandEffectsForResponse } from '../../services/plugins/plugin-command-effects.js';
import {
  findPluginContentLockCycleError,
  pluginContentLockCycleMessage,
} from '../../services/plugins/plugin-content-integrity.js';
import {
  isPluginConsentRefusedError,
  type PluginInstallConsent,
} from '../../services/plugins/plugin-install-consent.js';
import {
  installPluginFromSource,
  isRegistryPluginRemovalTarget,
  type PluginLifecycleEventBus,
  PluginRemovalRefused,
  readRegistryPluginAvailability,
  resolvePluginRegistryInstall,
  uninstallInstalledPlugin,
} from '../../services/plugins/plugin-install-transaction.js';
import { registryOps } from '../../telemetry/metrics.js';
import type { Logger } from '../../utils/logger.js';
import {
  errorMessage,
  getBody,
  param,
  registryInstallSchema,
  registryPluginInstallSchema,
  skillInstallSchema,
  validate,
} from '../schemas/schemas.js';
import {
  captureConfigurationMutation,
  configurationActivationPayload,
  configurationMutationStatus,
} from '../system/configuration-activation.js';
import { refuseUngrantedCommandChoice } from '../working-directory-authority.js';
import {
  operatorOnly,
  type PluginPrincipalResolution,
  projectLayoutCatalogItems,
} from './plugin-identity-enumeration.js';
import { pluginInstallTrustErrorResponse } from './plugin-install-trust-errors.js';
import {
  attributeStationPluginInstall,
  forgetStationPluginInstall,
  refuseUnlessStationPluginOperator,
  stationPluginOperatorOnly,
} from './plugin-operator-authority.js';

interface RegistryRouteDeps {
  authorizeOperator?: (c: Context) => Promise<void>;
  /**
   * Caller resolution for the operator-only plugin-catalog routes (#2067).
   * Absent means this composition is not serving authenticated HTTP callers,
   * and those routes refuse rather than enumerate.
   */
  visibility?: PluginPrincipalResolution;
  /**
   * Whether the request's caller may see a named plugin (#2067), for the
   * PROJECTED members of this file (the layout catalog). Absent means this
   * composition has no caller to project onto and nothing is narrowed — the
   * same convention the Pane catalogue uses.
   */
  canSeePlugin?: (c: Context, pluginId: string) => boolean;
  installationHost?: PluginInstallationHost;
  registryTrustPolicyAuthority?: RegistryTrustPolicyAuthority;
  packageMcpJournal?: PackageMcpAdmissionJournal;
  applyConfigurationMutation?: AgentConfigurationMutationRunner;
  approveKitOperatorAction?: (
    candidate: StationKitMutationCandidate,
  ) => boolean | Promise<boolean>;
  eventBus?: PluginLifecycleEventBus;
  kitObservabilityRegistry?: StationKitObservabilityRegistry;
  layoutCatalog?: DistributionProfileService;
  logger: Logger;
  settleProviderAdapterRetirements?: () => Promise<void>;
  /**
   * #6085: the engine a registry install gives each contributed Agent that
   * names none, as `POST /api/plugins/install` does (#5995).
   */
  agentEngineChoice?: PluginAgentEngineChoiceDeps;
}

const CATALOG_REFUSAL_MESSAGES: Record<RegistryCatalogRefusal['code'], string> =
  {
    'source-unavailable':
      'Selected marketplace is unavailable. Refresh it before trying again.',
    'source-changed':
      'Marketplace changed since this selection. Inspect the item again.',
    'source-authority-changed':
      'Selected marketplace authority changed. Inspect it again.',
    'item-unavailable': 'Selected marketplace item is no longer available.',
    'source-forbidden': 'Selected marketplace is not available to this caller.',
  };

/**
 * A catalog refusal's fixed outward text, except a managed policy refusal
 * (#4521), which carries the policy's own sentence and the managed code.
 */
function catalogRefusalBody(error: RegistryCatalogRefusal) {
  return error instanceof ManagedRegistryRefusal
    ? { success: false, code: error.managedCode, message: error.denial }
    : {
        success: false,
        code: error.code,
        message: CATALOG_REFUSAL_MESSAGES[error.code],
      };
}

/** Remove display-only bracket qualifiers without a lazy wildcard regex.
 * Integration manifests are local project input, so this must make one pass
 * even when a malformed name contains many unclosed `[` characters. */
function stripDisplayNameQualifiers(value: string): string {
  const parts: string[] = [];
  let index = 0;
  let textStart = 0;
  while (index < value.length) {
    if (value[index] !== '[') {
      index += 1;
      continue;
    }

    const close = value.indexOf(']', index + 1);
    if (close === -1) {
      break;
    }
    parts.push(value.slice(textStart, index).trimEnd());
    index = close + 1;
    while (/\s/.test(value[index] ?? '')) index += 1;
    textStart = index;
  }
  parts.push(value.slice(textStart));
  return parts.join('').trim();
}

/**
 * Who may install a plugin from the registry: a person (not Station's own
 * agent tools or another Station), and, because installing runs the package's
 * code, one with the authority to run commands.
 */
function refusePluginInstallCaller(c: Context): Response | undefined {
  // Authority model E-1: the operator's alone, even where the composition's
  // `authorizeOperator` hook is absent.
  return (
    refuseUnlessStationPluginOperator(c, 'install a plugin', {
      persisted: false,
    }) ?? refuseUngrantedCommandChoice(c, { persisted: false })
  );
}

export function createRegistryRoutes(
  configLoader: ConfigLoader,
  refreshACPModes: () => Promise<void>,
  reloadSkills?: () => Promise<void>,
  skillService?: SkillService,
  deps?: RegistryRouteDeps,
) {
  const app = new Hono();
  const projectHomeDir = configLoader.getProjectHomeDir();
  const sources = registrySourceManager(projectHomeDir);
  app.use('*', async (c, next) => {
    if (
      c.req.method === 'POST' &&
      ['/integrations/install', '/plugins/install', '/agents/install'].includes(
        c.req.path.replace(/^\/api\/registry/, ''),
      ) &&
      deps?.authorizeOperator
    ) {
      try {
        await deps.authorizeOperator(c);
      } catch {
        return c.json(
          {
            success: false,
            ...(c.req.path.endsWith('/plugins/install')
              ? { persisted: false }
              : {}),
            error: 'Only the Station operator can install sources.',
          },
          403,
        );
      }
    }
    await next();
  });
  const manageSources = operatorOnly(deps?.visibility, 'manage marketplaces');
  app.get(
    '/sources',
    manageSources(async (c) => c.json({ success: true, data: sources.list() })),
  );
  // RD-10: marketplace sources decide where installs come from. Changing them
  // is the operator's in person, never Station's internal token.
  app.on(
    ['POST', 'PATCH', 'DELETE'],
    ['/sources', '/sources/:id', '/sources/:id/refresh'],
    stationPluginOperatorOnly('change marketplaces'),
  );
  app.post(
    '/sources',
    manageSources(async (c) => {
      try {
        return c.json(
          { success: true, data: await sources.add(await c.req.json()) },
          201,
        );
      } catch (error) {
        if (error instanceof ManagedRegistryRefusal)
          return c.json(
            {
              success: false,
              code: error.managedCode,
              error: error.denial,
            },
            403,
          );
        return c.json(
          {
            success: false,
            error:
              error instanceof RegistrySourceInputError
                ? error.reason
                : 'Could not add this source. Use a public https:// address or an absolute path on this Station.',
          },
          400,
        );
      }
    }),
  );
  app.patch(
    '/sources/:id',
    manageSources(async (c) => {
      const body = await c.req.json().catch(() => null);
      if (!isRecord(body) || typeof body.enabled !== 'boolean')
        return c.json(
          { success: false, error: 'An enabled boolean is required.' },
          400,
        );
      try {
        return c.json({
          success: true,
          data: sources.setEnabled(param(c, 'id'), body.enabled),
        });
      } catch (error) {
        if (error instanceof ManagedRegistryRefusal)
          return c.json(
            {
              success: false,
              code: error.managedCode,
              error: error.denial,
            },
            403,
          );
        return c.json(
          {
            success: false,
            error:
              'Marketplace could not be changed. Manage plugin-owned sources through their plugin.',
          },
          409,
        );
      }
    }),
  );
  app.post(
    '/sources/:id/refresh',
    manageSources(async (c) => {
      try {
        return c.json({
          success: true,
          data: await sources.refresh(param(c, 'id')),
        });
      } catch (error) {
        if (error instanceof ManagedRegistryRefusal)
          return c.json(
            {
              success: false,
              code: error.managedCode,
              error: error.denial,
            },
            403,
          );
        return c.json(
          { success: false, error: 'Marketplace is unavailable or disabled.' },
          409,
        );
      }
    }),
  );
  app.delete(
    '/sources/:id',
    manageSources(async (c) => {
      try {
        sources.remove(param(c, 'id'));
        return c.json({ success: true });
      } catch {
        return c.json(
          {
            success: false,
            error:
              'Only user-added marketplaces can be removed. Manage other sources through their configuration or plugin.',
          },
          409,
        );
      }
    }),
  );
  const layoutCatalog =
    deps?.layoutCatalog ?? new DistributionProfileService(projectHomeDir);
  const pluginInstallDeps = deps
    ? {
        registryTrustPolicyAuthority: deps.registryTrustPolicyAuthority,
        packageMcpJournal: deps.packageMcpJournal,
        installationHost: deps.installationHost,
        agentsDir: join(projectHomeDir, 'agents'),
        buildPlugin: async (
          pluginDir: string,
          name: string,
          manifest?: PluginManifest,
        ) => {
          const { buildPlugin } = await import('./plugin-bundles.js');
          return buildPlugin(pluginDir, name, deps.logger, manifest);
        },
        eventBus: deps.eventBus,
        logger: deps.logger,
        pluginsDir: join(projectHomeDir, 'plugins'),
        projectHomeDir,
        removeEngineConnections: (plugin: string) =>
          unregisterPluginEngineConnections(configLoader, plugin).then(
            () => undefined,
          ),
      }
    : null;
  const kitObservabilityRegistry = deps?.kitObservabilityRegistry;
  const refreshInstalledKits = () =>
    kitObservabilityRegistry?.discoverInstalled([
      join(projectHomeDir, 'kits'),
      join(projectHomeDir, 'plugins'),
    ]);

  // ── Portable Kit observability ──────────────────────────
  // Discovery only reads installed local composition. A catalog listing never
  // fetches, executes, or grants a Kit contribution.
  // A Kit found inside `plugins/<name>/` is part of that plugin, so a caller
  // who may not see the plugin does not see the Kit either: absent from the
  // list, and the same 404 as an unknown Kit. A composition without
  // `canSeePlugin` narrows nothing, as the layout catalog below.
  const pluginsRoot = join(projectHomeDir, 'plugins');
  const kitVisible = (c: Context, contributionRef: string): boolean => {
    const directory =
      kitObservabilityRegistry?.installationDirectory(contributionRef);
    if (!directory || !deps?.canSeePlugin) return true;
    const inside = relative(pluginsRoot, directory);
    if (!inside || inside.startsWith('..') || isAbsolute(inside)) return true;
    try {
      return deps.canSeePlugin(c, inside.split(sep)[0]!) === true;
    } catch {
      return false;
    }
  };
  app.get('/kits', (c) => {
    if (!kitObservabilityRegistry) {
      return c.json({ success: true, data: [] });
    }
    return c.json({
      success: true,
      data: kitObservabilityRegistry
        .list()
        .filter((entry) => kitVisible(c, entry.contributionRef)),
    });
  });

  app.get('/kits/:id/layout', (c) => {
    const contributionRef = param(c, 'id');
    // MCP app metadata is not ownership provenance. Until Station carries an
    // explicit Kit package/plugin -> integration binding, runtime layouts are
    // deliberately limited to the portable read-only standard views.
    const entry = kitVisible(c, contributionRef)
      ? kitObservabilityRegistry?.get(contributionRef)
      : undefined;
    if (!entry) return c.json({ success: false, error: 'Kit not found' }, 404);
    // `mcpComponent`, when present, is the existing mcp-tool-ui contract that
    // LayoutRenderer already resolves through the hardened frame. Standard
    // views are intentionally data-only and read-only until a host surface
    // chooses their presentation.
    return c.json({
      success: true,
      data: {
        component: entry.experience.mcpComponent,
        standardViews: entry.experience.standardViews,
      },
    });
  });

  // Kit lifecycle and actions change Station-wide state, and a Kit can ship
  // inside a plugin's folder: the operator's, refused before any lookup.
  app.on(
    'POST',
    ['/kits/:id/disable', '/kits/:id/enable', '/kits/:id/actions'],
    stationPluginOperatorOnly('change a Kit'),
  );
  app.post('/kits/:id/disable', async (c) => {
    try {
      const data = await kitObservabilityRegistry?.disable(param(c, 'id'));
      if (!data) return c.json({ success: false, error: 'Kit not found' }, 404);
      return c.json({ success: true, data });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  app.post('/kits/:id/enable', async (c) => {
    try {
      const data = await kitObservabilityRegistry?.enable(param(c, 'id'));
      if (!data) return c.json({ success: false, error: 'Kit not found' }, 404);
      return c.json({ success: true, data });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  app.post('/kits/:id/actions', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!isRecord(body) || typeof body.intent !== 'string') {
      return c.json(
        { success: false, error: 'A declared Kit action intent is required' },
        400,
      );
    }
    const registry = kitObservabilityRegistry;
    if (!registry)
      return c.json({ success: false, error: 'Kit not found' }, 404);
    const candidate = registry.prepareMutation(
      param(c, 'id'),
      body.intent as StationKitMutationRequest['intent'],
    );
    if ('allowed' in candidate) {
      return c.json({ success: false, data: candidate }, 403);
    }
    const approved =
      (await deps?.approveKitOperatorAction?.(candidate)) ?? false;
    // Re-resolve the immutable action identity after the asynchronous approval
    // before the caller can observe an approved action.
    const data = registry.confirmMutation(candidate, approved);
    const stale = data.reason.includes('changed while approval was pending');
    return c.json(
      { success: data.allowed, data },
      data.allowed ? 200 : stale ? 409 : 403,
    );
  });

  // ── Layout Catalog ─────────────────────────────────────
  // Listing is local-only. Registry sources are policy declarations and never
  // authorize a fetch, install, or plugin execution merely by being visible.
  // #2067: projected. A plugin-contributed layout carries the plugin's name,
  // its `plugins/<name>` source and its contribution provenance, so an
  // unprojected catalog is the plugin inventory wearing a layout shape.
  // Narrowed rather than refused because applying a layout is something a
  // collaborator legitimately does.
  const seeableLayouts = (c: Context) =>
    deps?.canSeePlugin
      ? (pluginId: string) => deps.canSeePlugin!(c, pluginId)
      : undefined;
  app.get('/layouts', (c) => {
    registryOps.add(1, { operation: 'list-layouts', outcome: 'success' });
    return c.json({
      success: true,
      data: projectLayoutCatalogItems(
        layoutCatalog.listLayouts(),
        seeableLayouts(c),
      ),
    });
  });

  app.get('/layouts/installed', (c) => {
    registryOps.add(1, {
      operation: 'list-layouts-installed',
      outcome: 'success',
    });
    return c.json({
      success: true,
      data: projectLayoutCatalogItems(
        layoutCatalog.listInstalledLayouts(),
        seeableLayouts(c),
      ),
    });
  });

  // The layout catalog is the Station's, and a plugin-provided layout names
  // its plugin: enabling, disabling and installing are the operator's,
  // refused before the catalog is read, so the answer says nothing about
  // which plugin layouts exist.
  app.on(
    'POST',
    ['/layouts/:id/enable', '/layouts/:id/disable', '/layouts/:id/install'],
    stationPluginOperatorOnly('change the layout catalog'),
  );
  app.post('/layouts/:id/enable', (c) => {
    try {
      const item = layoutCatalog.setEnabled(param(c, 'id'), true);
      registryOps.add(1, {
        operation: 'enable-layout',
        source: item.source,
        outcome: 'success',
      });
      return c.json({ success: true, data: item });
    } catch (error: unknown) {
      registryOps.add(1, { operation: 'enable-layout', outcome: 'rejected' });
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  app.post('/layouts/:id/disable', (c) => {
    try {
      const item = layoutCatalog.setEnabled(param(c, 'id'), false);
      registryOps.add(1, {
        operation: 'disable-layout',
        source: item.source,
        outcome: 'success',
      });
      return c.json({ success: true, data: item });
    } catch (error: unknown) {
      registryOps.add(1, { operation: 'disable-layout', outcome: 'rejected' });
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  app.post('/layouts/:id/install', (c) => {
    try {
      const item = layoutCatalog.getLayout(param(c, 'id'));
      if (!item)
        return c.json({ success: false, error: 'Layout not found' }, 404);
      if (item.source !== 'builtin') {
        return c.json(
          {
            success: false,
            error: 'Layout plugins install through an explicit plugin action',
          },
          409,
        );
      }
      const installed = layoutCatalog.installBuiltin(item.id);
      registryOps.add(1, {
        operation: 'install-layout',
        source: 'builtin',
        outcome: 'success',
      });
      return c.json({ success: true, data: installed });
    } catch (error: unknown) {
      registryOps.add(1, { operation: 'install-layout', outcome: 'rejected' });
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  app.delete('/layouts/:id', async (c) => {
    // Authority model E-3: removing a plugin-provided layout uninstalls the
    // plugin, and the layout catalog is the Station's. Refused before the
    // catalog is read, so the answer says nothing about which plugin
    // layouts exist.
    const notOperator = refuseUnlessStationPluginOperator(c, 'remove a plugin');
    if (notOperator) return notOperator;
    try {
      const item = layoutCatalog.getLayout(param(c, 'id'));
      if (!item)
        return c.json({ success: false, error: 'Layout not found' }, 404);
      if (item.source === 'builtin') {
        const removed = layoutCatalog.removeBuiltin(item.id);
        registryOps.add(1, {
          operation: 'remove-layout',
          source: 'builtin',
          outcome: 'success',
        });
        return c.json({ success: true, data: removed });
      }
      // #2323 S5 review M1: removing a plugin-provided layout uninstalls the
      // plugin, the same operator-only verb as removing the plugin itself
      // (checked above, before the lookup).
      if (!pluginInstallDeps || !item.plugin) {
        return c.json(
          {
            success: false,
            error: 'Plugin lifecycle dependencies unavailable',
          },
          500,
        );
      }
      const mutation = await captureConfigurationMutation(
        deps?.applyConfigurationMutation,
        async (beginMutation) =>
          uninstallInstalledPlugin(item.plugin!, {
            ...pluginInstallDeps,
            beginConfigurationMutation: beginMutation,
          }),
        { rediscoverSkills: true },
      );
      registryOps.add(1, {
        operation: 'remove-layout',
        source: 'plugin',
        outcome: mutation.value.success ? 'success' : 'failed',
      });
      if (mutation.value.success && deps?.logger)
        await forgetStationPluginInstall(
          projectHomeDir,
          item.plugin,
          deps.logger,
        );
      // LP-C: the lifecycle released its locks; wait briefly for settlements.
      const settled = await settlePluginCommandEffectsForResponse(
        pluginInstallDeps!.projectHomeDir,
        mutation.value,
        configurationMutationStatus(mutation.activation, 200),
      );
      return c.json(
        {
          ...mutation.value,
          ...settled.fields,
          success: mutation.activation?.status !== 'pending',
          ...configurationActivationPayload(mutation.activation),
        },
        settled.status as ContentfulStatusCode,
      );
    } catch (error: unknown) {
      registryOps.add(1, { operation: 'remove-layout', outcome: 'rejected' });
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  // ── Agent Registry ─────────────────────────────────────

  // Agents from every registered catalog and from every source whose content
  // was detected to list agents. A source's rows carry source-qualified ids,
  // so the same agent name from two sources stays two choices.
  app.get('/agents', async (c) => {
    registryOps.add(1, { operation: 'list-agents' });
    const [registered, fromSources] = await Promise.all([
      getAgentRegistryProvider().listAvailable(),
      sources.catalog('agents'),
    ]);
    return c.json({ success: true, data: [...registered, ...fromSources] });
  });

  // #2067: operator-only. Rows carry `installedPluginName` — the installed
  // plugin inventory keyed by agent rather than by plugin.
  app.get(
    '/agents/installed',
    operatorOnly(
      deps?.visibility,
      'list installed registry agents',
    )(async (c) => {
      registryOps.add(1, { operation: 'list-agents-installed' });
      const [registered, fromSources] = await Promise.all([
        getAgentRegistryProvider().listInstalled(),
        sources.catalog('agents'),
      ]);
      return c.json({
        success: true,
        data: [...registered, ...fromSources.filter((item) => item.installed)],
      });
    }),
  );

  app.post(
    '/agents/install',
    validate(registryPluginInstallSchema),
    async (c) => {
      // Authority model E-1: either branch below can put code in `plugins/`
      // (a registry plugin, or the catalog's raw tree copy), so this is the
      // plugin-install rule, refused before the catalogs are read. Station's
      // internal token passes the command gate below, and the composition's
      // `authorizeOperator` may be absent.
      const notOperator = refusePluginInstallCaller(c);
      if (notOperator) return notOperator;
      const body = getBody(c);
      const { id } = body;
      registryOps.add(1, { operation: 'install-agent', item: id });

      // A plain id is installed only when one agent catalog owns it: two
      // owners (409), or a catalog that could not be read and might be the
      // second owner (503), refuse before any install path runs. The same
      // rule guards every package path in `resolvePluginRegistryInstall`;
      // this face is the strict one. A source-qualified id names its source.
      if (!readRegistryCatalogSelection(id)) {
        try {
          await assertRegisteredAgentOwnership(id, 'agent');
        } catch (error) {
          if (!(error instanceof AgentCatalogOwnershipRefusal)) throw error;
          return c.json(
            { success: false, code: error.code, message: error.reason },
            error.status,
          );
        }
      }

      if (pluginInstallDeps) {
        let registryPlugin: { source: string } | null = null;
        try {
          registryPlugin = await resolvePluginRegistryInstall(id);
        } catch (error: unknown) {
          if (isRegistryAcquisitionRefusal(error))
            return c.json(
              { success: false, ...registryAcquisitionRefusalDetails(error) },
              registryAcquisitionRefusalStatus(error),
            );
          return c.json({ success: false, message: errorMessage(error) }, 500);
        }
        if (registryPlugin) {
          return installRegistryPlugin(c, body);
        }
      }

      // This provider's install copies a plugin tree into the plugins
      // directory (`json-manifest-registry.ts` `install`, which the agent
      // face delegates to), so it is code Station will load: the same
      // authority as installing a plugin.
      const commandRefused = refuseUngrantedCommandChoice(c);
      if (commandRefused) return commandRefused;
      // #2998: this copy writes no install trust record. Freeze the pre-d1
      // migration set first, so the copied tree is `unrecorded` and is
      // never grandfathered by a later migration attempt.
      try {
        await ensurePluginInstallTrustMigration({
          projectHomeDir,
          ...(deps?.packageMcpJournal
            ? { packageMcpJournal: deps.packageMcpJournal }
            : {}),
        });
      } catch (error: unknown) {
        return c.json(
          {
            success: false,
            code: 'plugin-trust-records-unavailable',
            message: errorMessage(error),
          },
          503,
        );
      }
      const result = await getAgentRegistryProvider().install(id);
      if (result.success) {
        // Refresh ACP modes so the new agent appears
        await refreshACPModes().catch(() => {});
      }
      return c.json(result, result.success ? 200 : 500);
    },
  );

  app.delete('/agents/:id', async (c) => {
    // Authority model E-3: an agent id may name a registry plugin, and
    // removing an installed Agent is the Station's either way. Refused before
    // the registry is read, so the answer says nothing about install state.
    const notOperator = refuseUnlessStationPluginOperator(
      c,
      'remove an installed Agent or plugin',
    );
    if (notOperator) return notOperator;
    const id = param(c, 'id');
    registryOps.add(1, { operation: 'uninstall-agent', item: id });

    // Mirror of the install branch above: a registry PLUGIN installed through
    // the full pipeline wrote agent definitions, grants, and integrations,
    // and the provider's raw uninstall (delete tree, drop alias) would leave
    // all of that behind. The shared uninstall removes what the shared
    // install created. An id the plugin registry does not resolve falls
    // through to the provider, exactly as before.
    if (pluginInstallDeps) {
      // #4521: a removal lookup, not an acquisition, so no managed limit
      // refuses it.
      let registryPlugin = false;
      try {
        registryPlugin = await isRegistryPluginRemovalTarget(
          id,
          pluginInstallDeps.projectHomeDir,
        );
      } catch (error: unknown) {
        return c.json({ success: false, message: errorMessage(error) }, 500);
      }
      if (registryPlugin) {
        // #2323 S5, authority model E-3: removing a registry PLUGIN is the
        // same operator-only verb as removing the plugin itself, whichever
        // catalog face routed it (checked above, before the lookup).
        try {
          const mutation = await captureConfigurationMutation(
            deps?.applyConfigurationMutation,
            async (beginMutation) => {
              const removed = await uninstallInstalledPlugin(id, {
                ...pluginInstallDeps,
                beginConfigurationMutation: beginMutation,
              });
              await deps?.settleProviderAdapterRetirements?.();
              return removed;
            },
            { rediscoverSkills: true },
          );
          if (mutation.value.success) {
            try {
              refreshInstalledKits();
            } catch (error: unknown) {
              deps?.logger?.warn(
                'Kit observability refresh failed after registry removal',
                { error: errorMessage(error) },
              );
            }
            if (deps?.logger)
              await forgetStationPluginInstall(projectHomeDir, id, deps.logger);
          }
          // LP-C: the lifecycle released its locks; wait briefly for settlements.
          const settled = await settlePluginCommandEffectsForResponse(
            pluginInstallDeps!.projectHomeDir,
            mutation.value,
            configurationMutationStatus(mutation.activation, 200),
          );
          return c.json(
            {
              ...mutation.value,
              ...settled.fields,
              success: mutation.activation?.status !== 'pending',
              ...configurationActivationPayload(mutation.activation),
            },
            settled.status as ContentfulStatusCode,
          );
        } catch (error: unknown) {
          const message =
            error instanceof Error
              ? errorMessage(error)
              : `No provider could uninstall ${id}`;
          return c.json(
            { success: false, message },
            message === 'Plugin not found' ? 404 : 500,
          );
        }
      }
    }

    const result = await getAgentRegistryProvider().uninstall(id);
    if (result.success) {
      await refreshACPModes().catch(() => {});
    }
    return c.json(result, result.success ? 200 : 500);
  });

  // ── Integration Registry ──────────────────────────────────────

  app.get('/integrations', async (c) => {
    registryOps.add(1, { operation: 'list-integrations' });
    const raw = await getIntegrationRegistryProvider().listAvailable();
    // Filter malformed entries, deduplicate, clean names
    const seen = new Set<string>();
    const items = raw
      .filter((i: any) => i.id && i.id.length > 2 && /^[a-z0-9]/.test(i.id))
      .filter((i: any) => {
        if (seen.has(i.id)) return false;
        seen.add(i.id);
        return true;
      })
      .map((i: any) => ({
        ...i,
        displayName: stripDisplayNameQualifiers(i.displayName || i.id),
        description:
          (i.description || '')
            .replace(/^#\s.*\n?/, '')
            .replace(/\\n/g, ' ')
            .trim() || undefined,
      }));
    // Read after listing so a source's first read is reflected.
    const mcpSources = mcpSubregistryIntegrationProviders().map((provider) =>
      provider.status(),
    );
    return c.json({ success: true, data: items, mcpSources });
  });

  // #2067: operator-only, same shape and same reason as the agent twin.
  app.get(
    '/integrations/installed',
    operatorOnly(
      deps?.visibility,
      'list installed registry integrations',
    )(async (c) => {
      registryOps.add(1, { operation: 'list-integrations-installed' });
      const items = await getIntegrationRegistryProvider().listInstalled();
      return c.json({ success: true, data: items });
    }),
  );

  const reviewedIntegration = async (id: string, registryId: string) => {
    if (
      !isSafeToolServerId(id) ||
      id.length > 128 ||
      !registryId ||
      registryId.length > 1024
    )
      return null;
    const match = await getIntegrationRegistryProvider().reviewDefinition?.(
      id,
      registryId,
    );
    if (!match) return null;
    const configIssue = toolServerConfigIssue(match.definition);
    if (configIssue === 'arguments') return { unsafeArguments: true } as const;
    if (
      configIssue ||
      match.definition.env ||
      match.definition.secretEnv ||
      match.definition.secretEnvRefs ||
      match.definition.oauthClient?.clientSecretRef
    )
      return null;
    const { definition, item, origin } = match;
    const execution = {
      transport: definition.transport ?? 'stdio',
      endpoint: definition.endpoint,
      command: definition.command,
      args: definition.args,
    };
    const revision = toolServerExecutionReview(
      {
        ...definition,
        description: JSON.stringify([
          registryId,
          item.version,
          origin.location,
        ]),
      },
      JSON.stringify([registryId, item.version, origin.location]),
    );
    return { definition, origin, item, execution, revision };
  };

  app.get(
    '/integrations/review',
    operatorOnly(
      deps?.visibility,
      'review tool servers',
    )(async (c) => {
      try {
        const review = await reviewedIntegration(
          c.req.query('id') ?? '',
          c.req.query('source') ?? '',
        );
        if (!review || 'unsafeArguments' in review)
          return c.json(
            { success: false, error: 'This tool server is unavailable.' },
            409,
          );
        return c.json({
          success: true,
          data: { execution: review.execution, revision: review.revision },
        });
      } catch {
        return c.json(
          { success: false, error: 'Could not review this tool server.' },
          409,
        );
      }
    }),
  );

  app.post(
    '/integrations/install-reviewed',
    operatorOnly(
      deps?.visibility,
      'add tool servers',
    )(async (c) => {
      const refused = refuseUngrantedCommandChoice(c);
      if (refused) return refused;
      try {
        const body = await c.req.json();
        if (
          !isRecord(body) ||
          typeof body.id !== 'string' ||
          typeof body.source !== 'string' ||
          typeof body.revision !== 'string'
        )
          return c.json(
            { success: false, error: 'Review the tool server again.' },
            400,
          );
        const review = await reviewedIntegration(body.id, body.source);
        if (review && 'unsafeArguments' in review)
          return c.json(
            {
              success: false,
              error: 'Enter a valid tool server configuration.',
            },
            400,
          );
        if (!review || review.revision !== body.revision)
          return c.json(
            {
              success: false,
              error: 'This tool server changed. Review it again.',
            },
            409,
          );
        const def = withoutToolBindingReferences({
          ...review.definition,
          ...(typeof body.clientId === 'string' &&
          body.clientId.trim() &&
          typeof body.issuer === 'string'
            ? {
                oauthClient: {
                  ...review.definition.oauthClient,
                  clientId: body.clientId.trim(),
                  issuer: body.issuer,
                },
              }
            : {}),
          enabled: false,
          executionReviewRequired: true,
        });
        await configLoader.saveIntegration(def.id, def, {
          externalDefaults: true,
          createOnly: true,
        });
        recordIntegrationOrigin(projectHomeDir, def, review.origin);
        const instanceId = readIntegrationInstanceId(projectHomeDir, def.id);
        return c.json(
          {
            success: true,
            data: {
              id: def.id,
              kind: def.kind,
              displayName: def.displayName,
              transport: def.transport,
              enabled: false,
              instanceId,
              executionReview: toolServerExecutionReview(def, instanceId),
            },
          },
          201,
        );
      } catch {
        return c.json(
          { success: false, error: 'Could not add the reviewed tool server.' },
          409,
        );
      }
    }),
  );

  app.post(
    '/integrations/install',
    validate(registryInstallSchema),
    async (c) => {
      // A registry entry is stored as a tool server with the command its
      // manifest names (a marketplace source can be a device's choice).
      const commandRefused = refuseUngrantedCommandChoice(c);
      if (commandRefused) return commandRefused;
      const { id } = getBody(c);
      registryOps.add(1, { operation: 'install-integration', item: id });

      const provider = getIntegrationRegistryProvider();
      const installed = provider.installWithDefinition
        ? await provider.installWithDefinition(id)
        : {
            result: await provider.install(id),
            definition: (await provider.getToolDef(id)) ?? undefined,
          };
      const result = installed.result;
      if (!result.success) {
        // #4521: refused catalogs were left out of the provider, so an entry
        // only they list is not found; say the policy is why.
        const managedDenial = integrationCatalogManagedDenial();
        if (
          managedDenial !== undefined &&
          !(await provider.listAvailable().catch(() => [])).some(
            (item) => item.id === id,
          )
        )
          return c.json(
            {
              success: false,
              code: MANAGED_POLICY_CAPABILITY_DISABLED_CODE,
              error: managedDenial,
              retryable: false,
            },
            403,
          );
        return c.json(result, 500);
      }

      // Auto-generate integration.json from provider metadata
      const toolDef = installed.definition;
      if (toolDef) {
        let existing:
          | Awaited<ReturnType<ConfigLoader['loadIntegration']>>
          | undefined;
        try {
          existing = await configLoader.loadIntegration(toolDef.id);
        } catch {
          // A first registry install has no prior Station-owned binding map.
        }
        if (
          Object.keys(existing?.secretEnvRefs ?? {}).length > 0 ||
          existing?.oauthClient?.clientSecretRef
        ) {
          return c.json(
            {
              success: false,
              error:
                'Unbind secret bindings before changing an integration execution configuration.',
            },
            409,
          );
        }
        // Registry/provider metadata is untrusted relative to the operator
        // binding authority. It can never author a reference.
        const persisted = withoutToolBindingReferences({
          ...toolDef,
          enabled: false,
        });
        await configLoader.saveIntegration(toolDef.id, persisted, {
          externalDefaults: true,
          ...('stationCuratedTrust' in installed &&
          installed.stationCuratedTrust
            ? { stationCuratedTrust: installed.stationCuratedTrust }
            : {}),
        });
        if ('origin' in installed && installed.origin)
          recordIntegrationOrigin(
            configLoader.getProjectHomeDir(),
            persisted,
            installed.origin,
          );
      }

      return c.json(result);
    },
  );

  app.delete('/integrations/:id', async (c) => {
    const id = param(c, 'id');
    registryOps.add(1, { operation: 'uninstall-integration', item: id });
    const result = await getIntegrationRegistryProvider().uninstall(id);
    if (result.success) {
      await configLoader.deleteIntegration(id).catch(() => {});
    }
    return c.json(result, result.success ? 200 : 500);
  });

  app.post('/integrations/sync', async (c) => {
    await getIntegrationRegistryProvider().sync();
    return c.json({ success: true });
  });

  // ── Skill Registry ──────────────────────────────────────
  const sourceVisible =
    (c: Context) =>
    (source: import('@kontourai/station-contracts/catalog').RegistrySource) =>
      source.origin !== 'plugin' ||
      deps?.canSeePlugin?.(c, source.owner!) === true;

  app.get('/skills', async (c) => {
    registryOps.add(1, { operation: 'list-skills' });
    const catalog = await sources.catalog('skills', sourceVisible(c));
    const installed = (skillService?.listSkills() ?? []).filter((skill) => {
      if (skill.origin !== 'plugin') return true;
      const owner = /^(?:plugin|agent-plugin):([^:]+)$/.exec(
        skill.source ?? '',
      )?.[1];
      return !!owner && deps?.canSeePlugin?.(c, owner) === true;
    });
    const data = catalog.map((item) => {
      const sameName = installed.find(
        (skill) => skill.name === item.catalog?.itemId,
      );
      const owns =
        !!sameName &&
        sameName.provenance?.catalog?.sourceId === item.catalog?.sourceId;
      return {
        ...item,
        installed: owns,
        ...(PROTOTYPE_AFFECTING_KEYS.includes(item.catalog?.itemId ?? item.id)
          ? { status: 'unsupported-skill-name' }
          : sameName && !owns
            ? { status: 'installed-name-conflict' }
            : {}),
      };
    });
    const sourceStatus = sources
      .list()
      .filter(
        (source) =>
          registrySourceSupplies(source, 'skills') && sourceVisible(c)(source),
      );
    const failed = sourceStatus.filter(
      (source) => source.enabled && ['error', 'stale'].includes(source.status),
    );
    const unavailable =
      data.length === 0 &&
      failed.length > 0 &&
      !sourceStatus.some(
        (source) => source.enabled && source.status === 'ready',
      );
    return c.json(
      {
        success: !unavailable,
        data,
        sources: sourceStatus,
        partial: failed.length > 0,
        ...(unavailable
          ? {
              error:
                'Connected skill marketplaces are unavailable. Refresh their sources.',
            }
          : {}),
      },
      unavailable ? 503 : 200,
    );
  });

  app.get('/skills/installed', async (c) => {
    registryOps.add(1, { operation: 'list-skills-installed' });
    const data = skillService ? skillService.listSkills() : [];
    return c.json({ success: true, data });
  });

  app.post('/skills/install', validate(skillInstallSchema), async (c) => {
    const { id, reviewedMarkdownDigest } = getBody(c);
    registryOps.add(1, { operation: 'install-skill', item: id });
    if (
      PROTOTYPE_AFFECTING_KEYS.includes(
        readRegistryCatalogSelection(id)?.itemId ?? id,
      )
    ) {
      return c.json(
        {
          success: false,
          code: 'unsupported-skill-name',
          message:
            'This skill uses a name reserved by Station. Ask its publisher for a supported name before installing.',
        },
        400,
      );
    }
    if (!skillService)
      return c.json(
        { success: false, message: 'SkillService not available' },
        500,
      );
    try {
      const selection = readRegistryCatalogSelection(id);
      if (selection) {
        const source = sources
          .list()
          .find((source) => source.id === selection.sourceId);
        if (source && !sourceVisible(c)(source))
          return c.json(
            {
              success: false,
              message: 'Selected marketplace is not available to this caller.',
            },
            403,
          );
      } else {
        if (reviewedMarkdownDigest)
          return c.json(
            {
              success: false,
              message: 'Select a source and review the skill again.',
            },
            409,
          );
        const items = (
          await sources.catalog('skills', sourceVisible(c))
        ).filter((item) => item.catalog?.itemId === id);
        if (items.length !== 1)
          return c.json(
            {
              success: false,
              message:
                items.length > 1
                  ? 'Skill name is present in multiple marketplaces. Select its source before installing.'
                  : 'No available marketplace contains this skill.',
            },
            500,
          );
        const result = await skillService.installSkill(
          items[0]!.id,
          projectHomeDir,
          undefined,
          undefined,
          sourceVisible(c),
        );
        if (result.success && reloadSkills)
          await reloadSkills().catch(() => {});
        return c.json(result, result.success ? 200 : 500);
      }
      const result = await skillService.installSkill(
        id,
        configLoader.getProjectHomeDir(),
        undefined,
        undefined,
        sourceVisible(c),
        reviewedMarkdownDigest,
      );
      if (result.success && reloadSkills) await reloadSkills().catch(() => {});
      return c.json(result, result.success ? 200 : 500);
    } catch (error) {
      if (error instanceof RegistryCatalogRefusal)
        return c.json(
          catalogRefusalBody(error),
          error.code === 'source-forbidden' ? 403 : 409,
        );
      if (!(error instanceof UnsupportedRegistrySkillFormatError))
        return c.json(
          {
            success: false,
            code: 'marketplace-selection-refused',
            message:
              'The selected marketplace item could not be installed. Refresh its source and inspect it again.',
          },
          409,
        );
      return c.json(
        {
          success: false,
          code: 'unsupported-skill-format',
          message:
            'This skill uses metadata that Station cannot install. Its original Markdown is available for inspection; ask its publisher for a supported format.',
        },
        400,
      );
    }
  });

  app.delete('/skills/:id', async (c) => {
    const selection = readRegistryCatalogSelection(param(c, 'id'));
    const id = selection?.itemId ?? param(c, 'id');
    if (selection) {
      const detail = await skillService?.getSkill(id);
      if (detail?.provenance?.catalog?.sourceId !== selection.sourceId)
        return c.json(
          {
            success: false,
            message: 'Installed skill belongs to another source.',
          },
          409,
        );
    }
    registryOps.add(1, { operation: 'uninstall-skill', item: id });
    if (!skillService)
      return c.json(
        { success: false, message: 'SkillService not available' },
        500,
      );
    const result = await skillService.removeSkill(
      id,
      configLoader.getProjectHomeDir(),
    );
    if (result.success && reloadSkills) await reloadSkills().catch(() => {});
    if (result.reason === 'not-owned' && result.writeRefusal)
      return c.json(
        {
          success: false,
          code: 'skill-not-owned',
          message: result.writeRefusal.detail,
          details: result.writeRefusal,
        },
        409,
      );
    return c.json(result, result.success ? 200 : 500);
  });

  app.post('/skills/:id/update', async (c) => {
    const id = param(c, 'id');
    registryOps.add(1, { operation: 'update-skill', item: id });
    if (!skillService)
      return c.json(
        { success: false, message: 'SkillService not available' },
        500,
      );
    let result: { success: boolean; message: string };
    try {
      const selection = readRegistryCatalogSelection(id);
      const name = selection?.itemId ?? id;
      const detail = await skillService.getSkill(name);
      const provenance = detail.provenance?.catalog;
      if (
        !provenance ||
        (selection && selection.sourceId !== provenance.sourceId)
      )
        return c.json(
          {
            success: false,
            message: 'Installed skill has no matching marketplace provenance.',
          },
          409,
        );
      const source = sources
        .list()
        .find((source) => source.id === provenance.sourceId);
      if (source && !sourceVisible(c)(source))
        return c.json(
          {
            success: false,
            message:
              'Installed skill marketplace is not available to this caller.',
          },
          403,
        );
      const available = await sources.catalog('skills', sourceVisible(c));
      const selected = available.find(
        (item) =>
          item.catalog?.sourceId === provenance.sourceId &&
          item.catalog.itemId === provenance.itemId,
      );
      if (!selected)
        return c.json(
          {
            success: false,
            message:
              'Installed skill source is unavailable. The existing package is preserved.',
          },
          409,
        );
      const revision = await localSkillRevisionFromDirectory(detail.path);
      result = await skillService.installSkill(
        selected.id,
        projectHomeDir,
        undefined,
        revision,
        sourceVisible(c),
      );
    } catch (error) {
      if (
        error instanceof RegistryCatalogRefusal &&
        error.code === 'source-forbidden'
      )
        return c.json(catalogRefusalBody(error), 403);
      return c.json(
        {
          success: false,
          message:
            'Skill update refused. The existing package is preserved; refresh the marketplace and inspect it again.',
        },
        409,
      );
    }
    if (result.success && reloadSkills) await reloadSkills().catch(() => {});
    return c.json(result, result.success ? 200 : 500);
  });

  app.get('/skills/:id/content', async (c) => {
    try {
      const id = param(c, 'id');
      const review = c.req.query('review') === '1';
      const selection = readRegistryCatalogSelection(id);
      if (selection) {
        const source = sources
          .list()
          .find((source) => source.id === selection.sourceId);
        if (source && !sourceVisible(c)(source))
          return c.json(
            {
              success: false,
              error: 'Selected marketplace is not available to this caller.',
            },
            403,
          );
      }
      const matches = selection
        ? []
        : (await sources.catalog('skills', sourceVisible(c))).filter(
            (item) => item.catalog?.itemId === id,
          );
      if (!selection && matches.length !== 1)
        return c.json(
          {
            success: false,
            error:
              'Select the skill from its marketplace before inspecting it.',
          },
          409,
        );
      const selected = await sources.resolve(selection ? id : matches[0]!.id);
      if (!sourceVisible(c)(selected.entry.source))
        return c.json(
          {
            success: false,
            error: 'Selected marketplace is not available to this caller.',
          },
          403,
        );
      if (selected.selection.kind !== 'skills')
        return c.json(
          { success: false, error: 'Selected item is not a skill.' },
          400,
        );
      const body = await (
        selected.entry
          .provider as import('../../providers/provider-interfaces.js').ISkillRegistryProvider
      ).getContent?.(selected.selection.itemId, { original: review });
      if (body === null || body === undefined)
        return c.json(
          { success: false, error: 'Selected skill cannot be inspected.' },
          404,
        );
      if (!sourceVisible(c)(selected.entry.source))
        return c.json(
          {
            success: false,
            error: 'Selected marketplace is not available to this caller.',
          },
          403,
        );
      if (review) {
        if (!selection || !selected.item.packageRevision)
          return c.json(
            { success: false, error: 'This skill cannot be verified for Add.' },
            409,
          );
        const current = await sources.resolve(id);
        if (
          !sourceVisible(c)(current.entry.source) ||
          current.item.packageRevision !== selected.item.packageRevision
        )
          return c.json(
            { success: false, error: 'This skill changed. Review it again.' },
            409,
          );
        return c.json({
          success: true,
          data: {
            markdown: body,
            digest: createHash('sha256').update(body).digest('hex'),
          },
        });
      }
      return c.json({
        success: true,
        data: body,
        ...(selection ? { catalog: selected.selection } : {}),
      });
    } catch {
      return c.json(
        {
          success: false,
          error:
            'Selected marketplace changed or is unavailable. Refresh and select the item again.',
        },
        409,
      );
    }
  });

  // ── Plugin Registry ──────────────────────────────────────

  // #2067: both are operator-only. Each row carries an `installed` flag, so
  // the catalog face is the instance's plugin inventory restated against a
  // registry, and `/installed` is that inventory with nothing around it.
  // Installing is operator work, so there is no projected half-answer worth
  // giving — see PLUGIN_IDENTITY_ROUTES.
  const asOperator = operatorOnly(
    deps?.visibility,
    'browse the plugin registry',
  );
  app.get(
    '/plugins',
    asOperator(async (c) => {
      registryOps.add(1, { operation: 'list-plugins' });
      const data = await sources.catalog('plugins');
      const sourceStatus = sources
        .list()
        .filter((source) => registrySourceSupplies(source, 'plugins'));
      const failed = sourceStatus.filter(
        (source) =>
          source.enabled && ['error', 'stale'].includes(source.status),
      );
      const unavailable =
        data.length === 0 &&
        failed.length > 0 &&
        !sourceStatus.some(
          (source) => source.enabled && source.status === 'ready',
        );
      return c.json(
        {
          success: !unavailable,
          data,
          sources: sourceStatus,
          partial: failed.length > 0,
          ...(unavailable
            ? {
                error:
                  'Connected plugin marketplaces are unavailable. Refresh their sources.',
              }
            : {}),
        },
        unavailable ? 503 : 200,
      );
    }),
  );

  app.get(
    '/plugins/installed',
    asOperator(async (c) => {
      registryOps.add(1, { operation: 'list-plugins-installed' });
      const items = (
        await readRegistryPluginAvailability(configLoader.getProjectHomeDir())
      ).filter((item: any) => item.installed);
      return c.json({ success: true, data: items });
    }),
  );

  /**
   * The one registry install path for PLUGINS, whichever catalog face listed
   * them. A JSON-manifest registry serves its plugin catalog through the
   * agent-registry surface too (`register-manifest-registry.ts`), and the
   * agent install route used to answer that with the provider's raw tree
   * copy: no `buildPlugin`, no consent gate, no `plugins:installed` event.
   * The copy "succeeded", `dist/bundle.js` never existed, and every layout
   * component the plugin declared rendered as "Unsupported layout tab"
   * forever (#765 D1). Routing both faces here means a registry plugin is
   * either installed completely — built, consent-checked, announced — or
   * refused with a sentence that says what to do, never half-installed.
   */
  const installRegistryPlugin = async (
    c: Context,
    body: {
      id: string;
      dataPolicy?: 'preserve' | 'retain-and-reset';
      expectedInstallation?: PluginInstallationRevision | null;
      skip?: string[];
      agentEngines?: Record<string, string | null>;
      consent?: {
        grantRevision?: string;
        registryTrustRevision?: string;
        permissions: string[];
        contentDigest: string;
        dependencies?: string[];
        dependencyApprovals?: Array<{
          id: string;
          grantRevision?: string;
          registryTrustRevision?: string;
          permissions: string[];
          contentDigest: string;
          dependencies: string[];
        }>;
      };
    },
  ) => {
    // #2323 S5: the plugin install path for both catalog faces, so the
    // person-only refusal lives here rather than on each route.
    const refused = refusePluginInstallCaller(c);
    if (refused) return refused;
    const requestGrantRevisions = observePluginGrantRevisions(projectHomeDir);
    const {
      id,
      skip,
      consent: consentBody,
      dataPolicy,
      expectedInstallation,
      agentEngines,
    } = body;
    if (!pluginInstallDeps) {
      return c.json(
        {
          success: false,
          persisted: false,
          message: 'Plugin install dependencies unavailable',
        },
        500,
      );
    }
    // archive#4288. Without a decision in the request this route installs on
    // one click with no preview and no prompt, so it holds no operator
    // decision and says so rather than passing a decision nobody made — the
    // installer then refuses exactly what such a caller could not have
    // disclosed. The Registry view closes that gap the same way the Plugins
    // view does: it previews the resolved source and carries the operator's
    // answer here, bound to the digest of the bytes that were shown.
    const consent: PluginInstallConsent = consentBody
      ? {
          kind: 'operator-decision',
          registryTrustRevision: consentBody.registryTrustRevision,
          grantRevision: consentBody.grantRevision,
          permissions: consentBody.permissions,
          contentDigest: consentBody.contentDigest,
          dependencies: consentBody.dependencies ?? [],
          ...(consentBody.dependencyApprovals
            ? { dependencyApprovals: consentBody.dependencyApprovals }
            : {}),
        }
      : {
          kind: 'no-operator-decision',
          caller: 'the plugin registry',
        };
    // The same refusal can come from a dependency after the parent began writing.
    let resolving = true;
    let started = false;
    try {
      const registryInstall = await resolvePluginRegistryInstall(id);
      if (!registryInstall) {
        return c.json(
          {
            success: false,
            persisted: false,
            message: `Plugin '${id}' not found in registry`,
          },
          404,
        );
      }
      // #6085: the same engine choice as the direct install (#5995): the
      // preview's pick, else the engine Station's own Agent uses.
      const engineChoice = await installAgentEngineChoice(
        deps?.agentEngineChoice,
        agentEngines,
      );
      if (engineChoice.refused)
        return c.json(
          { success: false, persisted: false, message: engineChoice.refused },
          400,
        );
      resolving = false;
      const mutation = await capturePluginConfigurationMutation(
        deps?.applyConfigurationMutation,
        async (beginMutation, _activation, activationSession) => {
          const installed = await installPluginFromSource(
            registryInstall.source,
            skip ?? [],
            {
              ...pluginInstallDeps,
              beginConfigurationMutation: () => {
                started = true;
                beginMutation();
              },
            },
            {
              grantSnapshot: requestGrantRevisions,
              activationSession,
              registryId: id,
              registryKey: registryInstall.registryKey,
              consent,
              dataPolicy,
              expectedInstallation,
              ...(engineChoice.engineFor
                ? { agentEngineFor: engineChoice.engineFor }
                : {}),
            },
          );
          started = true;
          await deps?.settleProviderAdapterRetirements?.();
          return installed;
        },
        { rediscoverSkills: true },
      );
      if (mutation.value.success) {
        try {
          refreshInstalledKits();
        } catch (error: unknown) {
          deps?.logger?.warn(
            'Kit observability refresh failed after registry install',
            {
              error: errorMessage(error),
            },
          );
        }
      }
      if (deps?.logger)
        await attributeStationPluginInstall(
          c.req.raw,
          projectHomeDir,
          mutation.value,
          deps.logger,
        );
      // LP-C: the lifecycle released its locks; wait briefly for settlements.
      const settled = await settlePluginCommandEffectsForResponse(
        pluginInstallDeps!.projectHomeDir,
        mutation.value,
        mutation.value.success
          ? configurationMutationStatus(mutation.activation, 200)
          : 500,
      );
      return c.json(
        {
          ...mutation.value,
          ...settled.fields,
          // Activation can only narrow a successful install. It must never
          // turn the installer's `success: false` into a 200/success response:
          // that false success makes Registry optimistically mark the card
          // installed even though the next inventory read remains empty.
          success:
            mutation.value.success && mutation.activation?.status !== 'pending',
          ...configurationActivationPayload(mutation.activation),
        },
        settled.status as ContentfulStatusCode,
      );
    } catch (error: unknown) {
      const refusal = started ? {} : { persisted: false };
      // #2998: the same closed install trust outcomes as the direct install.
      const trustRefusal = pluginInstallTrustErrorResponse(error);
      if (trustRefusal) {
        const { status, message, ...fields } = trustRefusal;
        return c.json(
          { success: false, ...refusal, ...fields, message },
          status,
        );
      }
      if (isRegistryAcquisitionRefusal(error))
        return c.json(
          {
            success: false,
            ...refusal,
            ...registryAcquisitionRefusalDetails(error),
          },
          registryAcquisitionRefusalStatus(error),
        );
      if (error instanceof PluginInstallationPending)
        return c.json(
          {
            success: false,
            error: errorMessage(error),
            lifecycle: {
              status: 'pending',
              selected: error.selected,
              code: error.code,
            },
          },
          202,
        );

      // Same refusal, same shape as the direct install route: the request and
      // the plugin disagree about what was approved. Earlier dependency effects
      // may have been compensated; failed rollback is not a simple consent 400.
      if (isPluginConsentRefusedError(error)) {
        deps?.logger?.warn(
          'Registry plugin install refused: consent did not cover the source',
          { plugin: error.pluginName, reason: error.reason },
        );
        return c.json(
          {
            success: false,
            message: errorMessage(error),
            ...refusal,
            consent: {
              reason: error.reason,
              required: error.required,
              consented: error.consented,
            },
          },
          400,
        );
      }
      // The same refusal the direct install route answers 409 to, through the
      // same derivation — this is the second route that can observe it, and
      // two routes describing one refusal differently is how the reader learns
      // not to trust either (archive#4309 follow-up).
      const lockCycle = findPluginContentLockCycleError(error);
      if (lockCycle) {
        deps?.logger?.warn(
          'Registry plugin install refused: plugin content lock cycle',
          { plugins: lockCycle.plugins, cycle: lockCycle.cycle },
        );
        return c.json(
          {
            success: false,
            message: pluginContentLockCycleMessage(lockCycle),
            lockCycle: lockCycle.plugins,
          },
          409,
        );
      }
      return c.json(
        {
          success: false,
          ...(resolving ? { persisted: false } : {}),
          message: errorMessage(error),
        },
        error instanceof Error && error.message.includes('ambiguous')
          ? 400
          : 500,
      );
    }
  };

  app.post(
    '/plugins/install',
    validate(registryPluginInstallSchema, { writeRefusal: true }),
    async (c) => {
      const body = getBody(c);
      registryOps.add(1, { operation: 'install-plugin', item: body.id });
      return installRegistryPlugin(c, body);
    },
  );

  // Authority model E-3: refused before any lookup.
  const operatorRemoves = stationPluginOperatorOnly('remove a plugin', {
    persisted: false,
  });
  app.delete('/plugins/:id', operatorRemoves, async (c) => {
    const id = param(c, 'id');
    registryOps.add(1, { operation: 'uninstall-plugin', item: id });
    if (!pluginInstallDeps) {
      return c.json(
        {
          success: false,
          persisted: false,
          message: 'Plugin install dependencies unavailable',
        },
        500,
      );
    }
    let removalStarted = false;
    try {
      const mutation = await captureConfigurationMutation(
        deps?.applyConfigurationMutation,
        async (beginMutation) => {
          const removed = await uninstallInstalledPlugin(id, {
            ...pluginInstallDeps,
            beginConfigurationMutation: () => {
              removalStarted = true;
              beginMutation();
            },
          });
          removalStarted = true;
          await deps?.settleProviderAdapterRetirements?.();
          return removed;
        },
        { rediscoverSkills: true },
      );
      if (mutation.value.success) {
        try {
          refreshInstalledKits();
        } catch (error: unknown) {
          deps?.logger?.warn(
            'Kit observability refresh failed after registry removal',
            {
              error: errorMessage(error),
            },
          );
        }
        if (deps?.logger)
          await forgetStationPluginInstall(projectHomeDir, id, deps.logger);
      }
      // LP-C: the lifecycle released its locks; wait briefly for settlements.
      const settled = await settlePluginCommandEffectsForResponse(
        pluginInstallDeps!.projectHomeDir,
        mutation.value,
        configurationMutationStatus(mutation.activation, 200),
      );
      return c.json(
        {
          ...mutation.value,
          ...settled.fields,
          success: mutation.activation?.status !== 'pending',
          ...configurationActivationPayload(mutation.activation),
        },
        settled.status as ContentfulStatusCode,
      );
    } catch (error: unknown) {
      if (!removalStarted && error instanceof PluginRemovalRefused)
        return c.json(
          { success: false, persisted: false, message: errorMessage(error) },
          error.status,
        );
      const message =
        error instanceof Error
          ? errorMessage(error)
          : `No provider could uninstall ${id}`;
      return c.json({ success: false, message }, 500);
    }
  });

  return app;
}
