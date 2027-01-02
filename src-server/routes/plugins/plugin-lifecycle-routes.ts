import { existsSync, lstatSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  PluginInstallationRevision,
  PluginManifest,
} from '@kontourai/station-contracts/plugin';
import { isCanonicalPluginId } from '@kontourai/station-contracts/plugin';
import {
  TELEMETRY_FEEDBACK_REASONS,
  type TelemetryFeedbackReason,
  type TelemetryPublisherId,
} from '@kontourai/station-contracts/product-telemetry';
import { assertRequiredSlotDefaultMutable } from '@kontourai/station-contracts/required-slots';
import {
  SERVER_EVENTS,
  type ServerEventName,
} from '@kontourai/station-contracts/runtime-events';
import { copyPluginIntegrations } from '@kontourai/station-shared/parsers';
import { createStationTempDirSync } from '@kontourai/station-shared/temp-dir';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
  publishPluginIntegrations,
  restorePluginIntegrations,
} from '../../domain/config-loader-storage.js';
import {
  capturePluginProviderGeneration,
  preparePluginProviderGeneration,
  publishPluginProviderGeneration,
} from '../../providers/plugin-provider-loader.js';
import type { PluginProviderReadView } from '../../providers/registries/registry.js';
import { getPluginRegistryProviders } from '../../providers/registries/registry.js';
import { readRegistryInstallAliases } from '../../providers/registries/registry-install-aliases.js';
import {
  readRegistryCatalogSelection,
  registrySourceManager,
} from '../../providers/registries/registry-source-manager.js';
import type { AgentConfigurationMutationRunner } from '../../runtime/types.js';
import { isContextSafetyError } from '../../services/orchestration/context-safety.js';
import type { PackageMcpAdmissionJournal } from '../../services/plugins/package-mcp-admission.js';
import {
  pluginCommandEffectFields,
  settlePluginCommandEffectsForResponse,
  withdrawPluginCommandEffects,
} from '../../services/plugins/plugin-command-effects.js';
import { scanPluginPromptGeneration } from '../../services/plugins/plugin-command-skill-source.js';
import {
  computePluginContentDigest,
  copyPluginTree,
  forgetPluginContentDigest,
  withPluginContentLock,
} from '../../services/plugins/plugin-content-integrity.js';
import {
  completePluginFolder,
  deletePluginFilesPutAside,
  endPluginFolderChange,
  leavePluginFolderChange,
  openPluginFolderChange,
  type PluginFolderChange,
  replacedPluginFolder,
  replacePluginFolder,
  undoPluginFolderChange,
} from '../../services/plugins/plugin-folder-change.js';
import {
  PluginFilesMissingError,
  resolveInstalledPluginRoot,
} from '../../services/plugins/plugin-incarnation.js';
import {
  assertPluginNameSegment,
  backupPluginOwnedIntegrations,
  capturePersistedAgentOwnership,
  ensureCanonicalRegistryInstallAliases,
  installPluginFromSource,
  PluginChangedSinceReviewError,
  PluginReviewBusyError,
  resolvePluginRegistryInstall,
  settleEarlierPluginChange,
  settleUnfinishedPluginChanges,
  synchronizePluginAgentDefinitions,
  uninstallInstalledPlugin,
  withPluginPublicationLock,
} from '../../services/plugins/plugin-install-transaction.js';
import { ensurePluginInstallTrustMigration } from '../../services/plugins/plugin-install-trust-migration.js';
import {
  captureLocalPluginInstallation,
  reconcileLocalPluginInstallations,
} from '../../services/plugins/plugin-installation-local.js';
import type { PluginInstallationHost } from '../../services/plugins/plugin-installation-service.js';
import { PluginInstallationPending } from '../../services/plugins/plugin-installation-service.js';
import type { PluginLifecycleProposalService } from '../../services/plugins/plugin-lifecycle-proposals.js';
import {
  PluginManifestReadRefusedError,
  readContainedPluginManifestSyncWithFormat,
  readUntrustedPluginManifestSyncWithFormat,
} from '../../services/plugins/plugin-manifest-bounded-read.js';
import {
  createPluginGrantMutationScope,
  hasGrant,
  observePluginGrantRevisions,
  rebindGrantsAfterContentChange,
} from '../../services/plugins/plugin-permissions.js';
import {
  type PluginPublicServerQuiescence,
  quiesceAllPluginPublicServerModules,
  quiescePluginPublicServerModule,
} from '../../services/plugins/plugin-public-server.js';
import { logRefusedPluginChange } from '../../services/plugins/plugin-refusal-log.js';
import { pluginInstallationGeneration } from '../../services/plugins/plugin-runtime-artifact.js';
import { checkPluginUpdates } from '../../services/plugins/plugin-update-check.js';
import {
  isRegistryAcquisitionRefusal,
  registryAcquisitionRefusalDetails,
  registryAcquisitionRefusalStatus,
} from '../../services/plugins/registry-acquisition.js';
import type { RegistryTrustPolicyAuthority } from '../../services/plugins/registry-trust-policy.js';
import { pluginUpdates } from '../../telemetry/metrics.js';
import { execGit } from '../../utils/git-exec.js';
import type { Logger } from '../../utils/logger.js';
import { ownGitRepositoryArgs } from '../../utils/own-git-repository.js';
import { assertPathInside } from '../../utils/path-containment.js';
import {
  errorMessage,
  getBody,
  param,
  pluginInterruptedChangeSchema,
  validate,
} from '../schemas/schemas.js';
import {
  captureConfigurationMutation,
  configurationActivationPayload,
  configurationMutationStatus,
} from '../system/configuration-activation.js';
import { commandChoiceOnly } from '../working-directory-authority.js';
import { capturePluginConfigurationMutation } from './plugin-configuration-activation.js';
import {
  operatorOnly,
  type PluginPrincipalResolution,
} from './plugin-identity-enumeration.js';
import {
  installAgentEngineChoice,
  type PluginAgentEngineChoiceDeps,
} from './plugin-install-routes.js';
import { pluginInstallTrustErrorResponse } from './plugin-install-trust-errors.js';
import { loadPluginProviders } from './plugin-loader.js';
import {
  attributeStationPluginInstall,
  forgetStationPluginInstall,
  stationPluginOperatorOnly,
} from './plugin-operator-authority.js';
import {
  readLifecycleProposalId,
  recordProposalCompletion,
} from './plugin-proposal-routes.js';

