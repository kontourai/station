/**
 * Project Routes - project and layout management
 */

import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  pairingScopeIncludes,
} from '@kontourai/station-contracts/environment-security';
import {
  describeKnowledgeRepoRootProblem,
  type KnowledgeNamespaceConfig,
  knowledgeRepoRootProblem,
} from '@kontourai/station-contracts/knowledge';
import {
  assertNoRetiredLayoutKeys,
  BUILTIN_SESSION_BOARD_LAYOUT,
  BUILTIN_TASKS_LAYOUT,
  type LayoutConfig,
  type LayoutMetadataReadView,
  type LayoutReadView,
  type LayoutWorkspaceBinding,
  layoutUsesRepositoryWorkspace,
  RetiredLayoutKeyError,
} from '@kontourai/station-contracts/layout';
import type { PluginManifest } from '@kontourai/station-contracts/plugin';
import {
  describeProjectSlugConflict,
  nextAvailableProjectSlug,
  type ProjectConfig,
  type ProjectRunLocations,
  type ProjectSlugConflict,
} from '@kontourai/station-contracts/project';
import type { ProjectChatDefaultsView } from '@kontourai/station-contracts/project-chat-defaults';
import {
  PROJECT_CHECKOUT_FRESHNESS_PREVIEW_ID,
  type ProjectCheckoutFreshness,
} from '@kontourai/station-contracts/project-checkout-freshness';
import {
  type ProjectDeletionChannels,
  projectDeletionRefusal,
} from '@kontourai/station-contracts/project-deletion';
import type { ProjectResourceBindOutcome } from '@kontourai/station-contracts/project-identity';
import { PROJECT_LIFECYCLE_ACTIONS } from '@kontourai/station-contracts/project-lifecycle';
import type {
  ProjectMemberAction,
  ProjectMembershipScope,
} from '@kontourai/station-contracts/project-membership';
import type { AgentOwnershipRef } from '@kontourai/station-contracts/project-reference-integrity';
import {
  normalizeProjectAgentScope,
  validateLayoutAgentReferences,
  validateProjectAgentScope,
} from '@kontourai/station-contracts/project-reference-integrity';
import {
  MAX_COORDINATOR_CONCURRENT_TASKS,
  PROJECT_ROOM_COORDINATOR_PREVIEW_ID,
  parseProjectRoomCoordinatorSettings,
} from '@kontourai/station-contracts/project-room-coordinator';
import {
  MAX_PULL_REQUEST_FIX_ATTEMPTS,
  parseProjectPullRequestWatchSettings,
} from '@kontourai/station-contracts/pull-request-watch';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { BROWSER_PANE_DEPLOYMENT_CAPABILITY } from '@kontourai/station-contracts/workspace-browser-pane';
import { WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-browser-preview';
import {
  WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR_ID,
  WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID,
  WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR_ID,
} from '@kontourai/station-contracts/workspace-coding-panels';
import { WORKSPACE_PLUGIN_DRAFT_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-plugin-draft-pane';
import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import {
  ManagedSettingLockedError,
  managedSettingRefusalBody,
  projectUpdatesWithoutLockedFields,
} from '../../domain/managed-settings.js';
import {
  FileStorageAlreadyExistsError,
  FileStorageConflictError,
  FileStorageNotFoundError,
  FileStorageUnavailableError,
} from '../../domain/project-file-transactions.js';
import {
  assertSafeLayoutPathSegment,
  type IStorageAdapter,
} from '../../domain/storage-adapter.js';
import {
  isOperatorInPersonNotAgent,
  mayChooseWorkingDirectory,
  mayGrantFullAccess,
  WORKING_DIRECTORY_NOT_GRANTED_CODE,
} from '../../security/coding-authority.js';
import {
  managedApprovalCeilingRefusalBody,
  managedCeilingRefuses,
} from '../../security/managed-approval-ceiling.js';
import { isOperatorActingInPerson } from '../../security/narrowed-operator-device.js';
import {
  grantedPairingScope,
  type PairingScopeContextStore,
} from '../../security/pairing-route-scopes.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import type { StationKitObservabilityRegistry } from '../../services/kits/kit-observability-registry.js';
import type { KnowledgeService } from '../../services/knowledge/knowledge-service.js';
import {
  layoutPluginBindingWithheld,
  resolveLayoutPaneReferences,
  withoutPluginBinding,
  withPluginBindingRestored,
} from '../../services/layouts/layout-pane-reference.js';
import {
  type LayoutDeclarationRecord,
  type LayoutDeclarationSources,
  memoizeLayoutDeclarationSources,
  resolveLayoutReadDeclaration,
  withoutClientLayoutDeclaration,
} from '../../services/layouts/layout-presentation-declaration.js';
import { DistributionProfileService } from '../../services/plugins/distribution-profile-service.js';
import { hasGrant } from '../../services/plugins/plugin-permissions.js';
import type { CheckoutRemoteReader } from '../../services/projects/checkout-remote-reader.js';
import { findGitEntryOnPath } from '../../services/projects/checkout-remote-reader.js';
import type { ProjectBindingsStore } from '../../services/projects/project-binding-store.js';
import {
  ProjectCreationConflict,
  ProjectCreationRunning,
  ProjectCreationService,
  requestedProjectPublisher,
} from '../../services/projects/project-creation-service.js';
import type { ProjectDeletionCleanup } from '../../services/projects/project-deletion-cleanup.js';
import { readProjectDeletion } from '../../services/projects/project-deletion-preview.js';
import { hasWorkRecords } from '../../services/projects/project-deletion-stores.js';
import {
  type FolderReader,
  guestsInProjectFolder,
  projectCheckout,
} from '../../services/projects/project-folder-guests.js';
import {
  discoverProjectIconCandidates,
  withDiscoveredProjectIcon,
} from '../../services/projects/project-icon-discovery.js';
import { ProjectIdentityService } from '../../services/projects/project-identity-service.js';
import {
  ProjectLibraryBusyError,
  ProjectLibraryPathError,
  ProjectLibraryPermissionError,
  ProjectLibraryUnavailableError,
  type ProjectLibraryUploads,
} from '../../services/projects/project-library-uploads.js';
import type { ProjectLifecycleService } from '../../services/projects/project-lifecycle-service.js';
import { ProjectMembershipRefusal } from '../../services/projects/project-membership-store.js';
import {
  PLACE_PROBLEMS,
  ProjectPlaceError,
} from '../../services/projects/project-places.js';
import {
  describeProjectResolution,
  type ProjectManifestRecordReader,
  type ProjectResolutionBindingReader,
  type ProjectResourceResolverLike,
} from '../../services/projects/project-resolution-view.js';
import {
  type BindProjectResourceRefusalCode,
  bindProjectResource,
  type ProjectBindingWriter,
  type ProjectManifestReader,
} from '../../services/projects/project-resource-binder.js';
import { guardProjectResponse } from '../../services/projects/project-response-guard.js';
import {
  ProjectFullAccessDefaultRefusal,
  type ProjectService,
} from '../../services/projects/project-service.js';
import { ShortNameInUseError } from '../../services/projects/project-short-names.js';
import { resolveProjectWorkspacePath } from '../../services/projects/project-workspace-path.js';
import {
  RepositoryAcquisitionConflict,
  RepositoryAcquisitionService,
} from '../../services/projects/repository-acquisition-service.js';
import { workspacePaneAvailabilityMetricAttributes } from '../../services/projects/workspace-pane-availability-resolver.js';
import { readCurrentWorkspacePaneCatalog } from '../../services/projects/workspace-pane-catalog.js';
import {
  projectBindingOperations,
  projectOps,
  projectPaneCatalogDuration,
  projectResolutionRouteRequests,
  workspacePaneAvailabilityResolutions,
} from '../../telemetry/metrics.js';
import { createKeyedSerialQueue } from '../../utils/keyed-serial-queue.js';
import { createLogger } from '../../utils/logger.js';
import { pathAccessFailure } from '../../utils/path-access-failure.js';
import { expandTilde, shortenHome } from '../../utils/paths.js';
import { projectLayoutCatalogItems } from '../plugins/plugin-identity-enumeration.js';
import {
  errorMessage,
  getBody,
  param,
  projectCreateSchema,
  projectLayoutApplySchema,
  projectLayoutCreateSchema,
  projectLayoutFromPluginSchema,
  projectLayoutUpdateSchema,
  projectReorderSchema,
  projectResourceBindSchema,
  projectUpdateSchema,
  validate,
} from '../schemas/schemas.js';
import { keptHomeDataFor } from '../system/kept-home-data.js';
import {
  layoutRepositoryId,
  withDerivedWorkingDirectory,
  withoutPersistedWorkingDirectory,
} from './layout-working-directory.js';
import { createOperatorSetupRoutes } from './operator-setup-routes.js';
import { createProjectAnswers, memberProjectView } from './project-answers.js';
import { createProjectIdentityRoutes } from './project-identity-routes.js';
import {
  admitProjectLayoutWrite,
  projectFolderRefusal,
} from './project-layout-admission.js';
import { createRepositoryAcquisitionRoutes } from './repository-acquisition-routes.js';
import {
  createWorkspacePanePreviewRoutes,
  type SessionWorkspaceDirectory,
} from './workspace-pane-previews.js';

/** Read a plugin's layout.json to create a layout reference */
/**
 * The contribution a Project layout records: the installation's identity,
 * without the catalog's `lifecycleGeneration`. That changes with every
 * enablement change and reinstall, which is what a related occurrence needs
 * to tell installations apart, not what a layout binds; and the stored layout
 * shape is strict, so an older server keeps reading what this one writes.
 */
function layoutBindingContribution<
  T extends { lifecycleGeneration?: string | null },
>(contribution: T): Omit<T, 'lifecycleGeneration'>;
function layoutBindingContribution<
  T extends { lifecycleGeneration?: string | null },
>(contribution: T | undefined): Omit<T, 'lifecycleGeneration'> | undefined;
function layoutBindingContribution<
  T extends { lifecycleGeneration?: string | null },
>(contribution: T | undefined): Omit<T, 'lifecycleGeneration'> | undefined {
  if (contribution === undefined) return undefined;
  const { lifecycleGeneration: _lifecycleGeneration, ...binding } =
    contribution;
  return binding;
}

function readPluginLayout(projectHomeDir: string, pluginName: string) {
  const pluginFile = join(projectHomeDir, 'plugins', pluginName, 'plugin.json');
  if (!existsSync(pluginFile)) return null;
  const plugin = JSON.parse(
    readFileSync(pluginFile, 'utf-8'),
  ) as PluginManifest;
  if (!plugin.layout) return null;

  const layoutFile = join(
    projectHomeDir,
    'plugins',
    pluginName,
    plugin.layout.source || 'layout.json',
  );
  if (!existsSync(layoutFile)) return null;
  const definition = JSON.parse(readFileSync(layoutFile, 'utf-8'));
  // Refused by name rather than read past: this definition is copied into the
  // project's stored layout config, so a retired key would be persisted and
  // then dropped by every reader downstream (review M1).
  assertNoRetiredLayoutKeys(definition, `Plugin '${pluginName}' layout`);
  return definition;
}

/**
 * archive#1503 review H2 — a PLUGIN may not anchor a knowledge namespace to a
 * project repo, and saying so is not a limitation.
 *
 * `PluginManifest.knowledge.namespaces` is typed `KnowledgeNamespaceConfig[]`,
 * so it inherited `repoRoot` the moment that field existed, and the function
 * below copies plugin-declared namespaces into the project VERBATIM. A plugin
 * cannot know a project's declared resources — those are canonical remotes
 * specific to that project — so any `repoRoot` a plugin declares is a guess,
 * and a wrong guess makes the project's manifest UNREADABLE, failing every seam
 * closed until someone hand-edits storage.
 *
 * Refusing at install time, by name, is therefore both the safe answer and the
 * honest one: there is no case where a plugin legitimately knows this value.
 * A project-level anchor is written by the operator, on the project, and is
 * validated against the declared set there.
 */
function refusePluginRepoAnchors(
  pluginName: string,
  namespaces: readonly KnowledgeNamespaceConfig[],
): void {
  const anchored = namespaces.filter((namespace) => namespace.repoRoot);
  if (anchored.length === 0) return;
  throw new Error(
    `Plugin "${pluginName}" declares a repo-anchored knowledge namespace (${anchored
      .map((namespace) => namespace.id)
      .join(
        ', ',
      )}), which a plugin cannot do: a repo anchor names one of THIS project's declared resources, and a plugin has no way to know them. Remove the anchor from the plugin, or add the namespace on the project instead. Nothing was saved.`,
  );
}

async function registerPluginNamespaces(
  storageAdapter: IStorageAdapter,
  projectSlug: string,
  manifest: PluginManifest,
  expectedProjectId?: string,
): Promise<void> {
  const namespaces = manifest.knowledge?.namespaces;
  if (!namespaces?.length) return;
  const revision = storageAdapter.projectRevision(projectSlug);
  const project = revision.value;
  if (expectedProjectId && project.id !== expectedProjectId)
    throw new FileStorageConflictError(
      'Project identity changed before starter preparation.',
    );
  const existing: KnowledgeNamespaceConfig[] =
    project.knowledgeNamespaces ?? [];
  const existingIds = new Set(existing.map((n) => n.id));
  const toAdd = namespaces.filter((n) => !existingIds.has(n.id));
  if (!toAdd.length) return;
  await revision.replace({
    ...project,
    knowledgeNamespaces: [...existing, ...toAdd],
  });
}

type ProjectSchedule = Pick<
  SchedulerJob,
  'name' | 'provider' | 'unattendedPrincipal'
>;

interface ProjectRouteDeps {
  libraryUploads?: ProjectLibraryUploads;
  projectSharingEnabled?: (slug: string) => boolean;
  repositoryAcquisitions?: RepositoryAcquisitionService;
  projectRepositoryHeld?: (localProjectId: string, request: Request) => boolean;
  repositoryDiscoveryCurrent?: (request: Request) => boolean;
  identityMutationCurrent?: (
    request: Request,
    choosingDirectory: boolean,
  ) => boolean;
  /**
   * #2476: the directory a session of this project runs in, for a caller
   * allowed to read it — so a file preview of that conversation reads its
   * isolated worktree rather than the checkout.
   */
  sessionWorkspaceDirectory?: SessionWorkspaceDirectory;
  /** The frame origin, only when this request's client can reach it. */
  visualFileFrameOrigin?: (c: Context) => string | undefined;
  /** Restricts the catalogue to a member’s Projects or answers directly. */
  memberProjectAdmissions?: (c: Context) => Promise<
    | Response
    | readonly {
        scope: ProjectMembershipScope;
        actions: readonly ProjectMemberAction[];
      }[]
    | undefined
  >;
  memberProjectAdmission?: (
    c: Context,
    slug: string,
  ) => Promise<
    | { scope: ProjectMembershipScope; actions: readonly ProjectMemberAction[] }
    | null
    | undefined
  >;
  /**
   * v2 (E-20): whether a member caller owns the Project, so it may delete
   * it. Only consulted when {@link memberProjectAdmission} names a member.
   */
  memberIsProjectOwner?: (c: Context, slug: string) => Promise<boolean>;
  /**
   * Whether this caller is the Station's owner in person, with full standing
   * (not a person, not the owner's narrowed device). Deleting a Project is
   * final and the owner's alone; absent, the Project rules above decide.
   */
  mayDeleteProject?: (c: Context) => Promise<boolean>;
  projectCatalogueCurrent?: (
    c: Context,
    admittedScopes: readonly ProjectMembershipScope[],
  ) => Promise<boolean>;
  listAgents?: () => Promise<AgentOwnershipRef[]> | AgentOwnershipRef[];
  layoutCatalog?: DistributionProfileService;
  /** Existing Kit lifecycle authority; pane discovery only reads its snapshot. */
  kitObservabilityRegistry?: StationKitObservabilityRegistry;
  /**
   * #3994: a session id the terminal socket issued (a UUID) closes in
   * TerminalSessions, under the caller's own terminal authority and only
   * inside this Project. `false` when it is not this Project's session or
   * the caller may not operate it.
   */
  closeScopedTerminal?: (
    request: Request,
    projectId: string,
    terminalId: string,
  ) => Promise<boolean>;
  /** #3994: ends a deleted Project's running terminal sessions. */
  endProjectTerminals?: (projectId: string) => Promise<number | undefined>;
  /**
   * #5069: Pause/Resume and Archive/Unarchive. Absent (route-only tests),
   * the lifecycle route answers 503 and Delete stops no turns.
   */
  projectLifecycle?: ProjectLifecycleService;
  /**
   * The `project-pause-archive` preview gates only Pause.
   */
  projectLifecyclePreview?: FeaturePreviewSelector;
  /**
   * #5063: the `project-room-coordinator` preview. Absent or off, the
   * coordinator settings write is refused.
   */
  roomCoordinatorPreview?: FeaturePreviewSelector;
  /** #5070: the scheduled jobs that belong to a Project. */
  projectSchedules?: {
    list(projectId: string): Promise<ProjectSchedule[]>;
  };
  /** Counts the documents Delete removes, and clears their search index. */
  knowledge?: Pick<KnowledgeService, 'countDocumentsInProject' | 'indexesOf'>;
  /** Removes what a Project left outside its folder, now or at the next start. */
  deletionCleanup?: Pick<
    ProjectDeletionCleanup,
    'claim' | 'ready' | 'begin' | 'removed' | 'abandon' | 'finish'
  >;
  /** #5069: what Delete keeps, for its confirmation. */
  countProjectTasks?: (project: Pick<ProjectConfig, 'id' | 'slug'>) => number;
  countProjectSessions?: (slug: string) => number;
  /** Where the Tasks of any Project work. */
  workspaceRoots?: () => readonly string[];
  /** Overridden in tests; otherwise Station's one helper process. */
  folders?: FolderReader;
  /** Channels and people, for the question before Delete and its refusal. */
  projectChannels?: (
    project: Pick<ProjectConfig, 'id'>,
    request: Request,
  ) => ProjectDeletionChannels;
  principalIdOf?: (request: Request) => string | undefined;
  /** Whether the Project's Browser keeps logins and visited pages. */
  hasProjectBrowserData?: (project: Pick<ProjectConfig, 'id'>) => boolean;
  /** Whether what was typed and shown in its terminals is kept. */
  hasProjectTerminalHistory?: (
    project: Pick<ProjectConfig, 'id'>,
  ) => Promise<boolean>;
  /** Schedules that work in the Project and don't belong to it. */
  countSchedulesIn?: (
    project: Pick<ProjectConfig, 'id' | 'slug'>,
  ) => Promise<number>;
  countProjectAutomations?: (
    project: Pick<ProjectConfig, 'id' | 'slug'>,
  ) => number;
  /**
   * archive#3778 — `OperatingStateService.hasBuilderRun`, the ONE Builder-run
   * predicate the Board's nav entry and route guard already consume. Injected
   * rather than re-derived so the Pane catalogue answers the same question the
   * same way; absent (layout-only route tests), the catalogue offers every
   * layout as it always did.
   */
  hasBuilderRun?: (projectSlug: string) => boolean;
  /**
   * archive#1502 — the resolution surface's dependencies.
   *
   * Injected as ONE object rather than defaulted here on purpose. A
   * `ProjectResourceResolver` that constructs its own `FileStorageAdapter`
   * answers from a different project store than the runtime was built over —
   * a recorded slice-3b review finding, which `station-runtime.ts` closes by
   * pinning `source` to the runtime's own adapter. Defaulting it in this
   * module would reintroduce it behind a route instead of behind a service.
   * Absent (as in the layout-only route tests), the two routes report an
   * honest 501 rather than answering from a store nobody chose.
   */
  resolution?: ProjectResolutionRouteDeps;
  /**
   * Whether the request's own caller may see a named plugin (#2067) — the
   * projection `PluginVisibilityService` derives, bound per request.
   *
   * The catalogue IS an enumeration boundary — it carries every plugin's
   * name, version, `plugins/<name>` source and lifecycle state — so a plugin
   * outside the projection is ABSENT from `contributions`, `descriptors`,
   * `instances` and `availability` alike. That is the discovery half.
   *
   * The REFERENCE half is #2090, and it is live: the layout read routes
   * consult `services/layouts/layout-pane-reference.ts`, which withholds
   * everything naming the owning plugin (the live `plugins/<name>` merge,
   * the catalog backfill, `config.plugin`, `catalogContribution`, the
   * plugin's global actions) and emits a causeless per-tab verdict the host
   * renders a placeholder from. The layout list, apply, and from-plugin
   * paths read the same predicate (#2103), so a hidden plugin and a name
   * nobody installed answer identically on every one of them.
   *
   * Absent (the layout-only route tests), no visibility fact is produced and
   * availability resolves exactly as before.
   */
  canSeePlugin?: (c: Context, pluginId: string) => boolean;
  /**
   * #90: whether THIS deployment mounts the Browser pane's server browser
   * (personal hosts only). The catalogue derives the Browser pane's
   * availability from it; absent means unknown, which fails closed.
   */
  browserPaneDeployment?: 'supported' | 'unsupported';
  /**
   * What a new chat in a Project starts with for the request's caller
   * (`ProjectChatDefaultsService.view`). Absent: `GET /:slug/chat-defaults`
   * answers 501 rather than inventing a view.
   */
  chatDefaults?: (
    c: Context,
    project: ProjectConfig,
    options: { mayGrantFullAccess: boolean; includeWorktreeBase: boolean },
  ) => ProjectChatDefaultsView | Promise<ProjectChatDefaultsView>;
  /**
   * How far the Project's checkout is behind its upstream, behind the
   * `stale-project-checkout` preview. Absent: `GET /:slug/checkout-freshness`
   * answers 501.
   */
  checkoutFreshness?: {
    preview: FeaturePreviewSelector;
    read: (project: ProjectConfig) => Promise<ProjectCheckoutFreshness>;
  };
}

/**
 * archive#1502. The route owns no resolution logic; it owns the
 * envelope, the status map, and the telemetry.
 */
export interface ProjectResolutionRouteDeps {
  resolver: ProjectResourceResolverLike;
  manifests: ProjectManifestRecordReader & ProjectManifestReader;
  bindings: ProjectBindingWriter &
    ProjectResolutionBindingReader &
    Partial<Pick<ProjectBindingsStore, 'confirmProjectBinding'>>;
  readRemotes: CheckoutRemoteReader;
}

/**
 * §3.6's repair action returns a REASON on refusal, and the status separates
 * "you gave me something wrong" from "what you gave me conflicts with what is
 * recorded". Neither ever records a binding — see `project-resource-binder.ts`
 * decision 1.
 */
const logger = createLogger({ name: 'projects-routes' });
const catalogApplies = createKeyedSerialQueue();

function projectMutationStatus(
  error: unknown,
  fallback: 400 | 404 = 400,
): 400 | 403 | 404 | 409 | 503 {
  // #4517: the managed policy locks a setting this write overrides.
  if (error instanceof ManagedSettingLockedError) return 403;
  if (error instanceof FileStorageConflictError) return 409;
  if (error instanceof FileStorageNotFoundError) return 404;
  if (error instanceof FileStorageUnavailableError) return 503;
  // Delete refused before anything was removed.
  if (error instanceof ProjectLibraryBusyError) return 503;
  if (error instanceof ProjectLibraryPermissionError) return 503;
  if (error instanceof ProjectLibraryPathError) return 409;
  if (error instanceof ProjectLibraryUnavailableError) return 503;
  return fallback;
}

function lifecycleFieldRefusal(c: Context) {
  return c.json(
    {
      success: false,
      error: 'Pause or archive a Project with its lifecycle controls.',
      persisted: false,
    },
    400,
  );
}

function projectMutationMessage(error: unknown): string {
  if (error instanceof FileStorageConflictError) {
    return 'Project storage changed before the operation could commit';
  }
  if (error instanceof FileStorageNotFoundError) return 'Project not found';
  if (error instanceof FileStorageUnavailableError) {
    return 'Project storage is unavailable';
  }
  if (error instanceof ProjectLibraryBusyError)
    return "Somebody is using this Project's files right now, so nothing was deleted. Try again in a moment.";
  if (
    error instanceof ProjectLibraryPermissionError &&
    process.platform === 'win32'
  )
    return "Windows didn't let Station move this Project's files. Somebody may still be using them, or Station has no permission. Nothing was deleted. If it keeps happening, check the folder's permissions.";
  if (error instanceof ProjectLibraryPermissionError)
    return "Station doesn't have permission to move this Project's Library folder, so nothing was deleted. Check the folder's permissions and try again.";
  if (error instanceof ProjectLibraryPathError)
    return "The Project's Library folder changed, so nothing was deleted. Try again.";
  if (error instanceof ProjectLibraryUnavailableError)
    return 'The Library is unavailable on this host, so nothing was deleted.';
  return errorMessage(error);
}

function projectReadFailure(
  error: unknown,
  resource: 'Project' | 'Layout',
): { error: string; status: 404 | 500 } {
  if (error instanceof FileStorageNotFoundError) {
    const missingResource = error.message.startsWith('Project ')
      ? 'Project'
      : resource;
    return { error: `${missingResource} not found`, status: 404 };
  }
  logger.error(`${resource} storage read failed`, {
    error: error instanceof Error ? error.message : 'non-Error thrown',
  });
  return { error: `${resource} storage is unavailable`, status: 500 };
}

const BIND_REFUSAL_STATUS: Record<BindProjectResourceRefusalCode, 400 | 409> = {
  'path-not-found': 400,
  'path-not-absolute': 400,
  'path-not-a-directory': 400,
  // archive#1503: the request named a resource this project does not declare —
  // "you gave me something wrong", not a conflict with what is recorded.
  'unknown-resource': 400,
  'no-resources-declared': 409,
  ambiguous: 409,
  unverifiable: 409,
  'remotes-do-not-intersect': 409,
};

/**
 * The scope `PUT /config/app` requires — the authority that writing a
 * Station setting takes. Named here so the coupling in
 * `refuseUnscopedWorkspaceIsolationWrite` is a reference to that route's
 * tier rather than a second, drifting opinion about it.
 */
const PROJECT_WORKSPACE_ISOLATION_SCOPE = PAIRING_SCOPE_ORCHESTRATION_OPERATE;

/**
 * `GET /api/projects`: the Project catalogue a request may receive — every
 * Project for the operator's own requests, and for an authenticated shared
 * member only the Projects it currently reads, as member views, re-checked
 * for currentness before delivery. Exported so `/api/boot`'s `projects`
 * section answers from this same decision rather than a copy.
 */
export function createProjectCatalogueReader(
  projectService: Pick<ProjectService, 'listProjects'>,
  deps: Pick<
    ProjectRouteDeps,
    | 'memberProjectAdmissions'
    | 'projectCatalogueCurrent'
    | 'projectSharingEnabled'
  >,
): (c: Context) => Promise<Response> {
  return async (c) => {
    try {
      const admissions = await deps.memberProjectAdmissions?.(c);
      if (admissions instanceof Response) return admissions;
      const readable = admissions?.map(({ scope }) => scope);
      const allowed = readable
        ? new Set(
            readable.map(
              (scope) => `${scope.localProjectId}:${scope.localProjectSlug}`,
            ),
          )
        : undefined;
      const projects = await projectService.listProjects();
      const displayProjects = allowed
        ? projects
        : await Promise.all(projects.map(withDiscoveredProjectIcon));
      const currentAdmissions = allowed
        ? ((await deps.memberProjectAdmissions?.(c)) ?? [])
        : undefined;
      if (currentAdmissions instanceof Response) return currentAdmissions;
      const currentScopes = currentAdmissions?.map(({ scope }) => scope);
      const currentReadable = currentScopes
        ? new Set(
            currentScopes.map(
              (scope) => `${scope.localProjectId}:${scope.localProjectSlug}`,
            ),
          )
        : undefined;
      if (allowed) c.header('Cache-Control', 'no-store');
      const response = c.json({
        success: true,
        data:
          allowed && currentReadable && currentAdmissions
            ? projects
                .filter(
                  (project) =>
                    allowed.has(`${project.id}:${project.slug}`) &&
                    currentReadable.has(`${project.id}:${project.slug}`),
                )
                .map((project) => {
                  const admission = currentAdmissions.find(
                    ({ scope }) =>
                      scope.localProjectId === project.id &&
                      scope.localProjectSlug === project.slug,
                  )!;
                  return memberProjectView(project, admission.actions);
                })
            : displayProjects.map((project) =>
                deps.projectSharingEnabled?.(project.slug)
                  ? { ...project, sharingEnabled: true }
                  : project,
              ),
      });
      if (!allowed || !currentReadable || !readable || !currentScopes)
        return response;
      const admitted = readable.filter(
        (scope) =>
          projects.some(
            (project) =>
              project.id === scope.localProjectId &&
              project.slug === scope.localProjectSlug,
          ) &&
          currentScopes.some(
            (current) =>
              current.localProjectId === scope.localProjectId &&
              current.portableProjectId === scope.portableProjectId &&
              current.localProjectSlug === scope.localProjectSlug,
          ),
      );
      return await guardProjectResponse(response, async () =>
        deps.projectCatalogueCurrent
          ? await deps.projectCatalogueCurrent(c, admitted)
          : false,
      );
    } catch (error: unknown) {
      // Anonymous or unresolved callers have no Project rules. Paired
      // Stations admitted by the Station gate keep their catalogue.
      if (
        error instanceof ProjectMembershipRefusal &&
        error.code === 'forbidden'
      )
        return c.json({ success: false, error: 'Forbidden' }, 403);
      logger.error('Project storage list failed', {
        error: error instanceof Error ? error.message : 'non-Error thrown',
      });
      return c.json(
        { success: false, error: 'Project storage is unavailable' },
        500,
      );
    }
  };
}

function bound<T>(
  count: ((subject: T) => number) | undefined,
  subject: T,
): (() => number) | undefined {
  return count && (() => count(subject));
}

export function createProjectRoutes(
  projectService: ProjectService,
  storageAdapter: IStorageAdapter,
  projectHomeDir: string,
  deps: ProjectRouteDeps = {},
) {
  const app = new Hono();
  app.route(
    '/',
    createOperatorSetupRoutes(
      projectHomeDir,
      storageAdapter,
      deps.repositoryDiscoveryCurrent,
    ),
  );
  const acquisitions =
    deps.repositoryAcquisitions ??
    new RepositoryAcquisitionService(projectHomeDir, () =>
      projectService.listProjects(),
    );
  const creationRequests = new ProjectCreationService(
    projectHomeDir,
    storageAdapter,
  );
  app.route(
    '/',
    createRepositoryAcquisitionRoutes(
      acquisitions,
      deps.repositoryDiscoveryCurrent,
    ),
  );
  const resolution = deps.resolution;
  const answers = createProjectAnswers<Context>(deps.memberProjectAdmission);
  /** What went wrong, without naming a folder to anybody but the owner. */
  const mutationMessage = (c: Context, error: unknown) =>
    answers.message(
      c,
      c.req.param('slug') ?? '',
      projectMutationMessage(error),
    );

  const listProjectCatalogue = createProjectCatalogueReader(
    projectService,
    deps,
  );
  app.route(
    '/',
    createProjectIdentityRoutes(
      resolution
        ? new ProjectIdentityService(
            projectService,
            storageAdapter,
            resolution.manifests,
            resolution.readRemotes,
            () => resolution.bindings.hostAliases(),
          )
        : undefined,
      resolution?.bindings.findBinding &&
        resolution.bindings.confirmProjectBinding
        ? {
            acquisitions,
            bindings: {
              findBinding: resolution.bindings.findBinding.bind(
                resolution.bindings,
              ),
              confirmProjectBinding:
                resolution.bindings.confirmProjectBinding.bind(
                  resolution.bindings,
                ),
              upsertProjectBinding:
                resolution.bindings.upsertProjectBinding.bind(
                  resolution.bindings,
                ),
            },
            current:
              deps.repositoryDiscoveryCurrent ?? isOperatorInPersonNotAgent,
          }
        : undefined,
      deps.identityMutationCurrent,
      deps.projectRepositoryHeld && resolution
        ? (request, projectId, portableId) =>
            deps.projectRepositoryHeld!(projectId, request) ||
            resolution.bindings
              .read()
              .bindings.some((binding) => binding.projectId === portableId)
        : undefined,
    ),
  );
  const layoutCatalog =
    deps.layoutCatalog ?? new DistributionProfileService(projectHomeDir);

  /**
   * Where a layout read's declaration comes from (#2995): the installed
   * plugin's current catalog definition — parsed once, by the catalog, with
   * its refusals — and the plugin's own permission grants. One set per
   * request: the catalog listing, each declaration and each grant are read at
   * most once however many rows the request answers.
   */
  function layoutDeclarationSources(): LayoutDeclarationSources {
    let listed: ReturnType<typeof layoutCatalog.listLayouts> | undefined;
    return memoizeLayoutDeclarationSources({
      pluginDeclaration(pluginName, contributionId) {
        try {
          listed ??= layoutCatalog.listLayouts();
          const item = listed.find(
            (candidate) =>
              candidate.source === 'plugin' &&
              candidate.plugin === pluginName &&
              (contributionId === undefined || candidate.id === contributionId),
          );
          if (item?.lifecycle.state !== 'installed' || !item.enabled)
            return null;
          const { definition } = layoutCatalog.resolveForCatalog(item.id);
          return {
            ...(definition.primary ? { primary: definition.primary } : {}),
            ...(definition.presentation
              ? { presentation: definition.presentation }
              : {}),
            ...(definition.drillIns ? { drillIns: definition.drillIns } : {}),
          };
        } catch (error) {
          logger.debug('Layout declaration unavailable', {
            plugin: pluginName,
            error,
          });
          return null;
        }
      },
      pluginHoldsPermission: (pluginName, permission) =>
        hasGrant(projectHomeDir, pluginName, permission, logger),
    });
  }
  const layoutReadDeclaration = (
    layout: LayoutDeclarationRecord,
    withheld: boolean,
    sources: LayoutDeclarationSources = layoutDeclarationSources(),
  ) => resolveLayoutReadDeclaration(layout, { withheld, sources });

  async function readKnownAgents(): Promise<AgentOwnershipRef[] | undefined> {
    return deps.listAgents ? await deps.listAgents() : undefined;
  }

  /**
   * This request's own plugin projection (#2067), or `undefined` when the
   * composition supplied none.
   *
   * Every layout handler below reads it through this one binding so that
   * "absent means nothing is withheld" is decided once, rather than in each
   * handler where one of them would eventually get it backwards.
   */
  function viewerPluginSight(
    c: Context,
  ): ((pluginId: string) => boolean) | undefined {
    const canSeePlugin = deps.canSeePlugin;
    return canSeePlugin ? (pluginId) => canSeePlugin(c, pluginId) : undefined;
  }

  /**
   * archive#1497 — the single source of truth for a coding layout's working
   * directory.
   *
   * This deliberately does NOT swallow a read failure. An earlier revision
   * caught and returned `undefined`, documented as "an honest absence beats a
   * path we can no longer confirm" — but review proved that path is
   * unreachable: every layout handler also calls `storageAdapter.getProject`
   * unguarded a few lines later (for agent-reference diagnostics), and
   * `listAgents` is always supplied in production
   * (`runtime-routes.ts:760-771`). An unreadable project record therefore
   * always 404s the request, and the swallow only made the code *look* like
   * it had a resilience it did not have.
   */
  function projectPluginManifestPresence(project: {
    workingDirectory?: string;
  }) {
    const directory = expandTilde(project.workingDirectory?.trim() ?? '');
    if (!directory) return 'missing' as const;
    try {
      const root = realpathSync(resolve(directory));
      return lstatSync(join(root, 'plugin.json')).isFile()
        ? ('present' as const)
        : ('missing' as const);
    } catch {
      return 'missing' as const;
    }
  }

  function projectWorkingDirectory(slug: string): string | undefined {
    return storageAdapter.getProject(slug).workingDirectory;
  }

  /**
   * The Pane catalog needs bounded workspace and Git facts, not an invented
   * workspace identifier. Project configuration names the workspace; a live
   * directory check confirms it is available here, and the established Git
   * entry probe distinguishes a configured directory from a Git checkout.
   */
  function projectWorkspacePaneContext(project: { workingDirectory?: string }) {
    const workingDirectory = project.workingDirectory?.trim();
    if (!workingDirectory) {
      return {
        workspace: 'missing' as const,
        gitRepository: 'missing' as const,
      };
    }
    const workspacePath = resolve(expandTilde(workingDirectory));
    if (!existsSync(workspacePath)) {
      return {
        workspace: 'missing' as const,
        gitRepository: 'missing' as const,
      };
    }
    return {
      workspace: 'present' as const,
      gitRepository: findGitEntryOnPath(workspacePath)
        ? ('present' as const)
        : ('missing' as const),
    };
  }

  /**
   * archive#1503 — the working directory a coding layout derives, which
   * is the project's UNLESS the layout names a repo (§10: "layouts reference
   * repos by id").
   *
   * A named repo is resolved through the REPO-question
   * (`resolveProjectWorkspacePath`, `bound` only), so a layout about the API
   * repo opens the API repo's checkout wherever it is bound on this Station —
   * not "the project's directory", which on a multi-repo project is a different
   * repository's tree. When that repo is not bound here the key is ABSENT, and
   * that is the honest answer: falling back to the project directory would open
   * the wrong repo under a caption naming the right one.
   *
   * Named but unresolvable — including when this server has no resolution
   * dependencies wired at all — is likewise absent, never the project's
   * directory. §1497's rule is unchanged for a layout that names no repo: the
   * project's value, derived on every read, never a persisted copy.
   */
  async function derivedLayoutWorkingDirectory(
    slug: string,
    layout: {
      type?: string;
      workspaceBinding?: LayoutWorkspaceBinding;
      config?: Record<string, unknown>;
    },
    project?: ProjectConfig,
  ): Promise<string | undefined> {
    const repoId = layoutRepositoryId(layout);
    if (repoId === undefined)
      return project?.workingDirectory ?? projectWorkingDirectory(slug);
    // Read the project anyway, so an unknown slug still throws here exactly as
    // it did before this branch existed (every caller relies on that 404).
    if (!project) projectWorkingDirectory(slug);
    const resolution = deps.resolution;
    if (!resolution) return undefined;
    return await resolveProjectWorkspacePath(slug, {
      resolver: resolution.resolver,
      resourceId: repoId,
    });
  }

  /**
   * archive#1497 — a coding layout's working directory is derived from its
   * owning project, so a request that tries to set a *different* one is
   * refused by name rather than silently discarded.
   *
   * The check is against the REQUEST body, never the merged record: a layout
   * carrying a copy persisted before this change must still be renamable, and
   * that copy is cleared by the write rather than rejected by it.
   */
  function conflictingWorkingDirectory(
    projectSlug: string,
    layout: { type?: string; workspaceBinding?: LayoutWorkspaceBinding },
    body: { config?: Record<string, unknown> },
    derived: string | undefined,
  ): string | undefined {
    if (!layoutUsesRepositoryWorkspace(layout)) return undefined;
    const supplied = body.config?.workingDirectory;
    if (supplied === undefined || supplied === derived) return undefined;
    return projectFolderRefusal(projectSlug, layout.type);
  }

  /**
   * archive#1503 review H2 — refuse a bad repo anchor AT THE WRITE, where the
   * operator is present and the repair is obvious.
   *
   * The read side already refuses one (the manifest validator rejects a
   * `knowledge[].root.repoId` naming an undeclared resource, so `composeManifest`
   * fails the project closed as `unreadable`). That outcome is right and the two
   * alternatives are worse, but the PLACE is terrible: an unreadable manifest
   * fails every seam at once — session cwd, knowledge scan, task workspace, the
   * resolution surface — long after whoever caused it has gone.
   *
   * The declared set comes from the manifest RECORD. When there is none, the
   * shape checks still run and the declared-id check is skipped.
   *
   * That skip is safe because an identity is never written over an anchor it
   * does not name: `createProject` sets the built-in namespaces, which have no
   * anchor, and `ProjectManifestStore.completeProjectManifest`, the one way an
   * existing Project gets its identity, compares the stored anchors with the
   * repository it found and refuses if one is missing (archive#1503). A new
   * way to write an identity owes the same check: essentially every Project on
   * disk predates manifests, and one that carries an unnamed anchor would
   * become `unreadable` at once.
   */
  function refuseInvalidRepoAnchors(
    slug: string,
    body: Record<string, unknown>,
  ): string | undefined {
    const namespaces = body.knowledgeNamespaces;
    if (!Array.isArray(namespaces)) return undefined;
    let declaredRepoIds: string[] | undefined;
    try {
      const record = deps.resolution?.manifests.readRecord(slug);
      declaredRepoIds = record?.repos.map((repo) => repo.id);
    } catch {
      // An unreadable record cannot tell us what is declared. Leaving this
      // `undefined` runs the SHAPE checks and skips the id check, which is the
      // same posture as "no record" — and the read side still refuses on its
      // own. Failing the write here would make an already-broken sidecar block
      // the edits that repair it.
      declaredRepoIds = undefined;
    }
    for (const namespace of namespaces as KnowledgeNamespaceConfig[]) {
      const repoRoot = namespace?.repoRoot;
      if (!repoRoot) continue;
      const problem = knowledgeRepoRootProblem(repoRoot, declaredRepoIds);
      if (problem) {
        return describeKnowledgeRepoRootProblem(
          namespace.id,
          repoRoot,
          problem,
        );
      }
    }
    return undefined;
  }

  function normalizeProjectBody<T extends Record<string, unknown>>(body: T): T {
    if (!Object.hasOwn(body, 'agents')) return body;
    return {
      ...body,
      agents: normalizeProjectAgentScope(
        body.agents === null
          ? undefined
          : (body.agents as string[] | undefined)?.map(agentId),
      ),
    };
  }

  /**
   * #2144 slice 2, decision 4: a project's `defaultWorkspaceIsolation` is a
   * Station setting a project overrides, so writing it requires the scope
   * that writing the Station setting requires —
   * `requiredPairingScope('PUT', '/config/app')`, which is
   * `orchestration:operate`.
   *
   * WHAT THIS DOES AND DOES NOT ADD, stated plainly because the honest
   * answer is "less than the decision's wording implies". `PUT
   * /api/projects/:slug` ALREADY requires `orchestration:operate` (the
   * `/api/projects` family's mutate tier), so for a caller that reached this
   * handler through the runtime auth boundary, the predicate is already
   * satisfied and this guard refuses nobody today. It is defense in depth
   * against a future narrowing of the project family's tier — the moment
   * project mutation drops below the config tier, this field does not drop
   * with it — and it is the place the coupling is written down.
   *
   * It is NOT a claim that project updates are authorized more narrowly than
   * they were. An absent scope is Station's own internal-token attestation
   * and passes, exactly as it does in `PUT /config/app`'s guards.
   */
  function refuseUnscopedWorkspaceIsolationWrite(
    c: Context,
    body: Record<string, unknown>,
  ): string | undefined {
    if (!Object.hasOwn(body, 'defaultWorkspaceIsolation')) return undefined;
    const presentedScope = grantedPairingScope(
      c as unknown as PairingScopeContextStore,
    );
    if (presentedScope === undefined) return undefined;
    if (
      pairingScopeIncludes(presentedScope, PROJECT_WORKSPACE_ISOLATION_SCOPE)
    ) {
      return undefined;
    }
    return 'The workspace new chats start in is a Station setting this project overrides, so changing it needs the same authority as changing it on the Station. No changes were saved.';
  }

  /**
   * A Project's new-chat approval mode at full access (`never`) puts every new
   * chat there at full access, as the Station default does, so raising it
   * takes the grant raising the Station default takes (`PUT /config/app`,
   * #2436): the operator in person or a device holding `approval:full-access`.
   * At create there is nothing to raise from; an update is checked by
   * `ProjectService.updateProject` against the revision it replaces, and a
   * resent `never` the Project already has is not a raise there.
   */
  function mayRaiseFullAccessDefault(c: Context): boolean {
    return mayGrantFullAccess(
      c.req.raw,
      grantedPairingScope(c as unknown as PairingScopeContextStore),
    );
  }

  const FULL_ACCESS_DEFAULT_REFUSAL =
    'Starting new chats at full access needs full-access permission. No changes were saved.';

  /**
   * The 403 for a refused full-access default. #4518: under a managed
   * ceiling below full access no grant could help, so it is the managed one.
   */
  function fullAccessDefaultRefusal(c: Context) {
    return managedCeilingRefuses('never')
      ? c.json(
          { ...managedApprovalCeilingRefusalBody(), persisted: false },
          403,
        )
      : c.json(
          {
            success: false,
            persisted: false,
            error: FULL_ACCESS_DEFAULT_REFUSAL,
          },
          403,
        );
  }

  function mayChooseProjectFolder(c: Context): boolean {
    return mayChooseWorkingDirectory(
      c.req.raw,
      grantedPairingScope(c as unknown as PairingScopeContextStore),
    );
  }

  /**
   * #2412 review: a Project's working directory is what every coding route
   * is confined to, so whoever may set it decides where the coding routes
   * read, edit and run. Setting it (create) or changing it (update) is
   * therefore reserved for the callers who may run commands on this
   * computer anyway: the operator in person, or a device holding the
   * operator's `coding:exec` grant (`mayChooseWorkingDirectory`, the same
   * derivation `POST /api/coding/exec` reads). An operate-tier device can
   * still edit everything else about a Project, and an update that sends the
   * directory it already has (a settings form saving the whole record) is not
   * a change. A request no auth boundary saw is refused.
   */
  async function refuseUngrantedWorkingDirectoryWrite(
    c: Context,
    body: Record<string, unknown>,
    existing: (() => Promise<{ workingDirectory?: string }>) | undefined,
  ): Promise<Response | undefined> {
    if (!Object.hasOwn(body, 'workingDirectory')) return undefined;
    // Compared as STORED strings, never read from disk: the question is
    // whether the record changes. A different spelling of the same folder
    // (`~/x` for `/home/me/x`) counts as a change and is refused, which is
    // the safe direction.
    const requested =
      typeof body.workingDirectory === 'string'
        ? body.workingDirectory.trim()
        : '';
    if (existing) {
      const current = (await existing()).workingDirectory?.trim() ?? '';
      if (requested === current) return undefined;
    } else if (!requested) {
      return undefined;
    }
    if (mayChooseProjectFolder(c)) return undefined;
    projectOps.add(1, { op: 'working_directory_denied' });
    return c.json(
      {
        success: false,
        code: WORKING_DIRECTORY_NOT_GRANTED_CODE,
        persisted: false,
        error:
          "Only this Station's operator, or a device the operator allowed to run commands, can choose a Project's folder. Nothing was saved.",
      },
      403,
    );
  }

  /**
   * Turning on the copying of other tools' chats reads conversations of the
   * person whose computer this is, so it takes the authority choosing the
   * Project's folder takes. Turning it off, or sending the value the Project
   * has, takes none. At create the folder itself is already guarded.
   */
  async function refuseUngrantedChatCopying(
    c: Context,
    slug: string,
    body: Record<string, unknown>,
  ): Promise<Response | undefined> {
    if (body.copyEngineChats !== true) return undefined;
    if ((await projectService.getProject(slug)).copyEngineChats !== false)
      return undefined;
    if (mayChooseProjectFolder(c)) return undefined;
    projectOps.add(1, { op: 'copy_engine_chats_denied' });
    return c.json(
      {
        success: false,
        code: 'copy-engine-chats-not-granted',
        persisted: false,
        error:
          "Only this Station's operator, or a device the operator allowed to run commands, can turn on copying chats from other tools. Nothing was saved.",
      },
      403,
    );
  }

  function integrityError(
    diagnostics: ReturnType<typeof validateProjectAgentScope>,
  ) {
    return {
      success: false,
      error: diagnostics[0]?.message ?? 'Invalid project references',
      diagnostics,
    };
  }

  // File preview is deliberately a separate read-only route so its
  // filesystem authority stays project-bound and cannot leak into layout
  // persistence or catalog construction.
  app.route(
    '/:slug/file-preview',
    createWorkspacePanePreviewRoutes(
      projectService,
      undefined,
      deps.sessionWorkspaceDirectory,
      undefined,
      deps.visualFileFrameOrigin,
    ),
  );

  // List all projects
  app.get('/', listProjectCatalogue);

  /**
   * #3391: where each Project's chats run (`ProjectRunLocations`), for the
   * start composer. A separate read from the catalogue on purpose: it checks
   * project folders (async, time-boxed, at most three at once), and neither
   * the project list nor `/api/boot` may ever wait on a folder. Operator
   * only: a shared member's view carries no paths, so a member gets an empty
   * map — the same answer as an operator with no Projects, which says
   * nothing about the Station's folders.
   */
  app.get('/run-locations', async (c) => {
    try {
      const admissions = await deps.memberProjectAdmissions?.(c);
      if (admissions) {
        c.header('Cache-Control', 'no-store');
        return c.json({ success: true, data: {} });
      }
      const describe = resolution?.resolver.describeProjectRunLocations?.bind(
        resolution.resolver,
      );
      if (!describe)
        return c.json(
          { success: false, error: 'Project run locations are unavailable' },
          501,
        );
      const slugs = (await projectService.listProjects()).map(
        ({ slug }) => slug,
      );
      const locations = await describe(slugs);
      return c.json({
        success: true,
        data: Object.fromEntries(locations) as ProjectRunLocations,
      });
    } catch (error: unknown) {
      logger.error('Project run-location read failed', {
        error: error instanceof Error ? error.message : 'non-Error thrown',
      });
      return c.json(
        { success: false, error: 'Project storage is unavailable' },
        500,
      );
    }
  });

  /**
   * Whether this caller can keep a creation request here. Asked with a name,
   * also where that Project's folder would go. Nothing is made by asking.
   */
  const creationPlace = async (c: Context) => {
    const available = isOperatorActingInPerson(c.req.raw);
    const name = c.req.query('name');
    if (!available || name === undefined || !projectService.places)
      return c.json({ success: true, data: { available } });
    try {
      const folder = await projectService.places.propose({
        name,
        parent: c.req.query('parent'),
      });
      return guardProjectResponse(
        c.json({ success: true, data: { available, folder } }),
        async () => isOperatorActingInPerson(c.req.raw),
      );
    } catch (error) {
      logger.warn('Where a new Project would go is unknown', {
        error: errorMessage(error),
      });
      return c.json({ success: true, data: { available } });
    }
  };
  app.get('/creation-requests', (c) => creationPlace(c));

  app.get('/creation-requests/:id', async (c) => {
    if (!isOperatorInPersonNotAgent(c.req.raw))
      return c.json(
        {
          success: false,
          error: 'Project creation recovery requires the Station operator.',
        },
        403,
      );
    const id = c.req.param('id');
    if (!z.string().uuid().safeParse(id).success)
      return c.json(
        { success: false, error: 'Invalid creation request ID.' },
        400,
      );
    try {
      const data = creationRequests.get(id);
      return data
        ? c.json({ success: true, data })
        : c.json(
            { success: false, error: 'Creation request was not found.' },
            404,
          );
    } catch {
      return c.json(
        { success: false, error: 'Project creation could not be inspected.' },
        503,
      );
    }
  });

  // Create project
  app.post('/', validate(projectCreateSchema), async (c) => {
    const body = normalizeProjectBody(getBody(c));
    try {
      if (Object.hasOwn(body, 'lifecycle')) return lifecycleFieldRefusal(c);
      if (
        Object.hasOwn(body, 'rulesAdopted') ||
        Object.hasOwn(body, 'rulesDismissed') ||
        Object.hasOwn(body, 'legacyRulesResolution') ||
        Object.hasOwn(body, 'instructionsMigratedAt')
      ) {
        return c.json(
          {
            success: false,
            persisted: false,
            error: 'Copy rules in Project settings to adopt them.',
          },
          400,
        );
      }
      if (Object.hasOwn(body, 'views')) {
        return c.json(
          {
            success: false,
            persisted: false,
            error: 'Save view preferences in Project settings.',
          },
          400,
        );
      }
      if (Object.hasOwn(body, 'repositorySource')) {
        return c.json(
          {
            success: false,
            error: 'Repository provenance is owned by Station.',
          },
          400,
        );
      }
      if (
        (body.repositoryAcquisitionId || body.creationRequestId) &&
        !isOperatorInPersonNotAgent(c.req.raw)
      ) {
        return c.json(
          {
            success: false,
            error:
              'Repository acquisition or creation recovery requires its Station operator.',
          },
          403,
        );
      }
      const knownAgents = await readKnownAgents();
      if (knownAgents) {
        const diagnostics = validateProjectAgentScope(body as any, {
          knownAgents,
        });
        if (diagnostics.length > 0) {
          return c.json(integrityError(diagnostics), 400);
        }
      }
      // INERT TODAY, deliberately kept (archive#1503 delta review, R2):
      // `ProjectService.createProject` overwrites `knowledgeNamespaces` with
      // `[...BUILTIN_KNOWLEDGE_NAMESPACES]` unconditionally, so a `repoRoot` in
      // a create body is discarded before it can be persisted and this can only
      // ever refuse a value that was going to be dropped. It stays because it
      // costs nothing and becomes load-bearing the moment create stops
      // discarding the caller's namespaces — but do NOT read it as the thing
      // protecting the create path today. The update path below is the live one.
      const anchorRefusal = refuseInvalidRepoAnchors(
        typeof body.slug === 'string' ? body.slug : '',
        body,
      );
      if (anchorRefusal) {
        return c.json({ success: false, error: anchorRefusal }, 400);
      }
      // Same rule as the update path: naming the workspace mode at CREATE
      // pins it just as durably, so the two entry points cannot disagree
      // about what authority that field takes (#2144 slice 2).
      const isolationRefusal = refuseUnscopedWorkspaceIsolationWrite(c, body);
      if (isolationRefusal) {
        return c.json({ success: false, error: isolationRefusal }, 403);
      }
      const folderRefusal = await refuseUngrantedWorkingDirectoryWrite(
        c,
        body,
        undefined,
      );
      if (folderRefusal) return folderRefusal;
      // Choosing where a folder is made is choosing a folder.
      if (body.parentDirectory) {
        const refused = await refuseUngrantedWorkingDirectoryWrite(
          c,
          { workingDirectory: body.parentDirectory },
          undefined,
        );
        if (refused) return refused;
      }
      if (
        body.defaultApprovalMode === 'never' &&
        !mayRaiseFullAccessDefault(c)
      ) {
        // A lock on the approval default (#4517) outranks the ceiling and
        // grant refusals (#4518), as on update, where the service checks
        // locks first: no value is accepted, so the ceiling's "the broadest
        // allowed is …" would point at a value that is refused too. Throws
        // `ManagedSettingLockedError` when the field is locked.
        projectUpdatesWithoutLockedFields(body);
        return fullAccessDefaultRefusal(c);
      }
      if (body.starterLayoutId !== undefined && !body.creationRequestId)
        return c.json(
          {
            success: false,
            error: 'Retaining a starter requires a creation request.',
          },
          400,
        );
      const { creationRequestId, ...request } = body;
      const publish = requestedProjectPublisher(projectService, acquisitions);
      let project: ProjectConfig;
      if (creationRequestId) {
        if (typeof request.slug !== 'string' || !request.slug.trim())
          return c.json(
            {
              success: false,
              error: 'Durable creation requires an explicit Project slug.',
            },
            400,
          );
        const outcome = await creationRequests.create(
          creationRequestId,
          request,
          publish,
        );
        if (outcome.phase !== 'created' || !outcome.project) {
          return c.json(
            {
              success: false,
              error:
                'Creation outcome is unresolved or the original Project is unavailable. Inspect the retained request before starting again.',
              data: outcome,
            },
            409,
          );
        }
        project = outcome.project;
      } else {
        project = await publish(undefined, request);
      }
      projectOps.add(1, { op: 'create' });
      return c.json(
        { success: true, data: await answers.project(c, project) },
        201,
      );
    } catch (error: unknown) {
      if (error instanceof ProjectPlaceError)
        return c.json(
          { success: false, error: PLACE_PROBLEMS[error.problem] },
          400,
        );
      if (error instanceof ProjectCreationRunning)
        return c.json(
          {
            success: false,
            code: 'project_creation_running',
            error: 'This Project is still being created.',
          },
          409,
        );
      if (
        error instanceof RepositoryAcquisitionConflict ||
        error instanceof ProjectCreationConflict
      ) {
        return c.json(
          {
            success: false,
            error:
              'Project creation conflicts with the retained operation or its checkout could not be verified. Inspect the operation before retrying. Existing files were preserved.',
          },
          409,
        );
      }
      if (error instanceof ShortNameInUseError)
        return c.json(error.answer(), 409);
      // 4-HOME-007: a name collision and a lost CAS race are both 409s from
      // the storage layer, and reporting both as "Project storage changed
      // before the operation could commit" told a user creating a second
      // "Audit Alpha" nothing about the name they typed. The suggestion is
      // computed from the store that just refused the write, through the same
      // contracts helper the modal's pre-POST check uses.
      if (error instanceof FileStorageAlreadyExistsError) {
        const suggestedSlug = projectService.shortNames
          ? await projectService.shortNames.free(error.takenSlug)
          : nextAvailableProjectSlug(
              error.takenSlug,
              storageAdapter.listProjects().map((project) => project.slug),
            );
        const conflict: ProjectSlugConflict = {
          takenSlug: error.takenSlug,
          suggestedSlug,
        };
        const name =
          typeof body.name === 'string' && body.name.trim()
            ? body.name.trim()
            : error.takenSlug;
        return c.json(
          {
            success: false,
            error: describeProjectSlugConflict(name, conflict),
            data: conflict,
          },
          409,
        );
      }
      // #4517: the policy's own sentence, code and key, as `/config/app`
      // sends them; `projectMutationMessage` would redact the support link.
      if (error instanceof ManagedSettingLockedError)
        return c.json(managedSettingRefusalBody(error), 403);
      return c.json(
        { success: false, error: projectMutationMessage(error) },
        projectMutationStatus(error),
      );
    }
  });

  // Discover bounded, local-only project artwork. The response contains only
  // candidates inside the explicitly selected workspace and never uploads them
  // to an external service or silently changes project metadata.
  app.get('/icon-candidates', async (c) => {
    const workspacePath = c.req.query('path')?.trim();
    if (!workspacePath) {
      return c.json(
        { success: false, error: 'Workspace path is required' },
        400,
      );
    }
    try {
      const candidates = await discoverProjectIconCandidates(workspacePath);
      return c.json({ success: true, data: candidates });
    } catch (error: unknown) {
      // The masking this route owes the caller is of the PATH, never of the
      // reason: `pathAccessFailure` answers from the errno alone and its
      // strings contain neither the workspace path nor the thrown message.
      const failure = pathAccessFailure(error, 'Workspace');
      if (failure.status === 500) {
        logger.error('Workspace artwork discovery failed', {
          error: error instanceof Error ? error.message : 'non-Error thrown',
        });
      }
      return c.json({ success: false, error: failure.error }, failure.status);
    }
  });

  // Persist the explicit sidebar order (archive#3315). Registered before the
  // `/:slug` routes so the static segment can never be captured as a slug.
  app.put('/order', validate(projectReorderSchema), async (c) => {
    try {
      const { order } = getBody(c) as { order: string[] };
      const projects = await projectService.reorderProjects(order);
      projectOps.add(1, { op: 'reorder' });
      const data = await Promise.all(
        projects.map((project) => answers.project(c, project)),
      );
      return c.json({ success: true, data });
    } catch (error: unknown) {
      return c.json(
        { success: false, error: projectMutationMessage(error) },
        projectMutationStatus(error),
      );
    }
  });

  // Get project
  app.get('/:slug', async (c) => {
    try {
      const slug = param(c, 'slug');
      const project = await projectService.getProject(slug);
      const memberAdmission = await deps.memberProjectAdmission?.(c, slug);
      if (memberAdmission === null)
        return c.json({ success: false, error: 'Project not found' }, 404);
      if (memberAdmission) {
        if (memberAdmission.scope.localProjectId !== project.id)
          return c.json({ success: false, error: 'Project not found' }, 404);
        return c.json({
          success: true,
          data: memberProjectView(project, memberAdmission.actions),
        });
      }
      const displayProject = await withDiscoveredProjectIcon(project);
      if (deps.projectSharingEnabled?.(slug))
        displayProject.sharingEnabled = true;
      const knownAgents = await readKnownAgents();
      const diagnostics = knownAgents
        ? validateProjectAgentScope(project, {
            knownAgents,
            severity: 'warning',
          })
        : [];
      return c.json({
        success: true,
        data:
          diagnostics.length > 0
            ? { ...displayProject, _integrityDiagnostics: diagnostics }
            : displayProject,
      });
    } catch (error: unknown) {
      const failure = projectReadFailure(error, 'Project');
      return c.json({ success: false, error: failure.error }, failure.status);
    }
  });

  // A shared member can read the Project's selections and their own
  // last-used values. The Agent audience gate refuses direct member starts,
  // so their defaults omit the host checkout check.
  app.get('/:slug/chat-defaults', async (c) => {
    try {
      const slug = param(c, 'slug');
      const project = await projectService.getProject(slug);
      const memberAdmission = await deps.memberProjectAdmission?.(c, slug);
      if (
        memberAdmission === null ||
        (memberAdmission && memberAdmission.scope.localProjectId !== project.id)
      )
        return c.json({ success: false, error: 'Project not found' }, 404);
      if (!deps.chatDefaults)
        return c.json(
          { success: false, error: 'Project chat defaults are unavailable.' },
          501,
        );
      return c.json({
        success: true,
        data: await deps.chatDefaults(c, project, {
          mayGrantFullAccess: mayRaiseFullAccessDefault(c),
          includeWorktreeBase: !memberAdmission,
        }),
      });
    } catch (error: unknown) {
      const failure = projectReadFailure(error, 'Project');
      return c.json({ success: false, error: failure.error }, failure.status);
    }
  });

  // Whether the Project's checkout is far behind its upstream. The answer
  // names a host path and a command to run there, so a shared member is
  // answered as if the Project did not exist, like any other owner-only read.
  app.get('/:slug/checkout-freshness', async (c) => {
    try {
      const slug = param(c, 'slug');
      const project = await projectService.getProject(slug);
      if ((await deps.memberProjectAdmission?.(c, slug)) !== undefined)
        return c.json({ success: false, error: 'Project not found' }, 404);
      const freshness = deps.checkoutFreshness;
      if (!freshness)
        return c.json(
          { success: false, error: 'Checkout freshness is unavailable.' },
          501,
        );
      return await freshness.preview.select<Promise<Response>>({
        enabled: async () =>
          c.json({ success: true, data: await freshness.read(project) }),
        disabled: async () =>
          c.json(
            {
              success: false,
              error:
                'Enable Stale checkout warning in Settings → Advanced → Feature previews.',
              code: 'feature_preview_disabled',
              previewId: PROJECT_CHECKOUT_FRESHNESS_PREVIEW_ID,
              settingsPath:
                '/settings?view=feature-previews&highlight=feature-previews',
            },
            404,
          ),
      });
    } catch (error: unknown) {
      const failure = projectReadFailure(error, 'Project');
      return c.json({ success: false, error: failure.error }, failure.status);
    }
  });

  // Update project
  app.put(
    '/:slug',
    validate(projectUpdateSchema, { writeRefusal: true }),
    async (c) => {
      try {
        const slug = param(c, 'slug');
        const {
          rulesAdopted,
          rulesDismissed,
          // Says something about a new Project only.
          slugFromName: _slugFromName,
          parentDirectory: _parentDirectory,
          ...body
        } = normalizeProjectBody(getBody(c));
        if (
          Object.hasOwn(body, 'instructionsMigratedAt') ||
          Object.hasOwn(body, 'legacyRulesResolution') ||
          (rulesAdopted === true && rulesDismissed === true)
        ) {
          return c.json(
            {
              success: false,
              persisted: false,
              error: 'Copy rules in Project settings to adopt them.',
            },
            400,
          );
        }
        if (Object.hasOwn(body, 'lifecycle')) return lifecycleFieldRefusal(c);
        if (
          Object.hasOwn(body, 'repositorySource') ||
          Object.hasOwn(body, 'repositoryAcquisitionId') ||
          Object.hasOwn(body, 'creationRequestId') ||
          Object.hasOwn(body, 'starterLayoutId')
        ) {
          return c.json(
            {
              success: false,
              persisted: false,
              error: 'Repository acquisition provenance cannot be edited.',
            },
            400,
          );
        }
        const knownAgents = await readKnownAgents();
        if (knownAgents) {
          const existing = await projectService.getProject(slug);
          const diagnostics = validateProjectAgentScope(
            { ...existing, ...body },
            { knownAgents },
          );
          if (diagnostics.length > 0) {
            return c.json(
              { ...integrityError(diagnostics), persisted: false },
              400,
            );
          }
        }
        const anchorRefusal = refuseInvalidRepoAnchors(slug, body);
        if (anchorRefusal) {
          return c.json(
            { success: false, persisted: false, error: anchorRefusal },
            400,
          );
        }
        const isolationRefusal = refuseUnscopedWorkspaceIsolationWrite(c, body);
        if (isolationRefusal) {
          return c.json(
            { success: false, persisted: false, error: isolationRefusal },
            403,
          );
        }
        const folderRefusal = await refuseUngrantedWorkingDirectoryWrite(
          c,
          body,
          async () => projectService.getProject(slug),
        );
        if (folderRefusal) return folderRefusal;
        const chatCopyingRefusal = await refuseUngrantedChatCopying(
          c,
          slug,
          body,
        );
        if (chatCopyingRefusal) return chatCopyingRefusal;
        const updated = await projectService.updateProject(slug, body, {
          mayRaiseFullAccessDefault: mayRaiseFullAccessDefault(c),
          rulesAdopted: rulesAdopted === true,
          ...(rulesDismissed === true ? { rulesDismissed: true } : {}),
        });
        projectOps.add(1, { op: 'update' });
        return c.json({
          success: true,
          data: await answers.project(c, updated),
        });
      } catch (error: unknown) {
        if (error instanceof ProjectFullAccessDefaultRefusal)
          return fullAccessDefaultRefusal(c);
        if (error instanceof ManagedSettingLockedError)
          return c.json(
            { ...managedSettingRefusalBody(error), persisted: false },
            403,
          );
        // A missing revision or failed compare-and-swap precedes publication.
        return c.json(
          {
            success: false,
            error: await mutationMessage(c, error),
            ...(error instanceof FileStorageConflictError ||
            error instanceof FileStorageNotFoundError
              ? { persisted: false }
              : {}),
          },
          projectMutationStatus(error),
        );
      }
    },
  );

  /**
   * #5069: Pause/Resume, Archive/Unarchive. Pause and Archive write the
   * held state, then interrupt the Project's running turns and report what
   * is still running after the bounded wait.
   */
  app.post(
    '/:slug/lifecycle',
    validate(z.object({ action: z.enum(PROJECT_LIFECYCLE_ACTIONS) }).strict()),
    async (c) => {
      try {
        const slug = param(c, 'slug');
        if ((await deps.memberProjectAdmission?.(c, slug)) !== undefined)
          return c.json({ success: false, error: 'Project not found' }, 404);
        if (!deps.projectLifecycle)
          return c.json(
            {
              success: false,
              error: 'Pause and Archive are unavailable on this Station.',
            },
            503,
          );
        const { action } = getBody(c) as {
          action: (typeof PROJECT_LIFECYCLE_ACTIONS)[number];
        };
        if (
          action === 'pause' &&
          deps.projectLifecyclePreview?.select({
            enabled: () => false,
            disabled: () => true,
          }) !== false
        )
          return c.json(
            new FeaturePreviewDisabledError(
              'project-pause-archive',
              'Pause Projects',
            ).refusal,
            404,
          );
        const result = await deps.projectLifecycle.apply(slug, action);
        projectOps.add(1, { op: `lifecycle-${action}` });
        return c.json({ success: true, data: result });
      } catch (error: unknown) {
        return c.json(
          { success: false, error: await mutationMessage(c, error) },
          projectMutationStatus(error),
        );
      }
    },
  );

  const guests = (project: Pick<ProjectConfig, 'id' | 'slug'>) =>
    guestsInProjectFolder(
      project,
      {
        homeDir: projectHomeDir,
        storage: storageAdapter,
        workspaceRoots: deps.workspaceRoots?.() ?? [],
      },
      deps.folders,
    );

  /** #5069: the counts Delete's confirmation states, from the records it acts on. */
  app.get('/:slug/deletion-preview', async (c) => {
    try {
      const slug = param(c, 'slug');
      if ((await deps.memberProjectAdmission?.(c, slug)) !== undefined)
        return c.json({ success: false, error: 'Project not found' }, 404);
      const project = storageAdapter.getProject(slug);
      const { knowledge, libraryUploads, projectLifecycle, projectSchedules } =
        deps;
      const preview = await readProjectDeletion(project, {
        storage: storageAdapter,
        homeDir: projectHomeDir,
        knowledgeDocuments:
          knowledge && (() => knowledge.countDocumentsInProject(slug)),
        libraryFiles:
          libraryUploads &&
          (async () => (await libraryUploads.list(project.id)).uploads.length),
        schedules:
          projectSchedules &&
          (async () => (await projectSchedules.list(project.id)).length),
        runningSessions:
          projectLifecycle &&
          (() => projectLifecycle.runningThreadIds(slug).length),
        browserData:
          deps.hasProjectBrowserData &&
          (() => deps.hasProjectBrowserData!(project)),
        terminalHistory:
          deps.hasProjectTerminalHistory &&
          (() => deps.hasProjectTerminalHistory!(project)),
        workRecords: () => hasWorkRecords(projectHomeDir, project),
        checkout: () => projectCheckout(projectHomeDir, project, deps.folders),
        folder:
          project.workingDirectory &&
          shortenHome(expandTilde(project.workingDirectory)),
        olderCopies: () => keptHomeDataFor(c.req.raw, projectHomeDir),
        guests: () => guests(project),
        tasks: bound(deps.countProjectTasks, project),
        sessions: bound(deps.countProjectSessions, slug),
        channels:
          deps.projectChannels &&
          (() => deps.projectChannels!(project, c.req.raw)),
        automations: bound(deps.countProjectAutomations, project),
        schedulesHere:
          deps.countSchedulesIn && (() => deps.countSchedulesIn!(project)),
        agents:
          deps.listAgents &&
          (async () =>
            (await deps.listAgents!()).filter((agent) => agent.project === slug)
              .length),
        unreadable: (what, error) =>
          logger.warn('Delete preview count is unavailable', {
            what,
            error: errorMessage(error),
          }),
      });
      return c.json({ success: true, data: preview });
    } catch (error: unknown) {
      const failure = projectReadFailure(error, 'Project');
      return c.json({ success: false, error: failure.error }, failure.status);
    }
  });

  /** `false`: something is left, and Station tries again by itself. */
  const finishDeletion = async (projectId: string): Promise<boolean> => {
    try {
      return (await deps.deletionCleanup?.finish(projectId)) ?? true;
    } catch (error) {
      logger.error('Finishing a Project deletion failed', {
        error: errorMessage(error),
      });
      return false;
    }
  };

  // Stop work before removal. A failed revision check must leave schedules intact.
  app.delete('/:slug', async (c) => {
    let release: (() => void) | undefined;
    let releaseHold: (() => Promise<void>) | undefined;
    try {
      const slug = param(c, 'slug');
      if (deps.mayDeleteProject && !(await deps.mayDeleteProject(c)))
        return c.json(
          {
            success: false,
            code: 'project_delete_owner_only',
            error:
              "Only this Station's owner can delete a Project, on their computer or a device of theirs with full access.",
          },
          403,
        );
      // v2 (E-20): deleting a Project needs its owner, or the operator.
      const memberAdmission = await deps.memberProjectAdmission?.(c, slug);
      if (
        memberAdmission !== undefined &&
        !(memberAdmission && (await deps.memberIsProjectOwner?.(c, slug)))
      )
        return c.json({ success: false, error: 'Project not found' }, 404);
      const project = storageAdapter.getProject(slug);
      // Two at once would each undo the other's hold and note.
      release = deps.deletionCleanup?.claim(project.id);
      if (deps.deletionCleanup && !release)
        return c.json(
          { success: false, error: 'This Project is being deleted already.' },
          409,
        );
      // Before the hold: a refused Delete leaves the Project as it was.
      await deps.deletionCleanup?.ready();
      const unlessUnreadable = async <T>(
        what: string,
        read: () => T | Promise<T>,
      ): Promise<T | null> => {
        try {
          return await read();
        } catch (error) {
          logger.warn(`Whether a Project can be deleted is unknown: ${what}`, {
            error: errorMessage(error),
          });
          return null;
        }
      };
      const refusal = projectDeletionRefusal({
        guests: await unlessUnreadable('folders', () => guests(project)),
        ...(deps.projectChannels && {
          channels: await unlessUnreadable('channels', () =>
            deps.projectChannels!(project, c.req.raw),
          ),
        }),
      });
      if (refusal) return c.json({ success: false, error: refusal }, 409);
      const held = deps.projectLifecycle
        ? await deps.projectLifecycle.hold(slug, 'paused')
        : undefined;
      if (held)
        releaseHold = () => deps.projectLifecycle!.releaseHold(project, held);
      const revision = storageAdapter.projectRevision(slug);
      if (held && !isDeepStrictEqual(revision.value, held))
        throw new FileStorageConflictError('Project changed while pausing');
      const projectId = revision.value.id;
      const stop = await deps.projectLifecycle?.stopProjectTurns(slug);
      if (stop?.stillRunning)
        return c.json(
          {
            success: false,
            error:
              'Some chats are still running. The Project is on hold. Try deleting it again when they stop.',
          },
          409,
        );
      const schedules = await deps.projectSchedules?.list(projectId);
      const indexes = await deps.knowledge?.indexesOf(slug);
      await deps.deletionCleanup?.begin({
        id: projectId,
        slug,
        jobIds: (schedules ?? []).flatMap(
          (job) => job.unattendedPrincipal?.jobId ?? [],
        ),
        ...(indexes ? { indexes } : {}),
        by: deps.principalIdOf?.(c.req.raw),
      });
      try {
        // The Library folder moves aside and returns if the bound delete fails;
        // once the record is gone, its removal cannot fail the delete.
        if (deps.libraryUploads)
          await deps.libraryUploads.removeProject(projectId, () =>
            projectService.deleteProject(revision),
          );
        else await projectService.deleteProject(revision);
      } catch (error) {
        const refused =
          error instanceof FileStorageConflictError ||
          error instanceof FileStorageNotFoundError ||
          error instanceof ProjectLibraryPathError ||
          error instanceof ProjectLibraryUnavailableError;
        if (refused)
          await deps.deletionCleanup
            ?.abandon(projectId)
            .catch((failure: unknown) =>
              logger.error('A refused Project deletion is still noted', {
                error: errorMessage(failure),
              }),
            );
        else await finishDeletion(projectId);
        throw error;
      }
      // Without this mark the next start is only more careful, so a failure
      // here must not make an applied Delete look failed.
      await deps.deletionCleanup?.removed(projectId).catch((error: unknown) =>
        logger.error('A deleted Project could not be marked', {
          error: errorMessage(error),
        }),
      );
      releaseHold = undefined;
      deps.projectLifecycle?.forget(slug);
      projectOps.add(1, { op: 'delete' });
      // Its schedules go here too. Until then they hold: their Project is missing.
      const cleaned = await finishDeletion(projectId);
      // The Project is gone either way; a shell that will not end is logged,
      // not reported as a failed delete.
      if (projectId && deps.endProjectTerminals)
        await deps.endProjectTerminals(projectId).catch((error: unknown) =>
          logger.error("Ending a deleted Project's terminals failed", {
            error: errorMessage(error),
          }),
        );
      return c.json({ success: true, data: { cleaned } }, 200);
    } catch (error: unknown) {
      // A Delete that failed leaves the Project as usable as it was.
      await releaseHold?.().catch((failure: unknown) =>
        logger.error('A Project stays on hold after a failed deletion', {
          error: errorMessage(failure),
        }),
      );
      return c.json(
        { success: false, error: await mutationMessage(c, error) },
        projectMutationStatus(error),
      );
    } finally {
      release?.();
    }
  });

  /**
   * Explicit terminal termination belongs to the terminal sessions. The
   * route first resolves the Project selected by the URL, then passes only
   * that route-bound Project plus the terminal id to them. A renderer cannot
   * close an arbitrary raw session id, and mounting a terminal renderer is
   * not a prerequisite for this operation.
   */
  app.delete('/:slug/terminals/:terminalId', async (c) => {
    try {
      const slug = param(c, 'slug');
      const terminalId = param(c, 'terminalId');
      assertSafeLayoutPathSegment('project slug', slug);
      assertSafeLayoutPathSegment('terminal id', terminalId);

      let projectId: string;
      try {
        projectId = storageAdapter.getProject(slug).id;
      } catch {
        return c.json({ success: false, error: 'Project not found' }, 404);
      }

      if (!deps.closeScopedTerminal) {
        return c.json(
          { success: false, error: 'Terminal service is unavailable' },
          503,
        );
      }
      // Refusal and absence answer alike: an id outside this Project
      // discloses nothing about the session it names.
      return (await deps.closeScopedTerminal(c.req.raw, projectId, terminalId))
        ? c.json({
            success: true,
            data: { sessionId: terminalId, projectSlug: slug, terminalId },
          })
        : c.json({ success: false, error: 'Terminal not found' }, 404);
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  // ── archive#1502: the resolution surface ──────────────────────────

  /**
   * DISCLOSED GAP: `IStorageAdapter` has no typed not-found error, so "this
   * project does not exist" is told apart from "reading it failed" by matching
   * the adapter's own message (`Project '<slug>' not found`). A stringly-typed
   * join, named here rather than left implicit — the alternative today is to
   * 500 an ordinary unknown-slug request or to 404 a corrupt `project.json`,
   * and both are worse. It is fail-safe in the direction that matters: an
   * unrecognized message falls through to a 500, never to a false 404.
   */
  function isProjectNotFound(error: unknown): boolean {
    return errorMessage(error).includes('not found');
  }

  /**
   * §3.6/§4.1's project-level answer. The derivation lives in
   * `project-resolution-view.ts`; this owns the envelope and the telemetry.
   *
   * It NEVER exposes `manifest.repos` — see that module's docblock for why a
   * consumer that iterated them would render a manifest with two primaries as
   * a cleanly-resolving project.
   */
  app.get('/:slug/resolution', async (c) => {
    const resolution = deps.resolution;
    if (!resolution) {
      projectResolutionRouteRequests.add(1, { outcome: 'unconfigured' });
      return c.json(
        {
          success: false,
          error:
            'Project resolution is not configured on this server. This route needs the runtime-pinned resolver and manifest store.',
        },
        501,
      );
    }
    try {
      const slug = param(c, 'slug');
      const view = await describeProjectResolution(slug, {
        resolver: resolution.resolver,
        manifests: resolution.manifests,
        bindings: resolution.bindings,
        // The runtime's OWN adapter, by construction — the recorded slice-3b
        // review finding is that a store which defaults its own
        // `FileStorageAdapter` answers from a different project store.
        source: storageAdapter,
      });
      projectResolutionRouteRequests.add(1, { outcome: view.posture });
      return c.json({ success: true, data: view });
    } catch (error: unknown) {
      const notFound = isProjectNotFound(error);
      projectResolutionRouteRequests.add(1, {
        outcome: notFound ? 'not-found' : 'failed',
      });
      return c.json(
        { success: false, error: errorMessage(error) },
        notFound ? 404 : 500,
      );
    }
  });

  /**
   * §3.6's repair action: point a resource at a checkout the operator names.
   *
   * It VERIFIES BEFORE IT RECORDS and refuses with the reason otherwise —
   * §3.6's `missing` row is "never silently re-bind", and a bind that recorded
   * whatever it was handed would be that silent re-bind with a click in front
   * of it. See `project-resource-binder.ts` decision 1.
   */
  app.post('/:slug/bind', validate(projectResourceBindSchema), async (c) => {
    const resolution = deps.resolution;
    if (!resolution) {
      projectBindingOperations.add(1, { op: 'bind', outcome: 'unconfigured' });
      return c.json(
        {
          success: false,
          error:
            'Project resource binding is not configured on this server. This route needs the runtime-pinned manifest and binding stores.',
        },
        501,
      );
    }
    try {
      const slug = param(c, 'slug');
      const revision = storageAdapter.projectRevision(slug);
      if (!revision.withCurrentRead) {
        throw new FileStorageUnavailableError(
          'Project binding requires current Project revision admission.',
        );
      }
      // Hold the owning Project revision across checkout verification, binding
      // publication and its response view. A rename/delete/replacement must not
      // retarget an operation while asynchronous Git verification is running.
      return await revision.withCurrentRead(async () => {
        const { path, resourceId } = getBody(c) as {
          path: string;
          resourceId?: string;
        };
        const result = await bindProjectResource(
          slug,
          path,
          {
            manifests: resolution.manifests,
            bindings: resolution.bindings,
            readRemotes: resolution.readRemotes,
          },
          resourceId,
        );
        if (!result.ok) {
          projectBindingOperations.add(1, { op: 'bind', outcome: result.code });
          return c.json(
            { success: false, error: result.reason },
            BIND_REFUSAL_STATUS[result.code],
          );
        }
        projectBindingOperations.add(1, { op: 'bind', outcome: 'bound' });
        // ── PHASE BOUNDARY. The row is written and durable from here on. ──
        //
        // Answer with the freshly re-derived view rather than the row that was
        // written: the row is what this Station recorded, the view is what it can
        // now truthfully say, and the surface renders the second.
        //
        // The re-derivation is a SEPARATE try on purpose. Sharing the outer one
        // answered a re-read failure with `success: false`, which the surface
        // titles "That checkout was not recorded" — a false negative about a
        // completed, durable write, telling the operator to retry a repair that
        // already succeeded. The write's outcome and the re-read's outcome are
        // two facts, and the response now carries both.
        try {
          return c.json({
            success: true,
            data: {
              recorded: true,
              view: await describeProjectResolution(slug, {
                resolver: resolution.resolver,
                manifests: resolution.manifests,
                bindings: resolution.bindings,
                source: storageAdapter,
              }),
            } satisfies ProjectResourceBindOutcome,
          });
        } catch (error: unknown) {
          projectBindingOperations.add(1, {
            op: 'bind',
            outcome: 're-derive-failed',
          });
          return c.json({
            success: true,
            data: {
              recorded: true,
              gap: `The binding was recorded. This Station could not then re-read what it can now say about this project: ${errorMessage(error)}`,
            } satisfies ProjectResourceBindOutcome,
          });
        }
      });
    } catch (error: unknown) {
      const notFound = isProjectNotFound(error);
      projectBindingOperations.add(1, {
        op: 'bind',
        outcome: notFound ? 'not-found' : 'failed',
      });
      return c.json(
        { success: false, error: errorMessage(error) },
        error instanceof FileStorageConflictError
          ? 409
          : error instanceof FileStorageUnavailableError
            ? 503
            : notFound
              ? 404
              : 500,
      );
    }
  });

  function defaultTasksLayout(project: ProjectConfig): LayoutConfig {
    const { slug, name, type, icon, description } = BUILTIN_TASKS_LAYOUT;
    return {
      id: `${project.id}:${slug}`,
      projectSlug: project.slug,
      slug,
      name,
      type,
      icon,
      description,
      config: {},
      createdAt: project.createdAt,
      updatedAt: project.createdAt,
    };
  }

  function readProjectLayout(
    project: ProjectConfig,
    layoutSlug: string,
  ): LayoutConfig {
    try {
      return storageAdapter.getLayout(project.slug, layoutSlug);
    } catch (error) {
      if (
        layoutSlug !== BUILTIN_TASKS_LAYOUT.slug ||
        !(error instanceof FileStorageNotFoundError)
      )
        throw error;
      return { ...defaultTasksLayout(project), origin: 'builtin' };
    }
  }

  async function layoutResponseDirectory(
    c: Context,
    slug: string,
    layout: LayoutConfig,
  ) {
    return answers.folder(
      c,
      slug,
      await derivedLayoutWorkingDirectory(slug, layout),
    );
  }

  async function mapLayoutRead(
    c: Context,
    slug: string,
    layout: LayoutConfig,
    declarationSource: LayoutConfig = layout,
    withheld = layoutPluginBindingWithheld(declarationSource, {
      canSeePlugin: viewerPluginSight(c),
    }),
  ) {
    const visible = withheld ? withoutPluginBinding(layout) : layout;
    return {
      ...withDerivedWorkingDirectory(
        visible,
        await layoutResponseDirectory(c, slug, visible),
      ),
      ...layoutReadDeclaration(declarationSource, withheld),
    };
  }

  // List layouts
  app.get('/:slug/layouts', async (c) => {
    try {
      const slug = param(c, 'slug');
      assertSafeLayoutPathSegment('project slug', slug);
      // archive#1497 — no derivation here on purpose: `listLayouts` returns
      // `LayoutMetadata`, which carries no `config` at all, so the list has
      // never exposed a working directory (stale or derived) and adding one
      // would change the response shape rather than correct it.
      const project = storageAdapter.getProject(slug);
      const layouts = storageAdapter.listLayouts(slug);
      const tasks = layouts.some(
        (layout) => layout.slug === BUILTIN_TASKS_LAYOUT.slug,
      )
        ? undefined
        : defaultTasksLayout(project);
      if (tasks) {
        const {
          config: _config,
          createdAt: _createdAt,
          updatedAt: _updatedAt,
          ...metadata
        } = tasks;
        layouts.unshift({ ...metadata, origin: 'builtin' });
      }
      // #2103 — each row carries the stored `config.plugin`. Withholding that
      // name on the DETAIL read while handing it over here in one request
      // would make the detail route's withholding theatre, so the same
      // predicate answers both. `tabCount` stays: it is a fact about the
      // project's own record, and it is what the picker reads.
      //
      // #2995 — each row also states its contributor's declaration, so a
      // reader finds the layout that owns Chat (`findPrimaryChatLayout`)
      // without a detail read per row. A withheld row states only `tabs`.
      // A listing carries no attribution, and the declaration is decided
      // from server-owned attribution alone, so each visible row reads its
      // stored record for it. The catalog and grant reads behind those
      // records happen once per request (`layoutDeclarationSources`).
      const canSee = viewerPluginSight(c);
      const sources = layoutDeclarationSources();
      const data: LayoutMetadataReadView[] = layouts.map((layout) => {
        // Withholding is decided from the stored record — its attribution
        // as well as its `config.plugin` — with the same predicate the
        // detail read uses, because the declaration is read from that
        // attribution. A record that cannot be read here fails closed:
        // its row is withheld and states `tabs`.
        let record: LayoutDeclarationRecord | undefined;
        try {
          record =
            layout.origin === 'builtin'
              ? tasks
              : storageAdapter.getLayout(slug, layout.slug);
        } catch {
          record = undefined;
        }
        const withheld =
          record === undefined ||
          (canSee !== undefined &&
            ((layout.plugin !== undefined && !canSee(layout.plugin)) ||
              layoutPluginBindingWithheld(record, { canSeePlugin: canSee })));
        return {
          ...(withheld ? { ...layout, plugin: undefined } : layout),
          ...layoutReadDeclaration(record ?? layout, withheld, sources),
        };
      });
      return c.json({ success: true, data });
    } catch (error: unknown) {
      const message = errorMessage(error);
      return c.json(
        {
          success: false,
          error:
            error instanceof FileStorageNotFoundError
              ? 'Project not found'
              : message,
        },
        error instanceof FileStorageNotFoundError
          ? 404
          : message.startsWith('Invalid ')
            ? 400
            : 500,
      );
    }
  });

  // Read-only Pane catalog over the current built-in/plugin/MCP layout inputs.
  // It intentionally reports descriptors and bound instances only; renderer
  // availability, installation, authorization, and execution stay elsewhere.
  app.get('/:slug/panes', async (c) => {
    const startedAt = performance.now();
    let outcome: 'success' | 'invalid' | 'not_found' | 'failure' = 'failure';
    try {
      let slug: string;
      let project: ReturnType<typeof storageAdapter.getProject>;
      try {
        slug = param(c, 'slug');
        assertSafeLayoutPathSegment('project slug', slug);
      } catch {
        outcome = 'invalid';
        return c.json({ success: false, error: 'Invalid project slug' }, 400);
      }
      try {
        project = storageAdapter.getProject(slug);
        if (!project) {
          outcome = 'not_found';
          return c.json({ success: false, error: 'Project not found' }, 404);
        }
      } catch {
        outcome = 'not_found';
        return c.json({ success: false, error: 'Project not found' }, 404);
      }
      try {
        const response = c.json({
          success: true,
          // The route slug selects the Project record; its canonical id is the
          // exact project identity bound into Pane instances and state scopes.
          data: {
            ...readCurrentWorkspacePaneCatalog(
              await (layoutCatalog.captureCatalog?.() ?? layoutCatalog),
              project.id,
              {
                resolveInput: (candidate) =>
                  candidate.descriptor.id ===
                  WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR_ID
                    ? {
                        deployment: {
                          state: 'supported' as const,
                          capabilities: {
                            [BROWSER_PANE_DEPLOYMENT_CAPABILITY]:
                              deps.browserPaneDeployment ?? 'unknown',
                          },
                        },
                      }
                    : candidate.descriptor.id ===
                          WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID ||
                        candidate.descriptor.id ===
                          WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR_ID ||
                        candidate.descriptor.id ===
                          WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR_ID
                      ? { context: projectWorkspacePaneContext(project) }
                      : candidate.descriptor.id ===
                          WORKSPACE_PLUGIN_DRAFT_PANE_DESCRIPTOR_ID
                        ? {
                            context: {
                              pluginManifest:
                                projectPluginManifestPresence(project),
                            },
                          }
                        : {},
                recordTelemetry: (event) =>
                  workspacePaneAvailabilityResolutions.add(
                    1,
                    workspacePaneAvailabilityMetricAttributes(event),
                  ),
                ...(deps.canSeePlugin
                  ? {
                      canSeePlugin: (pluginId: string) =>
                        // Non-null is sound: guarded by the spread above.
                        deps.canSeePlugin!(c, pluginId),
                    }
                  : {}),
              },
              deps.kitObservabilityRegistry?.list(),
              {
                // The Board exists where a Builder run does — the same fact the
                // nav entry and the `/session-board` route guard read, from the
                // same predicate. Advertising a 'Session Board' Pane on a
                // project with no run and explaining it as a renderer that is
                // "temporarily unavailable" was a third answer to that question,
                // in a vocabulary the Board has nothing to do with.
                ...(deps.hasBuilderRun
                  ? {
                      offersLayout: (layout) =>
                        layout.type !== BUILTIN_SESSION_BOARD_LAYOUT.type ||
                        // Non-null is sound: guarded above.
                        deps.hasBuilderRun!(slug),
                    }
                  : {}),
              },
            ),
            projectSlug: project.slug,
          },
        });
        outcome = 'success';
        return response;
      } catch (error) {
        // Log the cause for operators (the response stays generic). Foreign
        // thrown values are not coerced: an arbitrary toString could itself
        // throw and escape this catch.
        logger.error('Workspace Pane catalog read failed', {
          projectSlug: slug,
          error: error instanceof Error ? error.message : 'non-Error thrown',
        });
        return c.json(
          { success: false, error: 'Workspace Pane catalog is unavailable' },
          500,
        );
      }
    } finally {
      projectOps.add(1, { op: 'list_panes', outcome });
      projectPaneCatalogDuration.record(performance.now() - startedAt, {
        outcome,
      });
    }
  });

  // This leaf is authorized as manage-extensions by the runtime Project guard.
  app.put(
    '/:slug/layout-policy',
    validate(
      z
        .object({
          personalLayouts: z.enum(['off', 'project-panes', 'allowed-plugins']),
          personalLayoutAllowedPlugins: z.array(z.string().min(1)).optional(),
        })
        .strict(),
    ),
    async (c) => {
      try {
        const slug = param(c, 'slug');
        assertSafeLayoutPathSegment('project slug', slug);
        const revision = storageAdapter.projectRevision(slug);
        const updated = {
          ...revision.value,
          ...getBody(c),
          updatedAt: new Date().toISOString(),
        };
        await revision.replace(updated);
        return c.json({
          success: true,
          data: await answers.project(c, updated),
        });
      } catch (error) {
        return c.json(
          { success: false, error: await mutationMessage(c, error) },
          projectMutationStatus(error),
        );
      }
    },
  );

  // #5063: the `#general` coordinator's limits, which Station enforces. Like
  // the pull request watch below, only the Project's owner reaches a write
  // (the runtime Project guard refuses a member's), and no station-control
  // tool names it, so an agent cannot loosen its own limits.
  app.put(
    '/:slug/room-coordinator',
    validate(
      z
        .object({
          startWithoutAsking: z.boolean(),
          maxConcurrentTasks: z
            .number()
            .int()
            .min(1)
            .max(MAX_COORDINATOR_CONCURRENT_TASKS),
          pullRequests: z.enum(['when-asked', 'allowed']),
        })
        .strict(),
    ),
    async (c) => {
      const enabled =
        deps.roomCoordinatorPreview?.select({
          enabled: () => true,
          disabled: () => false,
        }) === true;
      if (!enabled)
        return c.json(
          {
            success: false,
            error:
              'Enable Coordinator in #general in Settings → Advanced → Feature previews.',
            code: 'feature_preview_disabled',
            previewId: PROJECT_ROOM_COORDINATOR_PREVIEW_ID,
            settingsPath:
              '/settings?view=feature-previews&highlight=feature-previews',
          },
          404,
        );
      try {
        const slug = param(c, 'slug');
        const settings = parseProjectRoomCoordinatorSettings(getBody(c));
        if (!settings)
          return c.json(
            { success: false, error: 'Invalid coordinator settings' },
            400,
          );
        const revision = storageAdapter.projectRevision(slug);
        const updated = {
          ...revision.value,
          roomCoordinator: settings,
          updatedAt: new Date().toISOString(),
        };
        await revision.replace(updated);
        return c.json({
          success: true,
          data: await answers.project(c, updated),
        });
      } catch (error) {
        return c.json(
          { success: false, error: await mutationMessage(c, error) },
          projectMutationStatus(error),
        );
      }
    },
  );

  // #5066: whether this Project's Tasks watch their pull requests. Only the
  // Project's owner reaches a write here (the runtime Project guard refuses a
  // member's), and no station-control tool names it, so an agent never does.
  app.put(
    '/:slug/pull-request-watch',
    validate(
      z
        .object({
          enabled: z.boolean(),
          maxFixAttempts: z
            .number()
            .int()
            .min(1)
            .max(MAX_PULL_REQUEST_FIX_ATTEMPTS)
            .optional(),
        })
        .strict(),
    ),
    async (c) => {
      try {
        const slug = param(c, 'slug');
        const settings = parseProjectPullRequestWatchSettings(getBody(c));
        if (!settings)
          return c.json(
            { success: false, error: 'Invalid pull request watch settings' },
            400,
          );
        const revision = storageAdapter.projectRevision(slug);
        const updated = {
          ...revision.value,
          pullRequestWatch: settings,
          updatedAt: new Date().toISOString(),
        };
        await revision.replace(updated);
        return c.json({
          success: true,
          data: await answers.project(c, updated),
        });
      } catch (error) {
        return c.json(
          { success: false, error: await mutationMessage(c, error) },
          projectMutationStatus(error),
        );
      }
    },
  );

  // Create layout
  app.post('/:slug/layouts', validate(projectLayoutCreateSchema), async (c) => {
    try {
      const slug = param(c, 'slug');
      const body = getBody(c);
      assertSafeLayoutPathSegment('project slug', slug);
      assertSafeLayoutPathSegment('layout slug', body.slug);
      const projectRevision = storageAdapter.projectRevision(slug);
      const project = projectRevision.value;

      // archive#1497 — a coding layout's working directory is derived from its
      // owning project, so it is never persisted into the layout's own config.
      // Read the project BEFORE any write, so a request that names a different
      // directory is refused without having already created the layout.
      const derived = await derivedLayoutWorkingDirectory(slug, body, project);
      // #2062 BLOCKING-2 — the two refusals below used to be written out here,
      // and promote published a project Layout past both of them. They now
      // come from `admitProjectLayoutWrite`, which promote also calls, so the
      // equality is derived rather than asserted. Refusal shapes are unchanged:
      // the module reproduces `integrityError`'s body and the working-directory
      // message verbatim.
      const admission = admitProjectLayoutWrite({
        project,
        layout: body,
        knownAgents: await readKnownAgents(),
        derivedWorkingDirectory: derived,
      });
      if (!admission.ok) return c.json(admission.body, 400);

      // `LayoutConfig.config` is required by the contract, and `listLayouts`
      // dereferences it. Before this change the coding path happened to
      // materialize it as a side effect of copying the working directory in;
      // now that the copy is gone, materialize it deliberately — for every
      // layout type — so removing the copy cannot leave a record that breaks
      // the list read.
      const now = new Date().toISOString();
      const persisted = withoutPersistedWorkingDirectory({
        ...withoutClientLayoutOwner(
          withoutClientCatalogContribution(
            withoutClientLayoutDeclaration(withoutPaneReferences(body)),
          ),
        ),
        id: randomUUID(),
        projectSlug: slug,
        slug: body.slug,
        type: body.type ?? 'custom',
        config: body.config ?? {},
        createdAt: now,
        updatedAt: now,
      } as LayoutConfig);
      await projectRevision.createLayout(persisted.slug, persisted);
      projectOps.add(1, { op: 'add_layout' });
      const created: LayoutReadView = {
        ...withDerivedWorkingDirectory(
          persisted,
          await answers.folder(c, slug, derived),
        ),
        ...layoutReadDeclaration(
          persisted,
          layoutPluginBindingWithheld(persisted, {
            canSeePlugin: viewerPluginSight(c),
          }),
        ),
      };
      return c.json({ success: true, data: created }, 201);
    } catch (error: unknown) {
      if (error instanceof FileStorageConflictError) {
        return c.json(
          { success: false, error: await mutationMessage(c, error) },
          409,
        );
      }
      return c.json(
        { success: false, error: await mutationMessage(c, error) },
        projectMutationStatus(error),
      );
    }
  });

  // Get layout — resolves plugin layouts dynamically
  app.get('/:slug/layouts/:layoutSlug', async (c) => {
    try {
      const slug = param(c, 'slug');
      const layoutSlug = param(c, 'layoutSlug');
      assertSafeLayoutPathSegment('project slug', slug);
      assertSafeLayoutPathSegment('layout slug', layoutSlug);
      const project = storageAdapter.getProject(slug);
      let layout = readProjectLayout(project, layoutSlug);
      const storedForDeclaration = layout;

      // #2103 — this route was an enumeration oracle: `config` is
      // `z.record(z.unknown())` and create strips only `owner` and
      // `catalogContribution`, so ANY project member could write
      // `{config: {plugin: 'a-guess'}}` and read back — from the live merge
      // below and the catalog backfill after it — whether that plugin is
      // installed, with its tabs, its version and its `plugins/<name>`
      // source. Both reads are skipped for a caller who cannot see the
      // owning plugin, and the two fields naming it are withheld, so a
      // hidden plugin and a name nobody ever installed answer identically.
      const canSee = viewerPluginSight(c);
      const withheld = layoutPluginBindingWithheld(layout, {
        canSeePlugin: canSee,
      });
      const paneReferences = resolveLayoutPaneReferences(layout, {
        canSeePlugin: canSee,
      });

      // Dynamic resolution: if layout references a plugin, merge fresh layout data
      const pluginName = withheld ? undefined : (layout.config as any)?.plugin;
      if (pluginName && projectHomeDir) {
        const ws = readPluginLayout(projectHomeDir, pluginName);
        if (ws) {
          layout.config = {
            ...(layout.config as any),
            tabs: ws.tabs,
            globalSkills: ws.globalSkills,
            defaultAgent: ws.defaultAgent,
            availableAgents: ws.availableAgents,
            requiredProviders: ws.requiredProviders,
          };
        }
        // Legacy plugin layouts predate catalog attribution. Resolve their
        // contribution from the installed plugin catalog for this response so
        // the UI keeps their declared tabs as the rendering authority. This
        // is intentionally not persisted: catalog attribution remains issued
        // only by the catalog-apply path.
        if (layout.catalogContribution === undefined) {
          const contribution = layoutCatalog
            .listLayouts()
            .find(
              (candidate) =>
                candidate.source === 'plugin' &&
                candidate.plugin === pluginName,
            )?.contribution;
          if (contribution) {
            layout = {
              ...layout,
              catalogContribution: layoutBindingContribution(contribution),
            };
          }
        }
      }

      const derived = await mapLayoutRead(
        c,
        slug,
        layout,
        storedForDeclaration,
        withheld,
      );

      const knownAgents = await readKnownAgents();
      const diagnostics = knownAgents
        ? validateLayoutAgentReferences(project, derived, {
            knownAgents,
            severity: 'warning',
          })
        : [];
      // Typed against the contract, and ASSIGNED rather than spread, so the
      // wire key is really checked (#2090 review). Naming the extra member
      // instead of an index signature was not enough on its own: TypeScript
      // does not excess-property-check spread-originated properties, so
      // `...(x ? { paneReferencess: x } : {})` typechecked clean and the
      // field simply vanished from the response. A direct assignment to a
      // typed binding does error (probed: TS2551).
      const data: LayoutReadView & { _integrityDiagnostics?: unknown } =
        derived;
      if (diagnostics.length > 0) data._integrityDiagnostics = diagnostics;
      // #2090. Response-only, and absent unless something really is
      // withheld — `PUT` strips it back off for the same reason the derived
      // working directory is stripped: the storage schema is `.strict()`, so
      // a client that read this record and PUT it back would otherwise be
      // refused by storage.
      if (paneReferences) data.paneReferences = paneReferences;
      return c.json({ success: true, data });
    } catch (error: unknown) {
      // An author's retired key is a 400 they can act on, not the storage
      // failure the generic arm below would report it as.
      if (error instanceof RetiredLayoutKeyError) {
        const text = await answers.message(
          c,
          param(c, 'slug'),
          errorMessage(error),
        );
        return c.json({ success: false, error: text }, 400);
      }
      const message = errorMessage(error);
      if (!message.startsWith('Invalid ')) {
        const failure = projectReadFailure(error, 'Layout');
        return c.json({ success: false, error: failure.error }, failure.status);
      }
      return c.json(
        {
          success: false,
          error: await answers.message(c, param(c, 'slug'), message),
        },
        400,
      );
    }
  });

  // Update layout
  app.put(
    '/:slug/layouts/:layoutSlug',
    validate(projectLayoutUpdateSchema),
    async (c) => {
      try {
        const slug = param(c, 'slug');
        const layoutSlug = param(c, 'layoutSlug');
        const body = getBody(c);
        assertSafeLayoutPathSegment('project slug', slug);
        assertSafeLayoutPathSegment('layout slug', layoutSlug);
        const projectRevision = storageAdapter.projectRevision(slug);
        let revision: ReturnType<IStorageAdapter['layoutRevision']> | undefined;
        try {
          revision = storageAdapter.layoutRevision(slug, layoutSlug);
        } catch (error) {
          if (
            layoutSlug !== BUILTIN_TASKS_LAYOUT.slug ||
            !(error instanceof FileStorageNotFoundError)
          )
            throw error;
        }
        const stored =
          revision?.value ?? defaultTasksLayout(projectRevision.value);
        const existing = layoutUsesRepositoryWorkspace(stored)
          ? { ...stored, workspaceBinding: 'repository' as const }
          : stored;
        const immutableMismatch = layoutImmutableMismatch(
          existing,
          slug,
          layoutSlug,
          body,
        );
        if (immutableMismatch) {
          return c.json(
            {
              success: false,
              error: immutableMismatch,
            },
            409,
          );
        }
        // #2090/#2103 — the GET withholds this caller's view of the owning
        // plugin, so the write path has to put both halves back:
        //
        //  - `paneReferences` is response-only and the storage schema is
        //    `.strict()`, so a GET→PUT round trip would be a hard storage
        //    rejection. Stripped here exactly as the derived working
        //    directory is, and for the same recorded reason.
        //  - every `config` key the read REMOVED is missing from what this
        //    caller read back, and `config` is replaced wholesale here, so
        //    an ordinary rename would destroy them. Restored by
        //    `withPluginBindingRestored`, which shares its key list with the
        //    strip — the first version of this restored `plugin` and lost
        //    `actions` and `globalSkills`, and nothing re-derives `actions`.
        //
        // DISCLOSED ORDERING (#2090 review): the agent-reference validation
        // below runs on the PRE-restore config, so a withheld caller's write
        // is not validated over the keys the restore puts back. There is no
        // loss and no leak — those values are the stored ones, which were
        // validated when they were written — but a visible caller gets a 400
        // where a withheld one gets a 200 for the same stored content.
        const withheld = layoutPluginBindingWithheld(existing, {
          canSeePlugin: viewerPluginSight(c),
        });
        // id, projectSlug, slug, and createdAt are immutable record identity.
        // updatedAt is server-owned. Only mutable fields replace their stored
        // values, so a partial rename cannot erase the saved LayoutDefinition.
        const layout = {
          ...existing,
          ...withoutClientLayoutOwner(
            withoutClientCatalogContribution(
              withoutClientLayoutDeclaration(withoutPaneReferences(body)),
            ),
          ),
          id: existing.id,
          projectSlug: slug,
          slug: layoutSlug,
          createdAt: existing.createdAt,
          updatedAt: new Date().toISOString(),
          ...(existing.catalogContribution === undefined
            ? {}
            : { catalogContribution: existing.catalogContribution }),
        };
        // A promoted dashboard belongs to the Project. Validate only writable
        // fields, then retain the stored JSON even when replacing the tabs.
        const { dashboard, dashboardProposal, ...writable } = existing.config;
        const validLayout = projectLayoutCreateSchema.safeParse({
          ...layout,
          config: body.config ?? writable,
        });
        if (!validLayout.success) {
          return c.json(
            {
              success: false,
              error:
                validLayout.error.issues[0]?.message ??
                'Invalid merged layout definition',
            },
            400,
          );
        }
        const knownAgents = await readKnownAgents();
        if (knownAgents) {
          const project = storageAdapter.getProject(slug);
          const diagnostics = validateLayoutAgentReferences(project, layout, {
            knownAgents,
          });
          if (diagnostics.length > 0) {
            return c.json(integrityError(diagnostics), 400);
          }
        }
        // archive#1497 — stripping here is what makes the fix converge on
        // disk. Without it a GET (which now derives the value) followed by a
        // PUT (a rename, say) would re-plant the derived path as a fresh
        // persisted copy, and any layout carrying a pre-fix copy would keep it
        // forever. A request that names a *different* directory is refused by
        // name instead (checked against the request body, so a rename of a
        // layout carrying a pre-fix copy still succeeds and clears it).
        const derived = await derivedLayoutWorkingDirectory(slug, layout);
        const conflict = conflictingWorkingDirectory(
          slug,
          layout,
          body,
          derived,
        );
        if (conflict) return c.json({ success: false, error: conflict }, 400);
        const merged = {
          ...layout,
          config: {
            ...layout.config,
            ...(dashboard !== undefined ? { dashboard } : {}),
            ...(dashboardProposal !== undefined ? { dashboardProposal } : {}),
          },
        };
        const persisted = withoutPersistedWorkingDirectory(
          withheld ? withPluginBindingRestored(merged, existing) : merged,
        );
        if (revision) await revision.replace(persisted);
        else await projectRevision.createLayout(layoutSlug, persisted);
        // The write's own answer is projected exactly as the read is: a
        // response that handed back the plugin name the GET withheld would
        // reopen the same oracle one verb over.
        const canSee = viewerPluginSight(c);
        const paneReferences = resolveLayoutPaneReferences(persisted, {
          canSeePlugin: canSee,
        });
        const answered = layoutPluginBindingWithheld(persisted, {
          canSeePlugin: canSee,
        })
          ? withoutPluginBinding(persisted)
          : persisted;
        const data: LayoutReadView = {
          ...withDerivedWorkingDirectory(
            answered,
            await answers.folder(c, slug, derived),
          ),
          ...layoutReadDeclaration(
            persisted,
            layoutPluginBindingWithheld(persisted, { canSeePlugin: canSee }),
          ),
        };
        if (paneReferences) data.paneReferences = paneReferences;
        return c.json({ success: true, data });
      } catch (error: unknown) {
        const message = errorMessage(error);
        return c.json(
          { success: false, error: await mutationMessage(c, error) },
          projectMutationStatus(
            error,
            message.includes('not found') ? 404 : 400,
          ),
        );
      }
    },
  );

  // Delete layout
  app.delete('/:slug/layouts/:layoutSlug', async (c) => {
    try {
      const slug = param(c, 'slug');
      const layoutSlug = param(c, 'layoutSlug');
      assertSafeLayoutPathSegment('project slug', slug);
      assertSafeLayoutPathSegment('layout slug', layoutSlug);
      if (layoutSlug === BUILTIN_TASKS_LAYOUT.slug) {
        const project = storageAdapter.getProject(slug);
        if (readProjectLayout(project, layoutSlug).origin === 'builtin') {
          return c.json(
            {
              success: false,
              error: 'Tasks is built in. Hide it in Settings › Views.',
            },
            409,
          );
        }
      }
      await storageAdapter.deleteLayout(slug, layoutSlug);
      projectOps.add(1, { op: 'remove_layout' });
      return c.json({ success: true }, 200);
    } catch (error: unknown) {
      return c.json(
        { success: false, error: await mutationMessage(c, error) },
        projectMutationStatus(error),
      );
    }
  });

  // ── Available layout sources (plugins + built-in types) ──

  // #2067: projected. This returned `listLayouts()` raw with no principal
  // resolved at all — the picker a project applies a layout from, carrying
  // every plugin's name and `plugins/<name>` source. Narrowed rather than
  // refused: choosing a layout is a composition act, not maintenance.
  app.get('/layouts/available', (c) => {
    try {
      return c.json({
        success: true,
        data: projectLayoutCatalogItems(
          layoutCatalog
            .listLayouts()
            .filter(
              (item) =>
                item.id !== 'builtin:coding' && item.id !== 'builtin:review',
            ),
          deps.canSeePlugin
            ? (pluginId: string) => deps.canSeePlugin!(c, pluginId)
            : undefined,
        ),
      });
    } catch (e: unknown) {
      return c.json({ success: false, error: errorMessage(e) }, 500);
    }
  });

  async function applyCatalogLayout(
    slug: string,
    layoutId: string,
    canSeePlugin?: (pluginId: string) => boolean,
    {
      reservedId,
      expectedProjectId,
      beforeWrite,
    }: {
      reservedId?: string;
      expectedProjectId?: string;
      beforeWrite?: () => void;
    } = {},
  ) {
    assertSafeLayoutPathSegment('project slug', slug);
    if (
      expectedProjectId &&
      storageAdapter.getProject(slug).id !== expectedProjectId
    )
      throw new FileStorageConflictError(
        'Project identity changed before starter preparation.',
      );
    // #2103 — apply had no visibility check at all, so a member could apply a
    // hidden plugin's layout into a shared project (and learn it exists from
    // the 201).
    //
    // The check runs BEFORE `resolveForApply`, deliberately. `resolveForApply`
    // is `resolveForCatalog` plus an installed-and-enabled check, and those
    // two refusals carry DIFFERENT messages — so checking visibility after it
    // would let a caller guessing catalog ids tell "exists here, disabled"
    // from "does not exist". `resolveForCatalog` answers the same way for an
    // unknown id and an uninstalled one, so a refusal issued here is the
    // message an id nobody has already gets, verbatim.
    //
    // Guarded on `canSeePlugin` rather than run unconditionally, so a
    // composition with no projection makes no extra catalog call at all —
    // absence changes nothing, including which methods this path requires.
    if (canSeePlugin) {
      const forVisibility = layoutCatalog.resolveForCatalog(layoutId);
      // The SAME derivation the read routes use, called rather than
      // restated. An earlier version inlined the identity set here; it
      // agreed with the helper on the day it was written, which is exactly
      // the shape `runtime-routes.ts` records as "a second reader of an
      // authorized store eventually gets the authorization wrong". A catalog
      // item is shaped into the layout the helper reads: its `pluginName` is
      // this path's merge key, and its contribution is the same field a
      // stored layout carries.
      const asStoredLayout = {
        config: forVisibility.pluginName
          ? { plugin: forVisibility.pluginName }
          : {},
        ...(forVisibility.item.contribution
          ? { catalogContribution: forVisibility.item.contribution }
          : {}),
      };
      if (layoutPluginBindingWithheld(asStoredLayout, { canSeePlugin })) {
        throw new Error('Layout is not a known installed contribution');
      }
    }
    const resolved = layoutCatalog.resolveForApply(layoutId);
    if (resolved.pluginName && !reservedId) {
      const candidates = storageAdapter
        .listLayouts(slug)
        .filter((layout) => layout.plugin === resolved.pluginName);
      for (const candidate of candidates) {
        const layout = storageAdapter.getLayout(slug, candidate.slug);
        if (
          layout.catalogContribution
            ? layout.catalogContribution.id === resolved.item.contribution?.id
            : candidate.slug === resolved.definition.slug
        )
          return { layout, existing: true };
      }
    }
    const pluginManifest = resolved.pluginName
      ? layoutCatalog.getPluginManifest(resolved.pluginName)
      : undefined;
    if (pluginManifest?.knowledge?.namespaces?.length) {
      refusePluginRepoAnchors(
        resolved.pluginName as string,
        pluginManifest.knowledge.namespaces,
      );
    }
    // Namespace convergence is a create prerequisite. It is idempotent and
    // completes before any Layout effect, so a Project CAS conflict cannot
    // leave a created Layout behind or make retry choose another slug.
    if (pluginManifest) {
      beforeWrite?.();
      await registerPluginNamespaces(
        storageAdapter,
        slug,
        pluginManifest,
        expectedProjectId,
      );
    }
    const projectRevision = storageAdapter.projectRevision(slug);
    const project = projectRevision.value;
    if (expectedProjectId && project.id !== expectedProjectId)
      throw new FileStorageConflictError(
        'Project identity changed before starter publication.',
      );
    const existingSlugs = new Set(
      storageAdapter.listLayouts(slug).map((layout) => layout.slug),
    );
    let layoutSlug = resolved.definition.slug;
    for (let suffix = 2; existingSlugs.has(layoutSlug); suffix += 1) {
      layoutSlug = `${resolved.definition.slug}-${suffix}`;
    }
    const now = new Date().toISOString();
    const layout = {
      id: reservedId ?? randomUUID(),
      projectSlug: slug,
      type: resolved.definition.type,
      ...(resolved.definition.workspaceBinding === undefined
        ? {}
        : { workspaceBinding: resolved.definition.workspaceBinding }),
      name: resolved.definition.name,
      slug: layoutSlug,
      icon: resolved.definition.icon,
      description: resolved.definition.description,
      catalogContribution: layoutBindingContribution(
        resolved.item.contribution,
      ),
      // archive#1497 — a catalog-materialized coding layout no longer embeds
      // the project's working directory in its persisted config; the read
      // paths derive it.
      config: resolved.pluginName
        ? {
            plugin: resolved.pluginName,
            tabs: resolved.definition.tabs,
            globalSkills: resolved.definition.globalSkills,
            defaultAgent: resolved.definition.defaultAgent,
            availableAgents: resolved.definition.availableAgents,
            requiredProviders: resolved.definition.requiredProviders,
          }
        : {},
      createdAt: now,
      updatedAt: now,
    };
    const knownAgents = await readKnownAgents();
    if (knownAgents) {
      const diagnostics = validateLayoutAgentReferences(project, layout, {
        knownAgents,
      });
      if (diagnostics.length > 0)
        throw Object.assign(new Error(diagnostics[0].message), { diagnostics });
    }
    beforeWrite?.();
    await projectRevision.createLayout(layout.slug, layout);
    projectOps.add(1, {
      op: 'apply_catalog_layout',
      source: resolved.item.source,
    });
    return { layout, existing: false };
  }

  function applyProjectCatalogLayout(
    slug: string,
    layoutId: string,
    c: Context,
    beforeWrite?: () => void,
  ) {
    const apply = () =>
      applyCatalogLayout(slug, layoutId, viewerPluginSight(c), { beforeWrite });
    return layoutId.startsWith('plugin:')
      ? catalogApplies.run(JSON.stringify([projectHomeDir, slug]), apply)
      : apply();
  }

  // One apply path for enabled installed built-ins and plugin layouts.
  app.post(
    '/:slug/layouts/apply',
    validate(projectLayoutApplySchema, { writeRefusal: true }),
    async (c) => {
      // Namespace preparation can already change the Project before the view exists.
      let started = false;
      try {
        const { layoutId, creationRequestId, retryUncertain } = getBody(c);
        if (creationRequestId && !isOperatorInPersonNotAgent(c.req.raw))
          return c.json(
            {
              success: false,
              persisted: false,
              error: 'Starter recovery requires the Station operator.',
            },
            403,
          );
        const slug = param(c, 'slug');
        started = !!creationRequestId;
        const applied =
          layoutId === 'builtin:tasks' && !creationRequestId
            ? {
                layout: readProjectLayout(
                  storageAdapter.getProject(slug),
                  BUILTIN_TASKS_LAYOUT.slug,
                ),
                existing: true,
              }
            : creationRequestId
              ? {
                  layout: await creationRequests.applyStarter(
                    creationRequestId,
                    slug,
                    layoutId,
                    async (reservedId, expectedProjectId) =>
                      (
                        await applyCatalogLayout(
                          slug,
                          layoutId,
                          viewerPluginSight(c),
                          { reservedId, expectedProjectId },
                        )
                      ).layout,
                    retryUncertain === true,
                  ),
                  existing: false,
                }
              : await applyProjectCatalogLayout(slug, layoutId, c, () => {
                  started = true;
                });
        return c.json(
          {
            success: true,
            ...(applied.existing ? { existing: true } : {}),
            data: await mapLayoutRead(c, slug, applied.layout),
          },
          applied.existing ? 200 : 201,
        );
      } catch (error: unknown) {
        if (error instanceof ProjectCreationConflict)
          return c.json(
            {
              success: false,
              error:
                'The starter conflicts with its retained creation request or its outcome is unresolved. Inspect Project setup before retrying.',
            },
            409,
          );
        const refusal = started ? {} : { persisted: false };
        if (error instanceof FileStorageConflictError) {
          return c.json(
            {
              success: false,
              error: await mutationMessage(c, error),
              ...refusal,
            },
            409,
          );
        }
        return c.json(
          {
            success: false,
            error: await mutationMessage(c, error),
            ...refusal,
          },
          projectMutationStatus(error),
        );
      }
    },
  );

  // Compatibility endpoint: it selects an installed plugin catalog item and delegates above.
  app.post(
    '/:slug/layouts/from-plugin',
    validate(projectLayoutFromPluginSchema),
    async (c) => {
      try {
        const pluginName = getBody(c).plugin;
        const canSee = viewerPluginSight(c);
        // #2103 — this searched `listLayouts()` unprojected and answered
        // 404-by-name, which is an existence oracle for anybody guessing
        // names. Projected through the same helper `GET /layouts/available`
        // uses, so a hidden plugin misses the lookup and gets the identical
        // 404 an uninstalled name gets.
        const item = projectLayoutCatalogItems(
          layoutCatalog.listLayouts(),
          canSee,
        ).find(
          (candidate) =>
            candidate.source === 'plugin' && candidate.plugin === pluginName,
        );
        if (!item)
          return c.json(
            { success: false, error: `Plugin '${pluginName}' has no layout` },
            404,
          );
        const slug = param(c, 'slug');
        const applied = await applyProjectCatalogLayout(slug, item.id, c);
        return c.json(
          {
            success: true,
            ...(applied.existing ? { existing: true } : {}),
            data: await mapLayoutRead(c, slug, applied.layout),
          },
          applied.existing ? 200 : 201,
        );
      } catch (error: unknown) {
        return c.json(
          { success: false, error: await mutationMessage(c, error) },
          projectMutationStatus(error),
        );
      }
    },
  );

  return app;
}

/**
 * A Layout reached through `/:slug/layouts` is owned by that route's project,
 * always. Ownership is issued by the route, never accepted from the body —
 * the same rule catalog attribution follows below, and the reason a request
 * cannot relocate somebody's Layout under a principal by naming one (#2060).
 */
function withoutClientLayoutOwner<T extends Record<string, unknown>>(
  value: T,
): Omit<T, 'owner' | 'subject'> {
  const { owner: _owner, subject: _subject, ...withoutOwner } = value;
  return withoutOwner;
}

/**
 * #2090 — `paneReferences` is a READ verdict about the calling principal. It
 * is never storage, and the storage schema is `.strict()`, so a client that
 * PUT back a record it had read would otherwise be refused by the store
 * rather than by anything that could explain itself. Stripped for the same
 * reason and in the same place as the derived working directory.
 */
function withoutPaneReferences<T extends Record<string, unknown>>(
  value: T,
): Omit<T, 'paneReferences' | 'origin'> {
  const { paneReferences: _paneReferences, origin: _origin, ...rest } = value;
  return rest;
}

/** Catalog attribution is issued only by the catalog-apply path. */
function withoutClientCatalogContribution<T extends Record<string, unknown>>(
  value: T,
): Omit<T, 'catalogContribution'> {
  const { catalogContribution: _catalogContribution, ...withoutContribution } =
    value;
  return withoutContribution;
}

function layoutImmutableMismatch(
  // Narrowed to exactly the two fields this reads: the route supplies the
  // project and layout slugs it compares against, so widening the parameter
  // to the whole record only invites a second reader of ownership.
  existing: {
    id: string;
    createdAt: string;
  },
  projectSlug: string,
  layoutSlug: string,
  update: Record<string, unknown>,
): string | undefined {
  const immutable: readonly [string, unknown, unknown][] = [
    ['id', existing.id, update.id],
    ['projectSlug', projectSlug, update.projectSlug],
    ['slug', layoutSlug, update.slug],
    ['createdAt', existing.createdAt, update.createdAt],
  ];
  for (const [field, expected, received] of immutable) {
    if (received !== undefined && received !== expected) {
      return `Layout ${field} in the request body must match the stored route identity`;
    }
  }
  return undefined;
}
