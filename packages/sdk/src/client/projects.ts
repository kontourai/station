/**
 * Canonical project + project-layout fetchers (#167 Wave 1). Shared by the
 * SDK's `workspaceProjects.ts` (thin wrappers), the CLI's `resourceSpecs.projects`
 * and `runProjectLayoutCommand` (`packages/cli/src/commands/core.ts`), and
 * `station-control-operations-tools.ts`'s `list_projects`/`get_project`/
 * `list_project_layouts` tools.
 *
 * `fetchAvailableLayouts` (plugin-contributed layout catalog) is intentionally
 * left in `packages/sdk/src/api.ts` — it is not in the audit's triplication
 * table.
 */

import type { LayoutCatalogItem } from '@kontourai/station-contracts/distribution';
import {
  type MemberProjectView,
  type ProjectConfig,
  type ProjectIconCandidate,
  type ProjectMetadata,
  type ProjectRunLocations,
} from '@kontourai/station-contracts/project';
import type { ProjectChatDefaultsView } from '@kontourai/station-contracts/project-chat-defaults';
import {
  PROJECT_CHECKOUT_FRESHNESS_VERSION,
  type ProjectCheckoutFreshness,
} from '@kontourai/station-contracts/project-checkout-freshness';
import {
  isWellFormedProjectResolutionView,
  isWellFormedProjectResourceBindOutcome,
  type ProjectResolutionView,
  type ProjectResourceBindOutcome,
} from '@kontourai/station-contracts/project-identity';
import type {
  ProjectDeletionPreview,
  ProjectLifecycleAction,
  ProjectLifecycleResult,
} from '@kontourai/station-contracts/project-lifecycle';
import { PROJECT_MEMBER_ACTIONS } from '@kontourai/station-contracts/project-membership';
import type {
  WorkspaceFileChanges,
  WorkspaceFileChangesRequest,
  WorkspaceFilePreview,
  WorkspaceFilePreviewRequest,
} from '@kontourai/station-contracts/workspace-file-preview';
import type {
  WorkspacePaneDescriptor,
  WorkspacePaneInstance,
} from '@kontourai/station-contracts/workspace-pane';
import type {
  WorkspacePaneAvailability,
  WorkspacePaneAvailabilityInput,
} from '@kontourai/station-contracts/workspace-pane-availability';
import { envelopeError } from './api-error-message';
import { hasCapability } from './capability';
import {
  type ClientRequestOptions,
  getJson,
  mutateJson,
  readJsonBody,
  StationHttpError,
} from './http';
import {
  type ProjectEnvelope,
  unwrapProjectResponse as unwrapOrThrow,
} from './project-response';
import { fetchPublicStationCapabilities } from './publicStationCapabilities';

export async function readProjectSettingsCapabilities(apiBase: string) {
  const handshake = await fetchPublicStationCapabilities(apiBase);
  return {
    instructions: hasCapability(handshake, 'projectAgentInstructions'),
    views: hasCapability(handshake, 'projectViewPreferences'),
  };
}

/** Read-only, host-produced Pane catalog projection; no renderer state is implied. */
export interface ProjectWorkspacePaneCatalog {
  version: '1.0';
  /** Canonical Project identity; distinct from the route slug. */
  projectId: string;
  /** Canonical slug read from the same Project record as `projectId`. */
  projectSlug: string;
  contributions: readonly (LayoutCatalogItem & {
    disabledReason?: string;
  })[];
  descriptors: readonly WorkspacePaneDescriptor[];
  instances: readonly WorkspacePaneInstance[];
  /** Current availability result, optionally scoped to a placed instance. */
  availability?: readonly ProjectWorkspacePaneAvailabilityProjection[];
}

