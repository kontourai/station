import type { TelemetryPublisherId } from '@kontourai/station-contracts/product-telemetry';
import { assertRequiredSlotDefaultMutable } from '@kontourai/station-contracts/required-slots';
import { renameFileSyncRetrying } from '@kontourai/station-shared/fs-windows-compat';
import { pluginTelemetryPublisherId } from '@kontourai/station-shared/plugin-telemetry';
import { readRegistryCatalogSelection } from '../../providers/registries/registry-source-manager.js';
import { retirePluginTelemetry } from '../plugin-telemetry-service.js';
import { assertPluginNameSegment } from './plugin-name.js';
import { assertPluginTelemetryAdmission } from './plugin-telemetry-admission.js';

export { assertPluginNameSegment } from './plugin-name.js';

import { execFile as execFileCb } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import type { AgentExecutionConfig } from '@kontourai/station-contracts/agent';
import {
  agentId,
  type EngineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { PluginInstallationRevision } from '@kontourai/station-contracts/plugin';
import {
  type PermissionTier,
  type PluginInstallResult,
  type PluginManifest,
} from '@kontourai/station-contracts/plugin';
import type { ServerEventName } from '@kontourai/station-contracts/runtime-events';
import { INVALID_TOOL_SERVER_CONFIGURATION } from '@kontourai/station-contracts/tool-server-arguments';
import { inspectPluginReview } from '@kontourai/station-shared/agent-plugin-review';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { copyPluginIntegrations } from '@kontourai/station-shared/parsers';
import {
  createStationTempDirSync,
  retainStationTempRecovery,
} from '@kontourai/station-shared/temp-dir';
import { SET_ASIDE_AGENT_CHATS_DIR } from '../../adapters/file/memory-adapter-paths.js';
import {
  acquireAgentIdentityMutationLockAtHome,
  DefaultAgentMutationError,
  registryOwnsAgentAtHomeSync,
} from '../../domain/agent-registry.js';
import { owningProjectExists } from '../../domain/config-loader-agents.js';
import { observeAppConfigFile } from '../../domain/config-loader-app.js';
import {
  publishPluginIntegrations,
  restorePluginIntegrations,
  saveIntegrationConfig,
} from '../../domain/config-loader-storage.js';
import {
  engineSelectionOf,
  hasPluginAgentEngineOverride,
  writePluginAgentEngineOverride,
} from '../../domain/plugin-agent-operator-overrides.js';
import {
  AGENT_CHATS_DIR,
  KEPT_AGENT_CHATS_FILE,
  keptPluginAgentChats,
  PLUGIN_AGENT_OWNER_FILE,
  pluginAgentInstallationBinding,
  pluginAgentOwner,
} from '../../domain/plugin-agent-ownership.js';
import { validator } from '../../domain/validator.js';
import {
  type IPluginRegistryProvider,
  PROVIDER_TYPE_META,
} from '../../providers/provider-interfaces.js';
import type { PluginProviderReadView } from '../../providers/registries/registry.js';
import {
  assertRegisteredAgentOwnership,
  getIntegrationRegistryProvider,
  getPluginRegistryProviders,
  getRegisteredPluginRegistryProviders,
  pluginRegistryAllowedByManagedPolicy,
} from '../../providers/registries/registry.js';
import {
  type RegistryInstallAliases,
  RegistryInstallAliasFormatError,
  readRegistryInstallAliases,
  writeRegistryInstallAliases,
} from '../../providers/registries/registry-install-aliases.js';
import { ManagedRegistryRefusal } from '../../providers/registries/registry-source-configuration.js';
import { assertPluginBundleAssetsContained } from '../../routes/plugins/plugin-bundles.js';
import { loadPluginProviders } from '../../routes/plugins/plugin-loader.js';
import { errorMessage } from '../../routes/schemas/schemas.js';
import {
  managedCapabilityDenial,
  managedPolicyRequiresSignedPackages,
} from '../../security/managed-capability-limits.js';
import { ContextSafetyError } from '../../services/orchestration/context-safety.js';
import { pluginInstalls, pluginUninstalls } from '../../telemetry/metrics.js';
import type { Logger } from '../../utils/logger.js';
import {
  assertExistingPathInside,
  assertPathInside,
} from '../../utils/path-containment.js';
import { assertInstallablePluginLayoutDeclaration } from '../layouts/layout-presentation-declaration.js';
import type {
  PackageMcpAdmissionJournal,
  PackageMcpInstallation,
} from './package-mcp-admission.js';
import { pluginAcquisitionOrigin } from './plugin-acquisition-origin.js';
import {
  closePluginActivationSession,
  completePluginActivationComposition,
  createPluginActivationSession,
  deferPluginActivationNotification,
  deliverPluginActivationNotifications,
  type PluginActivationSession,
  pluginActivationProviderReadView,
  pluginActivationProviderReadViewCurrent,
  pluginActivationProviderViewPermit,
  pluginActivationSessionPermit,
  preparePluginActivationComposition,
  registerPluginActivation,
  retirePluginActivation,
} from './plugin-activation-composition.js';
import {
  type PluginActivationPlan,
  pluginActivationDescriptorDigest,
} from './plugin-activation-plan.js';
import { captureLocalPluginArtifact } from './plugin-artifact-local.js';
import {
  type PluginCommandEffectResponseFields,
  type PluginCommandWithdrawalCapture,
  pluginCommandEffectFields,
  withdrawPluginCommandEffects,
} from './plugin-command-effects.js';
import { scanPluginPromptGeneration } from './plugin-command-skill-source.js';
import {
  computePluginContentDigest,
  copyPluginTree,
  findPluginContentLockCycleError,
  forgetPluginContentDigest,
  withPluginContentLock,
} from './plugin-content-integrity.js';
import {
  completePluginFolder,
  endPluginFolderChange,
  leavePluginFolderChange,
  openPluginFolderChange,
  type PluginFolderChange,
  pluginContributionsAfter,
  replacedPluginFolder,
  replacePluginFolder,
  returnPluginFolder,
  undoPluginFolderChange,
  unfinishedPluginFolderChanges,
  withdrawPluginFolder,
} from './plugin-folder-change.js';
import {
  PluginDataMissingError,
  PluginIncarnationError,
  pluginPlaceState,
  resolveInstalledPluginRoot,
  resolvePluginMaterialization,
  restoreMissingPluginPlace,
} from './plugin-incarnation.js';
import {
  assertPluginInstallConsent,
  assertPluginOperatorDecision,
  derivePluginConsentBasis,
  findPluginConsentRefusedError,
  type PluginInstallConsent,
} from './plugin-install-consent.js';
import {
  acquirePluginPublicationLease,
  assertPluginDependencyAcyclic,
  enterPluginInstallationGraph,
  pluginRetiringInPublication,
  publicationGrantRevisions,
  withPluginPublicationContext,
  withPluginRetirementScope,
} from './plugin-install-publication.js';
import { ensurePluginInstallTrustMigration } from './plugin-install-trust-migration.js';
import {
  defaultPluginInstallTrustPolicy,
  type PluginInstallTrustPolicy,
  pluginTrustRecordFor,
  preparePluginInstallTrust,
} from './plugin-install-trust-recording.js';
import {
  PluginTrustRecordNewerError,
  pluginTrustForInstalledBytes,
  pluginTrustMigrationWitness,
  readPluginTrustRecord,
  writePluginTrustRecord,
} from './plugin-install-trust-store.js';
import {
  captureLocalPluginActivation,
  captureLocalPluginInstallation,
  createLocalPluginInstallationHost,
} from './plugin-installation-local.js';
import {
  PluginInstallationConflict,
  type PluginInstallationHost,
  PluginInstallationPending,
  type PluginInstallationService,
} from './plugin-installation-service.js';
import { readUntrustedPluginManifestSyncWithFormat } from './plugin-manifest-bounded-read.js';
import {
  readPluginManifestFile,
  readPluginManifestFileSync,
  readPluginManifestFileWithFormat,
} from './plugin-manifest-loader.js';
import {
  type CapturedPluginPermissionArtifact,
  copyPluginDependencyOwnership,
  createPluginGrantMutationScope,
  getPermissionTier,
  hasGrant,
  isPluginInstallAuthorityRecord,
  observePluginGrantRevisions,
  PluginContentUnavailableError,
  type PluginDependencyOwnershipEntry,
  type PluginDependencyOwnershipHandoff,
  type PluginGrantMutationScope,
  PluginGrantMutationSupersededError,
  type PluginGrantRevisionSnapshot,
  type PluginInstallAuthorityRecord,
  processInstallPermissions,
  readPluginDependencyOwnership,
  readPluginGrantRevision,
  rebindGrantsAfterContentChange,
  recordPluginDependencyOwnership,
  removePluginHostRecord,
  requiredPermissionsForManifest,
  revokeAllGrants,
  snapshotPluginGrantEntry,
} from './plugin-permissions.js';
import {
  type PluginPublicServerQuiescence,
  quiescePluginPublicServerModule,
} from './plugin-public-server.js';
import { recordRecoveryOwner } from './plugin-recovery-inventory.js';
import { pluginInstallationGeneration } from './plugin-runtime-artifact.js';
import {
  detectWorkspacePaneCatalogConflicts,
  fetchPluginSource,
  installPluginDependency,
  type PluginDependencyLifecycle,
  resolvePluginDependencies,
  resolvePluginDependencySource,
} from './plugin-source.js';
import {
  findRegistryAcquisitionRefusal,
  pluginRegistryTrust,
  RegistryAcquisitionRefused,
  registryAcquisitionRevision,
  verifyRegistryAcquisition,
  verifyRetainedRegistryAcquisition,
} from './registry-acquisition.js';
import type { RegistryTrustPolicyAuthority } from './registry-trust-policy.js';
import { assertPluginIdentityAvailable } from './reserved-plugin-identities.js';

const execFile = promisify(execFileCb);

function assertExecutableToken(command: unknown): asserts command is string {
  if (
    typeof command !== 'string' ||
    command.length === 0 ||
    command.length > 128 ||
    !/^[A-Za-z0-9._+-]+$/.test(command)
  ) {
    throw new Error('Integration command must be one executable token');
  }
}

function assertIntegrationId(id: unknown): asserts id is string {
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    id.length > 128 ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)
  ) {
    throw new Error(`Invalid integration id: ${String(id)}`);
  }
}

function assertNoSymlinkTree(
  root: string,
  target: string,
  label: string,
): void {
  assertExistingPathInside(root, target, label);
  const status = lstatSync(target);
  if (status.isSymbolicLink()) {
    throw new Error(`${label} must not contain symlinks`);
  }
  if (!status.isDirectory()) {
    throw new Error(`${label} must be a directory`);
  }

  for (const entry of readdirSync(target, { withFileTypes: true })) {
    const child = join(target, entry.name);
    assertPathInside(root, child, label);
    if (entry.isSymbolicLink()) {
      throw new Error(`${label} must not contain symlinks`);
    }
    if (entry.isDirectory()) {
      assertNoSymlinkTree(root, child, label);
    }
  }
}

/**
 * #4521: only registries `limits.registries` refuses list `id`, so they were
 * not asked. Its message is the managed sentence.
 */
class ManagedPluginRegistryLookupRefusal extends Error {}

/**
 * Why a caller resolves a registry entry. `acquire` (install, preview,
 * update, dependency preflight and installation, acquisition capture) first
 * requires a settled agent catalog owner for a plain id, so no acquisition
 * path can skip it. `lookup` (removal and alias migration) only reads what is
 * already installed or recorded, and skips it.
 */
type RegistryResolutionPurpose = 'acquire' | 'lookup';

/**
 * The one resolver every registry catalog-item resolution goes through. The
 * purpose is required, so a new caller has to choose.
 */
async function resolveSinglePluginRegistryProvider(
  id: string,
  purpose: RegistryResolutionPurpose,
): Promise<{
  provider: IPluginRegistryProvider;
  source: string | null;
  claim?: unknown;
  fresh?: boolean;
}> {
  // A plain id may name an agent package; a source-qualified selection
  // names its owner already.
  if (purpose === 'acquire' && !readRegistryCatalogSelection(id))
    await assertRegisteredAgentOwnership(id, 'package');
  const { resolveSelectedPluginCatalog } = await import(
    '../../providers/registries/registry-source-manager.js'
  );
  const selected = await resolveSelectedPluginCatalog(id);
  if (selected) {
    const { provider, itemId } = selected;
    const resolved = provider.resolvePackage
      ? await provider.resolvePackage(itemId)
      : { source: await provider.resolveSource?.(itemId) };
    if (!resolved?.source)
      throw new Error('Selected marketplace refused package resolution.');
    if (
      selected.packageRevision &&
      createHash('sha256').update(JSON.stringify(resolved)).digest('hex') !==
        selected.packageRevision
    )
      throw new Error(
        'Selected marketplace changed during resolution. Inspect it again.',
      );
    const bound: IPluginRegistryProvider = {
      registryKey: provider.registryKey,
      listAvailable: () => provider.listAvailable(),
      listInstalled: () => provider.listInstalled(),
      install: (requested, options) =>
        provider.install(requested === id ? itemId : requested, options),
      uninstall: (requested) =>
        provider.uninstall(requested === id ? itemId : requested),
      resolvePackage: async (requested) =>
        provider.resolvePackage?.(requested === id ? itemId : requested) ??
        null,
    };
    return {
      provider: bound,
      source: resolved.source,
      claim: 'claim' in resolved ? resolved.claim : undefined,
      fresh: true,
    };
  }
  // Refused registries too, to say why nothing matched; they are skipped
  // below before they are asked anything.
  const entries = getRegisteredPluginRegistryProviders() as Array<{
    source?: string;
    provider: IPluginRegistryProvider;
  }>;
  const matches: Array<{
    providerIndex: number;
    providerSource?: string;
    provider: IPluginRegistryProvider;
    source: string | null;
    claim?: unknown;
    fresh?: boolean;
  }> = [];

  // #4521: a provider outside `limits.registries.allowedUrls` supplies
  // nothing; the catalog path refuses the same sources in the manager.
  let managedDenial: string | undefined;
  for (const [providerIndex, entry] of entries.entries()) {
    if (
      !pluginRegistryAllowedByManagedPolicy({
        provider: entry.provider,
        source: entry.source ?? '',
      })
    ) {
      managedDenial ??= managedCapabilityDenial('this marketplace');
      continue;
    }
    if (entry.provider.resolvePackage) {
      const resolved = await entry.provider.resolvePackage(id);
      if (resolved)
        matches.push({
          providerIndex,
          providerSource: entry.source,
          provider: entry.provider,
          source: resolved.source,
          claim: resolved.claim,
          fresh: true,
        });
      continue;
    }
    if (entry.provider.resolveSource) {
      const resolved = await entry.provider.resolveSource(id);
      if (resolved) {
        matches.push({
          providerIndex,
          providerSource: entry.source,
          provider: entry.provider,
          source: resolved,
        });
      }
    }
    if (entry.provider.listAvailable) {
      const items = await entry.provider.listAvailable();
      const match = items.find((item) => item.id === id);
      if (match) {
        if (match.source) {
          matches.push({
            providerIndex,
            providerSource: entry.source,
            provider: entry.provider,
            source: match.source,
          });
        } else if (!entry.provider.resolveSource) {
          matches.push({
            providerIndex,
            providerSource: entry.source,
            provider: entry.provider,
            source: null,
          });
        }
      }
    }
  }

  const uniqueProviderMatches = new Map<
    number,
    {
      provider: IPluginRegistryProvider;
      source: string | null;
      claim?: unknown;
      fresh?: boolean;
    }
  >();
  for (const match of matches) {
    const existing = uniqueProviderMatches.get(match.providerIndex);
    if (existing && existing.source !== match.source) {
      throw new Error(
        `Plugin '${id}' is ambiguous within plugin registry provider '${match.providerSource ?? match.providerIndex}'`,
      );
    }
    uniqueProviderMatches.set(match.providerIndex, {
      provider: match.provider,
      source: match.source,
      claim: match.claim,
      fresh: match.fresh,
    });
  }

  if (uniqueProviderMatches.size > 1) {
    throw new Error(
      `Plugin '${id}' is ambiguous across multiple plugin registry providers`,
    );
  }

  const [providerMatch] = uniqueProviderMatches.values();
  if (!providerMatch) {
    if (managedDenial !== undefined)
      throw new ManagedPluginRegistryLookupRefusal(managedDenial);
    throw new Error(`No plugin registry provider could install ${id}`);
  }
  return providerMatch;
}

export async function ensureCanonicalRegistryInstallAliases(
  projectHomeDir: string,
): Promise<void> {
  const target = join(projectHomeDir, ...REGISTRY_INSTALLS_PATH);
  if (!existsSync(target)) return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(target, 'utf-8'));
  } catch {
    readRegistryInstallAliases(projectHomeDir);
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    readRegistryInstallAliases(projectHomeDir);
    return;
  }

  const entries = Object.entries(parsed as Record<string, unknown>);
  if (!entries.some(([, value]) => typeof value === 'string')) {
    readRegistryInstallAliases(projectHomeDir);
    return;
  }

  const aliases: RegistryInstallAliases = {};
  for (const [id, value] of entries) {
    if (typeof value === 'string') {
      let match: Awaited<
        ReturnType<typeof resolveSinglePluginRegistryProvider>
      >;
      try {
        match = await resolveSinglePluginRegistryProvider(id, 'lookup');
      } catch (error) {
        throw new RegistryInstallAliasFormatError(
          `Pre-ownership registry install '${id}' cannot be assigned to exactly one registry source: ${errorMessage(error)}. Remove the ambiguity, then retry to migrate config/registry-installs.json.`,
        );
      }
      if (!match.provider.registryKey) {
        throw new RegistryInstallAliasFormatError(
          `Pre-ownership registry install '${id}' belongs to a provider without a stable source identity. Reinstall it after removing the prior alias.`,
        );
      }
      aliases[id] = {
        pluginName: value,
        registryKey: match.provider.registryKey,
      };
      continue;
    }
    const alias = value as {
      pluginName?: unknown;
      registryKey?: unknown;
    } | null;
    if (
      !alias ||
      typeof alias !== 'object' ||
      typeof alias.pluginName !== 'string' ||
      typeof alias.registryKey !== 'string'
    ) {
      throw new RegistryInstallAliasFormatError(
        `Registry install alias '${id}' is not source-preserving. Reinstall the affected plugin to regenerate config/registry-installs.json.`,
      );
    }
    aliases[id] = {
      pluginName: alias.pluginName,
      registryKey: alias.registryKey,
    };
  }
  writeRegistryInstallAliases(projectHomeDir, aliases);
}

export interface PluginLifecycleEventBus {
  emit: (event: ServerEventName, data?: Record<string, unknown>) => void;
}

export class PluginReviewBusyError extends Error {
  constructor() {
    super(
      'Changing this review would interrupt a running turn. Try again when no turns are running.',
    );
  }
}

/** The person decided about an installation that is not this one any more. */
export class PluginChangedSinceReviewError extends Error {
  constructor() {
    super(
      'This plugin changed since you opened it, so nothing was removed. Look at it again, then decide.',
    );
    this.name = 'PluginChangedSinceReviewError';
  }
}

/**
 * What a person who removes a plugin looked at: exactly this installation, and
 * the unfinished change that holds it. Null without a journal selection.
 */
export function pluginRemovalRevision(
  journal: PackageMcpAdmissionJournal | undefined,
  pluginId: string,
): string | null {
  const current = journal?.currentInstallation(pluginId);
  if (current?.state !== 'observed') return null;
  return createHash('sha256')
    .update(
      JSON.stringify([
        current.installation.incarnation,
        journal!.retirementHold(current.installation)?.id ?? null,
      ]),
    )
    .digest('hex');
}

export interface PluginInstallTransactionDeps {
  hasActiveTurns?: () => boolean;
  /** Removal only: refuse unless `name` still has this removal revision. */
  reviewedRemoval?: { name: string; revision: string };
  beforeTelemetryRemoval?: (
    publisher: TelemetryPublisherId,
  ) => Promise<undefined | (() => void)>;
  /** Explicit private installer owner, never request data or ambient state. */
  activationSession?: PluginActivationSession;
  installationHost?: PluginInstallationHost;
  registryTrustPolicyAuthority?: RegistryTrustPolicyAuthority;
  /** Install trust pins, lock and verifier; production uses the default. */
  installTrust?: PluginInstallTrustPolicy;
  packageMcpJournal?: PackageMcpAdmissionJournal;
  agentsDir: string;
  eventBus?: PluginLifecycleEventBus;
  logger: Logger;
  pluginsDir: string;
  projectHomeDir: string;
  buildPlugin: (
    pluginDir: string,
    name: string,
    manifest?: PluginManifest,
  ) => Promise<void>;
  beginConfigurationMutation?: () => void;
  settleProviderAdapterRetirements?: () => Promise<void>;
  reconcileEngineConnections?: (
    plugin: string,
    view?: PluginProviderReadView,
  ) => Promise<void>;
  removeEngineConnections?: (plugin: string) => Promise<void>;
  quiesceEventSubscriptions?: (
    pluginName: string,
  ) => Promise<{ release(): void }>;
}

export function installationHostFor(
  deps: PluginInstallTransactionDeps,
): PluginInstallationHost {
  if (deps.installationHost) return deps.installationHost;
  if (!deps.packageMcpJournal)
    throw new Error(
      'Package installation authority is unavailable; use a running Station instance.',
    );
  return createLocalPluginInstallationHost(
    deps.pluginsDir,
    deps.packageMcpJournal,
  );
}

export interface InstalledPluginResult extends PluginInstallResult {
  lifecycle?: Awaited<ReturnType<PluginInstallationService['install']>>;
  /** Present when installing over the plugin withdrew outstanding command effects. */
  commandEffects?: PluginCommandEffectResponseFields['commandEffects'];
  dependencyCommandEffects?: PluginCommandEffectResponseFields['dependencyCommandEffects'];
  commandEffectsUnavailable?: true;
  success: true;
  plugin: {
    name: string;
    displayName?: string;
    version: string;
    hasBundle: boolean;
    agents: Array<{ slug: string }>;
  };
  layout?: { slug: string };
  tools: Array<{
    id: string;
    status: 'installed' | 'missing' | 'installed-now';
  }>;
  dependencies: Array<{
    id: string;
    status: string;
    error?: string;
  }>;
  permissions: {
    /** Passive permissions: granted by installing, nobody was asked. */
    autoGranted: string[];
    /**
     * Active-tier permissions granted because the operator approved them
     * BEFORE this install ran (archive#4288). Named apart from
     * `autoGranted` so neither word has to cover the other's meaning.
     */
    consentGranted: string[];
    pendingConsent: Array<{ permission: string; tier: PermissionTier }>;
    /** Current permission truth for the actual installed transitive graph. */
    dependencies: Array<{
      id: string;
      pendingConsent: Array<{ permission: string; tier: PermissionTier }>;
    }>;
    /**
     * Permissions this install WITHDREW because it replaced the code they
     * were granted against (archive#4288). Named rather than implied: an
     * install over an existing plugin can leave it holding less than it did a
     * moment ago, and a capability that disappears without a word is its own
     * defect. Empty on a first install, which withdraws nothing.
     */
    withdrawn: string[];
  };
}

const REGISTRY_INSTALLS_PATH = ['config', 'registry-installs.json'] as const;
// Plugin grants are deliberately NOT in the raw-copy backup set (archive#1835
// finding 2): a whole-file cpSync restore bypasses the grants store's lock and
// atomic writer (it can tear), and a stale snapshot reverts consent recorded
// for OTHER plugins between snapshot and rollback (e.g. a host approval).
// Only the installing plugin's OWN entry is snapshotted and restored, through
// the store's locked mutate.
const PLUGIN_GRANTS_ENTRY_SNAPSHOT = [
  'project-files',
  'plugin-grants-entry.json',
] as const;
interface RemovedDependencyBackup {
  entry: PluginDependencyOwnershipEntry;
  restoreManaged?: (
    parent?: NonNullable<PluginActivationPlan['parent']>,
  ) => Promise<PluginInstallationRevision | null>;
  restoredInstallation?: PluginInstallationRevision;
  grantScope?: PluginGrantMutationScope;
  commit?: () => void;
  /** Old format: moves its folder back. */
  undoFolder?: () => void;
  manifest: PluginManifest;
  grantSnapshot: ReturnType<typeof snapshotPluginGrantEntry>;
  /** The command effects this dependency's removal withdrew. */
  commandEffects?: PluginCommandEffectResponseFields;
}

const completedGrantRollbacks = new WeakSet<PluginGrantMutationScope>();
async function rollbackOwnedGrants(
  scope: PluginGrantMutationScope | undefined,
): Promise<void> {
  if (!scope || completedGrantRollbacks.has(scope)) return;
  const outcome = await scope.rollback();
  if (outcome.state === 'unavailable')
    throw new Error(
      'Plugin permission rollback is unavailable; recovery is required',
    );
  completedGrantRollbacks.add(scope);
}
function commitRemovedDependencies(
  backups: readonly RemovedDependencyBackup[],
): void {
  for (const backup of backups) backup.commit?.();
}

