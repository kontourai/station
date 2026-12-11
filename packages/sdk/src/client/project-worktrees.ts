import type { ProjectWorktreeSizesRead } from '@kontourai/station-contracts/project-worktree-sizes';
import type { ProjectWorktreesRead } from '@kontourai/station-contracts/workspace-isolation';
import { type ClientRequestOptions, getJson, readEnvelopeData } from './http';

/** Read a Project's kept chat worktrees and unrecorded checkouts. */
export async function getProjectWorktrees(
  apiBase: string,
  slug: string,
  options?: ClientRequestOptions,
): Promise<ProjectWorktreesRead> {
  const response = await getJson(
    `${apiBase}/api/projects/${encodeURIComponent(slug)}/worktrees`,
    options,
  );
  return readEnvelopeData<ProjectWorktreesRead>(
    response,
    'Worktrees unavailable',
  );
}

/** Measure the Project's visible kept worktrees when the Station preview is on. */
export async function getProjectWorktreeSizes(
  apiBase: string,
  slug: string,
  options?: ClientRequestOptions & { retry?: boolean },
): Promise<ProjectWorktreeSizesRead> {
  const retry = options?.retry ? '?retry=1' : '';
  const response = await getJson(
    `${apiBase}/api/projects/${encodeURIComponent(slug)}/worktrees/sizes${retry}`,
    options,
  );
  return readEnvelopeData<ProjectWorktreeSizesRead>(
    response,
    'Worktree sizes unavailable',
  );
}