/** Preserves descriptor identity without inventing an unplaced instance. */
export interface ProjectWorkspacePaneAvailabilityProjection {
  descriptorId: WorkspacePaneDescriptor['id'];
  instanceId?: WorkspacePaneInstance['instanceId'];
  /** Server-authoritative bounded facts for host-side availability composition. */
  input: WorkspacePaneAvailabilityInput;
  availability: WorkspacePaneAvailability;
}

/** Exact terminal identity confirmed terminated by a project-bound request. */
export interface ProjectTerminalCloseResult {
  sessionId: string;
  projectSlug: string;
  terminalId: string;
}

const MEMBER_PROJECT_VIEW_KEYS = new Set([
  'version',
  'kind',
  'id',
  'slug',
  'name',
  'icon',
  'description',
  'actions',
]);

export function isMemberProjectView(
  value: unknown,
): value is MemberProjectView {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const view = value as Record<string, unknown>;
  return (
    Object.keys(view).every((key) => MEMBER_PROJECT_VIEW_KEYS.has(key)) &&
    view.version === 'station.member-project/v1' &&
    view.kind === 'member-project' &&
    typeof view.id === 'string' &&
    typeof view.slug === 'string' &&
    typeof view.name === 'string' &&
    (view.icon === undefined || typeof view.icon === 'string') &&
    (view.description === undefined || typeof view.description === 'string') &&
    Array.isArray(view.actions) &&
    view.actions.every(
      (action) =>
        typeof action === 'string' &&
        (PROJECT_MEMBER_ACTIONS as readonly string[]).includes(action),
    )
  );
}

function parseProjectView<T extends ProjectMetadata | ProjectConfig>(
  value: unknown,
): T | MemberProjectView {
  const memberShaped =
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    ('kind' in value || 'version' in value);
  if (memberShaped) {
    if (!isMemberProjectView(value))
      throw new Error(
        'This Station returned an unsupported member Project view.',
      );
    return value;
  }
  return value as T;
}

/** `GET /api/projects` — list projects. */
export async function listProjects(
  apiBase: string,
  opts?: ClientRequestOptions,
): Promise<ProjectMetadata[]> {
  const projects = await listProjectViews(apiBase, opts);
  const full: ProjectMetadata[] = [];
  for (const project of projects) {
    if (isMemberProjectView(project))
      throw new Error('Full Project metadata is unavailable to this member.');
    full.push(project);
  }
  return full;
}

export async function listProjectViews(
  apiBase: string,
  opts?: ClientRequestOptions,
): Promise<Array<ProjectMetadata | MemberProjectView>> {
  const response = await getJson(`${apiBase}/api/projects`, opts);
  const value = await unwrapOrThrow<unknown>(response);
  if (!Array.isArray(value)) throw new Error('Invalid Project catalogue.');
  return value.map((project) => parseProjectView<ProjectMetadata>(project));
}

/**
 * `GET /api/projects/run-locations` — where each Project's chats run, by slug
 * (#3391). Operator only: a shared member receives an empty map.
 */
export async function listProjectRunLocations(
  apiBase: string,
  opts?: ClientRequestOptions,
): Promise<ProjectRunLocations> {
  const response = await getJson(`${apiBase}/api/projects/run-locations`, opts);
  const value = await unwrapOrThrow<unknown>(response);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid Project run locations.');
  return value as ProjectRunLocations;
}

/**
 * `GET /api/projects/:slug/chat-defaults` — what a new chat in this Project
 * starts with for the caller: the Project's model and approval-mode
 * selections and the caller's own last-used values. The operator, or a shared
 * member admitted to the Project (their own values only).
 *
 * `null`: this Station applies no Project layer to the caller's chat here.
 * That is a 404 (an older Station without the route, or no such Project, which
 * a start also treats as no Project layer) or a 501 (a Station that does not
 * compose it). Any other failure throws.
 */
