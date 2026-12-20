import { _getApiBase } from '../api';
import { apiErrorMessage } from '../api-core';
import { type ApiRequestScope, authenticatedFetch } from '../client/http';
import { type QueryConfig, useApiQuery } from '../query-core';

export interface FileSystemBrowseEntry {
  name: string;
  isDirectory: boolean;
  /**
   * Full path of this entry as the server canonicalizes it (`/tmp/src`,
   * `C:\Projects`). Windows drive entries carry their drive root (`C:\`).
   * Absent on older servers; clients fall back to joining `name` onto the
   * listing's `path`.
   */
  path?: string;
  /**
   * Whether this folder is a Git repository, by structure (a real `.git`
   * directory with a `HEAD`, or a worktree's `gitdir:` file naming an existing
   * git directory). Only the
   * operator in person, for New Project's own form, is told. Absent for every
   * other caller, for older servers, and for a folder past the first few
   * hundred of a very wide listing: absent means unknown, never "not a
   * repository".
   */
  isGitRepository?: boolean;
}

export interface FileSystemBrowseResult {
  path: string;
  entries: FileSystemBrowseEntry[];
  /**
   * Navigation parent of this listing — where `..` goes — or `null` at the
   * top of the hierarchy (POSIX `/`; the Windows drive-listing level).
   * Absent on older servers; clients fall back to deriving it locally.
   */
  parent?: string | null;
  /**
   * Human-readable label for the current location. Defaults to `path` when
   * absent; the Windows drive-listing level reports "This PC".
   */
  label?: string;
  /**
   * `false` when this listing is a navigation-only level (the Windows drive
   * listing) and must not be selected as a folder. Absent means selectable.
   */
  selectable?: boolean;
}

async function requestFileSystemBrowse(
  path?: string,
  requestScope?: ApiRequestScope,
  signal?: AbortSignal,
): Promise<FileSystemBrowseResult> {
  const apiBase = requestScope?.apiBase ?? (await _getApiBase());
  const suffix = path ? `?path=${encodeURIComponent(path)}` : '';
  const response = await authenticatedFetch(
    `${apiBase}/api/fs/browse${suffix}`,
    requestScope ? { requestScope, signal } : undefined,
  );
  const result = await response.json();
  if (!result.success) {
    // station#765 (F7-class): the New Project directory pre-check must tell
    // the server's VERDICT about a path (a 4xx from `pathAccessFailure` —
    // not found / not permitted / not a folder) apart from a check that
    // failed to HAPPEN (5xx, dead backend). The message alone cannot carry
    // that, so the HTTP status rides on the thrown error. A transport-level
    // failure (network refusal, non-JSON proxy response) throws before this
    // line and carries no `status`, which consumers must read as "no
    // verdict".
    throw Object.assign(
      new Error(apiErrorMessage(result, 'Failed to browse filesystem')),
      { status: response.status },
    );
  }
  return result.data as FileSystemBrowseResult;
}

export function useFileSystemBrowseQuery(
  path?: string,
  config?: QueryConfig<FileSystemBrowseResult> & {
    requestScope?: ApiRequestScope;
  },
) {
  const scope = config?.requestScope;
  return useApiQuery(
    [
      'fs',
      'browse',
      path ?? '~',
      ...(scope ? [scope.apiBase, scope.authorityKey] : []),
    ],
    (signal) => requestFileSystemBrowse(path, scope, signal),
    scope ? { ...config, cancelWhenInactive: true, gcTime: 0 } : config,
  );
}
