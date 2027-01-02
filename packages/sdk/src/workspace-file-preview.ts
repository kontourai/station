/**
 * Opt-in, browser-safe file preview access. This subpath only exposes a
 * bounded read contract; renderers decide how to display a returned result.
 */

import {
  parseWorkspaceVisualFile,
  type WorkspaceFileChanges,
  type WorkspaceFileChangesRequest,
  type WorkspaceFilePreview,
  type WorkspaceFilePreviewRequest,
  type WorkspaceVisualFile,
  type WorkspaceVisualFileUnavailableReason,
  workspaceVisualFileUnavailableReason,
} from '@kontourai/station-contracts/workspace-file-preview';
import { _getApiBase } from './api-core.js';
import {
  type ClientRequestOptions,
  mutateJson,
  rethrowDeadline,
} from './client/http.js';
import {
  isRepositoryBusyError,
  previewProjectWorkspaceFile,
  readProjectWorkspaceFileChanges,
} from './client/workspace-file-preview';
import { type QueryConfig, useApiQuery } from './query-core';

export type {
  WorkspaceFileChanges,
  WorkspaceFileChangesRequest,
  WorkspaceFileExistence,
  WorkspaceFilePreview,
  WorkspaceFilePreviewLineRange,
  WorkspaceFilePreviewPaneState,
  WorkspaceFilePreviewRenderKind,
  WorkspaceFilePreviewRequest,
  WorkspaceFilePreviewStatus,
  WorkspaceOpenFilePreviewIntent,
  WorkspaceVisualFileRefusal,
  WorkspaceVisualFileUnavailableReason,
} from '@kontourai/station-contracts/workspace-file-preview';
export {
  isWorkspaceFilePreviewImageDataUrl,
  parseWorkspaceOpenFilePreviewIntent,
  WORKSPACE_FILE_CHANGES_MAX_BYTES,
  WORKSPACE_FILE_EXISTENCE_MAX_PATHS,
  WORKSPACE_FILE_PREVIEW_MAX_BYTES,
  WORKSPACE_FILE_PREVIEW_MAX_IMAGE_DIMENSION,
  WORKSPACE_FILE_PREVIEW_MAX_IMAGE_FINAL_RASTER_BYTES,
  WORKSPACE_FILE_PREVIEW_MAX_IMAGE_PIXELS,
  WORKSPACE_FILE_PREVIEW_MAX_LINES,
  WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR,
  WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR_ID,
  WORKSPACE_FILE_PREVIEW_PANE_RENDERER_ID,
  WORKSPACE_FILE_PREVIEW_PANE_RENDERER_NAME,
  WORKSPACE_FILE_PREVIEW_PANE_VERSION,
} from '@kontourai/station-contracts/workspace-file-preview';
export type {
  ProjectWorkspacePaneAvailabilityProjection,
  ProjectWorkspacePaneCatalog,
} from './client/projects';
export { listExistingProjectWorkspaceFiles } from './client/workspace-file-existence';
export {
  isRepositoryBusyError,
  previewProjectWorkspaceFile,
  readProjectWorkspaceFileChanges,
} from './client/workspace-file-preview';

/** React read seam for a bounded, project-owned Workspace file preview. */
export function useProjectWorkspaceFilePreviewQuery(
  projectSlug: string,
  request: WorkspaceFilePreviewRequest | undefined,
  config?: QueryConfig<WorkspaceFilePreview>,
) {
  return useApiQuery(
    ['projects', projectSlug, 'file-preview', request ?? {}],
    async (signal) => {
      const apiBase = await _getApiBase();
      return previewProjectWorkspaceFile(apiBase, projectSlug, request!, {
        signal,
      });
    },
    {
      ...config,
      enabled: !!projectSlug && !!request?.path && (config?.enabled ?? true),
      cancelWhenInactive: config?.cancelWhenInactive ?? true,
    },
  );
}

/**
 * One previewed file's changes against HEAD. The read runs `git diff` on
 * the host, so a caller enables it only for a text preview it shows (the
 * File Preview reads it as the file opens, for its Changes count) and
 * should give it a staleTime; the server shares identical in-flight reads
 * and caps how many run at once per workspace.
 *
 * A `repository-busy` answer (the repository was being written while
 * Station read it; `isRepositoryBusyError`) is asked again when the server
 * suggests, a bounded number of times, before it is an error; nothing else
 * is retried unless the caller says so.
 */