export async function getProjectChatDefaults(
  apiBase: string,
  slug: string,
  opts?: ClientRequestOptions,
): Promise<ProjectChatDefaultsView | null> {
  const response = await getJson(
    `${apiBase}/api/projects/${encodeURIComponent(slug)}/chat-defaults`,
    opts,
  );
  if (response.status === 404 || response.status === 501) {
    await response.body?.cancel();
    return null;
  }
  const value = await unwrapOrThrow<unknown>(response);
  if (
    !value ||
    typeof value !== 'object' ||
    (value as { version?: unknown }).version !==
      'station.project-chat-defaults/v1'
  )
    throw new Error('Invalid Project chat defaults.');
  return value as ProjectChatDefaultsView;
}

/**
 * `GET /api/projects/:slug/checkout-freshness`: how far the Project's
 * checkout is behind its upstream, from local refs. `null` when the host
 * does not answer it: the Stale checkout warning preview is off, the host
 * predates the route, or the caller is a shared member.
 */
export async function getProjectCheckoutFreshness(
  apiBase: string,
  slug: string,
  opts?: ClientRequestOptions,
): Promise<ProjectCheckoutFreshness | null> {
  const response = await getJson(
    `${apiBase}/api/projects/${encodeURIComponent(slug)}/checkout-freshness`,
    opts,
  );
  if (response.status === 404 || response.status === 501) {
    await response.body?.cancel();
    return null;
  }
  const value = await unwrapOrThrow<unknown>(response);
  if (
    !value ||
    typeof value !== 'object' ||
    (value as { version?: unknown }).version !==
      PROJECT_CHECKOUT_FRESHNESS_VERSION
  )
    throw new Error('Invalid Project checkout freshness.');
  return value as ProjectCheckoutFreshness;
}

/** `GET /api/projects/:slug` — get a project. */
export async function getProject(
  apiBase: string,
  slug: string,
  opts?: ClientRequestOptions,
): Promise<ProjectConfig> {
  const project = await getProjectView(apiBase, slug, opts);
  if (isMemberProjectView(project))
    throw new Error(
      'Full Project configuration is unavailable to this member.',
    );
  return project;
}

export async function getProjectView(
  apiBase: string,
  slug: string,
  opts?: ClientRequestOptions,
): Promise<ProjectConfig | MemberProjectView> {
  const response = await getJson(
    `${apiBase}/api/projects/${encodeURIComponent(slug)}`,
    opts,
  );
  return parseProjectView<ProjectConfig>(
    await unwrapOrThrow<unknown>(response),
  );
}

/** `GET /api/projects/icon-candidates` — bounded local artwork discovery. */
export async function listProjectIconCandidates(
  apiBase: string,
  workspacePath: string,
  opts?: ClientRequestOptions,
): Promise<ProjectIconCandidate[]> {
  const response = await getJson(
    `${apiBase}/api/projects/icon-candidates?path=${encodeURIComponent(workspacePath)}`,
    opts,
  );
  return unwrapOrThrow(response, 'Failed to discover project artwork');
}

/** `GET /api/projects/:slug/layouts` — list a project's layouts. */
export async function listProjectLayouts(
  apiBase: string,
  projectSlug: string,
  opts?: ClientRequestOptions,
): Promise<any> {
  const response = await getJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/layouts`,
    opts,
  );
  return unwrapOrThrow(response);
}

/** `GET /api/projects/:slug/panes` — current built-in/plugin/MCP Pane catalog. */
export async function listProjectWorkspacePanes(
  apiBase: string,
  projectSlug: string,
  opts?: ClientRequestOptions,
): Promise<ProjectWorkspacePaneCatalog> {
  const response = await getJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/panes`,
    opts,
  );
  return unwrapOrThrow<ProjectWorkspacePaneCatalog>(response);
}

