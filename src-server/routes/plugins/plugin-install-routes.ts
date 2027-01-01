import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { EngineConnectionId } from '@kontourai/station-contracts/agent-identity';
import type {
  PluginComponent,
  PluginManifest,
} from '@kontourai/station-contracts/plugin';
import { isCanonicalPluginId } from '@kontourai/station-contracts/plugin';
import type { ServerEventName } from '@kontourai/station-contracts/runtime-events';
import { inspectPluginReview } from '@kontourai/station-shared/agent-plugin-review';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { hasPluginAgentEngineOverride } from '../../domain/plugin-agent-operator-overrides.js';
import type { PluginProviderReadView } from '../../providers/registries/registry.js';
import { getPluginRegistryProviders } from '../../providers/registries/registry.js';
import { RegistryAppFactsReader } from '../../providers/registries/registry-app-facts.js';
import type { AgentConfigurationMutationRunner } from '../../runtime/types.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { PrincipalUnresolvedError } from '../../services/identity/principal-resolver.js';
import { isContextSafetyError } from '../../services/orchestration/context-safety.js';
import {
  describePluginManifestRejection,
  type InstalledPluginInventoryEntry,
  rejectedInstalledPluginRecord,
  scanInstalledPluginInventory,
} from '../../services/plugins/installed-plugin-inventory.js';
import type { PackageMcpAdmissionJournal } from '../../services/plugins/package-mcp-admission.js';
import type { PluginBrowserRecovery } from '../../services/plugins/plugin-browser-recovery.js';
import { readPluginCatalogInstallationAsync } from '../../services/plugins/plugin-catalog-installation.js';
import { settlePluginCommandEffectsForResponse } from '../../services/plugins/plugin-command-effects.js';
import { scanPluginPromptFileSafety } from '../../services/plugins/plugin-command-skill-source.js';
import {
  computePluginContentDigest,
  findPluginContentLockCycleError,
  pluginContentLockCycleMessage,
} from '../../services/plugins/plugin-content-integrity.js';
import {
  type PluginFilesPutAside,
  pluginFilesPutAside,
  unfinishedPluginFolderChanges,
} from '../../services/plugins/plugin-folder-change.js';
import {
  PluginChangeUnfinishedError,
  PluginDataMissingError,
  PluginFilesChangedError,
  resolveInstalledPluginRoot,
} from '../../services/plugins/plugin-incarnation.js';
import { readPluginInstallAttributions } from '../../services/plugins/plugin-install-attribution.js';
import {
  derivePluginConsentBasis,
  isPluginConsentRefusedError,
  type PluginInstallConsent,
} from '../../services/plugins/plugin-install-consent.js';
import {
  capturePluginRegistryAcquisition,
  installPluginFromSource,
  type PluginInstallTransactionDeps,
  PluginReviewBusyError,
  pluginRemovalRevision,
  previewInstalledPluginRecovery,
  readPluginAgentDeclaredExecution,
  recoverInstalledPlugin,
  resolvePluginRegistryInstall,
} from '../../services/plugins/plugin-install-transaction.js';
import type { PluginInstallTrustPolicy } from '../../services/plugins/plugin-install-trust-recording.js';
import { localPluginInstallationState } from '../../services/plugins/plugin-installation-local.js';
import type { PluginInstallationHost } from '../../services/plugins/plugin-installation-service.js';
import { PluginInstallationPending } from '../../services/plugins/plugin-installation-service.js';
import type { PluginLifecycleProposalService } from '../../services/plugins/plugin-lifecycle-proposals.js';
import {
  PluginManifestReadRefusedError,
  readUntrustedPluginManifestSyncWithFormat,
} from '../../services/plugins/plugin-manifest-bounded-read.js';
import { PluginManifestValidationError } from '../../services/plugins/plugin-manifest-loader.js';
import {
  describePluginGrantState,
  getPermissionTier,
  observePluginGrantRevisions,
  PluginGrantsUnavailableError,
  readPluginGrantRecord,
  requiredPermissionsForManifest,
} from '../../services/plugins/plugin-permissions.js';
import { listRetainedPluginBackups } from '../../services/plugins/plugin-recovery-inventory.js';
import { logRefusedPluginChange } from '../../services/plugins/plugin-refusal-log.js';
import { pluginInstallationGeneration } from '../../services/plugins/plugin-runtime-artifact.js';
import {
  detectPluginConflicts,
  detectWorkspacePaneCatalogConflicts,
  fetchPluginSource,
  getPluginGitInfo,
  PluginPreviewUnsupportedDependencyError,
  resolvePluginDependencies,
} from '../../services/plugins/plugin-source.js';
import { PluginSourceStaging } from '../../services/plugins/plugin-source-staging.js';
import {
  isRegistryAcquisitionRefusal,
  pluginRegistryTrust,
  RegistryAcquisitionRefused,
  registryAcquisitionRefusalDetails,
  registryAcquisitionRefusalStatus,
  registryAcquisitionRevision,
  verifyRetainedRegistryAcquisition,
} from '../../services/plugins/registry-acquisition.js';
import type { RegistryTrustPolicyAuthority } from '../../services/plugins/registry-trust-policy.js';
import type { Logger } from '../../utils/logger.js';
import {
  errorMessage,
  getBody,
  param,
  pluginInstallSchema,
  pluginPreviewSchema,
  pluginRecoverySchema,
  validate,
} from '../schemas/schemas.js';
import {
  configurationActivationPayload,
  configurationMutationStatus,
} from '../system/configuration-activation.js';
import { commandChoiceOnly } from '../working-directory-authority.js';
import { buildPlugin } from './plugin-bundles.js';
import { capturePluginConfigurationMutation } from './plugin-configuration-activation.js';
import { pluginInstallTrustErrorResponse } from './plugin-install-trust-errors.js';
import {
  attributeStationPluginInstall,
  isStationPluginOperator,
  stationPluginOperatorOnly,
} from './plugin-operator-authority.js';
import { recordProposalCompletion } from './plugin-proposal-routes.js';