export function useProjectWorkspaceFileChangesQuery(
  projectSlug: string,
  request: WorkspaceFileChangesRequest | undefined,
  config?: QueryConfig<WorkspaceFileChanges>,
) {
  return useApiQuery(
    ['projects', projectSlug, 'file-changes', request ?? {}],
    async (signal) => {
      const apiBase = await _getApiBase();
      return readProjectWorkspaceFileChanges(apiBase, projectSlug, request!, {
        signal,
      });
    },
    {
      retry: (failureCount, error) =>
        failureCount < REPOSITORY_BUSY_RETRIES && isRepositoryBusyError(error),
      retryDelay: (_attempt, error) =>
        isRepositoryBusyError(error) && error.retryAfterMs !== undefined
          ? error.retryAfterMs
          : REPOSITORY_BUSY_RETRY_DELAY_MS,
      ...config,
      enabled: !!projectSlug && !!request?.path && (config?.enabled ?? true),
      cancelWhenInactive: config?.cancelWhenInactive ?? true,
    },
  );
}

/** Further reads of a repository that was being written, before giving up. */
const REPOSITORY_BUSY_RETRIES = 2;
/** When the server sent no `Retry-After`. */
const REPOSITORY_BUSY_RETRY_DELAY_MS = 1000;

export interface WorkspaceFilePreviewDownload {
  filename: string;
  bytes: Uint8Array;
}

/**
 * Fetches the server's attachment-only HTML/PDF handoff through the same
 * authenticated JSON POST transport as the project preview read. Keeping the
 * path in a bounded body prevents it entering URLs, history, referrers, and
 * proxy cache keys. Callers receive bytes, never a filesystem path, `file://`
 * URL, browser target, or HTML document to mount in Station's origin.
 */
export async function downloadProjectWorkspaceFilePreview(
  projectSlug: string,
  path: string,
  thread?: string,
): Promise<WorkspaceFilePreviewDownload> {
  const apiBase = await _getApiBase();
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/file-preview/download`,
    'POST',
    undefined,
    thread ? { path, thread } : { path },
  );
  if (!response.ok) {
    throw new Error('Station could not prepare the file handoff.');
  }
  return {
    filename: path.split('/').slice(-1)[0] || 'workspace-file',
    bytes: new Uint8Array(await response.arrayBuffer()),
  };
}

/** Read a local visual without navigating to a host filesystem path. */
export async function readProjectWorkspaceVisualFile(
  apiBase: string,
  projectSlug: string,
  path: string,
  opts?: ClientRequestOptions,
  thread?: string,
): Promise<WorkspaceVisualFile> {
  const response = await mutateJson(
    `${apiBase}/api/projects/${encodeURIComponent(projectSlug)}/file-preview/visual`,
    'POST',
    { ...opts, readOnly: true, maxResponseBytes: 10 * 1024 * 1024 },
    { path, ...(thread ? { thread } : {}) },
  );
  if (!response.ok) {
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      rethrowDeadline(error);
      // A proxy or auth page: no refusal reason, decided by status alone.
    }
    throw new WorkspaceVisualFileError(
      response.status,
      workspaceVisualFileUnavailableReason(response.status, body),
    );
  }
  const body: { success: boolean; data?: WorkspaceVisualFile } =
    await response.json();
  if (!body.success || !body.data)
    throw new WorkspaceVisualFileError(response.status, 'unavailable');
  return parseWorkspaceVisualFile(body.data);
}

/**
 * A visual-file read that failed, with the reason: the server's refusal, or
 * `unauthorized` (401, or a 403 with no refusal), `server-error` (5xx) or
 * `unavailable` (anything else, such as an older host's reasonless 404).
 * Renderers branch on `reason`, never on the message.
 */
export class WorkspaceVisualFileError extends Error {
  readonly status: number;
  readonly reason: WorkspaceVisualFileUnavailableReason;

  constructor(status: number, reason: WorkspaceVisualFileUnavailableReason) {
    super(`Visual file unavailable (${reason}, HTTP ${status})`);
    this.name = 'WorkspaceVisualFileError';
    this.status = status;
    this.reason = reason;
  }
}