/** `DELETE /api/projects/:slug/terminals/:terminalId` — terminate one Project terminal. */
export async function closeProjectTerminal(
  apiBase: string,
  projectSlug: string,
  terminalId: string,
  opts?: ClientRequestOptions,
): Promise<ProjectTerminalCloseResult> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/terminals/${encodeURIComponent(terminalId)}`,
    'DELETE',
    opts,
  );
  return unwrapOrThrow<ProjectTerminalCloseResult>(
    response,
    'Failed to close terminal',
  );
}

/**
 * `POST /api/projects/:slug/terminal-sessions` with `adopt` — the Project
 * binding's running shell, or a new one when it has none. The server
 * serializes opens, so two views opening an empty binding at once get the
 * same shell. Null when this Station predates `adopt` (404 or the strict
 * schema's 400); the caller then opens through the terminal socket.
 */
export async function openOrAdoptProjectShell(
  apiBase: string,
  projectSlug: string,
  size: { cols: number; rows: number },
  opts?: ClientRequestOptions,
): Promise<{ terminalId: string; ordinal?: number; adopted: boolean } | null> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/terminal-sessions`,
    'POST',
    opts,
    { ...size, bindingKey: 'project', adopt: true },
  );
  if (response.status === 404 || response.status === 400) return null;
  const record = await unwrapOrThrow<{
    terminalId: string;
    ordinal?: number;
    adopted?: boolean;
  }>(response, 'Failed to open terminal');
  return {
    terminalId: record.terminalId,
    ...(record.ordinal !== undefined && { ordinal: record.ordinal }),
    adopted: record.adopted === true,
  };
}

/**
 * `DELETE /api/projects/:slug/terminal-sessions/:id?bindingKey=` — ends a
 * terminal session in any binding the caller may operate (a thread's agent
 * command, say); its output stays readable.
 */
export async function closeProjectTerminalSession(
  apiBase: string,
  projectSlug: string,
  terminalId: string,
  bindingKey: string,
  opts?: ClientRequestOptions,
): Promise<void> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/terminal-sessions/${encodeURIComponent(terminalId)}?bindingKey=${encodeURIComponent(bindingKey)}`,
    'DELETE',
    opts,
  );
  await unwrapOrThrow(response, 'Failed to stop the command');
}

/** A package script the script runner can start, by name. */
export interface ProjectTerminalScript {
  name: string;
  /** The script's command line, for display. */
  command: string;
}

/**
 * `GET /api/projects/:slug/terminal-scripts` — the Project binding's package
 * scripts and the package manager that runs them. Null when this Station
 * predates the script runner (404).
 */
export async function listProjectTerminalScripts(
  apiBase: string,
  projectSlug: string,
  opts?: ClientRequestOptions,
): Promise<{
  packageManager: 'npm' | 'pnpm' | 'yarn' | 'bun';
  scripts: ProjectTerminalScript[];
} | null> {
  const response = await getJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/terminal-scripts?bindingKey=project`,
    opts,
  );
  if (response.status === 404) return null;
  return unwrapOrThrow(response, 'Failed to list scripts');
}

/**
 * `POST /api/projects/:slug/terminal-scripts` — runs one package script by
 * name as a command terminal session in the Project binding.
 */
export async function runProjectTerminalScript(
  apiBase: string,
  projectSlug: string,
  script: string,
  opts?: ClientRequestOptions,
): Promise<{ terminalId: string }> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/terminal-scripts`,
    'POST',
    opts,
    { bindingKey: 'project', script },
  );
  const record = await unwrapOrThrow<{ terminalId: string }>(
    response,
    'Failed to run script',
  );
  return { terminalId: record.terminalId };
}

/** `POST /api/projects/:slug/file-preview` — bounded, project-bound file preview. */
export async function previewProjectWorkspaceFile(
  apiBase: string,
  projectSlug: string,
  request: WorkspaceFilePreviewRequest,
  opts?: ClientRequestOptions,
): Promise<WorkspaceFilePreview> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/file-preview`,
    'POST',
    opts,
    request,
  );
  return unwrapOrThrow<WorkspaceFilePreview>(
    response,
    'Failed to preview file',
  );
}

