import { _getApiBase } from '../api';
import { getJson, readJsonBody } from '../client/http';
import {
  type QueryConfig,
  useApiQueryRefetchingInvalidatedOnMount,
} from '../query-core';

export type GitStatusResult =
  | {
      isRepo: false;
      /** Nothing is there: the folder was removed, or its disk is away. */
      folderMissing?: true;
    }
  | {
      isRepo: true;
      /**
       * `jj` where the repository is worked with jj (Jujutsu); absent for
       * git. jj leaves git on no branch, so `branch` then names nothing.
       */
      versionControl?: 'jj';
      branch: string;
      changes: string[];
      staged: number;
      unstaged: number;
      untracked: number;
      lastCommit: {
        sha: string;
        author: string;
        relativeTime: string;
        message: string;
      } | null;
      ahead: number;
      behind: number;
      /**
       * Commits still to be pushed: `ahead`, or for a branch that follows
       * none yet, what no remote has.
       */
      unpushed?: number;
      /** Distance to the Project repository's recorded origin default branch. */
      projectBase?: { ref: string; ahead: number; behind: number } | null;
      /**
       * Whether this checkout has anywhere to push (#1536 G5). Three states,
       * never two: `unknown` is a read that could not answer, and a surface
       * that folded it into `absent` would disable Push on no evidence — the
       * distinction `checkout-remote-reader.ts` exists to keep. Optional only
       * because an older server does not send it, which reads as unknown.
       */
      remote?: 'present' | 'absent' | 'unknown';
      /**
       * The git repository root containing the queried path (symlink-resolved
       * via `git --show-toplevel`). Lets clients map an arbitrary file path to
       * its owning repo for multi-repo workspaces.
       */
      repoRoot?: string;
    };

/**
 * Where a git read acts (#2412): the Project and the folder inside it. The
 * server refuses a folder outside the named Project, so a read without both
 * does not run.
 */
export interface GitReadLocation {
  projectSlug: string;
  /** The folder as the client names it; the server expands and confines it. */
  workingDir: string;
}

export function gitReadQuery(location: GitReadLocation): string {
  return `projectSlug=${encodeURIComponent(location.projectSlug)}&path=${encodeURIComponent(location.workingDir)}`;
}

export function isGitReadLocation(
  location: GitReadLocation | null | undefined,
): location is GitReadLocation {
  return !!location?.projectSlug && !!location.workingDir;
}

export function useGitStatusQuery(
  location: GitReadLocation | null | undefined,
  config?: QueryConfig<any>,
) {
  return useApiQueryRefetchingInvalidatedOnMount<GitStatusResult | null>(
    ['git-status', location?.workingDir ?? '', location?.projectSlug ?? ''],
    async () => {
      if (!isGitReadLocation(location)) {
        return null;
      }
      const apiBase = await _getApiBase();
      const response = await getJson(
        `${apiBase}/api/coding/git/status?${gitReadQuery(location)}`,
      );
      const result = (await readJsonBody(response).catch(() => undefined)) as
        | { success?: boolean; data?: GitStatusResult; code?: string }
        | undefined;
      if (result?.code === 'folder-missing')
        return { isRepo: false, folderMissing: true };
      if (!response.ok) return null;
      return result?.success === true ? (result.data ?? null) : null;
    },
    {
      ...config,
      enabled: isGitReadLocation(location) && (config?.enabled ?? true),
      staleTime: config?.staleTime ?? 10_000,
    },
  );
}