function captureManagedPluginPermission(
  deps: PluginInstallTransactionDeps,
  id: string,
):
  | {
      packageRoot: string;
      artifact: CapturedPluginPermissionArtifact;
      visibility: {
        ready(): boolean;
        permits(view: PluginProviderReadView): boolean;
      };
    }
  | undefined {
  if (!deps.packageMcpJournal) return undefined;
  const selection = deps.packageMcpJournal.currentInstallation(id);
  if (selection.state === 'not-observed') return undefined;
  if (selection.state === 'unavailable')
    throw new Error(`Plugin '${id}' installation authority is unavailable`);
  const permit = pluginActivationSessionPermit(
    deps.activationSession,
    deps.packageMcpJournal,
    id,
  );
  const captured = permit
    ? captureLocalPluginActivation(
        deps.pluginsDir,
        deps.packageMcpJournal,
        permit,
      )
    : captureLocalPluginInstallation(
        deps.pluginsDir,
        deps.packageMcpJournal,
        id,
      );
  if (!captured?.installation) return undefined;
  const digest = captured.installation.contentDigest;
  const packageRoot = captured.root.packageRoot;
  const artifact: CapturedPluginPermissionArtifact = {
    pluginId: id,
    generation: captured.installation.incarnation,
    digest,
    isCurrent: () =>
      captured.isCurrent() &&
      computePluginContentDigest(
        dirname(packageRoot),
        basename(packageRoot),
      ) === digest,
  };
  const granted = () =>
    hasGrant(
      deps.projectHomeDir,
      id,
      'providers.register',
      undefined,
      artifact,
    );
  const ready = () => {
    try {
      return (
        deps.packageMcpJournal!.admissionOpen(captured.installation!) &&
        artifact.isCurrent() &&
        granted()
      );
    } catch {
      return false;
    }
  };
  return {
    packageRoot,
    artifact,
    visibility: {
      ready,
      permits(view) {
        try {
          return (
            pluginActivationProviderReadViewCurrent(view) &&
            (ready() ||
              (!!permit &&
                pluginActivationProviderViewPermit(
                  view,
                  deps.packageMcpJournal!,
                  id,
                ) === permit &&
                artifact.isCurrent() &&
                granted()))
          );
        } catch {
          return false;
        }
      },
    },
  };
}

function registerInstalledPluginActivation(
  deps: PluginInstallTransactionDeps,
  pluginDir: string,
  manifest: PluginManifest,
  selectedRevision: PluginInstallationRevision,
  intent: 'install' | 'compensation' = 'install',
) {
  const pluginName = selectedRevision.installation;
  const journal = deps.packageMcpJournal;
  const observed = journal?.currentInstallation(pluginName);
  if (
    !journal ||
    !deps.activationSession ||
    observed?.state !== 'observed' ||
    observed.installation.incarnation !== selectedRevision.generation ||
    observed.installation.journalId !== selectedRevision.scope
  )
    throw new Error('Plugin activation selection is unavailable');
  return registerPluginActivation(
    deps.activationSession,
    journal,
    observed.installation,
    async (recordedPlan) => {
      if (recordedPlan.registryAcquisition) {
        const current = await deps.registryTrustPolicyAuthority?.current();
        if (
          !current ||
          current.scope !== recordedPlan.registryAcquisition.policyScope ||
          current.epoch !== recordedPlan.registryAcquisition.policyEpoch ||
          current.identity.fingerprint !==
            recordedPlan.registryAcquisition.policyFingerprint
        )
          throw new RegistryAcquisitionRefused();
      }
      if (
        computePluginContentDigest(dirname(pluginDir), basename(pluginDir)) !==
        selectedRevision.artifact.digest
      )
        throw new Error('Plugin activation artifact changed');
      if (
        manifest.entrypoint &&
        !existsSync(join(pluginDir, 'dist', 'bundle.js'))
      )
        throw new Error('Plugin activation bundle is missing');
      for (const agent of recordedPlan.agents) {
        const directory = join(deps.agentsDir, agent.slug);
        if (pluginAgentOwner(directory) !== pluginName)
          throw new Error(
            `Plugin activation Agent '${agent.slug}' ownership is unavailable`,
          );
        const marker = JSON.parse(
          readFileSync(join(directory, PLUGIN_AGENT_OWNER_FILE), 'utf8'),
        );
        if (marker.generation !== selectedRevision.generation)
          throw new Error(
            `Plugin activation Agent '${agent.slug}' generation changed`,
          );
        const spec = JSON.parse(
          readFileSync(join(directory, 'agent.json'), 'utf8'),
        );
        if (typeof spec.name !== 'string' || typeof spec.prompt !== 'string')
          throw new Error(
            `Plugin activation Agent '${agent.slug}' definition is unavailable`,
          );
        const declaration = manifest.agents?.find(
          (candidate) => candidate.slug === agent.slug,
        );
        if (!declaration)
          throw new Error('Plugin activation Agent declaration changed');
        const sourceDefinition = resolvePluginAgentDefinitionSource(
          pluginDir,
          declaration,
        );
        const expectedSpec = JSON.parse(
          readFileSync(sourceDefinition.manifest, 'utf8'),
        );
        // Project association has a separate owner; all other
        // definition fields must still match the selected artifact.
        delete expectedSpec.project;
        delete spec.project;
        if (!isDeepStrictEqual(expectedSpec, spec))
          throw new Error(
            `Plugin activation Agent '${agent.slug}' content changed`,
          );
      }
    },
    intent,
  );
}

function ownershipPackageRoot(
  pluginsDir: string,
  id: string,
  journal?: PackageMcpAdmissionJournal,
  activationSession?: PluginActivationSession,
): string | null {
  if (journal) {
    const permit = pluginActivationSessionPermit(
      activationSession,
      journal,
      id,
    );
    const captured = permit
      ? captureLocalPluginActivation(pluginsDir, journal, permit)
      : captureLocalPluginInstallation(pluginsDir, journal, id);
    if (!captured) return null;
    if (!captured.isCurrent())
      throw new Error(`Plugin '${id}' installation is unavailable`);
    return captured.root.packageRoot;
  }
  const path = join(pluginsDir, id);
  if (!existsSync(path)) return null;
  const status = lstatSync(path);
  if (!status.isDirectory() || status.isSymbolicLink())
    throw new Error(
      'Managed plugin ownership requires its installation journal',
    );
  return path;
}

function ownershipContentDigest(
  pluginsDir: string,
  id: string,
  journal?: PackageMcpAdmissionJournal,
  activationSession?: PluginActivationSession,
): string | null {
  const root = ownershipPackageRoot(pluginsDir, id, journal, activationSession);
  return root
    ? computePluginContentDigest(dirname(root), basename(root))
    : null;
}

function ownershipPluginNames(
  pluginsDir: string,
  journal?: PackageMcpAdmissionJournal,
): string[] {
  const names = new Set(
    readdirSync(pluginsDir, { withFileTypes: true })
      .filter(
        (entry) =>
          !entry.name.startsWith('.') &&
          (entry.isDirectory() || entry.isSymbolicLink()),
      )
      .map((entry) => entry.name),
  );
  if (journal) {
    const selected = journal.selectedInstallations();
    if (selected.state !== 'observed')
      throw new Error('Plugin ownership inventory is unavailable');
    for (const item of selected.installations) names.add(item.pluginId);
  }
  return [...names];
}

function pluginHasDependencyLifecycle(manifest: PluginManifest): boolean {
  return Boolean(manifest.providers?.length || manifest.settings?.length);
}

function assertDependencyProviderSlotsAvailable(
  pluginsDir: string,
  dependencyId: string,
  manifest: PluginManifest,
  stagedParent: PluginManifest,
  journal?: PackageMcpAdmissionJournal,
): void {
  for (const provider of manifest.providers ?? []) {
    if (PROVIDER_TYPE_META[provider.type] === 'additive') continue;
    if (
      (stagedParent.providers ?? []).some(
        (candidate) =>
          candidate.type === provider.type &&
          (candidate.layout ?? null) === (provider.layout ?? null),
      )
    ) {
      throw new Error(
        `Plugin dependency '${dependencyId}' provider '${provider.type}' collides with staged plugin '${stagedParent.name}'`,
      );
    }
    for (const name of ownershipPluginNames(pluginsDir, journal)) {
      if (
        name === dependencyId ||
        name === stagedParent.name ||
        name.startsWith('.preview-')
      ) {
        continue;
      }
      const manifestPath = join(
        ownershipPackageRoot(pluginsDir, name, journal) ??
          join(pluginsDir, name),
        'plugin.json',
      );
      if (!existsSync(manifestPath)) continue;
      try {
        const installed = readPluginManifestFileSync(manifestPath);
        const collision = (installed.providers ?? []).find(
          (candidate) =>
            candidate.type === provider.type &&
            (candidate.layout ?? null) === (provider.layout ?? null),
        );
        if (collision) {
          throw new Error(
            `Plugin dependency '${dependencyId}' provider '${provider.type}' collides with plugin '${installed.name}'`,
          );
        }
      } catch (error) {
        if (
          errorMessage(error).includes(`Plugin dependency '${dependencyId}'`)
        ) {
          throw error;
        }
        throw new Error(
          `Plugin dependency '${dependencyId}' provider collision check could not read installed plugin '${name}'`,
          { cause: error },
        );
      }
    }
  }
}

function deriveDependencyOwnership(
  pluginsDir: string,
  createdPluginTrees: ReadonlySet<string>,
  retained: readonly PluginDependencyOwnershipEntry[] = [],
  declaredDependencyIds?: ReadonlySet<string>,
  journal?: PackageMcpAdmissionJournal,
  createdGenerations?: ReadonlyMap<string, string>,
  activationSession?: PluginActivationSession,
): PluginDependencyOwnershipEntry[] {
  const entries = new Map(
    retained
      .filter(
        (entry) =>
          !declaredDependencyIds || declaredDependencyIds.has(entry.id),
      )
      .map((entry) => [entry.id, entry]),
  );
  for (const id of createdPluginTrees) {
    const contentDigest = ownershipContentDigest(
      pluginsDir,
      id,
      journal,
      activationSession,
    );
    if (!contentDigest) {
      throw new Error(
        `Plugin dependency '${id}' could not be recorded after installation`,
      );
    }
    const generation = createdGenerations?.get(id);
    if (generation) {
      const current = journal?.currentInstallation(id);
      if (
        current?.state !== 'observed' ||
        current.installation.incarnation !== generation
      )
        throw new Error(
          `Plugin dependency '${id}' changed before creator custody was recorded`,
        );
    }
    entries.set(id, {
      id,
      contentDigest,
      ...(generation ? { generation } : {}),
    });
  }
  return [...entries.values()];
}

function installedDependencyConsumers(
  pluginsDir: string,
  removedPluginName: string,
  dependencyId: string,
  journal?: PackageMcpAdmissionJournal,
): { verified: string[]; uncertain: boolean } {
  const transitivelyDependsOn = (
    manifest: PluginManifest,
    visiting: Set<string>,
  ): boolean | 'unknown' => {
    let unknown = false;
    for (const dependency of manifest.dependencies ?? []) {
      if (dependency.id === dependencyId) return true;
      if (visiting.has(dependency.id)) continue;
      visiting.add(dependency.id);
      try {
        assertPluginNameSegment(dependency.id);
        const manifestPath = join(
          ownershipPackageRoot(pluginsDir, dependency.id, journal) ??
            join(pluginsDir, dependency.id),
          'plugin.json',
        );
        if (!existsSync(manifestPath)) {
          unknown = true;
          continue;
        }
        const result = transitivelyDependsOn(
          readPluginManifestFileSync(manifestPath),
          visiting,
        );
        if (result === true) return true;
        if (result === 'unknown') unknown = true;
      } catch {
        unknown = true;
      }
    }
    return unknown ? 'unknown' : false;
  };
  const verified: string[] = [];
  let uncertain = false;
  for (const name of ownershipPluginNames(pluginsDir, journal)) {
    if (
      pluginRetiringInPublication(name) ||
      name === removedPluginName ||
      name === dependencyId ||
      name.startsWith('.preview-')
    ) {
      continue;
    }
    try {
      const manifestPath = join(
        ownershipPackageRoot(pluginsDir, name, journal) ??
          join(pluginsDir, name),
        'plugin.json',
      );
      if (!existsSync(manifestPath)) continue;
      assertPluginNameSegment(name);
      const manifest = readPluginManifestFileSync(manifestPath);
      if (manifest.name !== name) {
        uncertain = true;
        continue;
      }
      const result = transitivelyDependsOn(manifest, new Set([manifest.name]));
      if (result === true) verified.push(name);
      else if (result === 'unknown') uncertain = true;
    } catch {
      // If another installed plugin cannot be inspected, deleting a dependency
      // it may reference would turn corruption into destructive guesswork.
      uncertain = true;
    }
  }
  return { verified: verified.sort(), uncertain };
}