/**
 * `POST /api/projects/:slug/file-preview/changes`: one previewed file's
 * changes against HEAD, read with the preview's path and session rules. The
 * path travels in the body for the same reason the preview's does.
 */
export async function readProjectWorkspaceFileChanges(
  apiBase: string,
  projectSlug: string,
  request: WorkspaceFileChangesRequest,
  opts?: ClientRequestOptions,
): Promise<WorkspaceFileChanges> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/file-preview/changes`,
    'POST',
    opts,
    request.thread
      ? { path: request.path, thread: request.thread }
      : { path: request.path },
  );
  return unwrapOrThrow<WorkspaceFileChanges>(
    response,
    'Failed to read file changes',
  );
}

/**
 * The changes read's `503 repository-busy`: the repository was being
 * written each time Station read it, and a read is only answered from one
 * that held still. Not a refusal and not a result; the same read a moment
 * later usually succeeds, and `retryAfterMs` says when the server suggests.
 */
export function isRepositoryBusyError(
  error: unknown,
): error is StationHttpError {
  return error instanceof StationHttpError && error.code === 'repository-busy';
}

/**
 * `GET /api/projects/:slug/resolution` — station#1502 slice 4.
 *
 * What THIS Station can truthfully say about the project's resources: the
 * `not-backing` / `backing` / `unreadable` posture, one result PER DECLARED
 * RESOURCE, and which of them a no-`resourceId` caller gets (station#1503
 * slice 5). See `ProjectResolutionView` for why the discriminator is the
 * posture and not a resource state, why the primary selection is carried
 * separately, and why this response deliberately carries no `manifest.repos`.
 */
export async function getProjectResolution(
  apiBase: string,
  projectSlug: string,
  opts?: ClientRequestOptions,
): Promise<ProjectResolutionView> {
  const response = await getJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/resolution`,
    opts,
  );
  const view = await unwrapOrThrow<unknown>(
    response,
    'Failed to read project resolution',
  );
  // The predicate is CALLED, not merely declared. Its own docblock says it
  // exists for values that arrive without a compiler and that this one
  // "crosses the wire on every settings render" — and the surface's switches
  // are exhaustive with no `default:` (deliberately), so an unrecognised
  // posture would fall off the end and React would render NOTHING: a header
  // and a description over an empty body, with no error and no named gap.
  // A nightly desktop app against a stable server is exactly that scenario.
  // Throwing routes it into the surface's existing `isError` → ErrorState +
  // Retry branch instead (station#1502 fix round, MEDIUM-1).
  if (!isWellFormedProjectResolutionView(view)) {
    throw new Error(
      `This Station answered with a project resolution this client does not understand (${describeUnknownShape(view)}). It may be running a newer version than this app.`,
    );
  }
  return view;
}

/**
 * Enough of an unrecognized value to act on, and never the value itself: the
 * response may carry paths or reasons, and a client-side error string is the
 * wrong place to widen what a malformed payload discloses. So: the type, or
 * the discriminant if it is a string, or the key names — nothing else.
 */
function describeUnknownShape(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return `it is ${value === null ? 'null' : typeof value}, not an object`;
  }
  const posture = (value as { posture?: unknown }).posture;
  if (typeof posture === 'string') return `posture "${posture}"`;
  const keys = Object.keys(value as Record<string, unknown>);
  return keys.length === 0
    ? 'it carries no fields'
    : `its fields are ${keys.join(', ')}`;
}

/**
 * `POST /api/projects/:slug/bind` — station#1502 slice 4, the repair action.
 *
 * Points ONE of the project's resources — `body.resourceId`, or the primary
 * when it is omitted — at a checkout the OPERATOR named. The server
 * verifies before it records and refuses with the reason otherwise (§3.6:
 * "never silently re-bind"), so a rejection surfaces here as a thrown error
 * carrying that reason verbatim — it must be shown, not retried and not
 * replaced with a generic message.
 *
 * Resolves with a {@link ProjectResourceBindOutcome}: the row was recorded,
 * and either the freshly re-derived view or a NAMED gap explaining why this
 * Station could not re-read what it can now say. A re-read failure is NOT a
 * failed bind and must never be surfaced as one.
 */