interface PluginLifecycleRouteDeps {
  hasActiveTurns?: () => boolean;
  /**
   * #6085: the engine an update gives each Agent it adds that names none, as
   * an install does (#5995). Agents already installed keep theirs.
   */
  agentEngineChoice?: PluginAgentEngineChoiceDeps;
  onTelemetryRemoval?: (
    publisher: TelemetryPublisherId,
    reason?: TelemetryFeedbackReason,
  ) => Promise<undefined | (() => void)>;
  /**
   * Caller resolution for the operator-only members of this file (#2067).
   * Absent means this composition is not serving authenticated HTTP callers,
   * and those routes refuse rather than answer — see
   * `plugin-identity-enumeration.ts`.
   */
  visibility?: PluginPrincipalResolution;
  managesUpdates?: (name: string) => boolean;
  installationHost?: PluginInstallationHost;
  registryTrustPolicyAuthority?: RegistryTrustPolicyAuthority;
  packageMcpJournal?: PackageMcpAdmissionJournal;
  agentsDir: string;
  eventBus?: {
    emit: (event: ServerEventName, data?: Record<string, unknown>) => void;
  };
  logger: Logger;
  pluginsDir: string;
  projectHomeDir: string;
  buildPlugin: (
    pluginDir: string,
    name: string,
    manifest?: PluginManifest,
  ) => Promise<void>;
  applyConfigurationMutation?: AgentConfigurationMutationRunner;
  refreshKitObservability?: () => void;
  settleProviderAdapterRetirements?: () => Promise<void>;
  reconcileEngineConnections?: (
    plugin: string,
    view?: PluginProviderReadView,
  ) => Promise<void>;
  removeEngineConnections?: (plugin: string) => Promise<void>;
  quiesceEventSubscriptions?: (
    pluginName?: string,
  ) => Promise<{ release(): void }>;
  /**
   * #2323 S5: the proposal store update and remove complete when the request
   * carries `?proposalId=`. Optional; see the install route's twin.
   */
  proposals?: PluginLifecycleProposalService;
}

class PluginUpdateRejectedError extends Error {}

type PluginRegistryProviderEntry = ReturnType<
  typeof getPluginRegistryProviders
>[number];

function assertExistingPluginRootInside(
  pluginsDir: string,
  pluginDir: string,
): void {
  if (!existsSync(pluginDir)) {
    assertPathInside(pluginsDir, pluginDir, 'Plugin update target');
    return;
  }
  if (lstatSync(pluginDir).isSymbolicLink()) {
    try {
      if (
        resolveInstalledPluginRoot(pluginsDir, basename(pluginDir))?.kind !==
        'incarnation'
      )
        throw new Error('unsupported pointer');
    } catch {
      throw new Error(
        'Plugin update target cannot be an unsupported symbolic link',
      );
    }
  }
  const pluginsRoot = realpathSync(pluginsDir);
  const pluginRoot = realpathSync(pluginDir);
  const targetRelativePath = relative(pluginsRoot, pluginRoot);
  if (
    targetRelativePath === '' ||
    targetRelativePath.startsWith('..') ||
    isAbsolute(targetRelativePath)
  ) {
    throw new Error('Plugin update target escapes plugin root');
  }
}

async function findOwningPluginRegistryProvider(
  name: string,
  projectHomeDir: string,
): Promise<
  | {
      success: true;
      entry: PluginRegistryProviderEntry;
      installedName: string;
      registryId: string;
    }
  | { success: false; message: string }
> {
  await ensureCanonicalRegistryInstallAliases(projectHomeDir);
  const catalogAliases = Object.entries(
    readRegistryInstallAliases(projectHomeDir),
  ).filter(
    ([id, alias]) =>
      (id === name || alias.pluginName === name) &&
      readRegistryCatalogSelection(id),
  );
  if (catalogAliases.length > 0) {
    const identities = new Set(
      catalogAliases.map(([id]) => {
        const selection = readRegistryCatalogSelection(id)!;
        return `${selection.sourceId}:${selection.itemId}`;
      }),
    );
    if (identities.size !== 1)
      return {
        success: false,
        message: 'Installed plugin has multiple marketplace source owners.',
      };
    const [id, alias] = catalogAliases[0]!;
    const selection = readRegistryCatalogSelection(id)!;
    const manager = registrySourceManager(projectHomeDir);
    const item = (await manager.catalog('plugins')).find(
      (item) =>
        item.catalog?.sourceId === selection.sourceId &&
        item.catalog.itemId === selection.itemId,
    );
    if (!item)
      return {
        success: false,
        message:
          'Installed plugin marketplace is unavailable. Its package is preserved.',
      };
    const resolved = await manager.resolve(item.id);
    const provider = resolved.entry
      .provider as import('../../providers/provider-interfaces.js').IPluginRegistryProvider;
    if (provider.registryKey !== alias.registryKey)
      return {
        success: false,
        message: 'Installed plugin marketplace source identity changed.',
      };
    return {
      success: true,
      entry: { provider, source: resolved.entry.source.displayName },
      installedName: alias.pluginName,
      registryId: item.id,
    };
  }
  const matches: Array<{
    entry: PluginRegistryProviderEntry;
    installedName: string;
    registryId: string;
  }> = [];

  // Enumerated once: each enumeration returns fresh entry objects, and the
  // second scan below tells entries apart by identity.
  const providers = getPluginRegistryProviders();
  for (const entry of providers) {
    const installed = await entry.provider.listInstalled();
    const providerMatches = installed
      .map((plugin) => {
        return {
          item: plugin,
          installedName: plugin.installedPluginName ?? plugin.id,
        };
      })
      .filter(
        ({ item, installedName }) => item.id === name || installedName === name,
      );

    for (const installedPlugin of providerMatches) {
      matches.push({
        entry,
        installedName: installedPlugin.installedName,
        registryId: installedPlugin.item.id,
      });
    }
  }

  const matchedTargets = new Set(matches.map((match) => match.installedName));
  if (matchedTargets.size === 1) {
    const [matchedTarget] = matchedTargets;
    for (const entry of providers) {
      const installed = await entry.provider.listInstalled();
      for (const plugin of installed) {
        const installedName = plugin.installedPluginName ?? plugin.id;
        if (installedName !== matchedTarget) continue;
        if (
          matches.some(
            (match) =>
              match.entry === entry &&
              match.installedName === installedName &&
              match.registryId === plugin.id,
          )
        ) {
          continue;
        }
        matches.push({
          entry,
          installedName,
          registryId: plugin.id,
        });
      }
    }
  }

  if (matches.length === 1) {
    return { success: true, ...matches[0] };
  }

  if (matches.length > 1) {
    return {
      success: false,
      message: `Plugin '${name}' is installed by multiple plugin registry providers`,
    };
  }

  return {
    success: false,
    message: `No plugin registry provider owns installed plugin '${name}'`,
  };
}