/**
 * #5995: what an install offers a contributed Agent that names no engine.
 * `defaultConnectionId` is the engine Station's default Agent uses (`null`:
 * Station's own engine); `connectionIds` are the engines an Agent may name.
 */
export interface PluginAgentEngineChoiceDeps {
  preview: import('../../services/feature-previews/feature-preview-registry.js').FeaturePreviewSelector;
  describe(): Promise<{
    defaultConnectionId: EngineConnectionId | null;
    connectionIds: readonly string[];
  }>;
}

interface PluginInstallRouteDeps {
  hasActiveTurns?: () => boolean;
  browserRecovery?: PluginBrowserRecovery;
  recoveryInventoryPreview?: import('../../services/feature-previews/feature-preview-registry.js').FeaturePreviewSelector;
  agentEngineChoice?: PluginAgentEngineChoiceDeps;
  installationHost?: PluginInstallationHost;
  /** Install trust policy; absent in production, which uses the default. */
  installTrust?: PluginInstallTrustPolicy;
  registryTrustPolicyAuthority?: RegistryTrustPolicyAuthority;
  packageMcpJournal?: PackageMcpAdmissionJournal;
  agentsDir: string;
  eventBus?: {
    emit: (event: ServerEventName, data?: Record<string, unknown>) => void;
  };
  logger: Logger;
  pluginsDir: string;
  projectHomeDir: string;
  applyConfigurationMutation?: AgentConfigurationMutationRunner;
  refreshKitObservability?: () => void;
  settleProviderAdapterRetirements?: () => Promise<void>;
  reconcileEngineConnections?: (
    plugin: string,
    view?: PluginProviderReadView,
  ) => Promise<void>;
  quiesceEventSubscriptions?: (
    pluginName: string,
  ) => Promise<{ release(): void }>;
  /**
   * The caller's plugin-visibility projection (#2067). REQUIRED, and
   * deliberately not optional-with-a-permissive-default: `GET /` IS the
   * instance plugin enumeration the membership record requires a collaborator's
   * first-member journey to be refused
   * (`docs/design/project-membership.md`), so a composition that forgot to
   * supply it must fail to typecheck rather than quietly serve the whole
   * instance's inventory to everybody.
   *
   * It is handed the request context and returns a PROJECTOR bound to that
   * caller: given the installed plugin names this response would carry, it
   * returns the subset the caller may see. The intersection — rather than a
   * pointwise predicate — is the derivation itself, and it is what makes a
   * grant naming an uninstalled plugin inert instead of merely unused.
   *
   * Resolving the caller is separated from applying the projection so the
   * handler can refuse an unattributable caller BEFORE the inventory scan and
   * its per-plugin Git observation, rather than paying for the whole
   * enumeration and then discarding it. It throws `PrincipalUnresolvedError`
   * at resolution time for exactly that reason.
   */
  projectVisiblePlugins(
    c: Context,
  ): (installed: readonly string[]) => readonly string[];
  /**
   * #2323 S5: the proposal store `POST /install` completes when the request
   * names a `proposalId`. Optional: a composition without it installs
   * exactly as before and reports the proposal as still open.
   *
   * #2719: also what makes a source a proposed one. Preview and install
   * both stage a source an open install proposal names without its git
   * metadata, so the approval's digest and the install's agree.
   */
  proposals?: PluginLifecycleProposalService;
}

/**
 * #5995: the engine the preview offers each Agent that names none, or
 * `undefined` while the `plugin-agent-engine-choice` preview is off.
 */
async function offeredAgentEngine(
  choice: PluginAgentEngineChoiceDeps | undefined,
): Promise<{ defaultConnectionId: EngineConnectionId | null } | undefined> {
  if (!choice?.preview.select({ enabled: () => true, disabled: () => false }))
    return undefined;
  return { defaultConnectionId: (await choice.describe()).defaultConnectionId };
}

/**
 * Whether the install will choose this Agent's engine: its definition names
 * none, and no engine choice is recorded for it under this plugin (#5996).
 */
function choosesPluginAgentEngine(
  pluginDir: string,
  projectHomeDir: string,
  pluginName: string,
  agent: NonNullable<PluginManifest['agents']>[number],
): boolean {
  try {
    if (readPluginAgentDeclaredExecution(pluginDir, agent)?.agentConnectionId)
      return false;
  } catch {
    return false;
  }
  return !hasPluginAgentEngineOverride(projectHomeDir, agent.slug, pluginName);
}

/**
 * #5995: the engine each contributed Agent that names none is installed on.
 * The request's `agentEngines` (an engine connection id, or `null` for
 * Station's own engine) wins; otherwise the engine Station's default Agent
 * uses. With the preview off the request's choice is ignored and nothing is
 * recorded, as before.
 */
export async function installAgentEngineChoice(
  choice: PluginAgentEngineChoiceDeps | undefined,
  requested: Record<string, string | null> | undefined,
): Promise<{
  engineFor?: (slug: string) => EngineConnectionId | null | undefined;
  refused?: string;
}> {
  if (!choice?.preview.select({ enabled: () => true, disabled: () => false }))
    return {};
  const { defaultConnectionId, connectionIds } = await choice.describe();
  const chosen = requested ?? {};
  for (const [slug, connectionId] of Object.entries(chosen))
    if (connectionId !== null && !connectionIds.includes(connectionId))
      return {
        refused: `Agent '${slug}' can't run on '${connectionId}': no such engine connection is enabled. Preview the plugin again and choose another engine.`,
      };
  return {
    engineFor: (slug) =>
      Object.hasOwn(chosen, slug)
        ? (chosen[slug] as EngineConnectionId | null)
        : (defaultConnectionId ?? undefined),
  };
}