export async function bindProjectResource(
  apiBase: string,
  projectSlug: string,
  body: { path: string; resourceId?: string },
  opts?: ClientRequestOptions,
): Promise<ProjectResourceBindOutcome> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/bind`,
    'POST',
    opts,
    body,
  );
  const outcome = await unwrapOrThrow<unknown>(
    response,
    'Failed to bind project resource',
  );
  // Same reason as `getProjectResolution` above: an unrecognised view would
  // reach the surface's `default:`-free switch and render nothing at all.
  if (!isWellFormedProjectResourceBindOutcome(outcome)) {
    throw new Error(
      `This Station answered the bind with a shape this client does not understand (${describeUnknownShape(outcome)}). It may be running a newer version than this app.`,
    );
  }
  return outcome;
}

/**
 * `GET /api/projects/:slug/layouts/:layoutSlug` — get one layout.
 *
 * The response shape is {@link LayoutReadView} — the stored record plus the
 * response-only `paneReferences` verdict (#2090). It is DECLARED `any` here,
 * and that is a disclosed gap rather than a choice: four call sites read
 * `config` members and top-level keys the stored contract does not declare,
 * and they only compile because this is untyped. Narrowing it is a separate
 * change. The Board twin (`client/personal-layouts.ts`) IS typed, the server
 * builds this body as a `LayoutReadView`, and both client derivations import
 * `LayoutPaneReferences` from the contract, so the field is named against
 * the contract everywhere except this one return annotation.
 */
export async function getProjectLayout(
  apiBase: string,
  projectSlug: string,
  layoutSlug: string,
  opts?: ClientRequestOptions,
): Promise<any> {
  const response = await getJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/layouts/${encodeURIComponent(layoutSlug)}`,
    opts,
  );
  return unwrapOrThrow(response);
}

/** `POST /api/projects` — create a project. */
export async function createProject(
  apiBase: string,
  body: Record<string, unknown>,
  opts?: ClientRequestOptions,
): Promise<any> {
  const response = await mutateJson(
    `${apiBase}/api/projects`,
    'POST',
    opts,
    body,
  );
  return unwrapOrThrow(response);
}

/** `PUT /api/projects/:slug` — update a project. */
export async function updateProject(
  apiBase: string,
  slug: string,
  body: Record<string, unknown>,
  opts?: ClientRequestOptions,
): Promise<any> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(slug)}`,
    'PUT',
    opts,
    body,
  );
  return unwrapOrThrow(response);
}

/**
 * `PUT /api/projects/order` — persist the explicit sidebar order
 * (station#3315). `order` is the full desired slug order; the server assigns
 * each listed project its index as `position` and returns the sorted list.
 */
export async function reorderProjects(
  apiBase: string,
  order: readonly string[],
  opts?: ClientRequestOptions,
): Promise<any> {
  const response = await mutateJson(
    `${apiBase}/api/projects/order`,
    'PUT',
    opts,
    {
      order,
    },
  );
  return unwrapOrThrow(response);
}

/** `DELETE /api/projects/:slug` — delete a project. */
export async function deleteProject(
  apiBase: string,
  slug: string,
  opts?: ClientRequestOptions,
): Promise<any> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(slug)}`,
    'DELETE',
    opts,
  );
  return unwrapOrThrow(response);
}

/**
 * `POST /api/projects/:slug/lifecycle` (#5069): Pause, Resume, Archive or
 * Unarchive. Pause and Archive answer once the Project's turns stopped or
 * the bounded wait ended.
 */