function resolvePluginRemovalTarget(
  name: string,
  projectHomeDir: string,
  directPluginExists: boolean,
):
  | { success: true; installedName: string }
  | {
      success: false;
      reason:
        | 'alias-collision'
        | 'conflicting-targets'
        | 'not-found'
        | 'ownership-unavailable';
      installedName?: string;
    } {
  let aliases: ReturnType<typeof readRegistryInstallAliases>;
  try {
    // Removal needs the host-owned install record, not a fresh network answer.
    // A direct local plugin must remain removable while an unrelated registry
    // is offline, and the durable aliases are already the collision authority
    // written by registry installation.
    aliases = readRegistryInstallAliases(projectHomeDir);
  } catch {
    return {
      success: false,
      reason: 'ownership-unavailable',
    };
  }

  const matchingTargets = new Set(
    Object.entries(aliases)
      .filter(
        ([registryId, alias]) =>
          registryId === name || alias.pluginName === name,
      )
      .map(([, alias]) => alias.pluginName),
  );
  if (matchingTargets.size > 1) {
    return {
      success: false,
      reason: 'conflicting-targets',
    };
  }
  const [aliasTarget] = matchingTargets;
  if (directPluginExists && aliasTarget && aliasTarget !== name) {
    return {
      success: false,
      reason: 'alias-collision',
      installedName: aliasTarget,
    };
  }
  if (aliasTarget) return { success: true, installedName: aliasTarget };
  if (directPluginExists) return { success: true, installedName: name };
  return { success: false, reason: 'not-found' };
}

async function updatePluginFromRegistry(name: string, projectHomeDir: string) {
  const owner = await findOwningPluginRegistryProvider(name, projectHomeDir);
  if (!owner.success) {
    return owner;
  }

  if (
    !owner.entry.provider.update &&
    owner.installedName !== owner.registryId
  ) {
    return {
      success: false,
      message: `Plugin registry provider '${owner.entry.source}' cannot update aliased plugin '${owner.installedName}' without an update operation`,
    };
  }
  const operation = owner.entry.provider.update ?? owner.entry.provider.install;
  return operation.call(owner.entry.provider, owner.registryId);
}

/** Names what a reload could not bring back, and what gets out of it. */
function pluginsNotWorking(pending: readonly string[]): string {
  return pending.includes('installation-authority')
    ? 'Station could not read its record of installed plugins, so nothing was reloaded. Restart Station, then try again.'
    : `Not reloaded, because ${pending.length === 1 ? 'a plugin isn’t' : 'some plugins aren’t'} working: ${pending.join(', ')}. Install or remove ${pending.length === 1 ? 'it' : 'them'} in Apps › Library, then reload.`;
}

