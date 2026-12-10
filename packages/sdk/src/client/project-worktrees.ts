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