export async function setProjectLifecycle(
  apiBase: string,
  slug: string,
  action: ProjectLifecycleAction,
  opts?: ClientRequestOptions,
): Promise<ProjectLifecycleResult> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(slug)}/lifecycle`,
    'POST',
    opts,
    { action },
  );
  return unwrapOrThrow<ProjectLifecycleResult>(response);
}

/** `GET /api/projects/:slug/deletion-preview` (#5069): what Delete removes and keeps. */
export async function getProjectDeletionPreview(
  apiBase: string,
  slug: string,
  opts?: ClientRequestOptions,
): Promise<ProjectDeletionPreview> {
  const response = await getJson(
    `${apiBase}/api/projects/${encodeURIComponent(slug)}/deletion-preview`,
    opts,
  );
  return unwrapOrThrow<ProjectDeletionPreview>(response);
}

/** `POST /api/projects/:slug/layouts` — create a project layout. */
export async function createProjectLayout(
  apiBase: string,
  projectSlug: string,
  body: Record<string, unknown>,
  opts?: ClientRequestOptions,
): Promise<any> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/layouts`,
    'POST',
    opts,
    body,
  );
  return unwrapOrThrow(response);
}

/** `POST /api/projects/:slug/layouts/apply` — apply a catalog layout safely. */
export async function applyProjectLayout(
  apiBase: string,
  projectSlug: string,
  layoutId: string,
  opts?: ClientRequestOptions & {
    creationRequestId?: string;
    retryUncertain?: boolean;
  },
): Promise<any> {
  const { creationRequestId, retryUncertain, ...transportOptions } = opts ?? {};
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/layouts/apply`,
    'POST',
    opts ? transportOptions : undefined,
    {
      layoutId,
      ...(creationRequestId
        ? {
            creationRequestId,
            retryUncertain: retryUncertain === true,
          }
        : {}),
    },
  );
  return unwrapOrThrow(response);
}

/**
 * `PUT /api/projects/:slug/layouts/:layoutSlug` — update a project layout.
 * No plain-function or hook equivalent exists in `workspaceProjects.ts`
 * today (the CLI's `projects layouts update` verb builds this request
 * inline) — added here per the #167 plan so the CLI can be migrated to it
 * in Wave 2A without inventing a new capability.
 */
export async function updateProjectLayout(
  apiBase: string,
  projectSlug: string,
  layoutSlug: string,
  body: Record<string, unknown>,
  opts?: ClientRequestOptions,
): Promise<any> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/layouts/${encodeURIComponent(layoutSlug)}`,
    'PUT',
    opts,
    body,
  );
  return unwrapOrThrow(response);
}

/** `DELETE /api/projects/:slug/layouts/:layoutSlug` — delete a project layout. */
export async function deleteProjectLayout(
  apiBase: string,
  projectSlug: string,
  layoutSlug: string,
  opts?: ClientRequestOptions,
): Promise<void> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/layouts/${encodeURIComponent(layoutSlug)}`,
    'DELETE',
    opts,
  );
  const result = (await readJsonBody(response)) as
    | ProjectEnvelope<never>
    | undefined;
  // A 2xx `success:false` is a refusal too, and keeps its observed status.
  if (!response.ok || !result?.success) {
    throw envelopeError(response, result, 'Failed to delete layout');
  }
}

/**
 * `POST /api/projects/:slug/layouts/from-plugin` — create a project layout
 * from a plugin-contributed layout template. No plain-function or hook
 * equivalent exists in `workspaceProjects.ts` today (CLI-only, `core.ts`'s
 * `runProjectLayoutCommand`'s `from-plugin` branch) — added here per the
 * #167 plan for the same reason as `updateProjectLayout` above.
 */
export async function createProjectLayoutFromPlugin(
  apiBase: string,
  projectSlug: string,
  plugin: string,
  opts?: ClientRequestOptions,
): Promise<any> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/layouts/from-plugin`,
    'POST',
    opts,
    { plugin },
  );
  return unwrapOrThrow(response);
}