export function registerPluginLifecycleRoutes(
  app: Hono,
  deps: PluginLifecycleRouteDeps,
): void {
  const {
    agentsDir,
    applyConfigurationMutation,
    buildPlugin,
    eventBus,
    logger,
    pluginsDir,
    projectHomeDir,
    quiesceEventSubscriptions,
    refreshKitObservability,
    removeEngineConnections,
    settleProviderAdapterRetirements,
  } = deps;
  // Lifecycle operations must also address pending installations. The journal
  // selects retained bytes; a compatibility alias is never their authority.
  const resolveLifecycleRoot = (name: string) =>
    deps.packageMcpJournal
      ? (captureLocalPluginInstallation(
          pluginsDir,
          deps.packageMcpJournal,
          name,
        )?.root ?? null)
      : resolveInstalledPluginRoot(pluginsDir, name);

  app.get(
    '/check-updates',
    // #2067: operator-only. This readdirs `plugins/` and reports every
    // installed plugin's name and version, and it runs `git fetch` in each
    // one on the way. See PLUGIN_IDENTITY_ROUTES for why this family is
    // refused rather than projected.
    operatorOnly(
      deps.visibility,
      'check plugins for updates',
    )(async (c) => {
      // station#2236: the scan lives in services/plugins/plugin-update-check
      // so the boot-time background check can run it in-process; the route
      // stays the operator-gated HTTP seam over the same scan.
      try {
        const scan = await checkPluginUpdates({ pluginsDir, logger });
        return c.json({
          ...scan,
          updates: scan.updates.filter(
            (item) => !deps.managesUpdates?.(item.name),
          ),
        });
      } catch (error: unknown) {
        logger.error('Failed to check for updates', {
          error: errorMessage(error),
        });
        return c.json({ error: 'Could not check for plugin updates' }, 500);
      }
    }),
  );

  const captureUpdateTarget = (pluginName: string) => {
    const captured = deps.packageMcpJournal
      ? captureLocalPluginInstallation(
          pluginsDir,
          deps.packageMcpJournal,
          pluginName,
        )
      : null;
    const root = deps.packageMcpJournal
      ? (captured?.root ?? null)
      : resolveInstalledPluginRoot(pluginsDir, pluginName);
    if (!root) return null;
    const installation = captured?.installation ?? null;
    return {
      root,
      installation,
      isCurrent: () => {
        try {
          if (deps.packageMcpJournal) {
            const current = captureLocalPluginInstallation(
              pluginsDir,
              deps.packageMcpJournal,
              pluginName,
            );
            return (
              !!current &&
              isDeepStrictEqual(current.installation, installation) &&
              current.root.packageRoot === root.packageRoot
            );
          }
          const current = resolveInstalledPluginRoot(pluginsDir, pluginName);
          return (
            current?.kind === root.kind &&
            current.packageRoot === root.packageRoot
          );
        } catch {
          return false;
        }
      },
    };
  };

  // Updating pulls and runs new Station-wide code: the operator's alone
  // (authority model E-1), refused before the installation is read, with the
  // older command-authority gate kept as a floor behind it. The check also
  // stays on the route itself.
  const operatorUpdates = stationPluginOperatorOnly('update a plugin');
  app.use('/:name/update', operatorUpdates, commandChoiceOnly);
  app.post('/:name/update', operatorUpdates, async (c) => {
    const name = param(c, 'name');
    try {
      assertPluginNameSegment(name);
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
    let requestGrantRevisions: ReturnType<typeof observePluginGrantRevisions>;
    try {
      requestGrantRevisions = observePluginGrantRevisions(projectHomeDir);
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 503);
    }
    // #2998: a legacy update replaces bytes outside the install transaction
    // and writes no trust record. Freeze the pre-d1 migration set first, so
    // the plugin is decided against the bytes installed before this update;
    // the record then reads stale against the updated bytes.
    try {
      await ensurePluginInstallTrustMigration({
        projectHomeDir,
        ...(deps.packageMcpJournal
          ? { packageMcpJournal: deps.packageMcpJournal }
          : {}),
        logger,
      });
    } catch (error) {
      return c.json(
        {
          success: false,
          code: 'plugin-trust-records-unavailable',
          error: errorMessage(error),
        },
        503,
      );
    }
    let registryOwner: Awaited<
      ReturnType<typeof findOwningPluginRegistryProvider>
    > | null = null;
    let installedPluginName = name;
    let updateTarget: ReturnType<typeof captureUpdateTarget> = null;
    let pluginDir = join(pluginsDir, name);
    try {
      assertPathInside(pluginsDir, pluginDir, 'Plugin update target');
      updateTarget = captureUpdateTarget(name);
      pluginDir = updateTarget?.root.packageRoot ?? pluginDir;
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }

    const directPluginExists = existsSync(pluginDir);
    registryOwner = await findOwningPluginRegistryProvider(
      name,
      projectHomeDir,
    );
    if (updateTarget && !updateTarget.isCurrent())
      return c.json(
        {
          success: false,
          error:
            'Plugin installation changed before update; reload before retrying',
        },
        409,
      );
    if (
      !registryOwner.success &&
      registryOwner.message.startsWith('Installed plugin')
    )
      return c.json(
        {
          success: false,
          error:
            'Installed plugin marketplace is unavailable or its source changed. Its package is preserved. Refresh the source and inspect the item again.',
        },
        409,
      );
    if (!registryOwner.success && registryOwner.message.includes('multiple')) {
      return c.json({ success: false, error: registryOwner.message }, 400);
    }

    if (registryOwner.success) {
      if (directPluginExists && registryOwner.installedName !== name) {
        return c.json(
          {
            success: false,
            error: `Registry plugin '${name}' resolves to installed plugin '${registryOwner.installedName}', but plugin '${name}' also exists`,
          },
          400,
        );
      }
      installedPluginName = registryOwner.installedName;
      if (
        installedPluginName !== name &&
        deps.managesUpdates?.(installedPluginName)
      )
        return c.json(
          {
            success: false,
            error:
              'Use Updates in this app’s details to change its managed version.',
          },
          409,
        );
      if (!updateTarget)
        updateTarget = captureUpdateTarget(installedPluginName);
      pluginDir =
        updateTarget?.root.packageRoot ?? join(pluginsDir, installedPluginName);
      try {
        assertPathInside(
          pluginsDir,
          join(pluginsDir, installedPluginName),
          'Plugin update target',
        );
      } catch (error) {
        return c.json({ success: false, error: errorMessage(error) }, 400);
      }
      if (!existsSync(pluginDir)) {
        return c.json({ success: false, error: 'Plugin not found' }, 404);
      }
    } else if (!directPluginExists) {
      return c.json({ success: false, error: registryOwner.message }, 404);
    } else {
      registryOwner = null;
    }
    try {
      assertExistingPluginRootInside(pluginsDir, pluginDir);
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }

    if (updateTarget && !updateTarget.isCurrent())
      return c.json(
        {
          success: false,
          error:
            'Plugin installation changed before update; reload before retrying',
        },
        409,
      );
    if (!updateTarget)
      return c.json(
        {
          success: false,
          error: 'Plugin installation is unavailable; reload before retrying',
        },
        409,
      );
    // #6085: an Agent the update adds gets the install default. Update has
    // no review step, so nothing is requested and an unknown engine cannot
    // be named here.
    let agentEngineFor: Awaited<
      ReturnType<typeof installAgentEngineChoice>
    >['engineFor'];
    try {
      ({ engineFor: agentEngineFor } = await installAgentEngineChoice(
        deps.agentEngineChoice,
        undefined,
      ));
    } catch (error) {
      // The default engine is a convenience: the update still runs, and an
      // added Agent stays on Station's engine as before.
      logger.warn('Plugin update could not resolve the default Agent engine', {
        plugin: installedPluginName,
        error: errorMessage(error),
      });
    }
    const installedRoot = updateTarget.root;
    if (installedRoot?.kind === 'incarnation') {
      try {
        const selected = updateTarget!.installation;
        if (!selected?.materialization || !selected.dataScope)
          throw new PluginUpdateRejectedError(
            'Plugin installation authority is unavailable',
          );
        const expectedInstallation: PluginInstallationRevision = {
          scope: selected.journalId,
          installation: selected.pluginId,
          generation: selected.incarnation,
          artifact: { digest: selected.contentDigest },
          materialization: selected.materialization,
          dataScope: selected.dataScope,
          ...(selected.origin ? { origin: selected.origin } : {}),
        };
        const registryInstall = registryOwner?.success
          ? await resolvePluginRegistryInstall(registryOwner.registryId)
          : null;
        // The package's own repository only: a package without one has no
        // update source, whatever checkout the Station home sits inside.
        const ownRepository = registryOwner?.success
          ? null
          : ownGitRepositoryArgs(installedRoot.packageRoot);
        const source = registryOwner?.success
          ? registryInstall?.source
          : ownRepository
            ? (
                await execGit(
                  [...ownRepository, 'remote', 'get-url', 'origin'],
                  {
                    cwd: installedRoot.packageRoot,
                    timeout: 30000,
                  },
                )
              ).stdout.trim()
            : undefined;
        if (!source)
          return c.json(
            {
              success: false,
              error:
                'This package has no update source. Preview and install the new version from its source.',
            },
            409,
          );
        if (!updateTarget!.isCurrent())
          throw new PluginUpdateRejectedError(
            'Plugin installation changed while resolving its update source; reload before retrying',
          );
        const mutation = await capturePluginConfigurationMutation(
          applyConfigurationMutation,
          async (beginMutation, _activation, activationSession) =>
            installPluginFromSource(
              source,
              [],
              {
                agentsDir,
                pluginsDir,
                projectHomeDir,
                logger,
                buildPlugin,
                registryTrustPolicyAuthority: deps.registryTrustPolicyAuthority,
                packageMcpJournal: deps.packageMcpJournal,
                installationHost: deps.installationHost,
                hasActiveTurns: deps.hasActiveTurns,
                beginConfigurationMutation: beginMutation,
                eventBus,
              },
              {
                grantSnapshot: requestGrantRevisions,
                activationSession,
                ...(registryOwner?.success
                  ? {
                      registryId: registryOwner.registryId,
                      registryKey: registryInstall!.registryKey,
                    }
                  : {}),
                consent: {
                  kind: 'no-operator-decision',
                  caller: 'portable package update',
                },
                dataPolicy: 'preserve',
                expectedPluginName: installedPluginName,
                expectedInstallation,
                ...(agentEngineFor
                  ? { agentEngineFor, agentEngineForAddedAgentsOnly: true }
                  : {}),
              },
            ),
          { rediscoverSkills: true },
        );
        const proposalOutcome = await recordProposalCompletion(
          deps.proposals,
          await readLifecycleProposalId(c),
          mutation.value.success === true &&
            mutation.activation?.status !== 'pending',
          { kind: 'update', pluginName: name },
          logger,
        );
        await attributeStationPluginInstall(
          c.req.raw,
          projectHomeDir,
          mutation.value,
          logger,
        );
        // LP-C: the install transaction released its locks.
        const settled = await settlePluginCommandEffectsForResponse(
          projectHomeDir,
          mutation.value,
          configurationMutationStatus(mutation.activation, 200),
        );
        return c.json(
          {
            ...mutation.value,
            ...settled.fields,
            success: mutation.activation?.status !== 'pending',
            ...configurationActivationPayload(mutation.activation),
            ...proposalOutcome,
          },
          settled.status as ContentfulStatusCode,
        );
      } catch (error) {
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
        // #2998: the same closed install trust outcomes as the direct install.
        const trustRefusal = pluginInstallTrustErrorResponse(error);
        if (trustRefusal) {
          const { status, message, ...fields } = trustRefusal;
          return c.json({ success: false, ...fields, error: message }, status);
        }
        // The same refusal status and code as install and preview, e.g. an
        // agent catalog that cannot be read (503) or is ambiguous (409).
        if (isRegistryAcquisitionRefusal(error))
          return c.json(
            { success: false, ...registryAcquisitionRefusalDetails(error) },
            registryAcquisitionRefusalStatus(error),
          );
        return c.json({ success: false, error: errorMessage(error) }, 409);
      }
    }
    // Only the plugin's own repository: never one enclosing `pluginDir`.
    const ownRepository = ownGitRepositoryArgs(pluginDir);
    if (!ownRepository && !registryOwner) {
      return c.json({ success: false, error: 'Plugin is not git-backed' }, 400);
    }
    if (
      registryOwner?.success &&
      !registryOwner.entry.provider.update &&
      registryOwner.installedName !== registryOwner.registryId
    ) {
      return c.json(
        {
          success: false,
          error: `Plugin registry provider '${registryOwner.entry.source}' cannot update aliased plugin '${registryOwner.installedName}' without an update operation`,
        },
        400,
      );
    }

    let backupRoot: string | null = null;
    let folderChange: PluginFolderChange | undefined;
    try {
      // archive#3677 review HIGH 1: the whole tree mutation holds the
      // per-plugin content lock the consent decision's revalidate → commit
      // span also takes, so an update can never interleave between a
      // consent fingerprint revalidation and its grant commit.
      const mutation = await withPluginPublicationLock(projectHomeDir, () =>
        withPluginContentLock(pluginsDir, installedPluginName, () =>
          captureConfigurationMutation(
            applyConfigurationMutation,
            async (beginMutation) => {
              if (updateTarget && !updateTarget.isCurrent())
                throw new PluginUpdateRejectedError(
                  'Plugin installation changed before legacy update; reload before retrying',
                );
              let original: ReturnType<
                typeof readContainedPluginManifestSyncWithFormat
              >;
              try {
                original = readContainedPluginManifestSyncWithFormat(pluginDir);
              } catch {
                throw new PluginUpdateRejectedError(
                  'Installed plugin manifest is invalid or unreadable.',
                );
              }
              const {
                manifest: originalManifest,
                format: originalManifestFormat,
              } = original;
              const originalIdentity = originalManifest.name || name;
              backupRoot = createStationTempDirSync('plugin-update');
              let integrationsPublished = false;
              backupPluginOwnedIntegrations(
                join(projectHomeDir, 'integrations'),
                originalIdentity,
                backupRoot,
              );
              const persistedAgentOwnership = capturePersistedAgentOwnership(
                agentsDir,
                originalIdentity,
                originalManifest,
              );
              // archive#4288: the update is about to withdraw consent that
              // belonged to the OLD bytes. If any later step fails and the
              // tree is rolled back, the grants have to come back with it —
              // otherwise a failed update silently strips a plugin of
              // capability nobody decided to take away.
              const grantScope = createPluginGrantMutationScope(
                projectHomeDir,
                originalIdentity,
                {
                  expectedRevision:
                    requestGrantRevisions.revisionFor(originalIdentity),
                },
              );
              const eventSubscriptionQuiescence =
                (await quiesceEventSubscriptions?.(originalIdentity)) ?? null;
              let serverQuiescence: PluginPublicServerQuiescence;
              try {
                serverQuiescence = await quiescePluginPublicServerModule(
                  pluginsDir,
                  originalIdentity,
                );
              } catch (error) {
                eventSubscriptionQuiescence?.release();
                throw error;
              }
              try {
                beginMutation();
                let updatedManifest: PluginManifest | null = null;
                try {
                  await settleEarlierPluginChange(
                    { agentsDir, pluginsDir, projectHomeDir, logger },
                    installedPluginName,
                  );
                  // The folder itself is moved aside untouched, and a copy of
                  // it is updated where the plugin belongs.
                  const change = openPluginFolderChange(
                    pluginsDir,
                    installedPluginName,
                  );
                  folderChange = change;
                  // The installed tree is plugin-writable (its build runs
                  // install scripts); `cpSync` aborts on an unreadable directory.
                  await copyPluginTree(pluginDir, change.incoming, {
                    skipSpecialFiles: true,
                  });
                  replacePluginFolder(pluginsDir, change);
                  if (registryOwner?.success) {
                    const result = await updatePluginFromRegistry(
                      registryOwner.registryId,
                      projectHomeDir,
                    );
                    if (!result.success) {
                      throw new PluginUpdateRejectedError(result.message);
                    }
                  } else if (ownRepository) {
                    try {
                      await execGit([...ownRepository, 'pull', '--ff-only'], {
                        cwd: pluginDir,
                        timeout: 30000,
                        // A plugin installed by the operator may track a local path (#2363).
                        hardening: { allowFileProtocol: true },
                      });
                    } catch (cause) {
                      throw new Error(
                        'Git pull failed. Check access to the upstream branch and whether it can fast-forward.',
                        { cause },
                      );
                    }
                  } else {
                    throw new PluginUpdateRejectedError(
                      'Plugin is not git-backed',
                    );
                  }

                  // Pulled or re-fetched content is unvetted: the bounded
                  // reader refuses a symlinked, special or oversized
                  // plugin.json (#2342 review).
                  const manifestPath = join(pluginDir, 'plugin.json');
                  let pulled: ReturnType<
                    typeof readUntrustedPluginManifestSyncWithFormat
                  >;
                  try {
                    pulled =
                      readUntrustedPluginManifestSyncWithFormat(manifestPath);
                  } catch (error) {
                    if (error instanceof PluginManifestReadRefusedError)
                      throw new PluginUpdateRejectedError(error.message);
                    throw error;
                  }
                  const { manifest, format: manifestFormat } = pulled;
                  if (manifestFormat !== originalManifestFormat)
                    throw new PluginUpdateRejectedError(
                      'Plugin format migration requires a new validated installation',
                    );
                  if ((manifest.name || name) !== originalIdentity) {
                    throw new PluginUpdateRejectedError(
                      `Plugin identity cannot change during update: ${originalIdentity}`,
                    );
                  }
                  if (manifestFormat !== 'agent-plugin-1.0') {
                    scanPluginPromptGeneration(pluginDir, originalIdentity);
                  }

                  await buildPlugin(pluginDir, originalIdentity);
                  completePluginFolder(change, 'aside');
                  updatedManifest = manifest;
                  await synchronizePluginAgentDefinitions({
                    agentsDir,
                    pluginDir,
                    pluginName: originalIdentity,
                    projectHomeDir,
                    manifest,
                    previousManifest: originalManifest,
                    logger,
                    persistedOwnership: persistedAgentOwnership,
                    ...(agentEngineFor
                      ? {
                          engineFor: agentEngineFor,
                          engineForAddedAgentsOnly: true,
                        }
                      : {}),
                  });

                  await publishPluginIntegrations({
                    projectHomeDir,
                    pluginName: originalIdentity,
                    backupRetiredTo: join(backupRoot, 'integrations'),
                    ...(manifestFormat !== 'agent-plugin-1.0'
                      ? {
                          stage: (stagingDir: string) =>
                            copyPluginIntegrations(pluginDir, stagingDir),
                          stagePrevious: (stagingDir: string) =>
                            copyPluginIntegrations(
                              replacedPluginFolder(change),
                              stagingDir,
                            ),
                        }
                      : {}),
                  });
                  integrationsPublished = true;
                  // archive#4288 — the fix. Consent was given to the bytes
                  // this update just replaced, so it is re-bound HERE: after
                  // the build and the integration copy (the tree is final,
                  // so the digest describes what will actually execute) and
                  // BEFORE the first read of a grant below, so the provider
                  // load sees the post-update grants rather than inherited
                  // ones. Permissions the new manifest newly derives are not
                  // inherited either — `rebindGrantsAfterContentChange`
                  // re-derives from `requiredPermissionsForManifest`.
                  const rebound = await grantScope.run(() =>
                    rebindGrantsAfterContentChange(
                      projectHomeDir,
                      originalIdentity,
                      manifest,
                    ),
                  );
                  if (rebound.withdrawn.length > 0) {
                    logger.info(
                      'Plugin update withdrew consent bound to the replaced content',
                      {
                        plugin: originalIdentity,
                        withdrawn: rebound.withdrawn,
                        retained: rebound.retained,
                      },
                    );
                    eventBus?.emit(SERVER_EVENTS.PLUGINS_GRANTS_CHANGED, {
                      name: originalIdentity,
                    });
                  }
                  await loadPluginProviders(
                    pluginsDir,
                    originalIdentity,
                    hasGrant(
                      projectHomeDir,
                      originalIdentity,
                      'providers.register',
                    )
                      ? manifest
                      : { ...manifest, providers: [] },
                    logger,
                    { strict: true },
                  );
                  await deps.reconcileEngineConnections?.(originalIdentity);
                  await settleProviderAdapterRetirements?.();

                  // LP-W (update, kontourai/station#1419): the new tree and
                  // its re-bound grants are final and the content lock is
                  // still held. Effects admitted against any other generation
                  // are captured; ledger trouble is reported, never a veto.
                  const updatedDigest = computePluginContentDigest(
                    dirname(pluginDir),
                    basename(pluginDir),
                  );
                  const currentGeneration = updatedDigest
                    ? pluginInstallationGeneration({ digest: updatedDigest })
                    : null;
                  const commandEffects = await withdrawPluginCommandEffects(
                    projectHomeDir,
                    {
                      pluginId: originalIdentity,
                      cause: 'update',
                      captures: (effect) =>
                        effect.installationGeneration !== currentGeneration,
                    },
                  );

                  eventBus?.emit('plugins:updated', {
                    name,
                    version: manifest.version,
                  });
                  pluginUpdates.add(1, { plugin: name });
                  grantScope.commit();
                  endPluginFolderChange(pluginsDir, change);
                  return {
                    success: true as const,
                    plugin: {
                      name: manifest.name,
                      version: manifest.version,
                    },
                    // Named, not implied: a plugin that quietly loses a
                    // capability with no explanation is its own defect.
                    permissions: {
                      withdrawn: rebound.withdrawn,
                      retained: rebound.retained,
                    },
                    ...pluginCommandEffectFields(commandEffects),
                  };
                } catch (error) {
                  try {
                    if (folderChange)
                      undoPluginFolderChange(pluginsDir, folderChange, {
                        firstInstall: false,
                      });
                    // archive#4288, delta review MEDIUM 1 (same defect the
                    // install rollback carries). `rebindGrantsAfterContentChange`
                    // above refreshed the memo to the UPDATED tree's digest;
                    // this rollback has just restored the old tree and
                    // the owned permission receipt restores the old digest with
                    // it, so the `hasGrant(..., 'providers.register')` below
                    // would compare them, derive `changed`, and reload the
                    // restored plugin with no providers at all.
                    forgetPluginContentDigest(pluginsDir, originalIdentity);
                    if (integrationsPublished)
                      await restorePluginIntegrations({
                        projectHomeDir,
                        pluginName: originalIdentity,
                        backupDir: join(backupRoot, 'integrations'),
                      });
                    // The tree is back to the reviewed bytes, so the consent
                    // recorded against them comes back with it — digest
                    // included, so the restored entry is `bound` again and
                    // not merely `unverified` (archive#4288).
                    const rollback = await grantScope.rollback();
                    if (rollback.state === 'unavailable')
                      throw new Error(
                        'Plugin permission rollback is unavailable; recovery is required',
                      );
                    if (updatedManifest)
                      await synchronizePluginAgentDefinitions({
                        agentsDir,
                        pluginDir,
                        pluginName: originalIdentity,
                        projectHomeDir,
                        manifest: originalManifest,
                        previousManifest: updatedManifest,
                        logger,
                        persistedOwnership: persistedAgentOwnership,
                      });
                    await loadPluginProviders(
                      pluginsDir,
                      originalIdentity,
                      hasGrant(
                        projectHomeDir,
                        originalIdentity,
                        'providers.register',
                      )
                        ? originalManifest
                        : { ...originalManifest, providers: [] },
                      logger,
                      { strict: true },
                    );
                    await deps.reconcileEngineConnections?.(originalIdentity);
                    await settleProviderAdapterRetirements?.();
                    if (folderChange)
                      endPluginFolderChange(pluginsDir, folderChange);
                  } catch (rollbackError) {
                    throw new AggregateError(
                      [error, rollbackError],
                      'Plugin update and rollback both failed; restart Station to bring the earlier version back',
                    );
                  }
                  throw error;
                }
              } finally {
                serverQuiescence.release();
                eventSubscriptionQuiescence?.release();
              }
            },
            { rediscoverSkills: true },
          ),
        ),
      );
      if (mutation.value.success) {
        try {
          refreshKitObservability?.();
        } catch (error: unknown) {
          logger.warn('Kit observability refresh failed after plugin update', {
            plugin: name,
            error: errorMessage(error),
          });
        }
      }
      const proposalOutcome = await recordProposalCompletion(
        deps.proposals,
        await readLifecycleProposalId(c),
        mutation.value.success === true &&
          mutation.activation?.status !== 'pending',
        { kind: 'update', pluginName: name },
        logger,
      );
      // LP-C: every lock is released; wait briefly for settlements.
      const settled = await settlePluginCommandEffectsForResponse(
        projectHomeDir,
        mutation.value,
        configurationMutationStatus(mutation.activation, 200),
      );
      return c.json(
        {
          ...mutation.value,
          ...settled.fields,
          success: mutation.activation?.status !== 'pending',
          ...configurationActivationPayload(mutation.activation),
          ...proposalOutcome,
        },
        settled.status as ContentfulStatusCode,
      );
    } catch (error: unknown) {
      if (isRegistryAcquisitionRefusal(error))
        return c.json(
          {
            success: false,
            ...registryAcquisitionRefusalDetails(error),
          },
          registryAcquisitionRefusalStatus(error),
        );
      if (
        isContextSafetyError(error) ||
        error instanceof PluginUpdateRejectedError
      ) {
        return c.json({ success: false, error: error.message }, 400);
      }
      logRefusedPluginChange(logger, 'update', error, deps.packageMcpJournal);
      logger.error('Plugin update failed', {
        plugin: name,
        error: errorMessage(error),
      });
      return c.json({ success: false, error: errorMessage(error) }, 500);
    } finally {
      if (folderChange) leavePluginFolderChange(folderChange);
      if (backupRoot) rmSync(backupRoot, { recursive: true, force: true });
    }
  });

  // A person's word that no other Station is using this home, where Station
  // cannot prove it (Windows, or a home another machine used). It opens nothing:
  // the plugin stays off until its removal is finished or it is reinstalled.
  app.use(
    '/:name/confirm-interrupted-change',
    stationPluginOperatorOnly('confirm an interrupted plugin change'),
    commandChoiceOnly,
  );
  app.post(
    '/:name/confirm-interrupted-change',
    validate(pluginInterruptedChangeSchema),
    (c) => {
      const name = param(c, 'name');
      const current = isCanonicalPluginId(name)
        ? deps.packageMcpJournal?.currentInstallation(name)
        : undefined;
      if (current?.state !== 'observed')
        return c.json({ success: false, error: 'Plugin not found' }, 404);
      const { change } = getBody(c) as { change: string };
      const result = deps.packageMcpJournal!.confirmRetirementInterrupted(
        current.installation,
        change,
      );
      if (result.state === 'confirmed') {
        logger.warn('A person confirmed an interrupted plugin change', {
          plugin: name,
        });
        return c.json({ success: true });
      }
      return c.json(
        {
          success: false,
          error:
            result.state === 'running'
              ? `Process ${result.pid} is still running and may be working on this plugin. Close that Station, then try again.`
              : 'This changed since you opened it, so nothing was confirmed. Read what it says now, then try again.',
        },
        409,
      );
    },
  );

  // Earlier versions of an old-format plugin, which only a person deletes.
  app.use(
    '/:name/files-put-aside',
    stationPluginOperatorOnly('delete a plugin’s earlier files'),
    commandChoiceOnly,
  );
  app.delete('/:name/files-put-aside', async (c) => {
    const name = param(c, 'name');
    if (!isCanonicalPluginId(name))
      return c.json({ success: false, error: 'Plugin not found' }, 404);
    try {
      await withPluginPublicationLock(projectHomeDir, () =>
        withPluginContentLock(pluginsDir, name, async () =>
          deletePluginFilesPutAside(pluginsDir, name),
        ),
      );
      return c.json({ success: true });
    } catch (error) {
      logger.error('A plugin’s earlier files could not be deleted', {
        plugin: name,
        error: errorMessage(error),
      });
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  // Authority model E-3, S3 SQ-8: uninstall removes the plugin for everyone,
  // so it is the operator's, refused before any lookup so the answer says
  // nothing about which plugins exist.
  const operatorRemoves = stationPluginOperatorOnly('remove a plugin');
  app.delete('/:name', operatorRemoves, async (c) => {
    const reason = c.req.query('telemetryFeedbackReason');
    if (
      reason !== undefined &&
      !TELEMETRY_FEEDBACK_REASONS.some((value) => value === reason)
    )
      return c.json(
        { success: false, error: 'Invalid telemetry feedback reason' },
        400,
      );
    const name = param(c, 'name');
    try {
      assertRequiredSlotDefaultMutable(name, 'uninstall');
      assertPluginNameSegment(name);
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
    const revision = c.req.query('revision');
    if (revision !== undefined && !/^[0-9a-f]{64}$/.test(revision))
      return c.json({ success: false, error: 'Invalid revision' }, 400);
    let installedPluginName = name;
    let pluginDir = join(pluginsDir, name);
    // Station's record still selects it, and a removal needs no more than that.
    let filesMissing = false;
    const removalRoot = (id: string) => {
      try {
        return resolveLifecycleRoot(id)?.packageRoot;
      } catch (error) {
        if (!(error instanceof PluginFilesMissingError)) throw error;
        filesMissing = true;
        return undefined;
      }
    };
    try {
      assertPathInside(pluginsDir, pluginDir, 'Plugin removal target');
      pluginDir = removalRoot(name) ?? pluginDir;
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }

    const directPluginExists = filesMissing || existsSync(pluginDir);
    const removalTarget = resolvePluginRemovalTarget(
      name,
      projectHomeDir,
      directPluginExists,
    );
    if (!removalTarget.success) {
      const error =
        removalTarget.reason === 'alias-collision'
          ? `Registry plugin '${name}' resolves to installed plugin '${removalTarget.installedName}', but plugin '${name}' also exists`
          : removalTarget.reason === 'conflicting-targets'
            ? `Plugin '${name}' has conflicting registry install targets`
            : removalTarget.reason === 'ownership-unavailable'
              ? 'Plugin registry ownership is unavailable. Repair config/registry-installs.json before retrying removal.'
              : 'Plugin not found';
      return c.json(
        {
          success: false,
          error,
        },
        removalTarget.reason === 'not-found' ? 404 : 400,
      );
    }
    installedPluginName = removalTarget.installedName;
    pluginDir = join(pluginsDir, installedPluginName);
    try {
      assertPathInside(pluginsDir, pluginDir, 'Plugin removal target');
      filesMissing = false;
      pluginDir = removalRoot(installedPluginName) ?? pluginDir;
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
    if (!filesMissing) {
      if (!existsSync(pluginDir)) {
        return c.json({ success: false, error: 'Plugin not found' }, 404);
      }
      try {
        assertExistingPluginRootInside(pluginsDir, pluginDir);
      } catch (error) {
        return c.json({ success: false, error: errorMessage(error) }, 400);
      }
    }

    try {
      // archive#3677 review HIGH 1: removal also mutates the consent
      // fingerprint's subject tree — hold the same per-plugin content lock
      // the consent decision's revalidate → commit span takes, so a grant
      // cannot commit for a plugin being removed underneath it.
      // The shared uninstall owns publication -> content lock ordering.
      const mutation = await captureConfigurationMutation(
        applyConfigurationMutation,
        async (beginMutation) => {
          const result = await uninstallInstalledPlugin(installedPluginName, {
            ...(revision === undefined
              ? {}
              : { reviewedRemoval: { name: installedPluginName, revision } }),
            beforeTelemetryRemoval: (publisher) =>
              deps.onTelemetryRemoval?.(
                publisher,
                reason as TelemetryFeedbackReason | undefined,
              ) ?? Promise.resolve(undefined),
            agentsDir,
            registryTrustPolicyAuthority: deps.registryTrustPolicyAuthority,
            packageMcpJournal: deps.packageMcpJournal,
            installationHost: deps.installationHost,
            hasActiveTurns: deps.hasActiveTurns,
            beginConfigurationMutation: beginMutation,
            buildPlugin,
            eventBus,
            logger,
            pluginsDir,
            projectHomeDir,
            removeEngineConnections,
            quiesceEventSubscriptions: quiesceEventSubscriptions
              ? (plugin) => quiesceEventSubscriptions(plugin)
              : undefined,
          });
          await settleProviderAdapterRetirements?.();
          return result;
        },
        { rediscoverSkills: true },
      );
      if (mutation.value.success) {
        try {
          refreshKitObservability?.();
        } catch (error: unknown) {
          logger.warn('Kit observability refresh failed after plugin removal', {
            plugin: name,
            error: errorMessage(error),
          });
        }
        await forgetStationPluginInstall(
          projectHomeDir,
          installedPluginName,
          logger,
        );
      }
      const proposalOutcome = await recordProposalCompletion(
        deps.proposals,
        await readLifecycleProposalId(c),
        mutation.value.success === true &&
          mutation.activation?.status !== 'pending',
        { kind: 'remove', pluginName: name },
        logger,
      );
      // LP-C: the uninstall released its locks; 200 only once every captured
      // command effect settled with proof, else 202 winding-down.
      const settled = await settlePluginCommandEffectsForResponse(
        projectHomeDir,
        mutation.value,
        configurationMutationStatus(mutation.activation, 200),
      );
      return c.json(
        {
          ...mutation.value,
          ...settled.fields,
          success: mutation.activation?.status !== 'pending',
          ...configurationActivationPayload(mutation.activation),
          ...proposalOutcome,
        },
        settled.status as ContentfulStatusCode,
      );
    } catch (error: unknown) {
      if (isContextSafetyError(error)) {
        return c.json({ success: false, error: error.message }, 400);
      }
      if (
        error instanceof PluginChangedSinceReviewError ||
        error instanceof PluginReviewBusyError
      )
        return c.json({ success: false, error: errorMessage(error) }, 409);
      logRefusedPluginChange(logger, 'removal', error, deps.packageMcpJournal);
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.post(
    '/reload',
    // RD-10: the operator in person or their device, never the internal token.
    stationPluginOperatorOnly('reload plugins'),
    // #2067: operator-only. Reconciles the whole install directory and
    // reports the loaded count and the pending plugin ids — the inventory.
    // Reloading is a maintenance action a collaborator cannot take.
    operatorOnly(
      deps.visibility,
      'reload plugins',
    )(async (c) => {
      await settleUnfinishedPluginChanges({
        agentsDir,
        pluginsDir,
        projectHomeDir,
        logger,
      });
      if (deps.installationHost || deps.packageMcpJournal) {
        const projection = deps.installationHost
          ? await deps.installationHost.reconcile()
          : await reconcileLocalPluginInstallations(
              pluginsDir,
              deps.packageMcpJournal!,
            );
        if (projection.status === 'pending')
          return c.json(
            {
              success: false,
              error: pluginsNotWorking(projection.pending),
              lifecycle: projection,
            },
            202,
          );
      }
      const eventSubscriptionQuiescence =
        await quiesceEventSubscriptions?.().catch((error) => {
          logger.error(
            'Plugin event subscription quiescence failed before reload',
            {
              error: errorMessage(error),
            },
          );
          return null;
        });
      if (quiesceEventSubscriptions && !eventSubscriptionQuiescence) {
        return c.json(
          {
            success: false,
            error: 'Plugin event subscription reload could not begin',
          },
          500,
        );
      }
      const serverQuiescence =
        await quiesceAllPluginPublicServerModules().catch((error) => {
          logger.error('Plugin server quiescence failed before reload', {
            error: errorMessage(error),
          });
          return null;
        });
      if (!serverQuiescence) {
        eventSubscriptionQuiescence?.release();
        return c.json(
          { success: false, error: 'Plugin server reload could not begin' },
          500,
        );
      }
      try {
        const mutation = await captureConfigurationMutation(
          applyConfigurationMutation,
          async (beginMutation) => {
            beginMutation();
            const { resolvePluginProviders } = await import(
              '../../providers/resolver.js'
            );
            const { ConfigLoader } = await import(
              '../../domain/config-loader.js'
            );

            const configLoader = new ConfigLoader({ projectHomeDir });
            const overrides = await configLoader.loadPluginOverrides();

            const {
              basis,
              candidates: { resolved, conflicts },
            } = await capturePluginProviderGeneration(projectHomeDir, () =>
              existsSync(pluginsDir)
                ? resolvePluginProviders(
                    pluginsDir,
                    overrides,
                    (pluginName) =>
                      hasGrant(
                        projectHomeDir,
                        pluginName,
                        'providers.register',
                      ),
                    logger,
                  )
                : { resolved: [], conflicts: [] },
            );

            for (const conflict of conflicts) {
              logger.warn('Provider conflict on reload', {
                type: conflict.type,
                candidates: conflict.candidates,
              });
            }

            const staged = await preparePluginProviderGeneration(
              pluginsDir,
              resolved.map((entry) => ({
                pluginName: entry.pluginName,
                manifest: {
                  providers: [
                    {
                      type: entry.type,
                      module: entry.module,
                      layout: entry.layout,
                    },
                  ],
                  displayName: entry.pluginName,
                } as PluginManifest,
              })),
              logger,
            );
            const published = await publishPluginProviderGeneration(
              basis,
              staged.prepared,
              undefined,
              staged.failed,
            );
            await settleProviderAdapterRetirements?.();
            return {
              success: true as const,
              loaded: published.length,
              ...(staged.failed.length ? { notLoaded: staged.failed } : {}),
            };
          },
          { rediscoverSkills: true },
        );
        if (mutation.value.success) {
          try {
            refreshKitObservability?.();
          } catch (error: unknown) {
            logger.warn(
              'Kit observability refresh failed after plugin reload',
              {
                error: errorMessage(error),
              },
            );
          }
        }

        return c.json(
          {
            ...mutation.value,
            success: mutation.activation?.status !== 'pending',
            ...configurationActivationPayload(mutation.activation),
          },
          configurationMutationStatus(mutation.activation, 200),
        );
      } catch (error: unknown) {
        return c.json({ success: false, error: errorMessage(error) }, 500);
      } finally {
        serverQuiescence.release();
        eventSubscriptionQuiescence?.release();
      }
    }),
  );
}
