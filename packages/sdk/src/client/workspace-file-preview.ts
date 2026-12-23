import type {
  WorkspaceFileChanges,
  WorkspaceFileChangesRequest,
  WorkspaceFilePreview,
  WorkspaceFilePreviewRequest,
} from '@kontourai/station-contracts/workspace-file-preview';
import {
  type ClientRequestOptions,
  mutateJson,
  StationHttpError,
} from './http';
import { unwrapProjectResponse as unwrapOrThrow } from './project-response';

// Apart from `projects.ts`, which is in the UI's entry chunk: only views that
// load on demand preview a file (see `workspace-file-existence.ts`).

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