export function registerPluginInstallRoutes(
  app: Hono,
  deps: PluginInstallRouteDeps,
): void {
  const {
    agentsDir,
    applyConfigurationMutation,
    eventBus,
    logger,
    pluginsDir,
    projectHomeDir,
    refreshKitObservability,
    settleProviderAdapterRetirements,
    reconcileEngineConnections,
    quiesceEventSubscriptions,
  } = deps;
  // #5462: what an installed app is, read the way Apps › Discover reads a
  // catalog entry, so its Library detail states the same facts.
  const appFacts = new RegistryAppFactsReader(logger);
  // Sources once installed without their git metadata stay that way after
  // the proposal that named them resolves (#2719).
  const sourceStaging = new PluginSourceStaging(projectHomeDir);

  app.get('/recovery-backups', (c) => {
    if (
      getRuntimeAuthenticatedRequestPrincipal(c.req.raw)?.authority !==
      'operator-credential'
    )
      return c.json(
        { success: false, error: 'Operator credential required' },
        403,
      );
    if (
      !deps.recoveryInventoryPreview?.select({
        enabled: () => true,
        disabled: () => false,
      })
    )
      return c.json(
        {
          success: false,
          code: 'feature_preview_disabled',
          error:
            'Enable Plugin recovery inventory in Settings → Advanced → Feature previews.',
        },
        403,
      );
    try {
      return c.json({
        success: true,
        data: {
          backups: listRetainedPluginBackups(projectHomeDir),
          instructions: [
            'Stop Station and make a separate copy of its home and the retained backup.',
            'Compare the saved plugin and integrations with the current home, person trust overlays, and grant records; preserve newer person choices.',
            'Restore only the reviewed components manually. Do not copy the whole registry-install file over the current one.',
            'Restart Station and review plugin permissions and integrations before enabling the plugin.',
            'Automated restore is unavailable until a cross-store atomic boundary exists.',
          ],
        },
      });
    } catch {
      return c.json(
        { success: false, error: 'Recovery inventory unavailable' },
        503,
      );
    }
  });

  // A maintenance read of one installation's retained code generations: the
  // operator's, refused before the journal is read, so it names nothing.
  app.on(
    'GET',
    '/:name/retained-generations',
    stationPluginOperatorOnly('read plugin installation history'),
  );
  app.get('/:name/retained-generations', (c) => {
    const history = deps.packageMcpJournal?.history(c.req.param('name'), {
      after: c.req.query('cursor') ? Number(c.req.query('cursor')) : undefined,
    });
    if (!history || history.state === 'unavailable')
      return c.json(
        { error: 'Package installation history is unavailable' },
        503,
      );
    return c.json(history);
  });

  /**
   * What a person's decision about a plugin is about, beside the list: a client
   * from before these facts refuses a rejected row with a field it does not
   * know, and with it the whole list.
   */
  type DecisionFacts = {
    removal?: string;
    changeUnconfirmed?: string;
    dataFolder?: string;
    installBlocked?: true;
    filesPutAside?: PluginFilesPutAside;
  };
  const decisionFactsFor = (
    name: string,
    operator: boolean,
  ): DecisionFacts | undefined => {
    if (!isCanonicalPluginId(name)) return undefined;
    const removal = pluginRemovalRevision(deps.packageMcpJournal, name);
    const current = deps.packageMcpJournal?.currentInstallation(name);
    if (!removal || current?.state !== 'observed') return undefined;
    const hold = deps.packageMcpJournal!.retirementHold(current.installation);
    const asks =
      hold?.state === 'unproven' || hold?.state === 'possibly-running';
    return {
      removal,
      ...(asks
        ? {
            changeUnconfirmed: hold.id,
            // A path on this computer is the operator's to see.
            ...(operator ? { dataFolder: projectHomeDir } : {}),
          }
        : {}),
    };
  };

  app.get('/', async (c) => {
    // #2067: resolve the caller first. An unattributable caller is refused
    // before the inventory scan below, not after it.
    let projectVisible: (installed: readonly string[]) => readonly string[];
    try {
      projectVisible = deps.projectVisiblePlugins(c);
    } catch (error) {
      if (error instanceof PrincipalUnresolvedError) {
        return c.json(
          { success: false, error: errorMessage(error), code: error.code },
          400,
        );
      }
      throw error;
    }
    const readEntries = () => {
      const inventory = scanInstalledPluginInventory(pluginsDir, logger);
      const selected = deps.packageMcpJournal?.selectedInstallations();
      if (selected?.state === 'unavailable')
        throw new Error('Plugin installation inventory unavailable');
      const entries = new Map<
        string,
        | InstalledPluginInventoryEntry
        | { state: 'candidate'; directoryName: string }
      >(inventory.map((entry) => [entry.directoryName, entry]));
      for (const installed of selected?.installations ?? []) {
        entries.set(installed.pluginId, {
          state: 'candidate',
          directoryName: installed.pluginId,
        });
      }
      return entries;
    };
    try {
      // Git is display metadata, not byte or execution authority. Resolve its
      // selected root without hashing, then observe all package bytes AFTER
      // Git settles. The final projection owns readiness and grant binding.
      const gitObservations = new Map<
        string,
        {
          root: string;
          git: Awaited<ReturnType<typeof getPluginGitInfo>>;
        }
      >();
      for (const entry of readEntries().values()) {
        if (entry.state === 'rejected') continue;
        try {
          const root = resolveInstalledPluginRoot(
            pluginsDir,
            entry.directoryName,
          );
          if (!root) continue;
          const git = await getPluginGitInfo(root.packageRoot, logger);
          gitObservations.set(entry.directoryName, {
            root: root.packageRoot,
            git,
          });
        } catch {
          /* Final projection below owns the current bounded rejection. */
        }
      }
      const plugins = [];
      const facts: Record<string, DecisionFacts> = {};
      const operator = isStationPluginOperator(c.req.raw);
      const unfinished = new Set(
        unfinishedPluginFolderChanges(pluginsDir).map(({ plugin }) => plugin),
      );
      const installAttribution = readPluginInstallAttributions(projectHomeDir);
      for (const entry of readEntries().values()) {
        // Before the row is read, never after: if another Station replaces the
        // plugin in between, the row's removal is refused instead of applied.
        const fact = decisionFactsFor(entry.directoryName, operator);
        if (fact) facts[entry.directoryName] = fact;
        if (unfinished.has(entry.directoryName)) continue;
        if (entry.state === 'rejected') {
          plugins.push(rejectedInstalledPluginRecord(entry));
          continue;
        }
        try {
          const catalog = await readPluginCatalogInstallationAsync(
            pluginsDir,
            entry.directoryName,
            deps.packageMcpJournal,
          );
          if (!catalog) throw new PluginFilesChangedError();
          const manifest = catalog.manifest;
          const observation = gitObservations.get(entry.directoryName);
          const git =
            observation?.root === catalog.packageRoot
              ? observation.git
              : undefined;
          const declared = requiredPermissionsForManifest(manifest);
          // Inventory is an inert description of the just-observed package.
          // Project stored grants against that observation without rescanning;
          // bundle delivery and every invocation recheck their own authority.
          const grantState = describePluginGrantState(
            readPluginGrantRecord(projectHomeDir, manifest.name),
            catalog.artifact.digest,
          );
          const granted = grantState.granted;
          const app = await appFacts.read(manifest.name, {
            physical: catalog.packageRoot,
            location: catalog.packageRoot,
          });
          plugins.push({
            name: manifest.name,
            displayName: manifest.displayName,
            version: manifest.version,
            description: manifest.description,
            installationReadiness: catalog.readiness,
            ...(catalog.activationInFlight ? { activationInFlight: true } : {}),
            ...(catalog.changeInterrupted ? { changeInterrupted: true } : {}),
            ...(catalog.changeUnconfirmed
              ? { changeUnconfirmed: catalog.changeUnconfirmed }
              : {}),
            // The persisted receipt of the generation this observation bound;
            // a legacy or journal-less installation has no verified claim.
            registryTrust: pluginRegistryTrust(
              catalog.installation
                ? deps.packageMcpJournal?.registryAcquisition(
                    catalog.installation,
                  )
                : undefined,
            ),
            hasBundle:
              catalog.readiness.state === 'ready' &&
              existsSync(join(catalog.packageRoot, 'dist', 'bundle.js')),
            ...(deps.browserRecovery?.isDisabled(manifest.name)
              ? { browserDisabled: true }
              : {}),
            ...(catalog.retained ? { retainedOnRemoval: true } : {}),
            // Authority model v2 §4.3: who installed it, and its scope.
            installAttribution: installAttribution(manifest.name),
            hasSettings:
              catalog.readiness.state === 'ready' &&
              Array.isArray(manifest.settings) &&
              manifest.settings.length > 0,
            layout: manifest.layout,
            // #5462: absent when Station could not read what the app is.
            ...(app ? { app } : {}),
            ...(manifest.capabilities
              ? { capabilities: manifest.capabilities }
              : {}),
            // Command declarations and the generation a command request must
            // echo are published only for a ready installation: a pending or
            // unavailable one has no generation that admission would accept.
            ...(catalog.readiness.state === 'ready'
              ? {
                  commands: manifest.commands ?? [],
                  ...(manifest.commandsRejected
                    ? { commandsRejected: manifest.commandsRejected }
                    : {}),
                  installationGeneration: pluginInstallationGeneration(
                    catalog.artifact,
                  ),
                }
              : {}),
            workspacePanes: manifest.workspacePanes,
            agents: manifest.agents,
            providers: manifest.providers,
            links: manifest.links,
            git,
            permissions: {
              declared,
              granted,
              missing: declared
                .filter((permission) => !granted.includes(permission))
                .map((permission) => ({
                  permission,
                  tier: getPermissionTier(permission),
                })),
              contentBinding: grantState.binding,
              withheld: grantState.withheld,
            },
          });
        } catch (error) {
          if (error instanceof PluginGrantsUnavailableError) throw error;
          if (fact && error instanceof PluginDataMissingError)
            fact.installBlocked = true;
          plugins.push(
            rejectedInstalledPluginRecord({
              state: 'rejected',
              directoryName: entry.directoryName,
              rejection: describePluginManifestRejection(error),
            }),
          );
        }
      }
      // Also when nothing is in its place: without a row nobody would know.
      for (const plugin of unfinished)
        plugins.push(
          rejectedInstalledPluginRecord({
            state: 'rejected',
            directoryName: plugin,
            rejection: describePluginManifestRejection(
              new PluginChangeUnfinishedError(),
            ),
          }),
        );
      // A path on this computer is the operator's to see.
      if (operator)
        for (const { name } of plugins) {
          const filesPutAside = pluginFilesPutAside(pluginsDir, name);
          if (filesPutAside) facts[name] = { ...facts[name], filesPutAside };
        }
      let visible: Set<string>;
      try {
        visible = new Set(projectVisible(plugins.map((plugin) => plugin.name)));
      } catch (error) {
        // The grant record could not be read (oversized, corrupt, mid-write).
        // Withhold the list — the fail-closed direction — but say which thing
        // failed: inside the outer catch this became a 503 about the plugin
        // INVENTORY, which is fine and would send the reader to the wrong
        // store.
        logger.error?.('Plugin visibility record could not be read', {
          error: errorMessage(error),
        });
        return c.json(
          {
            success: false,
            error: 'Plugin visibility is unavailable',
            visibilityUnavailable: true,
          },
          503,
        );
      }
      const listed = plugins.filter((plugin) => visible.has(plugin.name));
      const decided = listed.flatMap(({ name }) =>
        Object.hasOwn(facts, name) ? [[name, facts[name]] as const] : [],
      );
      // Absent, not empty: a person who may not see any learns of none.
      return c.json({
        plugins: listed,
        ...(decided.length > 0
          ? { decisionFacts: Object.fromEntries(decided) }
          : {}),
      });
    } catch (error) {
      if (error instanceof PluginGrantsUnavailableError)
        return c.json(
          {
            success: false,
            error: 'Plugin permissions are unavailable',
            grantsUnavailable: true,
          },
          503,
        );
      return c.json(
        { success: false, error: 'Plugin installation inventory unavailable' },
        503,
      );
    }
  });

  const recoveryDependencies: PluginInstallTransactionDeps = {
    hasActiveTurns: deps.hasActiveTurns,
    agentsDir,
    pluginsDir,
    projectHomeDir,
    logger,
    eventBus,
    installationHost: deps.installationHost,
    registryTrustPolicyAuthority: deps.registryTrustPolicyAuthority,
    packageMcpJournal: deps.packageMcpJournal,
    buildPlugin: (directory, name, manifest) =>
      buildPlugin(directory, name, logger, manifest),
    settleProviderAdapterRetirements,
    reconcileEngineConnections,
    quiesceEventSubscriptions,
  };
  // Recovery reinstalls Station-wide plugin code, so its preview is the
  // operator's too, refused before the installation is read.
  app.on(
    'GET',
    '/:name/recovery-preview',
    stationPluginOperatorOnly('preview a plugin recovery'),
  );
  app.get('/:name/recovery-preview', async (c) => {
    try {
      return c.json(
        await previewInstalledPluginRecovery(
          param(c, 'name'),
          recoveryDependencies,
        ),
      );
    } catch (error) {
      return c.json(
        { success: false, error: errorMessage(error) },
        error instanceof PluginGrantsUnavailableError
          ? 503
          : error instanceof AggregateError
            ? 500
            : 409,
      );
    }
  });
  // #2323 S5, authority model E-1/E-2: preview, recover and install are the
  // Station operator's (`plugin-operator-authority.ts`). Registered as path
  // middleware ahead of each handler (and its body validation), so a refused
  // caller learns what to do instead of which field it got wrong, and
  // nothing is staged, cloned or read first.
  app.on(
    'POST',
    '/preview',
    stationPluginOperatorOnly('preview a plugin install'),
  );
  app.use('/:name/recover', stationPluginOperatorOnly('recover a plugin'));
  app.use('/install', stationPluginOperatorOnly('install a plugin'));
  // Installing runs the package's code, so command authority is checked too:
  // the operator always holds it, and the older gate stays as a floor.
  app.use('/install', commandChoiceOnly);
  app.use('/:name/recover', commandChoiceOnly);
  app.post('/:name/recover', validate(pluginRecoverySchema), async (c) => {
    try {
      const body = getBody(c);
      const mutation = await capturePluginConfigurationMutation(
        applyConfigurationMutation,
        async (beginMutation, _activation, activationSession) =>
          recoverInstalledPlugin(
            param(c, 'name'),
            {
              ...recoveryDependencies,
              beginConfigurationMutation: beginMutation,
              activationSession,
            },
            {
              recoveryRevision: body.recoveryRevision,
              consent: {
                ...body.consent,
                kind: 'operator-decision',
                dependencies: body.consent.dependencies ?? [],
              },
            },
          ),
        { rediscoverSkills: true },
      );
      await attributeStationPluginInstall(
        c.req.raw,
        projectHomeDir,
        mutation.value,
        logger,
      );
      // LP-C: the recovery released its locks.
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
        },
        settled.status as ContentfulStatusCode,
      );
    } catch (error) {
      // #2998: recovery reinstalls through the transaction, so it answers
      // install trust refusals exactly as install does.
      const trustRefusal = pluginInstallTrustErrorResponse(error);
      if (trustRefusal) {
        const { status, message, ...fields } = trustRefusal;
        return c.json({ success: false, ...fields, error: message }, status);
      }
      return c.json(
        { success: false, error: errorMessage(error) },
        error instanceof PluginGrantsUnavailableError
          ? 503
          : error instanceof AggregateError
            ? 500
            : 409,
      );
    }
  });

  app.post('/preview', validate(pluginPreviewSchema), async (c) => {
    try {
      const grantRevisions = observePluginGrantRevisions(projectHomeDir);
      const { source: bodySource, registryId } = getBody(c);
      let source = bodySource;
      let registryKey: string | undefined;
      // The Registry view previews by catalog id: its listings carry provider
      // labels, not source paths, so the server resolves the id through the
      // same registry providers the install itself would use. `code` lets a
      // caller distinguish "this id is not a plugin" (an agent-face entry it
      // should install as before) from a broken plugin source.
      if (registryId) {
        const resolved = await resolvePluginRegistryInstall(registryId);
        if (!resolved) {
          return c.json(
            {
              valid: false,
              error: `Plugin '${registryId}' not found in registry`,
              code: 'registry-plugin-not-found',
              components: [],
              conflicts: [],
            },
            404,
          );
        }
        // A caller that pins a source AND a registry id is asserting the two
        // still agree. They disagree when the registry moved the listing
        // between the caller's last preview and this one, which is the
        // caller's state going stale, not a server fault: refuse it as a
        // conflict the caller can act on rather than as an unhandled throw,
        // which this route surfaces as a 500.
        if (source && source !== resolved.source) {
          return c.json(
            {
              valid: false,
              error: `Registry source for '${registryId}' changed since this preview; preview again`,
              code: 'registry-source-changed',
              components: [],
              conflicts: [],
            },
            409,
          );
        }
        source = resolved.source;
        registryKey = resolved.registryKey;
      }
      if (!source) {
        return c.json(
          {
            valid: false,
            error: 'source or registryId is required',
            components: [],
            conflicts: [],
          },
          400,
        );
      }

      // #2719: a source an open install proposal names, or one already
      // installed that way, is staged without its git metadata. The preview
      // says so, and the install's consent carries it back, so both stage
      // the same bytes.
      const excludeGitMetadata =
        deps.proposals?.hasOpenInstallProposal(source) === true ||
        sourceStaging.excludesGitMetadata(source);
      const result = await fetchPluginSource(source, pluginsDir, logger, {
        excludeGitMetadata,
      });
      if ('error' in result) {
        return c.json({
          valid: false,
          error: result.error,
          components: [],
          conflicts: [],
        });
      }

      const { tempDir } = result;
      try {
        // The staged manifest is untrusted bytes, local or cloned: the
        // bounded reader refuses a symlinked, non-regular or oversized
        // plugin.json rather than following, blocking on or streaming it
        // (#2342). The `finally` below removes the staging tree either way.
        let read: ReturnType<typeof readUntrustedPluginManifestSyncWithFormat>;
        try {
          read = readUntrustedPluginManifestSyncWithFormat(
            join(tempDir, 'plugin.json'),
          );
        } catch (error) {
          if (!(error instanceof PluginManifestReadRefusedError)) throw error;
          return c.json(
            {
              valid: false,
              error: error.message,
              code: error.code,
              components: [],
              conflicts: [],
            },
            400,
          );
        }
        if (read.reviewDeclared) {
          try {
            inspectPluginReview(tempDir);
          } catch {
            return c.json(
              {
                valid: false,
                error:
                  'Invalid no-code review. Check the selected Skills and remove undeclared files, code or permissions.',
                components: [],
                conflicts: [],
              },
              400,
            );
          }
        }
        const { manifest, format } = read;
        // Preview refuses exactly what install refuses, through the SAME scan
        // (`collectPluginPromptFiles`). A preview that reported "valid" for a
        // plugin the installer will reject is worse than refusing late: the
        // user approves it on the strength of a look that never happened.
        const blockedPromptFiles = scanPluginPromptFileSafety(
          tempDir,
          manifest.name,
        );
        if (blockedPromptFiles.length > 0) {
          return c.json(
            {
              valid: false,
              error: `Blocked potentially unsafe context in prompt files for plugin '${manifest.name}'.`,
              findings: blockedPromptFiles,
              components: [],
              conflicts: [],
            },
            400,
          );
        }
        const conflicts = [
          ...detectPluginConflicts(
            manifest,
            agentsDir,
            pluginsDir,
            logger,
            (plugin) =>
              deps.packageMcpJournal?.currentInstallation(plugin).state ===
                'observed' || existsSync(join(pluginsDir, plugin)),
            (plugin) => {
              const current =
                deps.packageMcpJournal?.currentInstallation(plugin);
              return (
                current?.state === 'observed' &&
                computePluginContentDigest(pluginsDir, plugin) !==
                  current.installation.contentDigest
              );
            },
          ),
          ...detectWorkspacePaneCatalogConflicts(manifest, projectHomeDir),
        ];
        const components: PluginComponent[] = [];

        const agentEngine = await offeredAgentEngine(deps.agentEngineChoice);
        for (const agent of manifest.agents || []) {
          const slug = agent.slug;
          const conflict = conflicts.find(
            (entry) => entry.type === 'agent' && entry.id === slug,
          );
          components.push({
            type: 'agent',
            id: slug,
            detail: agent.source,
            conflict,
            ...(agentEngine &&
            choosesPluginAgentEngine(
              tempDir,
              projectHomeDir,
              manifest.name,
              agent,
            )
              ? { engine: agentEngine }
              : {}),
          });
        }

        if (manifest.layout) {
          const conflict = conflicts.find(
            (entry) =>
              entry.type === 'layout' && entry.id === manifest.layout?.slug,
          );
          components.push({
            type: 'layout',
            id: manifest.layout.slug,
            detail: manifest.layout.source,
            conflict,
          });
        }

        for (const pane of manifest.workspacePanes ?? []) {
          const conflict = conflicts.find(
            (entry) => entry.type === 'pane' && entry.id === pane.id,
          );
          components.push({
            type: 'pane',
            id: pane.id,
            name: pane.name,
            detail: `${pane.renderer.kind}:${pane.rendererId}`,
            conflict,
            skippable: false,
          });
        }

        for (const command of manifest.commands ?? []) {
          components.push({
            type: 'command',
            id: command.id,
            detail: command.intent.kind,
            skippable: false,
          });
        }

        for (const provider of manifest.providers || []) {
          components.push({
            type: 'provider',
            id: provider.type,
            detail: provider.module,
          });
        }

        for (const toolId of manifest.integrations?.required || []) {
          const installed = existsSync(
            join(projectHomeDir, 'integrations', toolId, 'integration.json'),
          );
          components.push({
            type: 'tool',
            id: toolId,
            detail: installed ? 'already installed' : 'will install',
          });
        }

        const dependencies = await resolvePluginDependencies(
          manifest,
          pluginsDir,
          () => ({
            // A READ route, so it hands the resolver an installer that cannot
            // install (archive#4288, review LOW). `resolvePluginDependencies`
            // only ever calls `listAvailable`, and this closure used to carry
            // a live provider install anyway — inert today, and a loaded gun
            // for whoever adds a call to it. The refusal names the route so
            // the mistake reads as a mistake rather than a provider outage.
            async install(id: string): Promise<never> {
              throw new Error(
                `Plugin preview must not install ${id}: /preview stages and reports, it never mutates.`,
              );
            },
            // #4521: a source-less dependency is resolved and ADMITTED here,
            // before anything is staged: under `unsignedPackages: false` an
            // unsigned registry claim refuses before its source is fetched.
            async resolveSource(id: string) {
              return (await resolvePluginRegistryInstall(id))?.source ?? null;
            },
            async listAvailable() {
              const entries = await Promise.all(
                getPluginRegistryProviders().map((entry) =>
                  entry.provider.listAvailable(),
                ),
              );
              return entries.flat();
            },
          }),
          logger,
          undefined,
          source,
          undefined,
          {
            beforeResolve: () => {},
            async resolved(entry, evidence) {
              if (!entry.consent || !evidence.manifest) return;
              const selection = deps.packageMcpJournal?.currentInstallation(
                entry.id,
              );
              const trust =
                selection?.state === 'observed'
                  ? deps.packageMcpJournal!.registryAcquisition(
                      selection.installation,
                    )
                  : undefined;
              if (trust?.state === 'unavailable')
                throw new RegistryAcquisitionRefused();
              const policy =
                await deps.registryTrustPolicyAuthority?.captureAdmission();
              if (entry.status === 'installed' && trust?.receipt) {
                if (!policy) throw new RegistryAcquisitionRefused();
                const receipt = await verifyRetainedRegistryAcquisition(
                  policy,
                  trust.receipt,
                );
                entry.registryTrust = pluginRegistryTrust({
                  state: 'observed',
                  receipt,
                });
                entry.consent.registryTrustRevision =
                  registryAcquisitionRevision(receipt);
                return;
              }
              const required =
                policy?.configuration?.profiles.some(
                  (profile) =>
                    profile.registryKey === registryKey &&
                    profile.signatures === 'required',
                ) === true;
              if (entry.status === 'installed') {
                if (required) throw new RegistryAcquisitionRefused();
                entry.registryTrust = pluginRegistryTrust(trust);
                return;
              }
              const registry =
                !entry.source || required
                  ? await resolvePluginRegistryInstall(entry.id)
                  : undefined;
              if (!evidence.source) {
                if (required) throw new RegistryAcquisitionRefused();
                return;
              }
              if (required && !registry) throw new RegistryAcquisitionRefused();
              const verified = await capturePluginRegistryAcquisition(
                evidence.source,
                evidence.manifest,
                entry.consent.contentDigest,
                deps,
                registry ? entry.id : undefined,
                registry?.registryKey,
                trust?.receipt ?? undefined,
              );
              if (required && !verified.registryAcquisition)
                throw new RegistryAcquisitionRefused();
              if (
                verified.registryAcquisition &&
                evidence.format !== 'agent-plugin-1.0'
              )
                throw new RegistryAcquisitionRefused();
              entry.registryTrust = pluginRegistryTrust({
                state: 'observed',
                receipt: verified.registryAcquisition ?? null,
              });
              if (verified.registryAcquisition)
                entry.consent.registryTrustRevision =
                  registryAcquisitionRevision(verified.registryAcquisition);
            },
          },
        );
        const git = await getPluginGitInfo(tempDir, logger);
        // archive#4288: the preview already staged and validated everything a
        // consent decision needs, and then threw it away. It now RETURNS it,
        // so the operator can be asked before `POST /install` writes anything
        // — and so the answer can be bound to these exact bytes.
        const consentBasis = derivePluginConsentBasis(tempDir, manifest);
        if (consentBasis === null) {
          return c.json(
            {
              valid: false,
              error: `Plugin '${manifest.name}' source could not be read`,
              components: [],
              conflicts: [],
            },
            400,
          );
        }

        const selection = deps.packageMcpJournal?.currentInstallation(
          manifest.name,
        );
        const priorTrust =
          selection?.state === 'observed'
            ? deps.packageMcpJournal!.registryAcquisition(
                selection.installation,
              )
            : undefined;
        if (priorTrust?.state === 'unavailable')
          throw new RegistryAcquisitionRefused();
        const { registryAcquisition } = await capturePluginRegistryAcquisition(
          source,
          manifest,
          consentBasis.contentDigest,
          deps,
          registryId,
          registryKey,
          priorTrust?.receipt ?? undefined,
        );
        if (registryAcquisition && format !== 'agent-plugin-1.0')
          throw new RegistryAcquisitionRefused();
        const registryTrustRevision = registryAcquisition
          ? registryAcquisitionRevision(registryAcquisition)
          : undefined;
        const installationRevision =
          format !== 'agent-plugin-1.0'
            ? undefined
            : deps.installationHost
              ? await (await deps.installationHost.service()).inspect(
                  manifest.name,
                )
              : deps.packageMcpJournal
                ? await localPluginInstallationState(
                    deps.packageMcpJournal,
                  ).current(manifest.name)
                : undefined;
        return c.json({
          valid: true,
          manifest,
          hasBundle: existsSync(join(tempDir, 'dist', 'bundle.js')),
          installationRevision,
          // Older hosts can treat the same files as inherited Skills. A review
          // restore must positively identify a reader that keeps them dormant.
          inertReviewId: read.stationExtension?.reviewId,
          registryTrustRevision,
          registryTrust: pluginRegistryTrust({
            state: 'observed',
            receipt: registryAcquisition ?? null,
          }),
          grantRevision: grantRevisions.revisionFor(manifest.name),
          existingDataScope: installationRevision != null,
          components,
          conflicts,
          dependencies: dependencies.map((entry) => ({
            ...entry,
            ...(entry.consent
              ? {
                  consent: {
                    ...entry.consent,
                    grantRevision: grantRevisions.revisionFor(entry.id),
                  },
                }
              : {}),
          })),
          git,
          contentDigest: consentBasis.contentDigest,
          ...(excludeGitMetadata ? { gitMetadata: 'excluded' as const } : {}),
          permissions: {
            required: consentBasis.required,
            autoGranted: consentBasis.autoGranted,
            pendingConsent: consentBasis.pendingConsent,
          },
        });
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    } catch (error: unknown) {
      if (isRegistryAcquisitionRefusal(error))
        return c.json(
          {
            valid: false,
            ...registryAcquisitionRefusalDetails(error),
            components: [],
            conflicts: [],
          },
          registryAcquisitionRefusalStatus(error),
        );
      if (error instanceof PluginPreviewUnsupportedDependencyError) {
        return c.json(
          {
            valid: false,
            error: errorMessage(error),
            code: 'unsupported-plugin-dependency',
            components: [],
            conflicts: [],
          },
          400,
        );
      }
      if (isContextSafetyError(error)) {
        return c.json(
          {
            valid: false,
            error: error.message,
            findings: error.findings,
            components: [],
            conflicts: [],
          },
          400,
        );
      }
      return c.json(
        {
          valid: false,
          error: errorMessage(error),
          components: [],
          conflicts: [],
        },
        500,
      );
    }
  });

  app.post('/install', validate(pluginInstallSchema), async (c) => {
    try {
      const {
        source,
        skip,
        consent,
        dataPolicy,
        expectedInstallation,
        proposalId,
        agentEngines,
      } = getBody(c);
      // archive#4288. Refused before the source is even staged: this route is
      // how an operator admits a plugin's code into the shell's own document,
      // and the permission derivation cannot see the contributions that run
      // there (`layout`, `workspacePanes`, `entrypoint`, `agents` — eight of
      // eleven). So the decision is required unconditionally rather than only
      // when the derivation happens to produce something, and what it binds is
      // the DIGEST of the reviewed bytes, which covers every contribution.
      if (!consent) {
        return c.json(
          {
            success: false,
            error:
              'Plugin installs need an approval taken before anything is written. Preview the plugin, then install it from that preview.',
            consent: { reason: 'missing' },
          },
          400,
        );
      }
      // #2719: stage as the preview did. An install whose source an open
      // proposal names, or that was installed without its git metadata
      // before, approved on a preview that kept git metadata, is refused
      // rather than installing bytes nobody previewed. A preview that
      // excluded it stays excluded even if the proposal has since been
      // dismissed or completed.
      const proposed = deps.proposals?.hasOpenInstallProposal(source) === true;
      const stagedStripped =
        !proposed && sourceStaging.excludesGitMetadata(source);
      const previewExcludedGitMetadata = consent.gitMetadata === 'excluded';
      if ((proposed || stagedStripped) && !previewExcludedGitMetadata) {
        return c.json(
          {
            success: false,
            error: proposed
              ? 'An open proposal names this source, so it installs without its git metadata, and this approval came from a preview that kept it. Preview it again, then install it from that preview.'
              : 'This source was installed without its git metadata before, so it installs that way again, and this approval came from a preview that kept it. Preview it again, then install it from that preview.',
            consent: { reason: 'git-metadata' },
          },
          409,
        );
      }
      const excludeGitMetadata =
        proposed || stagedStripped || previewExcludedGitMetadata;
      // Recorded before anything is written, so a reinstall of this source
      // stays stripped even if this install fails part-way.
      if (excludeGitMetadata)
        await sourceStaging.recordGitMetadataExcluded(source);
      const operatorDecision: PluginInstallConsent = {
        kind: 'operator-decision',
        registryTrustRevision: consent.registryTrustRevision,
        grantRevision: consent.grantRevision,
        permissions: consent.permissions,
        contentDigest: consent.contentDigest,
        dependencies: consent.dependencies ?? [],
        ...(consent.dependencyApprovals
          ? { dependencyApprovals: consent.dependencyApprovals }
          : {}),
      };
      const engineChoice = await installAgentEngineChoice(
        deps.agentEngineChoice,
        agentEngines,
      );
      if (engineChoice.refused)
        return c.json({ success: false, error: engineChoice.refused }, 400);
      const mutation = await capturePluginConfigurationMutation(
        applyConfigurationMutation,
        async (beginMutation, _activation, activationSession) => {
          const installed = await installPluginFromSource(
            source,
            skip,
            {
              agentsDir,
              registryTrustPolicyAuthority: deps.registryTrustPolicyAuthority,
              packageMcpJournal: deps.packageMcpJournal,
              installationHost: deps.installationHost,
              ...(deps.installTrust ? { installTrust: deps.installTrust } : {}),
              hasActiveTurns: deps.hasActiveTurns,
              beginConfigurationMutation: beginMutation,
              buildPlugin: (pluginDir, name, manifest) =>
                buildPlugin(pluginDir, name, logger, manifest),
              eventBus,
              logger,
              pluginsDir,
              projectHomeDir,
              settleProviderAdapterRetirements,
              reconcileEngineConnections,
              quiesceEventSubscriptions,
            },
            {
              consent: operatorDecision,
              dataPolicy,
              expectedInstallation,
              activationSession,
              excludeGitMetadata,
              ...(engineChoice.engineFor
                ? { agentEngineFor: engineChoice.engineFor }
                : {}),
            },
          );
          return installed;
        },
        { rediscoverSkills: true },
      );
      if (mutation.value.success) {
        try {
          refreshKitObservability?.();
        } catch (error: unknown) {
          logger.warn('Kit observability refresh failed after plugin install', {
            error: errorMessage(error),
          });
        }
      }
      await attributeStationPluginInstall(
        c.req.raw,
        projectHomeDir,
        mutation.value,
        logger,
      );
      const proposalOutcome = await recordProposalCompletion(
        deps.proposals,
        proposalId,
        mutation.value.success === true &&
          mutation.activation?.status !== 'pending',
        { kind: 'install', source },
        logger,
      );
      // LP-C: installing over a plugin may have withdrawn command effects.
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
      // #2998: a refused bundle, a newer build's record and unreadable
      // records are closed outcomes, never the generic 500.
      const trustRefusal = pluginInstallTrustErrorResponse(error);
      if (trustRefusal) {
        const { status, message, ...fields } = trustRefusal;
        return c.json({ success: false, ...fields, error: message }, status);
      }
      if (error instanceof PluginReviewBusyError)
        return c.json({ success: false, error: errorMessage(error) }, 409);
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

      if (error instanceof PluginManifestValidationError)
        return c.json({ success: false, error: errorMessage(error) }, 400);
      if (isContextSafetyError(error)) {
        return c.json(
          {
            success: false,
            error: error.message,
            findings: error.findings,
          },
          400,
        );
      }
      if (isPluginConsentRefusedError(error)) {
        // 400 and not 500: the request and the plugin disagree about what was
        // approved. Earlier dependency effects may already have been rolled
        // back. A 400 does not claim the request performed no earlier writes.
        // Failed rollback remains an aggregate and must not be reported as 400.
        logger.warn(
          'Plugin install refused: consent did not cover the source',
          {
            plugin: error.pluginName,
            reason: error.reason,
          },
        );
        return c.json(
          {
            success: false,
            // Through the route-catch sanitizer like every other outward
            // message here, not raw: this sentence names the plugin, and a
            // plugin's name comes from its own manifest.
            error: errorMessage(error),
            consent: {
              reason: error.reason,
              required: error.required,
              consented: error.consented,
            },
          },
          400,
        );
      }
      const lockCycle = findPluginContentLockCycleError(error);
      if (lockCycle) {
        // 409, not 500: this is refused concurrency, not a broken install.
        // Another plugin operation holds a content lock this one needs, and
        // the acquisition was refused rather than allowed to deadlock, so
        // retrying once that operation finishes is the right move. It says
        // nothing about what this request had already done before the
        // refusal — dependencies installed ahead of it are rolled back by the
        // install's own failure path, which is changed and reverted, not
        // untouched. A 500 with the sentence buried in it tells the operator
        // none of that.
        logger.warn('Plugin install refused: plugin content lock cycle', {
          plugins: lockCycle.plugins,
          cycle: lockCycle.cycle,
        });
        return c.json(
          {
            success: false,
            error: pluginContentLockCycleMessage(lockCycle),
            lockCycle: lockCycle.plugins,
          },
          409,
        );
      }
      logRefusedPluginChange(logger, 'install', error, deps.packageMcpJournal);
      logger.error('Plugin install failed', { error: errorMessage(error) });
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });
}