/** Ordering comes from edges; authority still comes only from the host entries. */
function ownedDependencyRetirementOrder(
  pluginsDir: string,
  dependencies: readonly PluginDependencyOwnershipEntry[],
  journal?: PackageMcpAdmissionJournal,
): PluginDependencyOwnershipEntry[] {
  const byId = new Map(dependencies.map((entry) => [entry.id, entry]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const ordered: PluginDependencyOwnershipEntry[] = [];
  const visit = (entry: PluginDependencyOwnershipEntry) => {
    if (visited.has(entry.id)) return;
    if (visiting.has(entry.id))
      throw new Error('Owned dependency graph has a cycle; removal refused');
    visiting.add(entry.id);
    if (
      ownershipContentDigest(pluginsDir, entry.id, journal) ===
      entry.contentDigest
    ) {
      const manifest = readPluginManifestFileSync(
        join(
          ownershipPackageRoot(pluginsDir, entry.id, journal) ??
            join(pluginsDir, entry.id),
          'plugin.json',
        ),
      );
      for (const dependency of manifest.dependencies ?? []) {
        const owned = byId.get(dependency.id);
        if (owned) visit(owned);
      }
    }
    visiting.delete(entry.id);
    visited.add(entry.id);
    ordered.push(entry);
  };
  for (const entry of dependencies) visit(entry);
  return ordered.reverse();
}

async function rollbackOwnershipHandoffs(
  handoffs: readonly PluginDependencyOwnershipHandoff[],
): Promise<void> {
  const failures: unknown[] = [];
  for (const handoff of [...handoffs].reverse()) {
    try {
      await handoff.rollback();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0)
    throw new AggregateError(failures, 'Dependency custody rollback failed');
}

function createDependencyLifecycle(options: {
  parentRegistryKey?: string;
  dependencyRegistryKey(id: string): string | undefined;
  grantRevisions: PluginGrantRevisionSnapshot;
  registryTrustPolicyAuthority?: RegistryTrustPolicyAuthority;
  packageMcpJournal?: PackageMcpAdmissionJournal;
  consent: PluginInstallConsent;
  stagedParent: PluginManifest;
  pluginsDir: string;
  projectHomeDir: string;
  logger: Logger;
  reconcileEngineConnections?: (
    plugin: string,
    view?: PluginProviderReadView,
  ) => Promise<void>;
  settleProviderAdapterRetirements?: () => Promise<void>;
}): PluginDependencyLifecycle {
  const approvals = new Map<
    string,
    NonNullable<
      Extract<
        PluginInstallConsent,
        { kind: 'operator-decision' }
      >['dependencyApprovals']
    >[number]
  >();
  if (options.consent.kind === 'operator-decision') {
    for (const approval of options.consent.dependencyApprovals ?? []) {
      if (approvals.has(approval.id)) {
        throw new Error(
          `Plugin dependency '${approval.id}' has duplicate approvals`,
        );
      }
      approvals.set(approval.id, approval);
    }
  }
  const grantSnapshots = new Map<
    string,
    ReturnType<typeof snapshotPluginGrantEntry>
  >();
  const grantScopes = new Map<string, PluginGrantMutationScope>();
  const activated = new Set<string>();

  const rollbackDependency = async (dependencyId: string): Promise<void> => {
    if (!activated.has(dependencyId)) return;
    const failures: unknown[] = [];
    const attempt = async (cleanup: () => Promise<void>): Promise<void> => {
      try {
        await cleanup();
      } catch (error) {
        failures.push(error);
      }
    };
    await attempt(async () => {
      const { replacePluginProvidersForSource } = await import(
        '../../providers/registries/registry.js'
      );
      await replacePluginProvidersForSource(dependencyId, []);
    });
    await attempt(async () => {
      // A prior cleanup pass may already have restored this receipt while
      // another resource failed. Do not replay a closed grant rollback.
      await rollbackOwnedGrants(grantScopes.get(dependencyId));
    });
    await attempt(async () => {
      await options.reconcileEngineConnections?.(dependencyId);
    });
    await attempt(async () => {
      await options.settleProviderAdapterRetirements?.();
    });
    if (failures.length > 0) {
      throw new AggregateError(
        failures,
        `Plugin dependency '${dependencyId}' lifecycle rollback failed`,
      );
    }
    // Keep the claim until every cleanup step settles so a caller can retry a
    // partial rollback without the second attempt becoming a no-op.
    activated.delete(dependencyId);
  };

  return {
    async beforeLegacyMutation({ dependencyId, source }) {
      const selected =
        options.packageMcpJournal?.currentInstallation(dependencyId);
      if (selected?.state === 'unavailable')
        throw new RegistryAcquisitionRefused();
      if (selected?.state === 'observed') {
        const trust = options.packageMcpJournal!.registryAcquisition(
          selected.installation,
        );
        if (trust.state === 'unavailable' || trust.receipt)
          throw new RegistryAcquisitionRefused();
      }
      const policy =
        await options.registryTrustPolicyAuthority?.captureAdmission();
      if (!policy) {
        if (
          (await observeAppConfigFile(options.projectHomeDir))
            ?.registryTrust !== undefined
        )
          throw new RegistryAcquisitionRefused();
        return;
      }
      if (
        policy.configuration?.profiles.some(
          (profile) =>
            profile.registryKey === options.parentRegistryKey &&
            profile.signatures === 'required',
        )
      )
        throw new RegistryAcquisitionRefused();
      let registryKey = options.dependencyRegistryKey(dependencyId);
      if (!source && policy.configuration?.profiles.length) {
        try {
          registryKey = (
            await resolveSinglePluginRegistryProvider(dependencyId, 'acquire')
          ).provider.registryKey;
        } catch (error) {
          if (!errorMessage(error).startsWith('No plugin registry provider'))
            throw error;
        }
      }
      if (
        registryKey &&
        policy.configuration?.profiles.some(
          (profile) => profile.registryKey === registryKey,
        )
      )
        throw new RegistryAcquisitionRefused();
      await policy.assertCurrent();
    },
    validateInstalled({ dependencyId, manifest }) {
      assertDependencyProviderSlotsAvailable(
        options.pluginsDir,
        dependencyId,
        manifest,
        options.stagedParent,
        options.packageMcpJournal,
      );
    },
    validate({ dependencyId, dependencyDir, manifest }) {
      const approval = approvals.get(dependencyId);
      if (!approval) {
        // Provider activation is not the boundary for executing browser code.
        // Prebuilt bundles are served even without a declared entrypoint, and
        // permission declarations also need an explicit preview decision.
        if (
          pluginHasDependencyLifecycle(manifest) ||
          manifest.entrypoint ||
          existsSync(join(dependencyDir, 'dist', 'bundle.js')) ||
          requiredPermissionsForManifest(manifest).length > 0
        ) {
          throw new Error(
            `Plugin dependency '${dependencyId}' has executable or lifecycle contributions but no preview-bound permission approval`,
          );
        }
        // Preserve named declarative dependency installs for older clients.
        // If a client supplied an approval, even a declarative source must
        // match it: dropping its former executable fields cannot drop binding.
        return;
      }
      const basis = derivePluginConsentBasis(dependencyDir, manifest);
      if (!basis) {
        throw new Error(
          `Plugin dependency '${dependencyId}' source could not be read, so it was not installed`,
        );
      }
      assertPluginInstallConsent({
        pluginName: dependencyId,
        consent: {
          kind: 'operator-decision',
          permissions: approval.permissions,
          contentDigest: approval.contentDigest,
          dependencies: approval.dependencies,
        },
        basis,
      });
      if (!pluginHasDependencyLifecycle(manifest)) return;
      assertDependencyProviderSlotsAvailable(
        options.pluginsDir,
        dependencyId,
        manifest,
        options.stagedParent,
        options.packageMcpJournal,
      );
      if (!grantSnapshots.has(dependencyId)) {
        grantSnapshots.set(
          dependencyId,
          snapshotPluginGrantEntry(options.projectHomeDir, dependencyId),
        );
      }
    },
    async activate({ dependencyId, manifest }) {
      if (
        !pluginHasDependencyLifecycle(manifest) ||
        activated.has(dependencyId)
      ) {
        return;
      }
      const approval = approvals.get(dependencyId);
      if (!approval || !grantSnapshots.has(dependencyId)) {
        throw new Error(
          `Plugin dependency '${dependencyId}' was not validated for lifecycle activation`,
        );
      }
      // Activation ownership begins before the first effect. If any later
      // step fails, compensation retains this claim until all derived state
      // (providers, grants, engine connections, and retirements) is settled.
      const scope = createPluginGrantMutationScope(
        options.projectHomeDir,
        dependencyId,
        {
          expectedRevision:
            approval.grantRevision ??
            options.grantRevisions.revisionFor(dependencyId),
        },
      );
      grantScopes.set(dependencyId, scope);
      activated.add(dependencyId);
      try {
        await scope.run(() =>
          processInstallPermissions(
            options.projectHomeDir,
            dependencyId,
            requiredPermissionsForManifest(manifest),
            { consented: approval.permissions },
          ),
        );
        const activeProviders = hasGrant(
          options.projectHomeDir,
          dependencyId,
          'providers.register',
        )
          ? (manifest.providers ?? [])
          : [];
        await loadPluginProviders(
          options.pluginsDir,
          dependencyId,
          { ...manifest, providers: activeProviders },
          options.logger,
          { strict: true },
        );
        await options.reconcileEngineConnections?.(dependencyId);
        await options.settleProviderAdapterRetirements?.();
      } catch (error) {
        try {
          await rollbackDependency(dependencyId);
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            `Plugin dependency '${dependencyId}' activation and rollback both failed`,
          );
        }
        throw error;
      }
    },
    rollback: rollbackDependency,
    commit: () => {
      for (const [id, scope] of grantScopes)
        if (activated.has(id)) scope.commit();
    },
  };
}

async function removeOwnedDependencyLifecycles(options: {
  managedDeps?: PluginInstallTransactionDeps;
  dependencies: readonly PluginDependencyOwnershipEntry[];
  removedPluginName: string;
  pluginsDir: string;
  projectHomeDir: string;
  backupRoot: string;
  logger: Logger;
  reconcileEngineConnections?: (
    plugin: string,
    view?: PluginProviderReadView,
  ) => Promise<void>;
  settleProviderAdapterRetirements?: () => Promise<void>;
  ownershipHandoffs: PluginDependencyOwnershipHandoff[];
}): Promise<RemovedDependencyBackup[]> {
  const removed: RemovedDependencyBackup[] = [];
  try {
    for (const dependency of ownedDependencyRetirementOrder(
      options.pluginsDir,
      options.dependencies,
      options.managedDeps?.packageMcpJournal,
    )) {
      const dependencyDir =
        ownershipPackageRoot(
          options.pluginsDir,
          dependency.id,
          options.managedDeps?.packageMcpJournal,
        ) ?? join(options.pluginsDir, dependency.id);
      if (!existsSync(dependencyDir)) continue;
      assertPathInside(
        realpathSync.native(options.pluginsDir),
        realpathSync.native(dependencyDir),
        'Owned plugin dependency target',
      );
      await withPluginContentLock(
        options.pluginsDir,
        dependency.id,
        async () => {
          if (!existsSync(dependencyDir)) return;
          if (
            ownershipContentDigest(
              options.pluginsDir,
              dependency.id,
              options.managedDeps?.packageMcpJournal,
            ) !== dependency.contentDigest
          ) {
            options.logger.warn(
              'Preserved plugin dependency because its installed content no longer matches the creating install',
              { plugin: dependency.id },
            );
            return;
          }
          const managed = options.managedDeps?.packageMcpJournal
            ? captureLocalPluginInstallation(
                options.pluginsDir,
                options.managedDeps.packageMcpJournal,
                dependency.id,
              )
            : null;
          if (
            managed?.installation
              ? dependency.generation !== managed.installation.incarnation
              : dependency.generation !== undefined
          ) {
            options.logger.warn(
              'Preserved dependency because its admission generation no longer belongs to this creator',
              { plugin: dependency.id },
            );
            return;
          }
          const consumers = installedDependencyConsumers(
            options.pluginsDir,
            options.removedPluginName,
            dependency.id,
            options.managedDeps?.packageMcpJournal,
          );
          if (consumers.verified.length > 0 || consumers.uncertain) {
            for (const recipient of consumers.verified) {
              const handedOff = await withPluginContentLock(
                options.pluginsDir,
                recipient,
                async () => {
                  const recipientDirectory = ownershipPackageRoot(
                    options.pluginsDir,
                    recipient,
                    options.managedDeps?.packageMcpJournal,
                  );
                  if (!recipientDirectory) return false;
                  const recipientStatus = lstatSync(recipientDirectory);
                  if (
                    !recipientStatus.isDirectory() ||
                    recipientStatus.isSymbolicLink()
                  )
                    throw new Error(
                      'Dependency cleanup recipient must be an installed directory',
                    );
                  assertPathInside(
                    realpathSync.native(options.pluginsDir),
                    realpathSync.native(recipientDirectory),
                    'Dependency cleanup recipient',
                  );
                  // Revalidate while the recipient's update/removal guard is
                  // held, not against the earlier inventory snapshot.
                  if (
                    !installedDependencyConsumers(
                      options.pluginsDir,
                      options.removedPluginName,
                      dependency.id,
                      options.managedDeps?.packageMcpJournal,
                    ).verified.includes(recipient)
                  )
                    return false;
                  const recipientDigest = ownershipContentDigest(
                    options.pluginsDir,
                    recipient,
                    options.managedDeps?.packageMcpJournal,
                  );
                  if (!recipientDigest) return false;
                  const dependencyArtifact = options.managedDeps
                    ? captureManagedPluginPermission(
                        options.managedDeps,
                        dependency.id,
                      )?.artifact
                    : undefined;
                  const recipientArtifact = options.managedDeps
                    ? captureManagedPluginPermission(
                        options.managedDeps,
                        recipient,
                      )?.artifact
                    : undefined;
                  const outcome = await copyPluginDependencyOwnership(
                    options.projectHomeDir,
                    options.removedPluginName,
                    recipient,
                    dependency,
                    recipientDigest,
                    dependencyArtifact || recipientArtifact
                      ? {
                          dependency: dependencyArtifact,
                          recipient: recipientArtifact,
                        }
                      : undefined,
                  );
                  if (outcome.kind === 'ineligible') return false;
                  if (outcome.kind === 'copied')
                    options.ownershipHandoffs.push(outcome.handoff);
                  return true;
                },
              );
              if (handedOff) {
                options.logger.info(
                  'Handed shared dependency cleanup custody to a surviving plugin',
                  { plugin: dependency.id, recipient },
                );
                return;
              }
            }
            throw new Error(
              `Plugin dependency '${dependency.id}' has no verifiable surviving cleanup owner; removal refused`,
            );
          }
          if (managed?.installation) {
            const manifest = readPluginManifestFileSync(
              join(managed.root.packageRoot, 'plugin.json'),
            );
            const backupDir = join(
              options.backupRoot,
              'managed-dependencies',
              dependency.id,
            );
            let commit: (() => void) | undefined;
            let restoreManaged:
              | (() => Promise<PluginInstallationRevision | null>)
              | undefined;
            const grantSnapshot = snapshotPluginGrantEntry(
              options.projectHomeDir,
              dependency.id,
            );
            const dependencyRemoval = await uninstallInstalledPlugin(
              dependency.id,
              options.managedDeps!,
              {
                root: backupDir,
                capture: (compensate, finish) => {
                  restoreManaged = compensate;
                  commit = finish;
                },
              },
            );
            if (!restoreManaged)
              throw new Error(
                'Managed dependency withdrawal did not retain transaction recovery',
              );
            removed.push({
              entry: dependency,
              manifest,
              grantSnapshot,
              restoreManaged,
              commit,
              // The nested uninstall captured inside the dependency's own
              // content lock; its summary rides up to the parent response.
              commandEffects: pluginCommandEffectFields({ kind: 'none' }, [
                dependencyRemoval,
              ]),
            });
            return;
          }
          if (
            readPluginDependencyOwnership(options.projectHomeDir, dependency.id)
              .length > 0
          ) {
            throw new Error(
              `Plugin dependency '${dependency.id}' owns further cleanup authority; remove it directly before its parent`,
            );
          }
          const manifest = await readPluginManifestFile(
            join(dependencyDir, 'plugin.json'),
          );
          const grantSnapshot = snapshotPluginGrantEntry(
            options.projectHomeDir,
            dependency.id,
          );
          const grantScope = createPluginGrantMutationScope(
            options.projectHomeDir,
            dependency.id,
            {
              expectedRevision: publicationGrantRevisions(() =>
                observePluginGrantRevisions(options.projectHomeDir),
              ).revisionFor(dependency.id),
            },
          );
          // Its Agents and integrations are no part of this removal.
          const change = openPluginFolderChange(
            options.pluginsDir,
            dependency.id,
          );
          const undoDependency = () => {
            undoPluginFolderChange(options.pluginsDir, change, {
              firstInstall: false,
            });
            endPluginFolderChange(options.pluginsDir, change);
          };
          const backup: RemovedDependencyBackup = {
            undoFolder: undoDependency,
            entry: dependency,
            manifest,
            grantSnapshot,
            grantScope,
            commit: () => {
              completePluginFolder(change, 'deleting');
              endPluginFolderChange(options.pluginsDir, change);
              grantScope.commit();
            },
          };
          const { replacePluginProvidersForSource } = await import(
            '../../providers/registries/registry.js'
          );
          try {
            await replacePluginProvidersForSource(dependency.id, []);
            await grantScope.run(() =>
              revokeAllGrants(options.projectHomeDir, dependency.id),
            );
            withdrawPluginFolder(options.pluginsDir, change);
            forgetPluginContentDigest(options.pluginsDir, dependency.id);
            await removePluginHostRecord(options.projectHomeDir, dependency.id);
            // LP-W (dependency removal): inside this dependency's content lock,
            // after its tree and grants are gone. Never vetoes the removal.
            backup.commandEffects = pluginCommandEffectFields(
              await withdrawPluginCommandEffects(options.projectHomeDir, {
                pluginId: dependency.id,
                cause: 'removal',
                captures: () => true,
              }),
            );
            forgetRegistryInstallsForPlugin(
              options.projectHomeDir,
              dependency.id,
            );
            await options.reconcileEngineConnections?.(dependency.id);
            await options.settleProviderAdapterRetirements?.();
            removed.push(backup);
          } catch (error) {
            try {
              undoDependency();
              await rollbackOwnedGrants(grantScope);
              await recordPluginDependencyOwnership(
                options.projectHomeDir,
                dependency.id,
                grantSnapshot?.installAuthority?.ownedDependencies ?? [],
              );
              await loadPluginProviders(
                options.pluginsDir,
                dependency.id,
                hasGrant(
                  options.projectHomeDir,
                  dependency.id,
                  'providers.register',
                )
                  ? manifest
                  : { ...manifest, providers: [] },
                options.logger,
                { strict: true },
              );
              await options.reconcileEngineConnections?.(dependency.id);
              await options.settleProviderAdapterRetirements?.();
            } catch (rollbackError) {
              throw new AggregateError(
                [error, rollbackError],
                `Plugin dependency '${dependency.id}' removal and rollback both failed`,
              );
            }
            throw error;
          }
        },
      );
    }
  } catch (error) {
    try {
      await restoreRemovedDependencyLifecycles({
        backups: removed,
        pluginsDir: options.pluginsDir,
        projectHomeDir: options.projectHomeDir,
        logger: options.logger,
        reconcileEngineConnections: options.reconcileEngineConnections,
        settleProviderAdapterRetirements:
          options.settleProviderAdapterRetirements,
      });
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        'Plugin dependency removal and rollback both failed',
      );
    }
    throw error;
  }
  return removed;
}

async function restoreRemovedDependencyLifecycles(options: {
  backups: readonly RemovedDependencyBackup[];
  activationParent?: NonNullable<PluginActivationPlan['parent']>;
  pluginsDir: string;
  projectHomeDir: string;
  logger: Logger;
  reconcileEngineConnections?: (
    plugin: string,
    view?: PluginProviderReadView,
  ) => Promise<void>;
  settleProviderAdapterRetirements?: () => Promise<void>;
}): Promise<void> {
  for (const backup of [...options.backups].reverse()) {
    await withPluginContentLock(
      options.pluginsDir,
      backup.entry.id,
      async () => {
        if (backup.restoreManaged) {
          backup.restoredInstallation =
            (await backup.restoreManaged(options.activationParent)) ??
            undefined;
          return;
        }
        const dependencyDir = join(options.pluginsDir, backup.entry.id);
        if (existsSync(dependencyDir)) {
          const digest = computePluginContentDigest(
            options.pluginsDir,
            backup.entry.id,
          );
          if (digest !== backup.entry.contentDigest) {
            throw new Error(
              `Plugin dependency '${backup.entry.id}' changed before uninstall rollback`,
            );
          }
        } else {
          backup.undoFolder?.();
        }
        forgetPluginContentDigest(options.pluginsDir, backup.entry.id);
        await rollbackOwnedGrants(backup.grantScope);
        await recordPluginDependencyOwnership(
          options.projectHomeDir,
          backup.entry.id,
          backup.grantSnapshot?.installAuthority?.ownedDependencies ?? [],
        );
        await loadPluginProviders(
          options.pluginsDir,
          backup.entry.id,
          hasGrant(
            options.projectHomeDir,
            backup.entry.id,
            'providers.register',
          )
            ? backup.manifest
            : { ...backup.manifest, providers: [] },
          options.logger,
          { strict: true },
        );
        await options.reconcileEngineConnections?.(backup.entry.id);
        await options.settleProviderAdapterRetirements?.();
      },
    );
  }
}

async function rebindCompensatedDependencyOwnership(
  deps: PluginInstallTransactionDeps,
  plugin: string,
  backups: readonly RemovedDependencyBackup[],
): Promise<void> {
  const prior = readPluginDependencyOwnership(deps.projectHomeDir, plugin);
  let changed = false;
  const rebound = prior.map((entry) => {
    const backup = backups.find(
      (item) =>
        item.entry.id === entry.id &&
        item.entry.contentDigest === entry.contentDigest &&
        item.entry.generation === entry.generation,
    );
    const restored = backup?.restoredInstallation;
    if (!restored) return entry;
    const current = deps.packageMcpJournal?.currentInstallation(entry.id);
    if (
      current?.state !== 'observed' ||
      current.installation.incarnation !== restored.generation ||
      current.installation.contentDigest !== entry.contentDigest
    )
      throw new Error(
        `Compensated dependency '${entry.id}' changed before creator custody could be restored`,
      );
    changed = true;
    return { ...entry, generation: restored.generation };
  });
  if (changed)
    await recordPluginDependencyOwnership(
      deps.projectHomeDir,
      plugin,
      rebound,
      captureManagedPluginPermission(deps, plugin)?.artifact,
    );
}

function backupProjectFile(
  projectHomeDir: string,
  relativePath: readonly string[],
  backupRoot: string,
): void {
  const source = join(projectHomeDir, ...relativePath);
  assertPathInside(projectHomeDir, source, 'Project file backup source');
  const target = join(backupRoot, 'project-files', ...relativePath);
  assertPathInside(backupRoot, target, 'Project file backup target');
  mkdirSync(dirname(target), { recursive: true });
  if (existsSync(source)) {
    cpSync(source, target);
  } else {
    writeFileSync(`${target}.missing`, '');
  }
}

function restoreProjectFile(
  projectHomeDir: string,
  relativePath: readonly string[],
  backupRoot: string,
): void {
  const target = join(projectHomeDir, ...relativePath);
  assertPathInside(projectHomeDir, target, 'Project file restore target');
  const source = join(backupRoot, 'project-files', ...relativePath);
  assertPathInside(backupRoot, source, 'Project file restore source');
  if (existsSync(`${source}.missing`)) {
    rmSync(target, { force: true });
    return;
  }
  if (!existsSync(source)) return;
  mkdirSync(dirname(target), { recursive: true });
  cpSync(source, target);
}

export function backupPluginDurableState(
  projectHomeDir: string,
  backupRoot: string,
  pluginName: string,
): void {
  backupProjectFile(projectHomeDir, REGISTRY_INSTALLS_PATH, backupRoot);
  // Throws the typed grants-unavailable error when the store is corrupt: an
  // install/uninstall must not begin against a consent store it cannot read.
  const entry = snapshotPluginGrantEntry(projectHomeDir, pluginName);
  const snapshotPath = join(backupRoot, ...PLUGIN_GRANTS_ENTRY_SNAPSHOT);
  assertPathInside(backupRoot, snapshotPath, 'Plugin grants snapshot target');
  mkdirSync(dirname(snapshotPath), { recursive: true });
  writeFileSync(snapshotPath, JSON.stringify({ pluginName, entry }, null, 2));
}

export async function restorePluginDurableState(
  projectHomeDir: string,
  backupRoot: string,
  artifact?: CapturedPluginPermissionArtifact,
): Promise<void> {
  restoreProjectFile(projectHomeDir, REGISTRY_INSTALLS_PATH, backupRoot);
  const snapshotPath = join(backupRoot, ...PLUGIN_GRANTS_ENTRY_SNAPSHOT);
  assertPathInside(backupRoot, snapshotPath, 'Plugin grants snapshot source');
  if (!existsSync(snapshotPath)) return;
  const parsed: unknown = JSON.parse(readFileSync(snapshotPath, 'utf-8'));
  const snapshot = parsed as { pluginName?: unknown; entry?: unknown };
  // archive#4288: the snapshot carries the grant RECORD (permissions plus the
  // content digest they were granted against), so the validation is shape-
  // checked here too — a rollback that restored permissions without their
  // digest would leave the entry reading `unverified` for a tree that was
  // never actually re-consented.
  const entry = snapshot.entry as
    | {
        permissions?: unknown;
        contentDigest?: unknown;
        installAuthority?: unknown;
      }
    | null
    | undefined;
  const installAuthority =
    entry && typeof entry === 'object'
      ? (entry.installAuthority as
          | {
              version?: unknown;
              installedDigest?: unknown;
              ownedDependencies?: unknown;
            }
          | undefined)
      : undefined;
  const installAuthorityValid =
    installAuthority === undefined ||
    isPluginInstallAuthorityRecord(installAuthority);
  if (
    typeof snapshot.pluginName !== 'string' ||
    snapshot.pluginName.length === 0 ||
    !(
      entry === null ||
      (typeof entry === 'object' &&
        entry !== null &&
        Array.isArray(entry.permissions) &&
        entry.permissions.every((value) => typeof value === 'string') &&
        installAuthorityValid &&
        (installAuthority === undefined ||
          typeof entry.contentDigest === 'string') &&
        (entry.contentDigest === null ||
          (typeof entry.contentDigest === 'string' &&
            entry.contentDigest.length > 0)))
    )
  ) {
    // Loud into the rollback error aggregation — never a raw-copy fallback.
    throw new Error('Plugin grants rollback snapshot is malformed');
  }
  await recordPluginDependencyOwnership(
    projectHomeDir,
    snapshot.pluginName,
    (installAuthority as PluginInstallAuthorityRecord | undefined)
      ?.ownedDependencies ?? [],
    artifact,
  );
}

function assertPluginAgentOwned(agentDir: string, pluginName: string): void {
  const owner = pluginAgentOwner(agentDir);
  if (owner !== pluginName) {
    throw new Error(
      `Agent '${basename(agentDir)}' is already owned by ${owner ? `plugin '${owner}'` : 'a custom Agent'}; plugin '${pluginName}' cannot replace it.`,
    );
  }
}

/** With retained versions, the mark must also name one of this plugin's. */
function ownsAgentDefinition(
  agentDir: string,
  pluginName: string,
  generations: readonly string[] | undefined,
): boolean {
  if (!generations) return pluginAgentOwner(agentDir) === pluginName;
  const binding = pluginAgentInstallationBinding(agentDir);
  return (
    binding?.plugin === pluginName &&
    generations.includes(binding.generation ?? '')
  );
}

/**
 * Takes an Agent's definition away and leaves the person's chats with it where
 * they are: the plugin brought the Agent, not the chats. The definition goes
 * first and the owner marker last, so an attempt that ends partway leaves
 * something the next one recognises as this plugin's. The chats' own folder is
 * never touched, because a chat may be writing in it right now.
 */
function removePluginAgentDefinition(
  agentDir: string,
  pluginName: string,
): void {
  writeFileSync(
    join(agentDir, KEPT_AGENT_CHATS_FILE),
    JSON.stringify({ plugin: pluginName }, null, 2),
    { encoding: 'utf-8', mode: 0o600 },
  );
  rmSync(join(agentDir, 'agent.json'), { force: true });
  for (const entry of readdirSync(agentDir, { withFileTypes: true }))
    if (
      !(entry.name === AGENT_CHATS_DIR && entry.isDirectory()) &&
      entry.name !== KEPT_AGENT_CHATS_FILE &&
      entry.name !== PLUGIN_AGENT_OWNER_FILE
    )
      rmSync(join(agentDir, entry.name), { recursive: true, force: true });
  rmSync(join(agentDir, PLUGIN_AGENT_OWNER_FILE), { force: true });
}

/**
 * Whether an Agent folder may take this plugin's definition although it is
 * there: it holds this plugin's own definition, an unfinished one, or chats
 * kept from this plugin. Another plugin that brings an Agent with the same id
 * must not get to read those chats.
 *
 * `unowned` is for chats nobody can be named for: they are put aside.
 */
function admitAgentFolder(
  targetDir: string,
  slug: string,
  pluginName: string,
  generations: readonly string[] | undefined,
): 'own' | 'unowned' {
  if (
    ownsAgentDefinition(targetDir, pluginName, generations) ||
    (!existsSync(join(targetDir, 'agent.json')) &&
      pluginAgentOwner(targetDir) === pluginName)
  )
    return 'own';
  const kept = keptPluginAgentChats(targetDir);
  if (!kept)
    throw new Error(
      `Agent '${slug}' already exists; plugin '${pluginName}' must contribute a globally unique clean Agent ID.`,
    );
  if (!kept.chats || kept.plugin === pluginName) return 'own';
  if (kept.plugin)
    throw new Error(
      `'${pluginName}' brings an Agent with the ID '${slug}'. Chats with that Agent of the plugin '${kept.plugin}' are still on this Station, and '${pluginName}' must not read them. Install it without this Agent, or ask its author for another Agent ID.`,
    );
  return 'unowned';
}

/**
 * Moves chats without a known owner out of every Agent's reach, unchanged. A
 * Station from before `KEPT_AGENT_CHATS_FILE` could leave such chats, and no
 * one can delete a chat, so refusing here would refuse for good.
 */
function setUnownedChatsAside(
  agentsDir: string,
  targetDir: string,
  slug: string,
  logger?: Logger,
): void {
  const aside = join(agentsDir, SET_ASIDE_AGENT_CHATS_DIR);
  mkdirSync(aside, { recursive: true, mode: 0o700 });
  const name = `${slug}-${randomUUID()}`;
  renameSync(targetDir, join(aside, name));
  logger?.warn('Chats without a known plugin were put aside for a new Agent', {
    agent: slug,
    aside: name,
  });
}

/**
 * Puts a prepared definition into the folder that is already there, beside its
 * chats. An earlier `agent.json` stays until the new one takes its place in one
 * step: which Project a person gave this Agent is written nowhere else.
 */
function publishIntoAgentFolder(stagedDir: string, targetDir: string): void {
  const incoming = readdirSync(stagedDir).filter(
    (name) => name !== AGENT_CHATS_DIR,
  );
  const move = (name: string) => {
    const target = join(targetDir, name);
    if (lstatSync(target, { throwIfNoEntry: false })?.isFile() !== true)
      rmSync(target, { recursive: true, force: true });
    renameFileSyncRetrying(join(stagedDir, name), target);
  };
  // Whose folder this is first, and what makes it an Agent last.
  move(PLUGIN_AGENT_OWNER_FILE);
  rmSync(join(targetDir, KEPT_AGENT_CHATS_FILE), { force: true });
  for (const name of incoming)
    if (name !== PLUGIN_AGENT_OWNER_FILE && name !== 'agent.json') move(name);
  move('agent.json');
  for (const name of readdirSync(targetDir))
    if (name !== AGENT_CHATS_DIR && !incoming.includes(name))
      rmSync(join(targetDir, name), { recursive: true, force: true });
}

/**
 * What a removal or replacement takes away: every Agent Station's own record
 * gives to this plugin, also one an altered or damaged manifest leaves out.
 */
function withOwnedAgents(
  agentsDir: string,
  pluginName: string,
  manifest: PluginManifest,
): PluginManifest {
  const declared = new Set((manifest.agents ?? []).map((agent) => agent.slug));
  const left = agentSlugsOwnedBy(agentsDir, pluginName).filter(
    (slug) => !declared.has(slug),
  );
  return left.length === 0
    ? manifest
    : {
        ...manifest,
        agents: [
          ...(manifest.agents ?? []),
          ...left.map((slug) => ({ slug, source: '' })),
        ],
      };
}

async function removePluginAgentDefinitions(
  agentsDir: string,
  projectHomeDir: string,
  pluginName: string,
  manifest: PluginManifest,
  ownedGenerations?: readonly string[],
): Promise<void> {
  for (const agent of manifest.agents ?? []) {
    let agentDir: string;
    try {
      assertPluginNameSegment(pluginName);
      assertPluginNameSegment(agent.slug);
      agentId(agent.slug);
      agentDir = join(agentsDir, agent.slug);
      assertPathInside(agentsDir, agentDir, 'Plugin agent target');
    } catch {
      continue;
    }
    const releaseIdentity =
      await acquireAgentIdentityMutationLockAtHome(projectHomeDir);
    try {
      if (existsSync(agentDir)) {
        if (
          ownedGenerations &&
          !ownsAgentDefinition(agentDir, pluginName, ownedGenerations)
        )
          continue;
        // Removed before, by an attempt that did not finish the rest.
        if (keptPluginAgentChats(agentDir)) continue;
        assertPluginAgentOwned(agentDir, pluginName);
        removePluginAgentDefinition(agentDir, pluginName);
      }
    } finally {
      await releaseIdentity();
    }
  }
}

/**
 * §3.3 ownership preservation across plugin sync (archive#1004 review
 * HIGH-1): a plugin's own `agent.json` almost never authors `project` — it
 * is a scope a HUMAN assigns after install, not something the plugin author
 * knows about. `synchronizePluginAgentDefinitions` copies the definition raw
 * on every sync, which would otherwise silently clear that assignment on every
 * plugin update. Captured before anything is replaced or removed, keyed by
 * slug.
 */
export function capturePersistedAgentOwnership(
  agentsDir: string,
  pluginName: string,
  manifest: PluginManifest,
): Map<string, string | undefined> {
  const persisted = new Map<string, string | undefined>();
  for (const agent of manifest.agents ?? []) {
    let targetDir: string;
    try {
      assertPluginNameSegment(pluginName);
      assertPluginNameSegment(agent.slug);
      agentId(agent.slug);
      targetDir = join(agentsDir, agent.slug);
      assertPathInside(agentsDir, targetDir, 'Plugin agent target');
    } catch {
      continue;
    }
    if (pluginAgentOwner(targetDir) !== pluginName) continue;
    const existingManifestPath = join(targetDir, 'agent.json');
    if (!existsSync(existingManifestPath)) continue;
    try {
      const existing = JSON.parse(
        readFileSync(existingManifestPath, 'utf-8'),
      ) as { project?: unknown };
      persisted.set(
        agent.slug,
        typeof existing.project === 'string' ? existing.project : undefined,
      );
    } catch {
      // Unreadable/corrupt — nothing safe to carry forward; treated the
      // same as "no persisted value" below.
    }
  }
  return persisted;
}

/**
 * Reconciles the freshly-copied `agent.json`'s `project` field against the
 * ownership rules (archive#1004 review HIGH-1): an incoming definition that
 * explicitly declares its OWN valid owner wins; an incoming definition that
 * declares an unknown owner has it stripped (with a warn) — plugins cannot
 * mint orphans; an incoming definition that declares nothing carries
 * forward whatever was already persisted (preserving an orphan's state too,
 * matching the loader's own never-rewrite discipline). Reuses
 * `owningProjectExists` — the exact same existence check `saveAgentConfig`
 * applies — rather than duplicating it.
 */
function reconcilePluginAgentOwnership(options: {
  targetDir: string;
  projectHomeDir: string;
  pluginName: string;
  agentSlug: string;
  persistedProject: string | undefined;
  logger?: Logger;
}): void {
  const agentManifestPath = join(options.targetDir, 'agent.json');
  let spec: Record<string, unknown>;
  try {
    spec = JSON.parse(readFileSync(agentManifestPath, 'utf-8'));
  } catch {
    return;
  }
  const rawProject = spec.project;
  // A present-but-non-string `project` (e.g. authored/generated with a
  // numeric or object value) must never survive the copy — the persisted
  // spec always has to satisfy agent.schema.json's `project: { type:
  // 'string' }`, or the record becomes unloadable (closure review HIGH-1
  // residual a). Treated the same as "unknown owner": stripped, with a
  // warn, rather than silently written back invalid.
  const hasInvalidProjectType =
    rawProject !== undefined && typeof rawProject !== 'string';
  const declaredProject =
    typeof rawProject === 'string' ? rawProject : undefined;

  let resolvedProject: string | undefined;
  if (hasInvalidProjectType) {
    resolvedProject = undefined;
    options.logger?.warn(
      'Plugin agent declares a non-string owning project; installing without ownership',
      {
        plugin: options.pluginName,
        agent: options.agentSlug,
        project: rawProject,
      },
    );
  } else if (declaredProject !== undefined) {
    if (owningProjectExists(options.projectHomeDir, declaredProject)) {
      resolvedProject = declaredProject;
    } else {
      resolvedProject = undefined;
      options.logger?.warn(
        'Plugin agent declares an unknown owning project; installing without ownership',
        {
          plugin: options.pluginName,
          agent: options.agentSlug,
          project: declaredProject,
        },
      );
    }
  } else {
    resolvedProject = options.persistedProject;
  }

  if (!hasInvalidProjectType && resolvedProject === declaredProject) return;
  if (resolvedProject === undefined) {
    delete spec.project;
  } else {
    spec.project = resolvedProject;
  }
  writeFileSync(agentManifestPath, JSON.stringify(spec, null, 2), 'utf-8');
}

/**
 * #5995: give a contributed Agent that names no engine the one chosen at
 * install, recorded as the person's engine choice (#5996) so an update keeps
 * it and the Agents page can change it. Runs under the Agent identity lock,
 * before the definition is published, so its first activation sees it.
 */
function recordPluginAgentInstallEngine(options: {
  stagedDir: string;
  projectHomeDir: string;
  pluginName: string;
  slug: string;
  engineFor: (slug: string) => EngineConnectionId | null | undefined;
}): void {
  let declared: AgentExecutionConfig | undefined;
  try {
    declared = (
      JSON.parse(
        readFileSync(join(options.stagedDir, 'agent.json'), 'utf-8'),
      ) as { execution?: AgentExecutionConfig }
    ).execution;
  } catch {
    return;
  }
  if (declared?.agentConnectionId) return;
  if (
    hasPluginAgentEngineOverride(
      options.projectHomeDir,
      options.slug,
      options.pluginName,
    )
  )
    return;
  const chosen = options.engineFor(options.slug);
  if (chosen === undefined) return;
  writePluginAgentEngineOverride(
    options.projectHomeDir,
    options.slug,
    options.pluginName,
    {
      // A model the author picked for Station's engine means nothing on
      // another engine, so binding one starts from that engine's defaults.
      execution: chosen
        ? { agentConnectionId: chosen }
        : engineSelectionOf(declared),
    },
  );
}

/** The `execution` block a plugin's own Agent definition declares, if any. */
export function readPluginAgentDeclaredExecution(
  pluginDir: string,
  agent: NonNullable<PluginManifest['agents']>[number],
): AgentExecutionConfig | undefined {
  const { manifest } = resolvePluginAgentDefinitionSource(pluginDir, agent);
  return (
    JSON.parse(readFileSync(manifest, 'utf-8')) as {
      execution?: AgentExecutionConfig;
    }
  ).execution;
}

function resolvePluginAgentDefinitionSource(
  pluginDir: string,
  agent: NonNullable<PluginManifest['agents']>[number],
): { directory: string; manifest: string } {
  assertPluginNameSegment(agent.slug);
  const source =
    !agent.source || agent.source === 'agent.json'
      ? join(pluginDir, 'agents', agent.slug)
      : resolve(pluginDir, agent.source);
  assertPathInside(pluginDir, source, 'Plugin agent source');
  if (!existsSync(source))
    throw new Error(`Declared Agent '${agent.slug}' source is missing`);
  assertPathInside(
    realpathSync.native(pluginDir),
    realpathSync.native(source),
    'Plugin agent source',
  );
  const sourceStatus = lstatSync(source);
  const directory = sourceStatus.isDirectory() ? source : dirname(source);
  const manifest = sourceStatus.isDirectory()
    ? join(source, 'agent.json')
    : source;
  assertNoSymlinkTree(pluginDir, directory, 'Plugin agent source');
  if (!lstatSync(manifest).isFile())
    throw new Error('Plugin agent source manifest must be a regular file');
  return { directory, manifest };
}

export async function synchronizePluginAgentDefinitions(options: {
  agentsDir: string;
  pluginDir: string;
  pluginName: string;
  projectHomeDir: string;
  manifest: PluginManifest;
  previousManifest?: PluginManifest | null;
  include?: (slug: string) => boolean;
  logger?: Logger;
  /**
   * Pre-captured ownership map (archive#1004 review HIGH-1 residual b):
   * when the caller already deleted the installed agent directories before
   * calling this (e.g. `uninstallInstalledPlugin`'s rollback, called after
   * its own try block already ran `removePluginAgentDefinitions`), a live
   * `capturePersistedAgentOwnership` read here would find nothing — the
   * directories are already gone by the time this runs. Pass the map
   * captured BEFORE that deletion instead; falls back to the normal live
   * capture when omitted (the ordinary install/update path, where nothing
   * has been deleted yet).
   */
  persistedOwnership?: ReadonlyMap<string, string | undefined>;
  installationGeneration?: string;
  cleanupGenerations?: readonly string[];
  /**
   * #5995: the engine an Agent that names none gets at install. Consulted
   * only for an Agent whose definition has no `execution.agentConnectionId`
   * and that has no engine choice recorded for this plugin. A connection id
   * binds that engine; `null` records Station's own engine; `undefined`
   * records nothing, so the Agent stays on Station's engine as before.
   */
  engineFor?: (slug: string) => EngineConnectionId | null | undefined;
  /**
   * #6085: consult `engineFor` only for an Agent `previousManifest` did not
   * declare. An update gives an Agent it adds the install default and leaves
   * the Agents that were already installed as they were.
   */
  engineForAddedAgentsOnly?: boolean;
}): Promise<void> {
  const persistedOwnership =
    options.persistedOwnership ??
    capturePersistedAgentOwnership(
      options.agentsDir,
      options.pluginName,
      options.manifest,
    );
  // Validate every selected source before deleting any prior Agent. Legacy
  // manifests omitted source or used agent.json relative to agents/<slug>;
  // namespaced declarations carry explicit package-relative ./ paths.
  const sources = new Map<string, { directory: string; manifest: string }>();
  for (const agent of options.manifest.agents ?? []) {
    assertPluginNameSegment(agent.slug);
    if (options.include && !options.include(agentId(agent.slug))) continue;
    sources.set(
      agent.slug,
      resolvePluginAgentDefinitionSource(options.pluginDir, agent),
    );
  }
  const previousAgentSlugs = new Set(
    (options.previousManifest?.agents ?? []).map((agent) => agent.slug),
  );
  const published = new Set<string>();
  assertPluginNameSegment(options.pluginName);
  for (const agent of options.manifest.agents ?? []) {
    assertPluginNameSegment(agent.slug);
    const slug = agentId(agent.slug);
    if (options.include && !options.include(slug)) continue;
    const source = sources.get(agent.slug)!;
    const sourceDir = source.directory;
    const targetDir = join(options.agentsDir, slug);
    assertPathInside(options.agentsDir, targetDir, 'Plugin agent target');
    if (existsSync(sourceDir)) {
      assertNoSymlinkTree(options.pluginDir, sourceDir, 'Plugin agent source');
      const agentManifestPath = source.manifest;
      const agentManifestStatus = lstatSync(agentManifestPath);
      if (!agentManifestStatus.isFile()) {
        throw new Error('Plugin agent source manifest must be a regular file');
      }
      const releaseIdentity = await acquireAgentIdentityMutationLockAtHome(
        options.projectHomeDir,
      );
      try {
        if (registryOwnsAgentAtHomeSync(options.projectHomeDir, slug)) {
          throw new DefaultAgentMutationError(slug);
        }
        const admit = () =>
          admitAgentFolder(
            targetDir,
            slug,
            options.pluginName,
            options.cleanupGenerations,
          );
        if (existsSync(targetDir)) admit();
        mkdirSync(options.agentsDir, { recursive: true });
        const stagedDir = mkdtempSync(
          join(options.agentsDir, `.plugin-agent-${slug}-`),
        );
        try {
          cpSync(sourceDir, stagedDir, { recursive: true });
          if (basename(source.manifest) !== 'agent.json')
            cpSync(source.manifest, join(stagedDir, 'agent.json'));
          writeFileSync(
            join(stagedDir, PLUGIN_AGENT_OWNER_FILE),
            JSON.stringify(
              {
                plugin: options.pluginName,
                ...(options.installationGeneration
                  ? { generation: options.installationGeneration }
                  : {}),
              },
              null,
              2,
            ),
            { encoding: 'utf-8', mode: 0o600 },
          );
          if (
            options.engineFor &&
            !(
              options.engineForAddedAgentsOnly &&
              previousAgentSlugs.has(agent.slug)
            )
          )
            recordPluginAgentInstallEngine({
              stagedDir,
              projectHomeDir: options.projectHomeDir,
              pluginName: options.pluginName,
              slug,
              engineFor: options.engineFor,
            });
          reconcilePluginAgentOwnership({
            targetDir: stagedDir,
            projectHomeDir: options.projectHomeDir,
            pluginName: options.pluginName,
            agentSlug: agent.slug,
            persistedProject: persistedOwnership.get(agent.slug),
            logger: options.logger,
          });
          // Publish the definition and its ownership marker together. A crash
          // before rename leaves an ignored staging directory, never an
          // apparently foreign half-copied Agent at its canonical identity.
          if (existsSync(targetDir) && admit() === 'unowned')
            setUnownedChatsAside(
              options.agentsDir,
              targetDir,
              slug,
              options.logger,
            );
          if (existsSync(targetDir))
            publishIntoAgentFolder(stagedDir, targetDir);
          else renameSync(stagedDir, targetDir);
          published.add(agent.slug);
        } finally {
          if (existsSync(stagedDir))
            rmSync(stagedDir, { recursive: true, force: true });
        }
      } finally {
        await releaseIdentity();
      }
    }
  }
  // Last, and only what this version no longer brings: ending partway never
  // leaves an Agent gone whose replacement was still to come.
  const { previousManifest } = options;
  if (previousManifest)
    await removePluginAgentDefinitions(
      options.agentsDir,
      options.projectHomeDir,
      previousManifest.name || options.pluginName,
      {
        ...previousManifest,
        agents: previousManifest.agents?.filter(
          (agent) => !published.has(agent.slug),
        ),
      },
      options.cleanupGenerations,
    );
}

/**
 * Every installation of this plugin Station has a record of. A change that was
 * cut off can leave its Agents marked with any of them.
 */
function pluginGenerations(
  journal: PackageMcpAdmissionJournal | undefined,
  pluginName: string,
  known: readonly string[],
): string[] {
  const generations = new Set(known);
  let after: number | undefined;
  do {
    const page = journal?.history(pluginName, { after, limit: 100 });
    if (page?.state !== 'observed') break;
    for (const { installation } of page.generations)
      generations.add(installation.incarnation);
    after = page.nextCursor;
  } while (after !== undefined);
  return [...generations];
}

function sameRegistryCatalogItem(
  left: string,
  right: string,
  leftRegistryKey: string,
  rightRegistryKey: string,
): boolean {
  if (left === right) return true;
  const a = readRegistryCatalogSelection(left);
  const b = readRegistryCatalogSelection(right);
  if (a && b)
    return (
      a.sourceId === b.sourceId && a.itemId === b.itemId && a.kind === b.kind
    );
  if (leftRegistryKey !== rightRegistryKey) return false;
  return a
    ? a.kind === 'plugins' && a.itemId === right
    : b?.kind === 'plugins' && b.itemId === left;
}

function assertRegistryAliasAvailable(
  aliases: RegistryInstallAliases,
  registryId: string,
  registryKey: string,
  pluginName: string,
): void {
  const existingAlias = Object.entries(aliases).find(([id, alias]) =>
    sameRegistryCatalogItem(id, registryId, alias.registryKey, registryKey),
  )?.[1];
  if (
    existingAlias &&
    (existingAlias.pluginName !== pluginName ||
      existingAlias.registryKey !== registryKey)
  ) {
    throw new Error(
      `Registry item '${registryId}' is already owned by another registry source or plugin target`,
    );
  }

  for (const [existingRegistryId, alias] of Object.entries(aliases)) {
    if (
      !sameRegistryCatalogItem(
        existingRegistryId,
        registryId,
        alias.registryKey,
        registryKey,
      ) &&
      alias.pluginName === pluginName
    ) {
      throw new Error(
        `Plugin '${pluginName}' is already linked to registry item '${existingRegistryId}'`,
      );
    }
  }
}

function assertRegistryInstallTargetAvailable(
  projectHomeDir: string,
  pluginsDir: string,
  registryId: string | undefined,
  registryKey: string | undefined,
  pluginName: string,
): void {
  if (!registryId) {
    return;
  }
  if (!registryKey) {
    throw new Error(`Registry item '${registryId}' has no source identity`);
  }

  const aliases = readRegistryInstallAliases(projectHomeDir);
  assertRegistryAliasAvailable(aliases, registryId, registryKey, pluginName);

  const pluginDir = join(pluginsDir, pluginName);
  const existingAlias = Object.entries(aliases).find(([id, alias]) =>
    sameRegistryCatalogItem(id, registryId, alias.registryKey, registryKey),
  )?.[1];
  const ownsExistingTarget =
    existingAlias?.pluginName === pluginName &&
    existingAlias.registryKey === registryKey;
  if (
    (existsSync(pluginDir) ||
      resolveInstalledPluginRoot(pluginsDir, pluginName)) &&
    !ownsExistingTarget
  ) {
    throw new Error(
      `Plugin '${pluginName}' is already installed outside registry item '${registryId}'`,
    );
  }
}

function rememberRegistryInstall(
  projectHomeDir: string,
  registryId: string | undefined,
  registryKey: string | undefined,
  pluginName: string,
): void {
  if (!registryId) {
    return;
  }
  if (!registryKey) {
    throw new Error(`Registry item '${registryId}' has no source identity`);
  }

  const aliases = readRegistryInstallAliases(projectHomeDir);
  assertRegistryAliasAvailable(aliases, registryId, registryKey, pluginName);
  for (const [id, alias] of Object.entries(aliases))
    if (sameRegistryCatalogItem(id, registryId, alias.registryKey, registryKey))
      delete aliases[id];
  aliases[registryId] = { pluginName, registryKey };
  writeRegistryInstallAliases(projectHomeDir, aliases);
}

function forgetRegistryInstallsForPlugin(
  projectHomeDir: string,
  pluginName: string,
  explicitRegistryId?: string,
): void {
  const aliases = readRegistryInstallAliases(projectHomeDir);
  let changed = false;

  for (const [registryId, alias] of Object.entries(aliases)) {
    // A registry id is not a plugin identity. Delete only an alias whose
    // target is the plugin being removed, and when the caller knows the
    // registry id require that owner too. This preserves `{ dep -> other }`
    // while retiring an owned plugin named `dep`.
    if (
      alias.pluginName === pluginName &&
      (!explicitRegistryId || registryId === explicitRegistryId)
    ) {
      delete aliases[registryId];
      changed = true;
    }
  }

  if (changed) {
    writeRegistryInstallAliases(projectHomeDir, aliases);
  }
}

function resolveInstalledPluginName(
  projectHomeDir: string,
  pluginsDir: string,
  pluginIdOrName: string,
): string | null {
  assertPluginNameSegment(pluginIdOrName);
  if (!existsSync(pluginsDir)) return null;
  const directPath = join(pluginsDir, pluginIdOrName, 'plugin.json');
  assertPathInside(pluginsDir, directPath, 'Plugin lookup target');
  if (existsSync(directPath)) {
    return pluginIdOrName;
  }

  const aliases = readRegistryInstallAliases(projectHomeDir);
  const aliasTarget = aliases[pluginIdOrName]?.pluginName;
  if (aliasTarget) {
    assertPluginNameSegment(aliasTarget);
  }
  const aliasPath = aliasTarget
    ? join(pluginsDir, aliasTarget, 'plugin.json')
    : null;
  if (aliasPath) assertPathInside(pluginsDir, aliasPath, 'Plugin alias target');
  if (aliasTarget && aliasPath && existsSync(aliasPath)) {
    return aliasTarget;
  }

  return null;
}

/**
 * Undoes the dependency trees THIS install created, and nothing else.
 *
 * It used to diff `<plugins>` against a listing taken before the install and
 * delete everything that had appeared since — which is every plugin directory
 * a CONCURRENT operation created in the same window, deleted with no lock
 * held while that operation was still building into it (archive#4309 follow-up
 * review, HIGH 1). `createdPluginTrees` is populated by the frames that did
 * the creating (`installPluginDependency`), so a tree is removed because this
 * install made it, not because it appeared during a window.
 *
 * The recorded identity is the plugin NAME, and that binding is not stable
 * across the creating frame's release: if a concurrent operation completes a
 * full install-over of that dependency before this rollback runs, the name
 * still resolves and the rollback removes THEIR tree — under the lock, so
 * nothing tears, but their install is undone and their grants then bind a
 * digest of bytes that no longer exist. The window is the failure window
 * rather than the whole install, which is the improvement over the listing
 * diff, but it is not closed. Recording the content digest beside the name
 * and comparing it here would close it.
 *
 * Each removal takes the dependency's own content lock, because this call runs
 * after the creating frame released it and a concurrent operation may have
 * adopted the tree in between. That lock CAN be refused — this function is
 * reached from a catch, and one of the things that reaches it is a refused
 * acquisition — so a removal that cannot take the lock is logged and skipped
 * rather than forced: leaving an orphaned dependency tree is recoverable, and
 * deleting a tree another operation is inside is not.
 */
/**
 * How long the rollback waits for a dependency's content lock before giving up
 * and leaving the tree. Generous enough that an ordinary handover completes,
 * far short of the multi-minute span a transitive install can hold.
 */
const ROLLBACK_LOCK_TIMEOUT_MS = 10_000;

export async function removeDependencyTreesCreatedByThisInstall(
  pluginsDir: string,
  createdPluginTrees: ReadonlySet<string>,
  parentPluginName: string,
  logger: Logger,
  // Injectable so the timeout path is EXECUTABLE in a test. A rejection path
  // that never runs is not a guarantee, and a 10s wait is not a test.
  lockTimeoutMs: number = ROLLBACK_LOCK_TIMEOUT_MS,
  rollbackLifecycle?:
    | ((dependencyId: string) => Promise<void>)
    | ((dependencyId: string) => Promise<boolean | undefined>),
  createdPluginDigests?: ReadonlyMap<string, string>,
  journal?: PackageMcpAdmissionJournal,
  activationSession?: PluginActivationSession,
  /**
   * When supplied, a created dependency removed here withdraws its outstanding
   * command effects inside its content lock. The failed install answers with
   * an error, so the withdrawal is reported through the operator's list.
   */
  projectHomeDir?: string,
): Promise<unknown[]> {
  const failures: unknown[] = [];
  // Recursive creation records postorder (leaf before its dependent). Undo in
  // the reverse so a dependent lifecycle retires before the service it uses.
  for (const name of [...createdPluginTrees].reverse()) {
    if (name === parentPluginName) continue;
    const target = join(pluginsDir, name);
    try {
      assertPathInside(pluginsDir, target, 'Created dependency plugin target');
      // BOUNDED, unlike every other acquire in the codebase. The module argues
      // against timeouts because a bound long enough not to kill a legitimate
      // slow install is indistinguishable from a hang -- but that argument does
      // not transfer here, because at THIS call site failure is already the
      // designed outcome: the catch below logs and leaves the tree.
      //
      // Unbounded, this rollback would queue behind a holder whose span is the
      // dependency's whole transitive subtree (~90s of clone+install per node,
      // sequentially), while still holding the parent's content lock, the
      // parent's server quiescence, and the cross-process publication lock --
      // so every other install on the machine fails meanwhile. A bounded wait
      // converts that stall into the disposition the code already treats as
      // correct.
      let expired = false;
      let admitted = false;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const locked = withPluginContentLock(pluginsDir, name, async () => {
        if (expired) return;
        admitted = true;
        const expectedDigest = createdPluginDigests?.get(name);
        if (!expectedDigest) {
          logger.warn(
            'Preserved a dependency because this install could not bind rollback ownership to its exact content',
            { dep: name },
          );
          return;
        }
        if (
          ownershipContentDigest(
            pluginsDir,
            name,
            journal,
            activationSession,
          ) !== expectedDigest
        ) {
          logger.warn(
            'Preserved a dependency because its installed content changed after this install created it',
            { dep: name },
          );
          return;
        }
        const handled = await rollbackLifecycle?.(name);
        if (handled !== true) {
          rmSync(target, { recursive: true, force: true });
          if (projectHomeDir)
            await withdrawPluginCommandEffects(projectHomeDir, {
              pluginId: name,
              cause: 'removal',
              captures: () => true,
            });
        }
      });
      try {
        await Promise.race([
          locked,
          new Promise((_resolve, reject) => {
            timeout = setTimeout(() => {
              if (admitted) return;
              expired = true;
              reject(
                new Error(
                  `Timed out waiting for the content lock of '${name}'`,
                ),
              );
            }, lockTimeoutMs);
            timeout.unref?.();
          }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    } catch (error) {
      failures.push(error);
      // The reason is DERIVED, not assumed: this try covers three failure
      // sources -- a path escape, a lock refusal or timeout, and `rmSync`
      // itself throwing. Reporting all three as 'the lock could not be taken'
      // told the operator to retry once another operation finished when none
      // existed, and called a partially-deleted tree 'left in place'.
      const lockRefused =
        findPluginContentLockCycleError(error) !== null ||
        errorMessage(error).startsWith(
          'Timed out waiting for the content lock',
        );
      logger.warn(
        lockRefused
          ? 'Left a dependency this install created in place: its content lock could not be taken for the rollback'
          : 'Could not remove a dependency this install created; it may be partially removed',
        { dep: name, error: errorMessage(error) },
      );
    }
  }
  return failures;
}

function readPluginOwnedIntegrationIds(
  projectIntegrationsDir: string,
  pluginName: string,
): string[] {
  const ids = new Set<string>();
  if (existsSync(projectIntegrationsDir)) {
    for (const entry of readdirSync(projectIntegrationsDir, {
      withFileTypes: true,
    })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const definitionPath = join(
        projectIntegrationsDir,
        entry.name,
        'integration.json',
      );
      try {
        const definition = JSON.parse(readFileSync(definitionPath, 'utf-8'));
        if (definition.plugin === pluginName) ids.add(entry.name);
      } catch {}
    }
  }
  return [...ids];
}

export function backupPluginOwnedIntegrations(
  projectIntegrationsDir: string,
  pluginName: string,
  backupRoot: string,
): void {
  const backupDir = join(backupRoot, 'integrations');
  for (const integrationId of readPluginOwnedIntegrationIds(
    projectIntegrationsDir,
    pluginName,
  )) {
    assertPluginNameSegment(integrationId);
    const source = join(projectIntegrationsDir, integrationId);
    const target = join(backupDir, integrationId);
    assertPathInside(projectIntegrationsDir, source, 'Integration source');
    assertPathInside(backupDir, target, 'Integration backup target');
    mkdirSync(backupDir, { recursive: true });
    cpSync(source, target, { recursive: true });
  }
}

async function restorePluginOwnedIntegrations(
  projectHomeDir: string,
  pluginName: string,
  backupRoot: string,
): Promise<void> {
  await restorePluginIntegrations({
    projectHomeDir,
    pluginName,
    backupDir: join(backupRoot, 'integrations'),
  });
}

async function autoInstallCopiedIntegrationCommands(
  copiedIntegrations: string[],
  projectHomeDir: string,
  logger: Logger,
): Promise<void> {
  for (const integrationId of copiedIntegrations) {
    try {
      const definitionPath = join(
        projectHomeDir,
        'integrations',
        integrationId,
        'integration.json',
      );
      if (!existsSync(definitionPath)) continue;
      const definition = JSON.parse(readFileSync(definitionPath, 'utf-8'));
      if (!definition.command) continue;
      assertExecutableToken(definition.command);

      try {
        await execFile(
          process.platform === 'win32' ? 'where' : 'which',
          [definition.command],
          { windowsHide: true },
        );
        continue;
      } catch (error) {
        logger.debug('Command not found, will attempt auto-install', {
          command: definition.command,
          error,
        });
      }

      const registry = getIntegrationRegistryProvider();
      if (registry.installByCommand) {
        const installResult = await registry.installByCommand(
          definition.command,
        );
        logger.info(
          `Auto-install ${definition.command}: ${installResult.success ? 'ok' : installResult.message}`,
        );
      }
    } catch (error: unknown) {
      logger.warn(`Failed to auto-install command for ${integrationId}`, {
        error: errorMessage(error),
      });
    }
  }
}

async function installRequiredPluginTools(
  manifest: PluginManifest,
  skipSet: Set<string>,
  projectHomeDir: string,
  logger: Logger,
): Promise<InstalledPluginResult['tools']> {
  const toolsDir = join(projectHomeDir, 'integrations');
  const requiredTools = (manifest.integrations?.required || []).filter(
    (toolId: string) => !skipSet.has(`tool:${toolId}`),
  );
  const toolResults: InstalledPluginResult['tools'] = [];

  for (const toolId of requiredTools) {
    assertIntegrationId(toolId);
    const toolDir = join(toolsDir, toolId);
    assertPathInside(toolsDir, toolDir, 'Required integration target');
    if (existsSync(join(toolsDir, toolId, 'integration.json'))) {
      toolResults.push({ id: toolId, status: 'installed' });
      continue;
    }

    try {
      const registry = getIntegrationRegistryProvider();
      const installResult = await registry.install(toolId);
      const toolDef = installResult.success
        ? await registry.getToolDef(toolId)
        : null;
      if (toolDef) {
        if (!validator.tryValidateToolDef(toolDef).valid)
          throw new Error(INVALID_TOOL_SERVER_CONFIGURATION);
        await saveIntegrationConfig(projectHomeDir, toolId, toolDef, {
          externalDefaults: true,
        });
      }
      toolResults.push({
        id: toolId,
        status: installResult.success ? 'installed-now' : 'missing',
      });
    } catch (error) {
      logger.debug('Failed to install required tool', { toolId, error });
      toolResults.push({ id: toolId, status: 'missing' });
    }
  }

  return toolResults;
}

/** Says nothing about the file: the same read may work a moment later. */
const TEMPORARY_READ_ERRORS: ReadonlySet<string> = new Set([
  'EAGAIN',
  'EBUSY',
  'EIO',
  'EMFILE',
  'ENFILE',
  'ENOMEM',
  'ETIMEDOUT',
]);

type PluginFolderDeps = Pick<
  PluginInstallTransactionDeps,
  'agentsDir' | 'pluginsDir' | 'projectHomeDir' | 'logger'
>;

/** One change to the installed plugins at a time, in every Station. */
export async function withPluginPublicationLock<T>(
  projectHomeDir: string,
  action: () => Promise<T>,
): Promise<T> {
  return withPluginPublicationContext(projectHomeDir, async () => {
    const release = await acquirePluginPublicationLease(projectHomeDir, () =>
      acquireFileMutationLockAsync(
        join(projectHomeDir, 'plugin-install-publication.mutation'),
      ),
    );
    try {
      return await action();
    } finally {
      await release();
    }
  });
}

/** Before a new change to it: its folder is whole, and the rest follows. */
export async function settleEarlierPluginChange(
  deps: PluginFolderDeps,
  plugin: string,
): Promise<void> {
  const { pluginsDir } = deps;
  for (const change of unfinishedPluginFolderChanges(pluginsDir, plugin)) {
    if (pluginContributionsAfter(change) === 'remove')
      await removePluginContributions(deps, plugin);
    returnPluginFolder(pluginsDir, change, { cutOff: true });
    endPluginFolderChange(pluginsDir, change);
  }
  forgetPluginContentDigest(pluginsDir, plugin);
}

/** Takes away what an old-format plugin brought besides its folder. */
async function removePluginContributions(
  { agentsDir, projectHomeDir }: PluginFolderDeps,
  pluginName: string,
): Promise<void> {
  await removePluginAgentDefinitions(
    agentsDir,
    projectHomeDir,
    pluginName,
    withOwnedAgents(agentsDir, pluginName, {
      name: pluginName,
      version: 'unknown',
    }),
  );
  await publishPluginIntegrations({ projectHomeDir, pluginName });
}

/** Writes an old-format plugin's Agents and integrations from its folder. */
async function writePluginContributions(
  { agentsDir, logger, pluginsDir, projectHomeDir }: PluginFolderDeps,
  change: PluginFolderChange,
): Promise<void> {
  const pluginName = change.plugin;
  const pluginDir = join(pluginsDir, pluginName);
  if (resolveInstalledPluginRoot(pluginsDir, pluginName)?.kind !== 'legacy')
    return;
  const { manifest, refused } = await readManifestForRemoval(
    join(pluginDir, 'plugin.json'),
    pluginName,
    agentsDir,
    logger,
  );
  // Its page says so already, with the ways out of it.
  if (refused) return;
  // Definitions that were only being prepared. Nobody else prepares any now.
  for (const name of existsSync(agentsDir) ? readdirSync(agentsDir) : [])
    if (name.startsWith('.plugin-agent-'))
      rmSync(join(agentsDir, name), { recursive: true, force: true });
  await synchronizePluginAgentDefinitions({
    agentsDir,
    pluginDir,
    pluginName,
    projectHomeDir,
    manifest,
    previousManifest: withOwnedAgents(agentsDir, pluginName, manifest),
    logger,
  });
  await publishPluginIntegrations({
    projectHomeDir,
    pluginName,
    stage: (stagingDir) => copyPluginIntegrations(pluginDir, stagingDir),
    stagePrevious: (stagingDir) =>
      copyPluginIntegrations(replacedPluginFolder(change), stagingDir),
  });
}

/**
 * At the start of a Station, and when a person reloads the plugins: a change
 * that was cut off is taken back while the new version was not complete, and
 * finished from there on. Permissions belong to the exact files they were given
 * for, so a new version asks for its own again.
 */
export async function settleUnfinishedPluginChanges(
  deps: PluginFolderDeps,
): Promise<void> {
  const { logger, pluginsDir, projectHomeDir } = deps;
  if (unfinishedPluginFolderChanges(pluginsDir).length === 0) return;
  await withPluginPublicationLock(projectHomeDir, async () => {
    for (const change of unfinishedPluginFolderChanges(pluginsDir)) {
      const { plugin } = change;
      try {
        await withPluginContentLock(pluginsDir, plugin, async () => {
          const contributions = pluginContributionsAfter(change);
          returnPluginFolder(pluginsDir, change, { cutOff: true });
          forgetPluginContentDigest(pluginsDir, plugin);
          if (contributions === 'write')
            await writePluginContributions(deps, change);
          if (contributions === 'remove')
            await removePluginContributions(deps, plugin);
          endPluginFolderChange(pluginsDir, change);
        });
        logger.warn('A plugin change that was cut off is settled', { plugin });
      } catch (error) {
        logger.error('A plugin change that was cut off can’t be settled yet', {
          plugin,
          error: errorMessage(error),
        });
      }
    }
  });
}

/**
 * What the installed package says it contributed, for removing or replacing it.
 *
 * Station may no longer accept the manifest: the file was damaged, or a newer
 * version tightened its rules. The plugin does not run then, and it must still
 * be removable, so a refused file is not consulted at all. Its name is the one
 * it is installed under, and its Agents are the ones Station's own ownership
 * record gives it. Nothing in the refused file chooses what is deleted.
 */
async function readManifestForRemoval(
  manifestPath: string,
  installedName: string,
  agentsDir: string,
  logger: Logger,
): Promise<{
  manifest: PluginManifest;
  refused: boolean;
  reviewDeclared?: true;
  reviewId?: string;
}> {
  try {
    const read = await readPluginManifestFileWithFormat(manifestPath);
    return {
      manifest: read.manifest,
      reviewDeclared: read.reviewDeclared,
      reviewId: read.stationExtension?.reviewId,
      refused: false,
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code && TEMPORARY_READ_ERRORS.has(code))
      throw new Error(
        'Station couldn’t read this plugin just now, so nothing was changed. Try again in a moment.',
        { cause: error },
      );
    logger.warn('Replacing or removing a plugin whose manifest is refused', {
      plugin: installedName,
      error: errorMessage(error),
      ...(error instanceof ContextSafetyError
        ? { findings: error.findings, source: error.source }
        : {}),
    });
    return {
      manifest: {
        name: installedName,
        version: 'unknown',
        agents: agentSlugsOwnedBy(agentsDir, installedName).map((slug) => ({
          slug,
          source: '',
        })),
      },
      refused: true,
    };
  }
}

function agentSlugsOwnedBy(agentsDir: string, pluginName: string): string[] {
  if (!existsSync(agentsDir)) return [];
  return readdirSync(agentsDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        // A definition being prepared is no Agent yet, whoever it is for.
        !entry.name.startsWith('.') &&
        pluginAgentOwner(join(agentsDir, entry.name)) === pluginName,
    )
    .map((entry) => entry.name);
}

interface RetainedRecoveryAuthorization {
  readonly __retainedRecoveryAuthorization: unique symbol;
}
const retainedRecoveryAuthorizations = new WeakMap<
  RetainedRecoveryAuthorization,
  {
    source: string;
    origin: string;
    current(): boolean;
    dependencies: Map<string, PluginInstallationRevision>;
    originalSourceDigest: string;
    registryReceipt?: import('./registry-acquisition.js').RegistryAcquisitionReceipt;
  }
>();

async function inspectRetainedPluginRecovery(
  name: string,
  deps: PluginInstallTransactionDeps,
) {
  assertPluginNameSegment(name);
  const journal = deps.packageMcpJournal;
  if (!journal)
    throw new Error(
      'Retained recovery is unavailable for this execution adapter',
    );
  const observed = journal.currentInstallation(name);
  if (observed.state === 'observed')
    assertPluginChangeNotHeld(journal, observed.installation);
  const recoverable = (installation: PackageMcpInstallation) =>
    journal.activationState(installation) === 'pending' ||
    journal.retirementInterrupted(installation);
  if (observed.state !== 'observed' || !recoverable(observed.installation))
    throw new Error('This plugin has no pending installation to recover');
  const origin = observed.installation.origin;
  const plan = journal.activationPlan(observed.installation);
  if (!origin || !plan)
    throw new Error(
      'Recovery provenance is unavailable; retained data needs reviewed migration',
    );
  const revision = (
    entry: typeof observed.installation,
  ): PluginInstallationRevision => {
    if (!entry.materialization || !entry.dataScope)
      throw new Error('Retained execution materialization is unavailable');
    return {
      scope: entry.journalId,
      installation: entry.pluginId,
      generation: entry.incarnation,
      artifact: { digest: entry.contentDigest },
      materialization: entry.materialization,
      dataScope: entry.dataScope,
      ...(entry.origin ? { origin: entry.origin } : {}),
    };
  };
  const grantRevisions = observePluginGrantRevisions(deps.projectHomeDir);
  const root = resolvePluginMaterialization(
    deps.pluginsDir,
    name,
    observed.installation.materialization!,
  );
  const manifest = await readPluginManifestFile(
    join(root.packageRoot, 'plugin.json'),
  );
  const basis = derivePluginConsentBasis(root.packageRoot, manifest);
  if (
    manifest.name !== name ||
    !basis ||
    basis.contentDigest !== observed.installation.contentDigest ||
    root.dataScope !== observed.installation.dataScope
  )
    throw new Error(
      'Retained plugin bytes changed; recover from a verified original source',
    );
  const priorTrust = journal.registryAcquisition(observed.installation);
  if (priorTrust.state === 'unavailable')
    throw new RegistryAcquisitionRefused();
  if (priorTrust.receipt) {
    const admission =
      await deps.registryTrustPolicyAuthority?.captureAdmission();
    if (!admission) throw new RegistryAcquisitionRefused();
    await verifyRetainedRegistryAcquisition(admission, priorTrust.receipt);
  }
  const dependencies = new Map<string, PluginInstallationRevision>();
  const captures: Array<
    NonNullable<ReturnType<typeof captureLocalPluginInstallation>>
  > = [];
  const dependencyTrust = new Map<
    string,
    ReturnType<typeof pluginRegistryTrust>
  >();
  const approvals: Array<{
    id: string;
    expectedInstallation: PluginInstallationRevision;
    consent: {
      contentDigest: string;
      permissions: string[];
      dependencies: string[];
      grantRevision: string;
      registryTrustRevision?: string;
    };
  }> = [];
  const versions = new Map<string, string>();
  const checkVersion = (
    dependency: NonNullable<PluginManifest['dependencies']>[number],
    version: string,
  ) => {
    if (
      dependency.version &&
      dependency.version !== '*' &&
      dependency.version !== version
    )
      throw new Error(
        `Dependency '${dependency.id}' does not match required version '${dependency.version}'`,
      );
  };
  const visiting = new Set([name]);
  const walk = async (parent: PluginManifest): Promise<void> => {
    for (const dependency of parent.dependencies ?? []) {
      if (visiting.has(dependency.id))
        throw new Error(`Retained dependency cycle detected: ${dependency.id}`);
      const seenVersion = versions.get(dependency.id);
      if (seenVersion !== undefined) {
        checkVersion(dependency, seenVersion);
        continue;
      }
      const captured = captureLocalPluginInstallation(
        deps.pluginsDir,
        journal,
        dependency.id,
      );
      if (!captured?.installation)
        throw new Error(
          `Install managed dependency '${dependency.id}' before recovering '${name}'`,
        );
      if (!captured.isCurrent())
        throw new Error(
          `Recover dependency '${dependency.id}' before recovering '${name}'`,
        );
      const child = await readPluginManifestFile(
        join(captured.root.packageRoot, 'plugin.json'),
      );
      const childBasis = derivePluginConsentBasis(
        captured.root.packageRoot,
        child,
      );
      if (
        child.name !== dependency.id ||
        !childBasis ||
        childBasis.contentDigest !== captured.installation.contentDigest
      )
        throw new Error(`Dependency '${dependency.id}' bytes changed`);
      checkVersion(dependency, child.version);
      versions.set(dependency.id, child.version);
      const expectedInstallation = revision(captured.installation);
      dependencies.set(dependency.id, expectedInstallation);
      captures.push(captured);
      const childTrust = journal.registryAcquisition(captured.installation);
      if (childTrust.state === 'unavailable')
        throw new RegistryAcquisitionRefused('receipt-unavailable');
      let childTrustRevision: string | undefined;
      if (childTrust.receipt) {
        const admission =
          await deps.registryTrustPolicyAuthority?.captureAdmission();
        if (!admission)
          throw new RegistryAcquisitionRefused('policy-unavailable');
        childTrustRevision = registryAcquisitionRevision(
          await verifyRetainedRegistryAcquisition(
            admission,
            childTrust.receipt,
          ),
        );
      }
      dependencyTrust.set(dependency.id, pluginRegistryTrust(childTrust));
      approvals.push({
        id: dependency.id,
        expectedInstallation,
        consent: {
          contentDigest: childBasis.contentDigest,
          permissions: childBasis.required,
          dependencies: childBasis.dependencies,
          grantRevision: grantRevisions.revisionFor(dependency.id),
          registryTrustRevision: childTrustRevision,
        },
      });
      visiting.add(dependency.id);
      await walk(child);
      visiting.delete(dependency.id);
    }
  };
  await walk(manifest);
  const expectedInstallation = revision(observed.installation);
  const current = () => {
    const now = journal.currentInstallation(name);
    return (
      now.state === 'observed' &&
      now.installation.incarnation === expectedInstallation.generation &&
      recoverable(now.installation) &&
      JSON.stringify(journal.activationPlan(now.installation)) ===
        JSON.stringify(plan) &&
      computePluginContentDigest(
        dirname(root.packageRoot),
        basename(root.packageRoot),
      ) === expectedInstallation.artifact.digest &&
      captures.every(
        (capture) =>
          capture.isCurrent() &&
          computePluginContentDigest(
            dirname(capture.root.packageRoot),
            basename(capture.root.packageRoot),
          ) === capture.installation!.contentDigest,
      )
    );
  };
  if (!current())
    throw new Error(
      'Recovery changed while it was being inspected; preview again',
    );
  const grantRevision = grantRevisions.revisionFor(name);
  const recoveryRevision = `sha256:${createHash('sha256')
    .update(
      JSON.stringify({
        expectedInstallation,
        plan,
        grantRevision,
        dependencies: approvals,
      }),
    )
    .digest('hex')}`;
  return {
    source: root.packageRoot,
    parent: plan.parent,
    originalSourceDigest: plan.sourceDigest,
    registryReceipt: priorTrust.receipt ?? undefined,
    origin,
    current,
    dependencies,
    view: {
      manifest,
      expectedInstallation,
      recoveryRevision,
      contentDigest: basis.contentDigest,
      grantRevision,
      registryTrustRevision: priorTrust.receipt
        ? registryAcquisitionRevision(priorTrust.receipt)
        : undefined,
      // #1521: the receipt this recovery binds, shown by the recovery review.
      registryTrust: pluginRegistryTrust(priorTrust),
      permissions: {
        required: basis.required,
        autoGranted: basis.autoGranted,
        pendingConsent: basis.pendingConsent,
      },
      dependencies: approvals.map((approval) => ({
        ...approval,
        registryTrust: dependencyTrust.get(approval.id),
      })),
      skip: plan.skipped ?? [],
    },
  };
}

export async function previewInstalledPluginRecovery(
  name: string,
  deps: PluginInstallTransactionDeps,
) {
  return (await inspectRetainedPluginRecovery(name, deps)).view;
}

/** Recovery continues the selected immutable bytes and data scope. Missing or
 * pending dependencies have an explicit dependency-first remedy; they are not
 * fetched or silently adopted by this offline recovery operation. */
export async function recoverInstalledPlugin(
  name: string,
  deps: PluginInstallTransactionDeps,
  decision: { recoveryRevision: string; consent: PluginInstallConsent },
) {
  const captured = await inspectRetainedPluginRecovery(name, deps);
  if (
    decision.consent.kind !== 'operator-decision' ||
    decision.consent.grantRevision !== captured.view.grantRevision
  )
    throw new PluginGrantMutationSupersededError();
  if (decision.recoveryRevision !== captured.view.recoveryRevision)
    throw new Error('Recovery changed; preview it again before continuing');
  const authorization = Object.freeze({}) as RetainedRecoveryAuthorization;
  retainedRecoveryAuthorizations.set(authorization, captured);
  try {
    return await installPluginFromSource(
      captured.source,
      captured.view.skip,
      deps,
      {
        consent: decision.consent,
        expectedPluginName: name,
        expectedInstallation: captured.view.expectedInstallation,
        activationSession: deps.activationSession,
        retainedRecovery: authorization,
        activationParent: captured.parent,
      },
    );
  } finally {
    retainedRecoveryAuthorizations.delete(authorization);
  }
}

async function runOwnedPluginMutation<T>(
  deps: PluginInstallTransactionDeps,
  provided: PluginActivationSession | undefined,
  operation: (
    owned: PluginInstallTransactionDeps,
    session: PluginActivationSession,
  ) => Promise<T>,
): Promise<T> {
  if (provided && deps.activationSession && provided !== deps.activationSession)
    throw new Error('Plugin activation ownership does not match the caller');
  const providedSession = provided ?? deps.activationSession;
  const session = providedSession ?? createPluginActivationSession();
  return withPluginPublicationContext(deps.projectHomeDir, async () => {
    try {
      const result = await operation(
        {
          ...deps,
          activationSession: session,
          ...(deps.reconcileEngineConnections
            ? {
                reconcileEngineConnections: (plugin: string) => {
                  const pending =
                    deps.packageMcpJournal &&
                    pluginActivationSessionPermit(
                      session,
                      deps.packageMcpJournal,
                      plugin,
                    );
                  return pending
                    ? deps.reconcileEngineConnections!(
                        plugin,
                        pluginActivationProviderReadView(session),
                      )
                    : deps.reconcileEngineConnections!(plugin);
                },
              }
            : {}),
        },
        session,
      );
      if (!providedSession)
        await completePluginActivationComposition(
          await preparePluginActivationComposition(session),
        );
      if (!providedSession)
        deliverPluginActivationNotifications(session, (error) =>
          deps.logger.warn('Plugin readiness notification failed', { error }),
        );
      return result;
    } catch (error) {
      if (!providedSession) {
        try {
          await completePluginActivationComposition(
            await preparePluginActivationComposition(session, 'compensation'),
          );
        } catch (activationError) {
          throw new AggregateError(
            [error, activationError],
            'Plugin mutation and compensation activation both failed; recovery is pending',
          );
        }
      }
      throw error;
    } finally {
      if (!providedSession) closePluginActivationSession(session);
    }
  });
}

export const installPluginFromSource: typeof installPluginFromSourceUnderContext =
  (...args) =>
    runOwnedPluginMutation(
      args[2],
      args[3]?.activationSession,
      (owned, session) =>
        installPluginFromSourceUnderContext(args[0], args[1], owned, {
          ...args[3],
          activationSession: session,
        }),
    );

async function installPluginFromSourceUnderContext(
  source: string,
  skip: string[] | undefined,
  deps: PluginInstallTransactionDeps,
  options?: {
    registryId?: string;
    registryKey?: string;
    requireRegistryClaim?: boolean;
    activationSession?: PluginActivationSession;
    activationParent?: { installation: string; generation: string };
    retainedRecovery?: RetainedRecoveryAuthorization;
    /** Private preverified bytes. The original acquisition address still owns the data. */
    releaseStage?: {
      directory: string;
      retained: boolean;
      recheck(): Promise<void>;
    };
    /** Trusted request-entry observation, never deserialized request data. */
    grantSnapshot?: PluginGrantRevisionSnapshot;
    dataPolicy?: 'preserve' | 'retain-and-reset';
    expectedPluginName?: string;
    expectedInstallation?: PluginInstallationRevision | null;
    /**
     * The operator's pre-install decision (archive#4288). Omitted means no
     * decision was taken — which is not the same as "none was needed", and is
     * why the default names a caller rather than being permissive: the check
     * refuses whatever such a caller could not have disclosed.
     */
    consent?: PluginInstallConsent;
    /**
     * The source was named by another plugin's manifest (a portable
     * dependency), so it is staged in dependency mode — the same way the
     * preview that produced its approval staged it.
     */
    stagedAsDependency?: boolean;
    /**
     * The source is a proposed install (#2719): staged with every `.git`
     * entry left out, as the preview that produced its approval staged it.
     */
    excludeGitMetadata?: boolean;
    /** #5995: see `synchronizePluginAgentDefinitions`'s `engineFor`. */
    agentEngineFor?: (slug: string) => EngineConnectionId | null | undefined;
    /**
     * #6085: see `synchronizePluginAgentDefinitions`'s
     * `engineForAddedAgentsOnly`. An update sets it.
     */
    agentEngineForAddedAgentsOnly?: boolean;
  },
): Promise<InstalledPluginResult> {
  const {
    agentsDir,
    buildPlugin,
    eventBus,
    logger,
    pluginsDir,
    projectHomeDir,
  } = deps;
  const recovery = options?.retainedRecovery
    ? retainedRecoveryAuthorizations.get(options.retainedRecovery)
    : undefined;
  if (
    options?.retainedRecovery &&
    (!recovery || recovery.source !== source || !recovery.current())
  )
    throw new Error('Retained recovery changed; preview again');
  const requestGrants = publicationGrantRevisions(
    () => options?.grantSnapshot ?? observePluginGrantRevisions(projectHomeDir),
  );
  const consent: PluginInstallConsent = options?.consent ?? {
    kind: 'no-operator-decision',
    caller: 'this caller',
  };
  // #2998: freeze the pre-d1 migration set before this install can create
  // anything, dependencies included, so nothing it adds is grandfathered.
  await ensurePluginInstallTrustMigration({
    projectHomeDir,
    ...(deps.packageMcpJournal
      ? { packageMcpJournal: deps.packageMcpJournal }
      : {}),
    logger,
  });
  const trustWitness = pluginTrustMigrationWitness(deps.packageMcpJournal);
  const skipSet = new Set<string>(skip || []);
  // Populated by `installPluginDependency` as it creates trees, and read only
  // by this function's rollback. Identity of what WE created, never a listing
  // diff — see `removeDependencyTreesCreatedByThisInstall`.
  const createdPluginTrees = new Set<string>();
  const createdPluginDigests = new Map<string, string>();
  const managedCreated = new Map<string, string>();
  const registryDependencyOwners = new Map<string, string>();
  let retiredDependencyBackups: RemovedDependencyBackup[] = [];
  const ownershipHandoffs: PluginDependencyOwnershipHandoff[] = [];

  const result = await fetchPluginSource(
    options?.releaseStage?.directory ?? source,
    pluginsDir,
    logger,
    {
      dependency: options?.stagedAsDependency === true,
      excludeGitMetadata: options?.excludeGitMetadata === true,
    },
  );
  if ('error' in result) {
    throw new Error(result.error);
  }

  const { tempDir, tempName } = result;
  let grantScope: PluginGrantMutationScope | undefined;
  let backupRoot: string | null = null;
  let retainBackup = false;
  function recoveryRequired(
    error: unknown,
    rollbackError: unknown,
  ): AggregateError {
    retainBackup = true;
    const backupId = backupRoot ? basename(backupRoot) : 'unavailable';
    const errors = [error, rollbackError];
    let markerFailure = '';
    if (backupRoot) {
      try {
        retainStationTempRecovery(backupRoot);
      } catch (markerError) {
        errors.push(markerError);
        markerFailure = '; retention marker failed';
      }
    }
    logger.error('Plugin install recovery required', {
      backupId,
      backupPath: backupRoot,
    });
    return new AggregateError(
      errors,
      `Plugin install and rollback both failed; recovery required; backup id ${backupId}${markerFailure}`,
    );
  }
  // Destructive rollback (delete the live plugin dir, restore from backup) is
  // gated on this flag, never on backupRoot existence: the root is created
  // before the backup finishes (archive#1835 delta review).
  let backupComplete = false;
  let folderChange: PluginFolderChange | undefined;
  let integrationsPublished = false;
  let serverQuiescence: PluginPublicServerQuiescence | null = null;
  let eventSubscriptionQuiescence: { release(): void } | null = null;
  let releaseInstallPublication: (() => Promise<void>) | undefined;
  let leaveInstallGraph: (() => void) | undefined;
  try {
    // The staged source is untrusted: install refuses exactly the manifests
    // preview refuses (#2342), through the same bounded reader.
    const staged = readUntrustedPluginManifestSyncWithFormat(
      join(tempDir, 'plugin.json'),
    );
    const { manifest, format: manifestFormat } = staged;
    // Managed installs receive a normalized build manifest, so the author
    // build's closed-file check would otherwise be skipped.
    if (staged.reviewDeclared) inspectPluginReview(tempDir);
    const isAgentPlugin = manifestFormat === 'agent-plugin-1.0';
    const pluginName = manifest.name || tempName;
    if (
      options?.expectedPluginName &&
      options.expectedPluginName !== pluginName
    )
      throw new Error('Plugin identity cannot change during update');
    assertPluginNameSegment(pluginName);
    // The identity itself, not just its shape as a path segment: Station
    // mounts its own routes at some literal first segments on `/api/plugins`,
    // and a plugin installed under one of those names cannot own the
    // namespace it is being handed. Refused here rather than at a request
    // boundary because the collision is created by the NAME, and this is the
    // moment the name becomes a directory. Kept separate from
    // `assertPluginNameSegment` on purpose — that one is called by read and
    // uninstall routes too, and refusing there would strand a plugin already
    // installed under such a name instead of letting the operator remove it.
    assertPluginIdentityAvailable(pluginName);
    if (
      consent.kind === 'operator-decision' &&
      consent.grantRevision !== undefined &&
      consent.grantRevision !==
        readPluginGrantRevision(projectHomeDir, pluginName)
    )
      throw new PluginGrantMutationSupersededError();
    grantScope = createPluginGrantMutationScope(projectHomeDir, pluginName, {
      expectedRevision:
        consent.kind === 'operator-decision' &&
        consent.grantRevision !== undefined
          ? consent.grantRevision
          : requestGrants.revisionFor(pluginName),
    });
    leaveInstallGraph = enterPluginInstallationGraph(
      projectHomeDir,
      pluginName,
    );

    // ── The consent gate (archive#4288) ──────────────────────────────────
    //
    // Everything above this line reads: the source has been staged into
    // `<plugins>/.preview-*`, and its manifest parsed. Nothing outside that
    // staging directory has been touched, and the `finally` below removes it
    // on every exit — so a refusal HERE costs nothing to undo, which is the
    // entire property. Consent used to be requested from the install
    // mutation's `onSuccess`, i.e. after the tree copy, the agent writes, the
    // integration copies and the passive grants; declining left all of it.
    //
    // It is deliberately the FIRST thing after the identity refusals and
    // before `ensureCanonicalRegistryInstallAliases`, so a refused install
    // performs no write of any kind — not even the registry-alias format
    // migration, which is unrelated to this plugin but is still a write.
    const consentBasis = derivePluginConsentBasis(tempDir, manifest);
    if (consentBasis === null) {
      throw new Error(
        `Plugin '${pluginName}' source could not be read, so it was not installed`,
      );
    }
    assertPluginInstallConsent({ pluginName, consent, basis: consentBasis });
    const consentedPermissions =
      consent.kind === 'operator-decision' ? consent.permissions : [];
    // archive#4288, review MEDIUM 1. The gate above can only check the ids the
    // STAGED manifest declares; `installPluginDependency` then recurses into
    // each dependency's own manifest, fetched after the decision was taken. So
    // the approved list travels down the recursion and is enforced at the
    // fetch — a transitive id that appeared after the preview is refused
    // before its bytes are pulled. `consent.dependencies` and not
    // `consentBasis.dependencies`: the preview's `resolvePluginDependencies`
    // resolves transitively, so the client's list is the one that covers the
    // levels below. A caller holding no decision approved nothing, which is
    // consistent — the gate above already refuses any manifest declaring
    // `dependencies` when no decision was taken.
    const approvedDependencyIds = new Set(
      consent.kind === 'operator-decision' ? consent.dependencies : [],
    );
    const dependencySourceRoot = dirname(resolve(source));
    const resolvedDependencies = (manifest.dependencies ?? []).map(
      (dependency) =>
        resolvePluginDependencySource(dependency, source, dependencySourceRoot),
    );
    if (isAgentPlugin && manifest.dependencies?.length && !recovery) {
      const approvals = new Map(
        consent.kind === 'operator-decision'
          ? (consent.dependencyApprovals ?? []).map(
              (entry) => [entry.id, entry] as const,
            )
          : [],
      );
      const edges = new Map<string, string[]>([
        [pluginName, manifest.dependencies.map((entry) => entry.id)],
      ]);
      await resolvePluginDependencies(
        manifest,
        pluginsDir,
        () => ({
          async install(id: string): Promise<never> {
            throw new Error(`Dependency preflight cannot install '${id}'`);
          },
          async resolveSource(id: string) {
            const selected = await resolveSinglePluginRegistryProvider(
              id,
              'acquire',
            );
            if (!selected.source)
              throw new Error(
                `Plugin dependency '${id}' has no inspectable source`,
              );
            admitRegistryAcquisition(selected);
            return selected.source;
          },
          async listAvailable() {
            return (
              await Promise.all(
                getPluginRegistryProviders().map((entry) =>
                  entry.provider.listAvailable(),
                ),
              )
            ).flat();
          },
        }),
        logger,
        new Set(),
        source,
        dependencySourceRoot,
        {
          beforeResolve(id) {
            if (!approvedDependencyIds.has(id)) {
              if (consent.kind !== 'operator-decision')
                throw new Error('Dependency approval is required');
              assertPluginOperatorDecision({
                pluginName,
                consent,
                basis: {
                  contentDigest: consentBasis.contentDigest,
                  required: consentBasis.required,
                  dependencies: [id],
                },
              });
            }
          },
          async resolved(dependency) {
            const approval = approvals.get(dependency.id);
            if (
              !approvedDependencyIds.has(dependency.id) ||
              !approval ||
              !dependency.consent
            )
              throw new Error(
                `Plugin dependency '${dependency.id}' needs a readable, preview-bound approval before building`,
              );
            if (
              approval.grantRevision !== undefined &&
              approval.grantRevision !==
                readPluginGrantRevision(projectHomeDir, dependency.id)
            )
              throw new PluginGrantMutationSupersededError();
            const basis = dependency.consent;
            assertPluginOperatorDecision({
              pluginName: dependency.id,
              consent: { ...approval, kind: 'operator-decision' },
              basis: {
                contentDigest: basis.contentDigest,
                required: basis.permissions,
                dependencies: basis.dependencies,
              },
            });
            edges.set(dependency.id, basis.dependencies);
          },
        },
      );
      const visiting = new Set<string>(),
        visited = new Set<string>();
      const visit = (id: string) => {
        if (visiting.has(id))
          throw new Error(`Plugin dependency cycle detected: ${id}`);
        if (visited.has(id)) return;
        visiting.add(id);
        for (const child of edges.get(id) ?? []) visit(child);
        visiting.delete(id);
        visited.add(id);
      };
      visit(pluginName);
    }
    const dependencyLifecycle = createDependencyLifecycle({
      parentRegistryKey: options?.registryKey,
      dependencyRegistryKey: (id) => registryDependencyOwners.get(id),
      registryTrustPolicyAuthority: deps.registryTrustPolicyAuthority,
      packageMcpJournal: deps.packageMcpJournal,
      grantRevisions: requestGrants,
      consent,
      stagedParent: manifest,
      pluginsDir,
      projectHomeDir,
      logger,
      reconcileEngineConnections: deps.reconcileEngineConnections,
      settleProviderAdapterRetirements: deps.settleProviderAdapterRetirements,
    });

    dependencyLifecycle.validatePortableInstalled = async (dependency) => {
      assertPluginDependencyAcyclic(projectHomeDir, dependency.id);
      if (!deps.packageMcpJournal) return false;
      const captured = captureLocalPluginInstallation(
        pluginsDir,
        deps.packageMcpJournal,
        dependency.id,
      );
      if (!captured?.installation) return false;
      const expectedRecoveryDependency = recovery?.dependencies.get(
        dependency.id,
      );
      if (
        recovery &&
        (!expectedRecoveryDependency ||
          expectedRecoveryDependency.generation !==
            captured.installation.incarnation ||
          expectedRecoveryDependency.artifact.digest !==
            captured.installation.contentDigest)
      )
        throw new Error(
          `Recovery dependency '${dependency.id}' changed; preview again`,
        );
      if (
        !captured.isCurrent() ||
        computePluginContentDigest(
          dirname(captured.root.packageRoot),
          basename(captured.root.packageRoot),
        ) !== captured.installation.contentDigest
      )
        throw new Error(
          `Plugin dependency '${dependency.id}' installation changed; preview again`,
        );
      const approval =
        consent.kind === 'operator-decision'
          ? consent.dependencyApprovals?.find(
              (entry) => entry.id === dependency.id,
            )
          : undefined;
      if (!approval)
        throw new Error(
          `Portable dependency '${dependency.id}' requires its own preview-bound approval`,
        );
      const childTrust = deps.packageMcpJournal.registryAcquisition(
        captured.installation,
      );
      if (childTrust.state === 'unavailable')
        throw new RegistryAcquisitionRefused('receipt-unavailable');
      // #1521: a pinned approval for a dependency that has no receipt is stale.
      if (!childTrust.receipt && approval.registryTrustRevision !== undefined)
        throw new RegistryAcquisitionRefused('stale-review');
      if (childTrust.receipt) {
        if (
          approval?.registryTrustRevision !==
          registryAcquisitionRevision(childTrust.receipt)
        )
          throw new RegistryAcquisitionRefused('stale-review');
        const admission =
          await deps.registryTrustPolicyAuthority?.captureAdmission();
        if (!admission)
          throw new RegistryAcquisitionRefused('policy-unavailable');
        await verifyRetainedRegistryAcquisition(admission, childTrust.receipt);
      }
      const installed = readPluginManifestFileSync(
        join(captured.root.packageRoot, 'plugin.json'),
      );
      const adoptedBasis = derivePluginConsentBasis(
        captured.root.packageRoot,
        installed,
      );
      if (!adoptedBasis)
        throw new Error('Dependency consent basis is unavailable');
      assertPluginInstallConsent({
        pluginName: dependency.id,
        consent: { ...approval, kind: 'operator-decision' },
        basis: adoptedBasis,
      });
      if (installed.name !== dependency.id)
        throw new Error(
          'Plugin dependency installation identity does not match',
        );
      if (
        dependency.version &&
        dependency.version !== '*' &&
        dependency.version !== installed.version
      )
        throw new Error(
          `Plugin dependency '${dependency.id}' requires exact version '${dependency.version}', found '${installed.version}'`,
        );
      assertDependencyProviderSlotsAvailable(
        pluginsDir,
        dependency.id,
        installed,
        manifest,
        deps.packageMcpJournal,
      );
      return true;
    };
    dependencyLifecycle.installPortable = async ({
      dependencyId,
      source: childSource,
      manifest: childManifest,
    }) => {
      const approval =
        consent.kind === 'operator-decision'
          ? consent.dependencyApprovals?.find(
              (item) => item.id === dependencyId,
            )
          : undefined;
      if (!approval)
        throw new Error(
          `Portable dependency '${dependencyId}' requires its own preview-bound approval`,
        );
      assertDependencyProviderSlotsAvailable(
        pluginsDir,
        dependencyId,
        childManifest,
        manifest,
        deps.packageMcpJournal,
      );
      const current = await (await installationHostFor(deps).service()).inspect(
        dependencyId,
      );
      if (current)
        throw new Error(
          `Plugin dependency '${dependencyId}' changed while its source was being acquired; preview again`,
        );
      const installedChild = await installPluginFromSource(
        childSource,
        [],
        deps,
        {
          ...(registryDependencyOwners.has(dependencyId)
            ? {
                registryId: dependencyId,
                registryKey: registryDependencyOwners.get(dependencyId)!,
              }
            : {}),
          requireRegistryClaim:
            options?.requireRegistryClaim === true ||
            policyAdmission?.configuration?.profiles.some(
              (profile) =>
                profile.registryKey === options?.registryKey &&
                profile.signatures === 'required',
            ) === true,
          activationSession: options?.activationSession,
          ...(managedLifecycle
            ? {
                activationParent: {
                  installation: pluginName,
                  generation: managedLifecycle.selected.generation,
                },
              }
            : {}),
          expectedPluginName: dependencyId,
          expectedInstallation: null,
          stagedAsDependency: true,
          consent: {
            kind: 'operator-decision',
            contentDigest: approval.contentDigest,
            registryTrustRevision: approval.registryTrustRevision,
            grantRevision:
              approval.grantRevision ?? requestGrants.revisionFor(dependencyId),
            permissions: approval.permissions,
            dependencies: [...approvedDependencyIds],
            dependencyApprovals:
              consent.kind === 'operator-decision'
                ? consent.dependencyApprovals
                : undefined,
          },
        },
      );
      const installed = resolveInstalledPluginRoot(pluginsDir, dependencyId);
      if (installed?.kind !== 'incarnation')
        throw new Error(
          'Managed dependency installation did not publish its materialization',
        );
      const digest = computePluginContentDigest(
        dirname(installed.packageRoot),
        basename(installed.packageRoot),
      );
      if (!digest)
        throw new Error(
          'Managed dependency installation digest is unavailable',
        );
      createdPluginTrees.add(dependencyId);
      createdPluginDigests.set(dependencyId, digest);
      if (!installedChild.lifecycle)
        throw new Error(
          'Managed dependency installation has no admission receipt',
        );
      managedCreated.set(
        dependencyId,
        installedChild.lifecycle.selected.generation,
      );
    };

    // One lock order for every publication: global publication, then plugin
    // content. Waiting for publication must never retain a dependency lock.
    releaseInstallPublication = await acquirePluginPublicationLease(
      projectHomeDir,
      () =>
        acquireFileMutationLockAsync(
          join(projectHomeDir, 'plugin-install-publication.mutation'),
        ),
    );
    await ensureCanonicalRegistryInstallAliases(projectHomeDir);
    if (manifest.workspacePanes?.length) {
      for (const pane of manifest.workspacePanes) {
        if (skipSet.has(`pane:${pane.id}`)) {
          throw new Error(
            `Workspace Pane '${pane.id}' is non-skippable; install a package whose manifest has no conflicting declaration.`,
          );
        }
      }
    }
    let pluginDir = join(pluginsDir, pluginName);
    assertPathInside(pluginsDir, pluginDir, 'Plugin install target');
    assertRegistryInstallTargetAvailable(
      projectHomeDir,
      pluginsDir,
      options?.registryId,
      options?.registryKey,
      pluginName,
    );
    const installationService =
      isAgentPlugin || deps.installationHost || deps.packageMcpJournal
        ? await installationHostFor(deps).service()
        : null;
    const priorInstallation = installationService
      ? await installationService.inspect(pluginName)
      : null;
    if (priorInstallation)
      restoreSelectedPluginPlace(
        pluginsDir,
        deps.packageMcpJournal,
        pluginName,
        'install',
      );
    const selectedRoot = priorInstallation
      ? resolvePluginMaterialization(
          pluginsDir,
          pluginName,
          priorInstallation.materialization,
        )
      : resolveInstalledPluginRoot(pluginsDir, pluginName);
    if (
      (priorInstallation && !isAgentPlugin) ||
      (isAgentPlugin
        ? selectedRoot?.kind === 'legacy'
        : selectedRoot?.kind === 'incarnation')
    )
      throw new PluginIncarnationError('migration-required');
    if (
      priorInstallation &&
      selectedRoot?.dataScope !== priorInstallation.dataScope
    )
      throw new Error('Installed data scope does not match its authority');
    const priorJournalInstallation =
      deps.packageMcpJournal?.currentInstallation(pluginName);
    const priorWasReady =
      priorJournalInstallation?.state === 'observed' &&
      deps.packageMcpJournal!.admissionOpen(
        priorJournalInstallation.installation,
      );
    if (priorJournalInstallation?.state === 'observed')
      assertPluginChangeNotHeld(
        deps.packageMcpJournal,
        priorJournalInstallation.installation,
      );
    // Not running, and must not run again unless this install succeeds.
    const priorInterrupted =
      priorJournalInstallation?.state === 'observed' &&
      deps.packageMcpJournal!.retirementInterrupted(
        priorJournalInstallation.installation,
      );
    const priorActivationPlan =
      priorJournalInstallation?.state === 'observed'
        ? deps.packageMcpJournal!.activationPlan(
            priorJournalInstallation.installation,
          )
        : null;
    const priorTrust =
      priorJournalInstallation?.state === 'observed'
        ? deps.packageMcpJournal!.registryAcquisition(
            priorJournalInstallation.installation,
          )
        : undefined;
    if (priorTrust?.state === 'unavailable')
      throw new RegistryAcquisitionRefused('receipt-unavailable');
    const { policyAdmission, registryAcquisition } =
      options?.retainedRecovery && recovery?.registryReceipt
        ? await captureRetainedPluginRegistryAcquisition(
            options.retainedRecovery,
            deps,
            priorTrust?.receipt ?? undefined,
          )
        : await capturePluginRegistryAcquisition(
            source,
            manifest,
            recovery?.originalSourceDigest ?? consentBasis.contentDigest,
            deps,
            options?.registryId,
            options?.registryKey,
            priorTrust?.receipt ?? undefined,
          );
    if (manifest.telemetry)
      assertPluginTelemetryAdmission(
        manifest.telemetry,
        registryAcquisition,
        (await observeAppConfigFile(projectHomeDir))?.publicTelemetryRegistries,
      );
    if (options?.requireRegistryClaim && !registryAcquisition)
      throw new RegistryAcquisitionRefused();
    if (registryAcquisition && !isAgentPlugin)
      throw new RegistryAcquisitionRefused();
    // #1521: the reviewed pin and this acquisition must agree in both
    // directions. A receipt the review did not pin, or a pinned review that
    // now produces no receipt (profile and claim withdrawn), is stale.
    const reviewedRegistryTrust =
      consent.kind === 'operator-decision'
        ? consent.registryTrustRevision
        : undefined;
    if (
      (registryAcquisition && consent.kind !== 'operator-decision') ||
      (registryAcquisition
        ? registryAcquisitionRevision(registryAcquisition)
        : undefined) !== reviewedRegistryTrust
    )
      throw new RegistryAcquisitionRefused('stale-review');
    // A pinned approval for a dependency that is installed now must match that
    // installation's receipt before the parent builds. Adoption rechecks it.
    if (consent.kind === 'operator-decision' && deps.packageMcpJournal)
      for (const approval of consent.dependencyApprovals ?? []) {
        if (approval.registryTrustRevision === undefined) continue;
        const installed = deps.packageMcpJournal.currentInstallation(
          approval.id,
        );
        // An unreadable journal is a conflict, as in captureLocalPluginInstallation.
        if (installed.state === 'unavailable')
          throw new PluginInstallationConflict('record-unavailable');
        if (installed.state !== 'observed') continue;
        const trust = deps.packageMcpJournal.registryAcquisition(
          installed.installation,
        );
        if (trust.state === 'unavailable')
          throw new RegistryAcquisitionRefused('receipt-unavailable');
        if (
          !trust.receipt ||
          registryAcquisitionRevision(trust.receipt) !==
            approval.registryTrustRevision
        )
          throw new RegistryAcquisitionRefused('stale-review');
      }
    // #2998: decide install trust from THIS acquisition's own verification,
    // before any effect (the migration ran at entry).
    const installTrust = await preparePluginInstallTrust({
      projectHomeDir,
      pluginName,
      manifestName: manifest.name,
      sourceDigest:
        recovery?.originalSourceDigest ?? consentBasis.contentDigest,
      registrySigner: registryAcquisition?.signer ?? null,
      policy: deps.installTrust ?? defaultPluginInstallTrustPolicy(),
      ...(trustWitness ? { witness: trustWitness } : {}),
    });
    let permissionArtifact: CapturedPluginPermissionArtifact | undefined;
    let managedLifecycle:
      | Awaited<ReturnType<NonNullable<typeof installationService>['install']>>
      | undefined;
    if (isAgentPlugin && selectedRoot) pluginDir = selectedRoot.packageRoot;
    await settleEarlierPluginChange(deps, pluginName);
    // A folder that is there is somebody's, whatever its plugin.json says.
    const existing =
      priorInstallation || existsSync(pluginDir)
        ? await readManifestForRemoval(
            join(pluginDir, 'plugin.json'),
            pluginName,
            agentsDir,
            logger,
          )
        : null;
    // Dropping a review marker would expose its Skills to every Agent
    // inheriting the catalog. This also covers ordinary publisher updates.
    if (
      existing?.reviewDeclared &&
      (!staged.stationExtension?.reviewId ||
        (existing.reviewId &&
          existing.reviewId !== staged.stationExtension.reviewId))
    )
      throw new Error(
        'An update cannot remove or replace the review identity. Remove this review before installing a different plugin.',
      );
    const existingManifest = existing?.manifest ?? null;
    // Neither may run again unless this install succeeds.
    const priorOff = priorInterrupted || existing?.refused === true;
    const persistedAgentOwnership = existingManifest
      ? capturePersistedAgentOwnership(
          agentsDir,
          pluginName,
          withOwnedAgents(agentsDir, pluginName, existingManifest),
        )
      : new Map<string, string | undefined>();
    const hadExistingPlugin = existingManifest !== null;
    const retainedDependencyOwnership = (
      hadExistingPlugin
        ? readPluginDependencyOwnership(projectHomeDir, pluginName)
        : []
    ).filter(
      (entry) =>
        !recovery ||
        (entry.generation !== undefined &&
          recovery.dependencies.get(entry.id)?.generation === entry.generation),
    );
    // Even an inactive review reloads the Agent registry. Check inside the
    // configuration lease, before quiescing anything or changing its revision.
    if (staged.stationExtension?.reviewId && deps.hasActiveTurns?.())
      throw new PluginReviewBusyError();
    if (hadExistingPlugin) {
      eventSubscriptionQuiescence =
        (await deps.quiesceEventSubscriptions?.(pluginName)) ?? null;
      try {
        serverQuiescence = await quiescePluginPublicServerModule(
          pluginsDir,
          pluginName,
        );
      } catch (error) {
        eventSubscriptionQuiescence?.release();
        eventSubscriptionQuiescence = null;
        throw error;
      }
    }
    deps.beginConfigurationMutation?.();

    const dependencyResults: InstalledPluginResult['dependencies'] = [];
    // The parent is the root of this dependency walk even though its staged
    // tree is not copied until later. Seeding it closes edges back to an
    // already-installed parent during install-over instead of letting the
    // filesystem fast path disguise that self-cycle as satisfaction.
    const installingDependencyIds = new Set([pluginName]);
    let installedLayoutSlug: string | null = null;
    // archive#4288, review HIGH 3: this is a tree-mutating path like update
    // and uninstall — it deletes `<plugins>/<name>` and copies a new tree in
    // its place — so it holds the same per-plugin content lock they do. That
    // is what serializes it against a concurrent consent decision's
    // revalidate → commit span, and what forgets the memoized digest when it
    // releases. The lock is taken here rather than at the top of the function
    // because the plugin's NAME is not known until its manifest is read.
    return await withPluginContentLock(pluginsDir, pluginName, async () => {
      // #2998: the bytes installed under this name, read under the lock.
      const trustBytesBefore = computePluginContentDigest(
        pluginsDir,
        pluginName,
      );
      try {
        const installBackupRoot = createStationTempDirSync('plugin-install');
        backupRoot = installBackupRoot;
        recordRecoveryOwner(installBackupRoot, projectHomeDir);
        // Plugin directory + integrations are backed up BEFORE the grants
        // snapshot: backupPluginDurableState throws typed on a corrupt grants
        // store, and the destructive delete-and-restore rollback below is only
        // entered once the backup is COMPLETE (archive#1835 delta review). Gating on
        // backupRoot alone destroyed the installed plugin: the catch deleted
        // the live directory and then restored from a backup that was never
        // taken.
        if (hadExistingPlugin) {
          backupPluginOwnedIntegrations(
            join(projectHomeDir, 'integrations'),
            pluginName,
            installBackupRoot,
          );
        }
        backupPluginDurableState(projectHomeDir, installBackupRoot, pluginName);
        backupComplete = true;

        // The parent and every dependency publish under one cross-process
        // transaction. A provider collision cannot race between preflight and
        // dependency activation, and rollback retains the same outer fence.

        if (isAgentPlugin) {
          await policyAdmission?.assertCurrent();
          if (!recovery && !options?.releaseStage?.retained)
            await buildPlugin(tempDir, pluginName, manifest);
          assertPluginBundleAssetsContained(tempDir);
          const artifact = captureLocalPluginArtifact(tempDir);
          const service = await installationHostFor(deps).service(artifact);
          if (
            options?.dataPolicy === 'retain-and-reset' &&
            options.expectedInstallation === undefined
          )
            throw new Error(
              'Preview the current installation before starting with new data',
            );
          if (recovery && !recovery.current())
            throw new Error('Retained recovery changed; preview again');
          const origin =
            recovery?.origin ??
            pluginAcquisitionOrigin({
              projectHomeDir,
              source,
              registryId: options?.registryId
                ? (readRegistryCatalogSelection(options.registryId)?.itemId ??
                  options.registryId)
                : undefined,
              registryKey: options?.registryKey,
            });
          const activationPlan: PluginActivationPlan | undefined = isAgentPlugin
            ? {
                version: 1,
                ...(registryAcquisition ? { registryAcquisition } : {}),
                artifactDigest: artifact.digest,
                sourceDigest:
                  recovery?.originalSourceDigest ?? consentBasis.contentDigest,
                descriptorDigest: pluginActivationDescriptorDigest(manifest),
                origin,
                consent:
                  consent.kind === 'operator-decision'
                    ? {
                        ...consent,
                        grantRevision:
                          consent.grantRevision ??
                          requestGrants.revisionFor(pluginName),
                      }
                    : consent,
                previous: priorInstallation,
                ...(options?.activationParent
                  ? { parent: options.activationParent }
                  : {}),
                agents: (manifest.agents ?? [])
                  .filter((agent) => !skipSet.has(`agent:${agent.slug}`))
                  .map((agent) => ({
                    slug: agent.slug,
                    previousProject:
                      persistedAgentOwnership.get(agent.slug) ?? null,
                  })),
                ownedDependencies: retainedDependencyOwnership,
                skipped: [...skipSet],
              }
            : undefined;
          if (
            activationPlan &&
            (!deps.packageMcpJournal || !options?.activationSession)
          )
            throw new Error(
              'Station namespace activation requires an owned runtime installation session',
            );
          await options?.releaseStage?.recheck();
          managedLifecycle = await service.install({
            installation: pluginName,
            expected:
              options?.expectedInstallation !== undefined
                ? options.expectedInstallation
                : priorInstallation,
            artifact,
            origin,
            data: options?.dataPolicy,
            ...(activationPlan ? { activationPlan } : {}),
          });
          const installed = resolveInstalledPluginRoot(pluginsDir, pluginName);
          if (installed?.kind !== 'incarnation')
            throw new Error(
              'Selected plugin has no local execution materialization',
            );
          pluginDir = installed.packageRoot;
          const activationPermit = activationPlan
            ? registerInstalledPluginActivation(
                deps,
                pluginDir,
                manifest,
                managedLifecycle.selected,
              )
            : undefined;
          const captured = deps.packageMcpJournal
            ? activationPermit
              ? captureLocalPluginActivation(
                  pluginsDir,
                  deps.packageMcpJournal,
                  activationPermit,
                )
              : captureLocalPluginInstallation(
                  pluginsDir,
                  deps.packageMcpJournal,
                  pluginName,
                )
            : null;
          permissionArtifact = {
            pluginId: pluginName,
            digest: artifact.digest,
            isCurrent: () =>
              (captured
                ? captured.isCurrent()
                : resolveInstalledPluginRoot(pluginsDir, pluginName)
                    ?.generation === installed.generation) &&
              computePluginContentDigest(
                dirname(installed.packageRoot),
                basename(installed.packageRoot),
              ) === artifact.digest,
          };
        }

        for (const [index, dependency] of (
          manifest.dependencies ?? []
        ).entries()) {
          const resolvedDependency = resolvedDependencies[index]!;
          const dependencyResult = await installPluginDependency(
            resolvedDependency,
            pluginsDir,
            () => ({
              async resolveSource(id: string) {
                const entry = await resolveSinglePluginRegistryProvider(
                  id,
                  'acquire',
                );
                if (entry.source) {
                  admitRegistryAcquisition(entry);
                  if (!entry.provider.registryKey) {
                    throw new Error(
                      `Plugin registry provider for '${id}' has no source identity`,
                    );
                  }
                  // Source staging must preserve the same ownership refusal
                  // as provider.install, before it creates any target bytes.
                  assertRegistryInstallTargetAvailable(
                    projectHomeDir,
                    pluginsDir,
                    id,
                    entry.provider.registryKey,
                    id,
                  );
                  registryDependencyOwners.set(id, entry.provider.registryKey);
                }
                return entry.source;
              },
              async install(
                id: string,
                installOptions?: { expectedInstalledPluginName?: string },
              ) {
                const entry = await resolveSinglePluginRegistryProvider(
                  id,
                  'acquire',
                );
                admitRegistryAcquisition(entry);
                return entry.provider.install(id, installOptions);
              },
            }),
            buildPlugin,
            logger,
            installingDependencyIds,
            createdPluginTrees,
            approvedDependencyIds,
            dependencyLifecycle,
            dependencySourceRoot,
            createdPluginDigests,
          );
          dependencyResults.push({
            id: dependency.id,
            status: dependencyResult.success ? 'installed' : 'failed',
            error: dependencyResult.error,
          });
          if (!dependencyResult.success) {
            const refusal = findPluginConsentRefusedError(
              dependencyResult.cause,
            );
            if (refusal) throw refusal;
            const trustRefusal = findRegistryAcquisitionRefusal(
              dependencyResult.cause,
            );
            if (trustRefusal) throw trustRefusal;
            // `cause`, not just the message: a refused lock acquisition is a
            // typed error carrying WHICH plugins are waiting on each other,
            // and flattening it here is what left the routes with a sentence
            // they could only answer 500 to (archive#4309 follow-up).
            throw new Error(
              dependencyResult.error ||
                `Plugin dependency '${dependency.id}' failed to install`,
              { cause: dependencyResult.cause },
            );
          }
          // Source-backed registry dependencies were staged and validated by
          // Station, not provider.install. Publish their exact registry owner
          // under the same outer transaction; the durable backup restores
          // aliases if any later dependency or parent step fails.
          for (const [id, registryKey] of registryDependencyOwners) {
            if (createdPluginTrees.has(id)) {
              rememberRegistryInstall(projectHomeDir, id, registryKey, id);
            }
          }
        }

        // One cross-process publication transaction owns the fresh catalog
        // preflight through durable plugin copy. Without it two installs can
        // both observe an unused descriptor id and publish a collision.
        if (manifest.workspacePanes?.length) {
          const [conflict] = detectWorkspacePaneCatalogConflicts(
            manifest,
            projectHomeDir,
          );
          if (conflict) {
            throw new Error(
              `Workspace Pane '${conflict.id}' conflicts with existing declaration '${conflict.existingSource}' and cannot be installed.`,
            );
          }
        }

        if (manifest.layout && !skipSet.has(`layout:${manifest.layout.slug}`)) {
          const layoutSource = join(tempDir, manifest.layout.source);
          assertExistingPathInside(
            tempDir,
            layoutSource,
            'Plugin layout source',
          );
          if (existsSync(layoutSource)) {
            // #2995: refuse a layout whose contract fields the shell cannot
            // honour before anything is published, naming the field.
            const definition = JSON.parse(
              readFileSync(layoutSource, 'utf-8'),
            ) as unknown;
            assertInstallablePluginLayoutDeclaration(definition, {
              name: pluginName,
              layoutSlug:
                definition &&
                typeof definition === 'object' &&
                typeof (definition as { slug?: unknown }).slug === 'string'
                  ? (definition as { slug: string }).slug
                  : manifest.layout.slug,
              requestedPermissions: requiredPermissionsForManifest(manifest),
            });
            installedLayoutSlug = manifest.layout.slug;
          }
        }

        if (!isAgentPlugin) {
          scanPluginPromptGeneration(tempDir, pluginName);
          await buildPlugin(tempDir, pluginName, manifest);
          assertPluginBundleAssetsContained(tempDir);
          if (tempDir !== pluginDir) {
            const change = openPluginFolderChange(pluginsDir, pluginName);
            folderChange = change;
            await copyPluginTree(tempDir, change.incoming, {
              skipSpecialFiles: true,
            });
            replacePluginFolder(pluginsDir, change);
            completePluginFolder(change, 'aside');
          }
        }
        // The tree just changed. The lock's release forgets the memoized
        // digest, but reads happen INSIDE this span (`hasGrant` below, and
        // `rebindGrantsAfterContentChange`), so it is dropped here too —
        // O(1), and it is what stops those reads answering from a digest
        // taken before the install (archive#4288).
        forgetPluginContentDigest(pluginsDir, pluginName);

        await synchronizePluginAgentDefinitions({
          agentsDir,
          pluginDir,
          pluginName,
          projectHomeDir,
          manifest,
          previousManifest:
            existingManifest &&
            withOwnedAgents(agentsDir, pluginName, existingManifest),
          persistedOwnership: persistedAgentOwnership,
          installationGeneration: managedLifecycle?.selected.generation,
          cleanupGenerations: isAgentPlugin
            ? pluginGenerations(deps.packageMcpJournal, pluginName, [
                managedLifecycle!.selected.generation,
                ...(priorInstallation ? [priorInstallation.generation] : []),
              ])
            : undefined,
          include: (slug) => !skipSet.has(`agent:${slug}`),
          ...(options?.agentEngineFor
            ? {
                engineFor: options.agentEngineFor,
                engineForAddedAgentsOnly:
                  options.agentEngineForAddedAgentsOnly === true,
              }
            : {}),
          logger,
        });

        const copiedIntegrations = await publishPluginIntegrations({
          projectHomeDir,
          pluginName,
          ...(hadExistingPlugin && backupRoot
            ? { backupRetiredTo: join(backupRoot, 'integrations') }
            : {}),
          ...(isAgentPlugin
            ? {}
            : {
                stage: (stagingDir: string) =>
                  copyPluginIntegrations(pluginDir, stagingDir),
                ...(folderChange && {
                  stagePrevious: (stagingDir: string) =>
                    copyPluginIntegrations(
                      replacedPluginFolder(folderChange!),
                      stagingDir,
                    ),
                }),
              }),
        });
        integrationsPublished = true;
        for (const integrationId of copiedIntegrations) {
          logger.info(`Copied tool config: ${integrationId}`);
        }
        await autoInstallCopiedIntegrationCommands(
          copiedIntegrations,
          projectHomeDir,
          logger,
        );

        // archive#4288, review HIGH 2. Installing OVER an existing plugin is
        // a first-class path — it backs up, it has `hadExistingPlugin`, and
        // `assertRegistryInstallTargetAvailable` deliberately permits
        // reinstalling over the same registry item, which is how a registry
        // plugin gets a new version. It replaced the tree and then went
        // straight to `processInstallPermissions`, so the consent given to
        // the code it had just deleted carried over to the code that replaced
        // it, and `hasGrant(..., 'providers.register')` below loaded the new
        // code's providers under the old code's approval.
        //
        // So the update route's re-bind runs here too, on the same terms and
        // in the same position: after the tree is final, before the first
        // read of a grant. Permissions the new manifest newly derives are not
        // inherited either — `rebindGrantsAfterContentChange` re-derives from
        // `requiredPermissionsForManifest`, so a version that contributes a
        // `serverModule` where the old one did not starts without
        // `plugin.server`.
        const rebound = hadExistingPlugin
          ? await grantScope!.run(() =>
              rebindGrantsAfterContentChange(
                projectHomeDir,
                pluginName,
                manifest,
                permissionArtifact,
              ),
            )
          : { retained: [], withdrawn: [] };
        if (rebound.withdrawn.length > 0) {
          logger.info(
            'Plugin install over an existing plugin withdrew consent bound to the replaced content',
            {
              plugin: pluginName,
              withdrawn: rebound.withdrawn,
              retained: rebound.retained,
            },
          );
          eventBus?.emit('plugins:grants-changed', { name: pluginName });
        }
        const {
          autoGranted,
          consentGranted,
          pendingConsent,
          withdrawn: autoGrantWithdrew,
        } = await grantScope!.run(() =>
          processInstallPermissions(
            projectHomeDir,
            pluginName,
            requiredPermissionsForManifest(manifest),
            // The decision the gate above already refused to proceed without,
            // recorded against the tree that just landed rather than through a
            // second round trip after the mutation (archive#4288).
            { consented: consentedPermissions, artifact: permissionArtifact },
          ),
        );
        // Derived, not the `[]` a first install used to assert (archive#4288,
        // delta review). A first install CAN withdraw: a leftover grants
        // entry for this name — left by a hand-deleted plugin directory, or
        // by an uninstall that failed after the tree went — is `changed`
        // against the tree that just landed, so the auto-grant drops
        // everything it held. `rebindGrantsAfterContentChange` leaves the
        // record bound when it runs, so the two sets only ever overlap on a
        // path where both did work.
        const withdrewOnInstall = [
          ...new Set([...rebound.withdrawn, ...autoGrantWithdrew]),
        ];
        if (autoGrantWithdrew.length > 0) {
          logger.info(
            'Plugin install withdrew consent left over from an earlier installation under this name',
            { plugin: pluginName, withdrawn: autoGrantWithdrew },
          );
          eventBus?.emit('plugins:grants-changed', { name: pluginName });
        }
        // LP-W (update, kontourai/station#1419): the replaced generation's
        // tree and grants are gone and this holds the content lock command
        // admission takes. Effects admitted against any other generation are
        // captured. Ledger trouble is reported, never a veto of the install.
        let commandEffects: PluginCommandWithdrawalCapture = { kind: 'none' };
        if (hadExistingPlugin) {
          const digest =
            permissionArtifact?.digest ??
            computePluginContentDigest(dirname(pluginDir), basename(pluginDir));
          const current = digest
            ? pluginInstallationGeneration({
                generation: managedLifecycle?.selected.generation,
                digest,
              })
            : null;
          commandEffects = await withdrawPluginCommandEffects(projectHomeDir, {
            pluginId: pluginName,
            cause: 'update',
            captures: (effect) => effect.installationGeneration !== current,
          });
        }
        const droppedDependencyOwnership = retainedDependencyOwnership.filter(
          (entry) => !approvedDependencyIds.has(entry.id),
        );
        if (droppedDependencyOwnership.length > 0) {
          // Retire old graph members before replacing the ownership record.
          // If retirement fails, the helper restores every completed removal
          // and the old record remains authoritative for a retry. If a later
          // publication step fails, the outer catch restores these backups
          // alongside the old parent tree and grant/ownership snapshot.
          retiredDependencyBackups = await removeOwnedDependencyLifecycles({
            managedDeps: deps,
            ownershipHandoffs,
            dependencies: droppedDependencyOwnership,
            removedPluginName: pluginName,
            pluginsDir,
            projectHomeDir,
            backupRoot: installBackupRoot,
            logger,
            reconcileEngineConnections: deps.reconcileEngineConnections,
            settleProviderAdapterRetirements:
              deps.settleProviderAdapterRetirements,
          });
        }
        await recordPluginDependencyOwnership(
          projectHomeDir,
          pluginName,
          deriveDependencyOwnership(
            pluginsDir,
            createdPluginTrees,
            retainedDependencyOwnership,
            approvedDependencyIds,
            deps.packageMcpJournal,
            managedCreated,
            options?.activationSession,
          ),
          permissionArtifact,
        );
        const activeProviders = hasGrant(
          projectHomeDir,
          pluginName,
          'providers.register',
          undefined,
          permissionArtifact,
        )
          ? (manifest.providers ?? []).filter(
              (provider) => !skipSet.has(`provider:${provider.type}`),
            )
          : [];
        await loadPluginProviders(
          pluginsDir,
          pluginName,
          { ...manifest, providers: activeProviders },
          logger,
          {
            strict: true,
            beforeEffect: () =>
              policyAdmission?.assertCurrent() ?? Promise.resolve(undefined),
            ...(permissionArtifact
              ? (captureManagedPluginPermission(deps, pluginName) ?? {
                  artifact: permissionArtifact,
                  packageRoot: pluginDir,
                })
              : {}),
          },
        );
        await deps.reconcileEngineConnections?.(pluginName);

        const toolResults = await installRequiredPluginTools(
          manifest,
          skipSet,
          projectHomeDir,
          logger,
        );
        rememberRegistryInstall(
          projectHomeDir,
          options?.registryId,
          options?.registryKey,
          pluginName,
        );
        await deps.settleProviderAdapterRetirements?.();

        const dependencyPermissions: InstalledPluginResult['permissions']['dependencies'] =
          [];
        const inspectedDependencies = new Set<string>([pluginName]);
        const inspectDependencyPermissions = (
          installed: PluginManifest,
        ): void => {
          for (const dependency of installed.dependencies ?? []) {
            if (inspectedDependencies.has(dependency.id)) continue;
            inspectedDependencies.add(dependency.id);
            assertPluginNameSegment(dependency.id);
            const dependencyManifest = readPluginManifestFileSync(
              join(
                ownershipPackageRoot(
                  pluginsDir,
                  dependency.id,
                  deps.packageMcpJournal,
                  options?.activationSession,
                ) ?? join(pluginsDir, dependency.id),
                'plugin.json',
              ),
            );
            dependencyPermissions.push({
              id: dependency.id,
              pendingConsent: requiredPermissionsForManifest(dependencyManifest)
                .filter(
                  (permission) =>
                    !hasGrant(
                      projectHomeDir,
                      dependency.id,
                      permission,
                      undefined,
                      captureManagedPluginPermission(deps, dependency.id)
                        ?.artifact,
                    ),
                )
                .map((permission) => ({
                  permission,
                  tier: getPermissionTier(permission),
                })),
            });
            inspectDependencyPermissions(dependencyManifest);
          }
        };
        inspectDependencyPermissions(manifest);

        deferPluginActivationNotification(deps.activationSession!, () => {
          if (managedLifecycle) {
            const selected =
              deps.packageMcpJournal?.currentInstallation(pluginName);
            if (
              selected?.state !== 'observed' ||
              selected.installation.incarnation !==
                managedLifecycle.selected.generation ||
              !deps.packageMcpJournal!.admissionOpen(selected.installation)
            )
              return;
          }
          eventBus?.emit('plugins:installed', {
            name: pluginName,
            agents: manifest.agents?.map((agent) => agent.slug) || [],
          });
        });
        pluginInstalls.add(1, { plugin: pluginName });

        // #2998: the last fallible step, so a failed write rolls the whole
        // install back and an install never lands without its record.
        const trustedDigest =
          permissionArtifact?.digest ??
          computePluginContentDigest(dirname(pluginDir), basename(pluginDir));
        if (!trustedDigest) throw new PluginContentUnavailableError(pluginName);
        // Decided from what this content lock saw: the record read now, and
        // whether it described the bytes installed when the lock was taken.
        // A record that survived an uninstall, or bytes placed by hand, is
        // not an installation this record describes.
        const previousTrust = readPluginTrustRecord(
          projectHomeDir,
          pluginName,
          trustWitness,
        );
        if (previousTrust.state === 'unreadable')
          throw new PluginTrustRecordNewerError(pluginName);
        await writePluginTrustRecord(
          projectHomeDir,
          pluginName,
          pluginTrustRecordFor(
            { ...installTrust, previous: previousTrust },
            trustedDigest,
            new Date(),
            {
              installedBefore:
                pluginTrustForInstalledBytes(previousTrust, trustBytesBefore)
                  .state === 'recorded',
            },
          ),
          trustWitness,
        );

        if (folderChange) endPluginFolderChange(pluginsDir, folderChange);
        folderChange = undefined;
        dependencyLifecycle.commit?.();
        commitRemovedDependencies(retiredDependencyBackups);
        grantScope!.commit();
        return {
          success: true,
          ...(managedLifecycle ? { lifecycle: managedLifecycle } : {}),
          ...pluginCommandEffectFields(
            commandEffects,
            retiredDependencyBackups.map((backup) => backup.commandEffects),
          ),
          plugin: {
            name: pluginName,
            displayName: manifest.displayName,
            version: manifest.version,
            hasBundle: existsSync(join(pluginDir, 'dist', 'bundle.js')),
            agents: (manifest.agents || []).map((agent) => ({
              slug: agent.slug,
            })),
          },
          layout: installedLayoutSlug
            ? { slug: installedLayoutSlug }
            : undefined,
          tools: toolResults,
          dependencies: dependencyResults,
          permissions: {
            autoGranted,
            consentGranted,
            pendingConsent,
            dependencies: dependencyPermissions,
            withdrawn: withdrewOnInstall,
          },
        };
      } catch (installError) {
        // An indeterminate selection must be reconciled by its authority,
        // never inferred from a failed transport acknowledgement.
        if (isAgentPlugin && installError instanceof PluginInstallationPending)
          throw installError;
        // The folder before everything that can fail as well. A way back that
        // fails here is taken again at the next start or change.
        let folderError: unknown;
        try {
          if (folderChange)
            undoPluginFolderChange(pluginsDir, folderChange, {
              firstInstall: !hadExistingPlugin,
            });
        } catch (error) {
          folderError = error;
        }
        const dependencyCleanupFailures = await withPluginRetirementScope(
          pluginName,
          () =>
            removeDependencyTreesCreatedByThisInstall(
              pluginsDir,
              createdPluginTrees,
              pluginName,
              logger,
              ROLLBACK_LOCK_TIMEOUT_MS,
              async (dependencyId) => {
                if (managedCreated.has(dependencyId)) {
                  const current = await (
                    await installationHostFor(deps).service()
                  ).inspect(dependencyId);
                  if (
                    current?.generation !== managedCreated.get(dependencyId)
                  ) {
                    logger.warn(
                      'Preserved independently replaced dependency during rollback',
                      { plugin: dependencyId },
                    );
                    return true;
                  }

                  await uninstallInstalledPlugin(dependencyId, deps);
                  return true;
                }
                await dependencyLifecycle.rollback(dependencyId);
              },
              createdPluginDigests,
              deps.packageMcpJournal,
              options?.activationSession,
              projectHomeDir,
            ),
        );
        await rollbackOwnedGrants(grantScope);
        const error =
          dependencyCleanupFailures.length > 0
            ? new AggregateError(
                [installError, ...dependencyCleanupFailures],
                'Plugin install and dependency rollback both failed.',
              )
            : installError;
        if (folderError) throw recoveryRequired(error, folderError);
        if (hadExistingPlugin && !backupComplete) {
          // The failure happened while (or before) taking the backup: nothing
          // has touched the existing installation yet, and there is no complete
          // backup to restore from. Deleting the live plugin directory here
          // would be unrecoverable — fail the install and leave it alone
          // (archive#1835 delta review).
          throw error;
        }
        if (hadExistingPlugin && backupRoot && !priorOff) {
          try {
            if (isAgentPlugin) {
              if (managedLifecycle && priorInstallation) {
                const restored = await installationService!.compensate({
                  expected: managedLifecycle.selected,
                  retained: priorInstallation,
                  ...(priorActivationPlan
                    ? {
                        activationPlan: {
                          ...priorActivationPlan,
                          parent: options?.activationParent,
                        },
                      }
                    : {}),
                });
                pluginDir = selectedRoot!.packageRoot;
                registerInstalledPluginActivation(
                  deps,
                  pluginDir,
                  existingManifest!,
                  restored,
                  priorWasReady ? 'compensation' : 'install',
                );
                permissionArtifact = captureManagedPluginPermission(
                  deps,
                  pluginName,
                )?.artifact;
              }
            }
            // archive#4288, delta review MEDIUM 1. The memo currently holds
            // the digest of the tree this rollback just DELETED —
            // `rebindGrantsAfterContentChange` and `processInstallPermissions`
            // both refreshed it to the new tree's value before the failure.
            // `restorePluginDurableState` below puts the old grant record back
            // with the old digest, so `hasGrant(..., 'providers.register')`
            // would compare a restored v1 record against a memoized v2 digest,
            // derive `changed`, and load the restored plugin with NO providers
            // — a failed install silently unregistering a working plugin's
            // providers until the next restart. The lock's release forgets it
            // too, but that is after every read in here.
            forgetPluginContentDigest(pluginsDir, pluginName);
            if (integrationsPublished)
              await restorePluginOwnedIntegrations(
                projectHomeDir,
                pluginName,
                backupRoot,
              );
            await restorePluginDurableState(
              projectHomeDir,
              backupRoot,
              captureManagedPluginPermission(deps, pluginName)?.artifact,
            );
            await restoreRemovedDependencyLifecycles({
              backups: retiredDependencyBackups,
              pluginsDir,
              projectHomeDir,
              logger,
              reconcileEngineConnections: deps.reconcileEngineConnections,
              settleProviderAdapterRetirements:
                deps.settleProviderAdapterRetirements,
            });
            await rebindCompensatedDependencyOwnership(
              deps,
              pluginName,
              retiredDependencyBackups,
            );
            await synchronizePluginAgentDefinitions({
              agentsDir,
              pluginDir,
              pluginName,
              projectHomeDir,
              manifest: existingManifest,
              previousManifest: manifest,
              logger,
              persistedOwnership: persistedAgentOwnership,
              installationGeneration: isAgentPlugin
                ? (await installationService!.inspect(pluginName))?.generation
                : undefined,
              cleanupGenerations: isAgentPlugin
                ? [
                    priorInstallation!.generation,
                    ...(managedLifecycle
                      ? [managedLifecycle.selected.generation]
                      : []),
                  ]
                : undefined,
            });
            await loadPluginProviders(
              pluginsDir,
              pluginName,
              hasGrant(
                projectHomeDir,
                pluginName,
                'providers.register',
                undefined,
                permissionArtifact,
              )
                ? existingManifest
                : { ...existingManifest, providers: [] },
              logger,
              {
                strict: true,
                ...(permissionArtifact
                  ? (captureManagedPluginPermission(deps, pluginName) ?? {
                      artifact: permissionArtifact,
                      packageRoot: pluginDir,
                    })
                  : {}),
              },
            );
            await deps.reconcileEngineConnections?.(pluginName);
            await deps.settleProviderAdapterRetirements?.();
            await rollbackOwnershipHandoffs(ownershipHandoffs);
          } catch (rollbackError) {
            throw recoveryRequired(error, rollbackError);
          }
        } else {
          // Rollback failures must not REPLACE the original install failure —
          // aggregate both, matching the existing-plugin and uninstall branches
          // (archive#1835 delta review).
          try {
            if (isAgentPlugin) {
              // A failed reinstall over an interrupted change keeps the new
              // code selected but inactive, so the plugin can still be
              // recovered or removed.
              if (managedLifecycle && !priorOff) {
                await installationService!.withdraw(managedLifecycle.selected);
                if (deps.packageMcpJournal)
                  retirePluginActivation(
                    deps.activationSession,
                    deps.packageMcpJournal,
                    managedLifecycle.selected.generation,
                  );
              }
            }
            if (integrationsPublished) {
              if (!isAgentPlugin && hadExistingPlugin)
                await restorePluginOwnedIntegrations(
                  projectHomeDir,
                  pluginName,
                  backupRoot!,
                );
              else
                await publishPluginIntegrations({ projectHomeDir, pluginName });
            }
            if (backupRoot && backupComplete) {
              await restorePluginDurableState(
                projectHomeDir,
                backupRoot,
                captureManagedPluginPermission(deps, pluginName)?.artifact,
              );
            }
            // An old-format plugin that was off keeps the Agents it now has, and
            // the Projects they are in, for the next attempt.
            if (isAgentPlugin || !hadExistingPlugin)
              await synchronizePluginAgentDefinitions({
                agentsDir,
                pluginDir,
                pluginName,
                projectHomeDir,
                manifest: { ...manifest, agents: [] },
                previousManifest: manifest,
                cleanupGenerations: isAgentPlugin
                  ? managedLifecycle
                    ? [managedLifecycle.selected.generation]
                    : []
                  : undefined,
                logger,
              });
            const { replacePluginProvidersForSource } = await import(
              '../../providers/registries/registry.js'
            );
            await replacePluginProvidersForSource(pluginName, []);
            await deps.reconcileEngineConnections?.(pluginName);
            await deps.settleProviderAdapterRetirements?.();
            await rollbackOwnershipHandoffs(ownershipHandoffs);
          } catch (rollbackError) {
            throw recoveryRequired(error, rollbackError);
          }
        }
        if (folderChange) endPluginFolderChange(pluginsDir, folderChange);
        throw error;
      }
    });
  } finally {
    if (folderChange) leavePluginFolderChange(folderChange);
    leaveInstallGraph?.();
    await releaseInstallPublication?.();
    serverQuiescence?.release();
    eventSubscriptionQuiescence?.release();
    if (backupRoot && !retainBackup) {
      rmSync(backupRoot, { recursive: true, force: true });
    }
    if (
      tempDir.startsWith(join(pluginsDir, '.preview-')) &&
      existsSync(tempDir)
    ) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

interface PluginRemovalRecovery {
  root: string;
  capture(
    compensate: (
      parent?: NonNullable<PluginActivationPlan['parent']>,
    ) => Promise<PluginInstallationRevision | null>,
    commit: () => void,
  ): void;
}

export class PluginRemovalRefused extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409,
  ) {
    super(message);
  }
}

function checkRemovable(name: string) {
  try {
    assertRequiredSlotDefaultMutable(name, 'uninstall');
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw new PluginRemovalRefused(error.message, 400);
  }
}

export const uninstallInstalledPlugin: typeof uninstallInstalledPluginUnderContext =
  (...args) =>
    runOwnedPluginMutation(args[1], args[1].activationSession, (owned) =>
      uninstallInstalledPluginUnderContext(args[0], owned, args[2]),
    );

async function uninstallInstalledPluginUnderContext(
  name: string,
  deps: PluginInstallTransactionDeps,
  recovery?: PluginRemovalRecovery,
): Promise<
  { success: true; lifecycle?: unknown } & PluginCommandEffectResponseFields
> {
  checkRemovable(name);
  const requestGrants = publicationGrantRevisions(() =>
    observePluginGrantRevisions(deps.projectHomeDir),
  );
  const release = await acquirePluginPublicationLease(deps.projectHomeDir, () =>
    acquireFileMutationLockAsync(
      join(deps.projectHomeDir, 'plugin-install-publication.mutation'),
    ),
  );
  try {
    await ensureCanonicalRegistryInstallAliases(deps.projectHomeDir);
    const installedName =
      resolveInstalledPluginName(deps.projectHomeDir, deps.pluginsDir, name) ||
      name;
    checkRemovable(installedName);
    return await withPluginContentLock(deps.pluginsDir, installedName, () =>
      uninstallPluginUnderPublication(
        name,
        deps,
        installedName,
        recovery,
        requestGrants,
      ),
    );
  } finally {
    await release();
  }
}

/**
 * Refuses a change to a plugin another change still holds, before anything is
 * touched. An interrupted one is not refused: this change finishes or replaces it.
 */
function assertPluginChangeNotHeld(
  journal: PackageMcpAdmissionJournal | undefined,
  installation: PackageMcpInstallation,
): void {
  switch (journal?.retirementHold(installation)?.state) {
    case 'running':
      throw new Error(
        'Another Station is still removing or updating this plugin. Wait for it to finish, then try again.',
      );
    case 'possibly-running':
    case 'unproven':
      throw new Error(
        'Station can’t tell whether another Station is still working on this plugin. Open Apps › Library to confirm that none is, then try again.',
      );
    case 'this-station':
      throw new Error(
        'An earlier change to this plugin didn’t finish. Restart Station, then try again.',
      );
  }
}

/**
 * A removal or an install must also work once the plugin's files are gone. It
 * comes after the check that nobody else is changing the plugin. A plugin that
 * was not cut off never gets a new, empty data folder on the way: that is said.
 */
function restoreSelectedPluginPlace(
  pluginsDir: string,
  journal: PackageMcpAdmissionJournal | undefined,
  pluginName: string,
  purpose: 'removal' | 'install',
): void {
  const current = journal?.currentInstallation(pluginName);
  if (current?.state !== 'observed') return;
  assertPluginChangeNotHeld(journal, current.installation);
  const { materialization, dataScope } = current.installation;
  if (!materialization || !dataScope) return;
  const selected = { generation: materialization, dataScope };
  const state = pluginPlaceState(pluginsDir, pluginName, selected);
  if (state === 'whole') return;
  if (
    state === 'data-missing' &&
    purpose === 'install' &&
    !journal!.retirementInterrupted(current.installation)
  )
    throw new PluginDataMissingError();
  restoreMissingPluginPlace(pluginsDir, pluginName, selected);
}

/** The raw text of these names a temporary file, not what to do about it. */
function storageWriteRefused(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return (
    code === 'EACCES' ||
    code === 'EPERM' ||
    code === 'EROFS' ||
    code === 'ENOSPC'
  );
}

async function uninstallPluginUnderPublication(
  name: string,
  deps: PluginInstallTransactionDeps,
  installedPluginName: string,
  recovery?: PluginRemovalRecovery,
  requestGrants?: PluginGrantRevisionSnapshot,
): Promise<
  { success: true; lifecycle?: unknown } & PluginCommandEffectResponseFields
> {
  const { agentsDir, eventBus, logger, pluginsDir, projectHomeDir } = deps;
  if (
    deps.reviewedRemoval?.name === installedPluginName &&
    pluginRemovalRevision(deps.packageMcpJournal, installedPluginName) !==
      deps.reviewedRemoval.revision
  )
    throw new PluginChangedSinceReviewError();
  await settleEarlierPluginChange(deps, installedPluginName);
  restoreSelectedPluginPlace(
    pluginsDir,
    deps.packageMcpJournal,
    installedPluginName,
    'removal',
  );
  const captured = deps.packageMcpJournal
    ? captureLocalPluginInstallation(
        pluginsDir,
        deps.packageMcpJournal,
        installedPluginName,
      )
    : null;
  const selectedRoot = deps.packageMcpJournal
    ? captured?.root
    : resolveInstalledPluginRoot(pluginsDir, installedPluginName);
  const pluginDir =
    selectedRoot?.packageRoot ?? join(pluginsDir, installedPluginName);
  // The selected installed directory is the uninstall identity. A mutable
  // manifest may describe what needs cleanup, but it cannot rename the
  // principal whose grants, providers, integrations, or host record are
  // removed.
  const pluginName = installedPluginName;

  if (!existsSync(pluginDir)) {
    throw new PluginRemovalRefused('Plugin not found', 404);
  }

  const grantScope = createPluginGrantMutationScope(
    projectHomeDir,
    pluginName,
    { expectedRevision: requestGrants?.revisionFor(pluginName) },
  );
  let backupRoot: string | null = null;
  let removedDependencyBackups: RemovedDependencyBackup[] = [];
  const ownershipHandoffs: PluginDependencyOwnershipHandoff[] = [];
  let isAgentPlugin = false;
  try {
    const raw = JSON.parse(
      readFileSync(join(pluginDir, 'plugin.json'), 'utf8'),
    ) as Record<string, unknown>;
    isAgentPlugin =
      raw.$schema ===
      'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
  } catch {
    // The authoritative manifest read below owns the uninstall refusal.
  }
  const { manifest, refused, reviewId } = await readManifestForRemoval(
    join(pluginDir, 'plugin.json'),
    installedPluginName,
    agentsDir,
    logger,
  );
  const managed = isAgentPlugin || selectedRoot?.kind === 'incarnation';
  if (managed && manifest.name !== pluginName)
    throw new PluginRemovalRefused(
      'Installed plugin manifest identity does not match its directory',
      409,
    );
  if (managed && selectedRoot?.kind !== 'incarnation')
    throw new PluginIncarnationError('migration-required');
  const installationService = managed
    ? await installationHostFor(deps).service()
    : null;
  const priorInstallation = installationService
    ? await installationService.inspect(pluginName)
    : null;
  const priorJournal = deps.packageMcpJournal?.currentInstallation(pluginName);
  if (
    captured?.installation &&
    (priorInstallation?.generation !== captured.installation.incarnation ||
      priorInstallation.materialization !== selectedRoot?.generation ||
      priorJournal?.state !== 'observed' ||
      priorJournal.installation.incarnation !==
        captured.installation.incarnation)
  )
    throw new PluginRemovalRefused(
      'Plugin installation changed before removal; reload before retrying',
      409,
    );
  if (priorJournal?.state === 'observed')
    assertPluginChangeNotHeld(
      deps.packageMcpJournal,
      priorJournal.installation,
    );
  let telemetryPublisher: TelemetryPublisherId | undefined;
  if (manifest.telemetry && priorJournal?.state === 'observed') {
    const trust = deps.packageMcpJournal!.registryAcquisition(
      priorJournal.installation,
    );
    if (
      trust.state === 'observed' &&
      trust.receipt?.signer &&
      trust.receipt.registryId === manifest.telemetry.publisher
    ) {
      telemetryPublisher = pluginTelemetryPublisherId(
        trust.receipt.registryKeyDigest,
        trust.receipt.registryId,
      );
    }
  }
  const priorWasReady =
    priorJournal?.state === 'observed' &&
    deps.packageMcpJournal!.admissionOpen(priorJournal.installation);
  const priorActivationPlan =
    priorJournal?.state === 'observed'
      ? deps.packageMcpJournal!.activationPlan(priorJournal.installation)
      : null;
  // Finishing a change whose Station ended partway, or removing a plugin whose
  // manifest is refused. Either way the plugin is not running and a failure
  // here must not start it, so nothing is put back: withdrawal comes last,
  // every step before it can be repeated, and the next attempt continues.
  const finishing =
    refused ||
    (priorJournal?.state === 'observed' &&
      deps.packageMcpJournal!.retirementInterrupted(priorJournal.installation));
  if (managed && !priorInstallation)
    throw new Error('Package installation authority is unavailable');
  let lifecycle:
    | Awaited<ReturnType<NonNullable<typeof installationService>['withdraw']>>
    | undefined;
  if (
    !managed &&
    existsSync(join(projectHomeDir, 'agent-plugin-data', pluginName))
  )
    throw new PluginIncarnationError('migration-required');
  // Destructive dependency cleanup reads only Station's host-owned install
  // authority. The parent manifest and every file in its mutable tree are
  // untrusted uninstall inputs and cannot mint ownership over another plugin.
  const ownedDependencies = readPluginDependencyOwnership(
    projectHomeDir,
    installedPluginName,
  );
  if (reviewId && deps.hasActiveTurns?.()) throw new PluginReviewBusyError();
  const eventSubscriptionQuiescence =
    (await deps.quiesceEventSubscriptions?.(pluginName)) ?? null;
  let serverQuiescence: PluginPublicServerQuiescence;
  try {
    serverQuiescence = await quiescePluginPublicServerModule(
      pluginsDir,
      pluginName,
    );
  } catch (error) {
    eventSubscriptionQuiescence?.release();
    throw error;
  }
  deps.beginConfigurationMutation?.();
  // Captured BEFORE any agent directory deletion (archive#1004 review
  // HIGH-1 residual b) — if a later step in this try block throws, the
  // catch block's rollback `synchronizePluginAgentDefinitions` call can no
  // longer recover human-assigned ownership by reading the (by-then
  // already-deleted) directories itself; it needs this map instead.
  let persistedAgentOwnership: ReadonlyMap<string, string | undefined> =
    new Map();
  // Destructive rollback requires this flag, never backupRoot existence: a
  // PARTIAL backup (copy failed midway, or the grants snapshot threw) must
  // fail the uninstall without deleting the live plugin and "restoring" an
  // incomplete copy (archive#1835 delta-2 review; same invariant as install).
  let folderChange: PluginFolderChange | undefined;
  let backupComplete = false;
  let compensatedInstallation: PluginInstallationRevision | null = null;
  const compensateRemoval = async (
    parent?: NonNullable<PluginActivationPlan['parent']>,
  ): Promise<PluginInstallationRevision | null> => {
    if (!backupRoot || !backupComplete) return null;
    if (managed) {
      const observed = await installationService!.inspect(pluginName);
      const expected =
        compensatedInstallation ?? (lifecycle ? null : priorInstallation);
      if ((observed?.generation ?? null) !== (expected?.generation ?? null))
        throw new Error('Plugin selection changed before removal compensation');
      if (!compensatedInstallation) {
        compensatedInstallation = await installationService!.compensate({
          expected,
          retained: priorInstallation!,
          ...(priorActivationPlan
            ? { activationPlan: { ...priorActivationPlan, parent } }
            : {}),
        });
        registerInstalledPluginActivation(
          deps,
          pluginDir,
          manifest,
          compensatedInstallation,
          priorWasReady ? 'compensation' : 'install',
        );
      }
    } else if (folderChange)
      undoPluginFolderChange(pluginsDir, folderChange, { firstInstall: false });
    await restoreRemovedDependencyLifecycles({
      backups: removedDependencyBackups,
      ...(compensatedInstallation
        ? {
            activationParent: {
              installation: pluginName,
              generation: compensatedInstallation.generation,
            },
          }
        : {}),
      pluginsDir,
      projectHomeDir,
      logger,
      reconcileEngineConnections: deps.reconcileEngineConnections,
      settleProviderAdapterRetirements: deps.settleProviderAdapterRetirements,
    });
    // Defensive, for the same reason as the install rollback above
    // (archive#4288, delta review MEDIUM 1). Nothing in the uninstall
    // path refreshes the memo today, so this rollback's `hasGrant` is
    // correct by luck rather than by construction; a restored tree is a
    // tree whose memoized digest must not be trusted, whoever wrote it.
    forgetPluginContentDigest(pluginsDir, pluginName);
    // An old-format plugin's own are removed only once its removal counts.
    if (managed)
      await restorePluginOwnedIntegrations(
        projectHomeDir,
        pluginName,
        backupRoot,
      );
    await rollbackOwnedGrants(grantScope);
    await restorePluginDurableState(
      projectHomeDir,
      backupRoot,
      captureManagedPluginPermission(deps, pluginName)?.artifact,
    );
    await rebindCompensatedDependencyOwnership(
      deps,
      pluginName,
      removedDependencyBackups,
    );

    if (managed)
      await synchronizePluginAgentDefinitions({
        agentsDir,
        pluginDir,
        pluginName,
        projectHomeDir,
        manifest,
        previousManifest: { ...manifest, agents: [] },
        logger,
        persistedOwnership: persistedAgentOwnership,
        installationGeneration: compensatedInstallation?.generation,
      });
    const permission = captureManagedPluginPermission(deps, pluginName);
    await loadPluginProviders(
      pluginsDir,
      pluginName,
      hasGrant(
        projectHomeDir,
        pluginName,
        'providers.register',
        undefined,
        permission?.artifact,
      )
        ? manifest
        : { ...manifest, providers: [] },
      logger,
      {
        strict: true,
        ...permission,
      },
    );
    await deps.reconcileEngineConnections?.(pluginName);
    await deps.settleProviderAdapterRetirements?.();
    await rollbackOwnershipHandoffs(ownershipHandoffs);
    return managed ? await installationService!.inspect(pluginName) : null;
  };

  let resumeTelemetry: (() => void) | undefined;
  let restoreTelemetry: (() => Promise<void>) | undefined;
  const rollbackTelemetry = async () => {
    await restoreTelemetry?.();
    restoreTelemetry = undefined;
    resumeTelemetry?.();
    resumeTelemetry = undefined;
  };
  try {
    if (telemetryPublisher) {
      try {
        resumeTelemetry =
          await deps.beforeTelemetryRemoval?.(telemetryPublisher);
      } catch {
        logger.warn('Plugin uninstall feedback unavailable');
      }
      restoreTelemetry = await retirePluginTelemetry(
        projectHomeDir,
        telemetryPublisher,
      );
    }
    backupRoot = recovery?.root ?? createStationTempDirSync('plugin-uninstall');
    if (recovery) mkdirSync(backupRoot, { recursive: true });
    backupPluginOwnedIntegrations(
      join(projectHomeDir, 'integrations'),
      pluginName,
      backupRoot,
    );
    // Last: throws typed on a corrupt grants store, before which every other
    // backup element is already complete.
    backupPluginDurableState(projectHomeDir, backupRoot, pluginName);
    backupComplete = true;
    if (!managed) {
      folderChange = openPluginFolderChange(pluginsDir, pluginName);
      withdrawPluginFolder(pluginsDir, folderChange);
    }

    const owned = withOwnedAgents(agentsDir, pluginName, manifest);
    if (managed && owned.agents) {
      persistedAgentOwnership = capturePersistedAgentOwnership(
        agentsDir,
        pluginName,
        owned,
      );
      await removePluginAgentDefinitions(
        agentsDir,
        projectHomeDir,
        pluginName,
        owned,
        pluginGenerations(deps.packageMcpJournal, pluginName, [
          priorInstallation!.generation,
        ]),
      );
    }

    await grantScope.run(() => revokeAllGrants(projectHomeDir, pluginName));
    if (managed)
      await publishPluginIntegrations({
        projectHomeDir,
        pluginName,
        backupRetiredTo: join(backupRoot, 'integrations'),
      });
    const withdrawSelection = async () => {
      lifecycle = await installationService!.withdraw(priorInstallation!);
      if (deps.packageMcpJournal)
        retirePluginActivation(
          deps.activationSession,
          deps.packageMcpJournal,
          priorInstallation!.generation,
        );
    };
    if (managed && !finishing) await withdrawSelection();
    const { replacePluginProvidersForSource } = await import(
      '../../providers/registries/registry.js'
    );
    await replacePluginProvidersForSource(pluginName, []);
    await deps.settleProviderAdapterRetirements?.();
    await deps.removeEngineConnections?.(pluginName);
    removedDependencyBackups = await removeOwnedDependencyLifecycles({
      managedDeps: deps,
      ownershipHandoffs,
      dependencies: ownedDependencies,
      removedPluginName: pluginName,
      pluginsDir,
      projectHomeDir,
      backupRoot,
      logger,
      reconcileEngineConnections: deps.reconcileEngineConnections,
      settleProviderAdapterRetirements: deps.settleProviderAdapterRetirements,
    });
    forgetRegistryInstallsForPlugin(
      projectHomeDir,
      installedPluginName,
      name === installedPluginName ? undefined : name,
    );
    await removePluginHostRecord(projectHomeDir, pluginName);
    if (managed && finishing) await withdrawSelection();
    // LP-W (removal, kontourai/station#1419): the plugin's authority is gone
    // and this still holds its content lock, which command admission takes.
    // Ledger trouble is reported as commandEffectsUnavailable; it never vetoes
    // or rolls back the removal (owner decision F1).
    const commandEffects = await withdrawPluginCommandEffects(projectHomeDir, {
      pluginId: pluginName,
      cause: 'removal',
      captures: () => true,
    });

    if (folderChange) {
      completePluginFolder(folderChange, 'deleting');
      const removed = folderChange;
      folderChange = undefined;
      try {
        await removePluginContributions(deps, pluginName);
        endPluginFolderChange(pluginsDir, removed);
      } catch (error) {
        // It is removed. The next start, or Reload plugins, clears the rest.
        leavePluginFolderChange(removed);
        logger.error('Parts of a removed plugin could not be deleted yet', {
          plugin: pluginName,
          error: errorMessage(error),
        });
      }
    }
    eventBus?.emit('plugins:removed', {
      name: pluginName,
      ...(managed ? { retained: true } : {}),
    });
    pluginUninstalls.add(1, { plugin: pluginName });
    logger.info('Plugin removed', { plugin: pluginName });
    const finishRemoval = () => {
      commitRemovedDependencies(removedDependencyBackups);
      grantScope.commit();
    };
    if (recovery)
      recovery.capture(async (parent) => {
        const restored = finishing ? null : await compensateRemoval(parent);
        await rollbackTelemetry();
        return restored;
      }, finishRemoval);
    else finishRemoval();
    return {
      success: true,
      ...(lifecycle ? { lifecycle } : {}),
      ...pluginCommandEffectFields(
        commandEffects,
        removedDependencyBackups.map((backup) => backup.commandEffects),
      ),
    };
  } catch (error) {
    if (finishing) {
      if (folderChange)
        try {
          undoPluginFolderChange(pluginsDir, folderChange, {
            firstInstall: false,
          });
          endPluginFolderChange(pluginsDir, folderChange);
        } catch (undoError) {
          logger.error('A plugin change could not be taken back yet', {
            plugin: pluginName,
            error: errorMessage(undoError),
          });
        }
      commitRemovedDependencies(removedDependencyBackups);
      grantScope.commit();
      await rollbackTelemetry().catch((telemetryError) =>
        logger.warn('Plugin telemetry could not be restored', {
          plugin: pluginName,
          error: errorMessage(telemetryError),
        }),
      );
      logger.error('Plugin removal could not be finished', {
        plugin: pluginName,
        error: errorMessage(error),
      });
      throw new Error(
        storageWriteRefused(error)
          ? 'Station couldn’t change its own files, so the removal is still unfinished and the plugin stays off. Check the permissions and free space of Station’s data folder, then try again.'
          : `The removal is still unfinished and the plugin stays off: ${errorMessage(error)}`,
        { cause: error },
      );
    }
    try {
      await compensateRemoval();
      if (folderChange) endPluginFolderChange(pluginsDir, folderChange);
      await rollbackTelemetry();
    } catch (rollbackError) {
      logger.error('Plugin removal and restore failed', {
        plugin: pluginName,
        error: errorMessage(error),
        restoreError: errorMessage(rollbackError),
      });
      throw new AggregateError(
        [error, rollbackError],
        'Station couldn’t remove this plugin or fully restore it. Try removing it again. If that fails, restart Station first.',
      );
    }
    logger.error('Plugin removal failed; the plugin was restored', {
      plugin: pluginName,
      error: errorMessage(error),
    });
    throw storageWriteRefused(error)
      ? new Error(
          'Station couldn’t change its own files, so this plugin was not removed. Check the permissions and free space of Station’s data folder, then try again.',
          { cause: error },
        )
      : error;
  } finally {
    if (folderChange) leavePluginFolderChange(folderChange);
    serverQuiescence.release();
    eventSubscriptionQuiescence?.release();
    if (backupRoot && !recovery) {
      rmSync(backupRoot, { recursive: true, force: true });
    }
  }
}

function registryClaimCarriesSignature(claim: unknown): boolean {
  if (typeof claim !== 'object' || claim === null) return false;
  const signature = Object.getOwnPropertyDescriptor(claim, 'signature')?.value;
  return typeof signature === 'object' && signature !== null;
}

/**
 * #4521: ACQUISITION admission for a resolved registry entry, run before any
 * package byte is fetched. Under `unsignedPackages: false` an entry whose
 * registry claim carries no signature is refused. A signed claim is checked
 * against the host's trusted keys after the fetch
 * (capturePluginRegistryAcquisition), because the signature covers the
 * package bytes. Lookups for removal never call this.
 */
function admitRegistryAcquisition(match: { claim?: unknown }): void {
  if (
    managedPolicyRequiresSignedPackages() &&
    !registryClaimCarriesSignature(match.claim)
  )
    throw new RegistryAcquisitionRefused('managed-signature-required');
}

/**
 * The registry entry `id` names, found through the registries the managed
 * policy lets Station read. A lookup only: it admits nothing.
 */
async function lookupPluginRegistryInstall(
  id: string,
  purpose: RegistryResolutionPurpose,
): Promise<{ source: string; registryKey: string; claim?: unknown } | null> {
  try {
    const match = await resolveSinglePluginRegistryProvider(id, purpose);
    if (!match.source) {
      return null;
    }
    if (!match.provider.registryKey) {
      throw new Error(
        `Plugin registry provider for '${id}' does not expose a stable source identity`,
      );
    }
    return {
      source: match.source,
      registryKey: match.provider.registryKey,
      claim: match.claim,
    };
  } catch (error) {
    if (errorMessage(error).startsWith('No plugin registry provider')) {
      return null;
    }
    throw error;
  }
}

/**
 * The registry entry `id` names, admitted for ACQUISITION: install, preview,
 * update. Lookups for removal use {@link isRegistryPluginRemovalTarget}.
 */
export async function resolvePluginRegistryInstall(
  id: string,
): Promise<{ source: string; registryKey: string } | null> {
  const match = await lookupPluginRegistryInstall(id, 'acquire');
  if (!match) return null;
  admitRegistryAcquisition(match);
  return { source: match.source, registryKey: match.registryKey };
}

/**
 * Whether `id` names a registry plugin that the shared uninstall removes
 * (#4521). Removal only narrows what this Station runs, so no managed limit
 * blocks it: no signature admission applies, and when the policy refuses
 * every registry that could list `id`, that registry is not contacted and
 * the local install record (`config/registry-installs.json`) answers.
 */
export async function isRegistryPluginRemovalTarget(
  id: string,
  projectHomeDir: string,
): Promise<boolean> {
  try {
    return (await lookupPluginRegistryInstall(id, 'lookup')) !== null;
  } catch (error) {
    if (
      error instanceof ManagedPluginRegistryLookupRefusal ||
      error instanceof ManagedRegistryRefusal
    )
      return Object.hasOwn(readRegistryInstallAliases(projectHomeDir), id);
    throw error;
  }
}

export async function readRegistryPluginAvailability(projectHomeDir: string) {
  await ensureCanonicalRegistryInstallAliases(projectHomeDir);
  const entries = (
    await import('../../providers/registries/registry.js')
  ).getPluginRegistryProviders();

  const groups = await Promise.all(
    entries.map(async (entry) => {
      const [available, installed] = await Promise.all([
        entry.provider.listAvailable(),
        entry.provider.listInstalled(),
      ]);
      const installedIds = new Set(installed.map((item) => String(item.id)));
      return available.map((item) => ({
        ...item,
        source: entry.source,
        installed: installedIds.has(String(item.id)),
      }));
    }),
  );

  return groups.flat();
}

export async function capturePluginRegistryAcquisition(
  source: string,
  manifest: PluginManifest,
  sourceDigest: string,
  deps: Pick<
    PluginInstallTransactionDeps,
    'registryTrustPolicyAuthority' | 'projectHomeDir'
  >,
  registryId?: string,
  registryKey?: string,
  previous?: import('./registry-acquisition.js').RegistryAcquisitionReceipt,
) {
  const policyAdmission =
    await deps.registryTrustPolicyAuthority?.captureAdmission();
  if (
    !policyAdmission &&
    (previous ||
      (await observeAppConfigFile(deps.projectHomeDir))?.registryTrust !==
        undefined)
  )
    throw new RegistryAcquisitionRefused();
  const registryObservation = registryId
    ? await resolveSinglePluginRegistryProvider(registryId, 'acquire')
    : undefined;
  if (registryObservation?.claim !== undefined && !policyAdmission)
    throw new RegistryAcquisitionRefused('policy-unavailable');
  if (
    registryObservation &&
    (registryObservation.source !== source ||
      registryObservation.provider.registryKey !== registryKey)
  )
    throw new RegistryAcquisitionRefused();
  const registryAcquisition = policyAdmission
    ? await verifyRegistryAcquisition({
        admission: policyAdmission,
        registryId: registryId
          ? (readRegistryCatalogSelection(registryId)?.itemId ?? registryId)
          : undefined,
        registryKey: registryKey,
        fresh: registryObservation?.fresh === true,
        claim: registryObservation?.claim,
        source,
        pluginName: manifest.name,
        packageVersion: manifest.version,
        observedSourceDigest: sourceDigest,
        previous: previous,
      })
    : undefined;
  // #4521: a managed `unsignedPackages: false` turns every registry install
  // into one that needs a signature from a key the host's own
  // `registryTrust` lists. It adds no key: with no trust policy, or none for
  // this registry, there is no signer and the install is refused.
  if (
    managedPolicyRequiresSignedPackages() &&
    (registryId !== undefined || registryKey !== undefined) &&
    !registryAcquisition?.signer
  )
    throw new RegistryAcquisitionRefused('managed-signature-required');
  return { policyAdmission, registryAcquisition };
}

async function captureRetainedPluginRegistryAcquisition(
  authorization: RetainedRecoveryAuthorization,
  deps: PluginInstallTransactionDeps,
  receipt:
    | import('./registry-acquisition.js').RegistryAcquisitionReceipt
    | undefined,
) {
  const captured = retainedRecoveryAuthorizations.get(authorization);
  if (
    !captured?.current() ||
    !receipt ||
    !isDeepStrictEqual(captured.registryReceipt, receipt)
  )
    throw new RegistryAcquisitionRefused();
  const policyAdmission =
    await deps.registryTrustPolicyAuthority?.captureAdmission();
  if (!policyAdmission || !captured.current())
    throw new RegistryAcquisitionRefused();
  return {
    policyAdmission,
    registryAcquisition: await verifyRetainedRegistryAcquisition(
      policyAdmission,
      receipt,
    ),
  };
}
