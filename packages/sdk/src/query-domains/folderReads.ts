import type { Query, QueryClient } from '@tanstack/react-query';

/**
 * Every cached answer that says what a folder holds, and where its query key
 * names that folder. Whatever changes a folder (an agent, a commit, another
 * branch, a restored checkpoint) refreshes these through the two functions
 * below, so no view keeps an older answer than its neighbour.
 */
const FOLDER_AT: ReadonlyMap<unknown, number> = new Map([
  ['git-status', 1],
  ['git-branches', 1],
  ['git-log', 1],
  ['coding-diff', 1],
  ['coding-files', 1],
  ['coding-file-content', 1],
  ['coding-repos', 2],
]);

const plain = (folder: string) =>
  folder.length > 1 ? folder.replace(/\/+$/, '') : folder;

function folderOf({ queryKey }: Query): string | undefined {
  const at = FOLDER_AT.get(queryKey[0]);
  const folder = at === undefined ? undefined : queryKey[at];
  return typeof folder === 'string' && folder ? plain(folder) : undefined;
}

export interface FolderRefreshOptions {
  /** `none` only marks the answers old; the next view to open reads again. */
  refetchType?: 'active' | 'none';
}

const within = (inner: string, outer: string) =>
  inner === outer || inner.startsWith(outer === '/' ? '/' : `${outer}/`);

/**
 * Re-read what one folder holds: views on screen now, others when they are
 * next opened. A read of a parent or a child folder shows the same files, so
 * it is included; a chat's separate copy beside it is another folder.
 */
export async function refreshFolderReads(
  client: QueryClient,
  folder: string,
  options?: FolderRefreshOptions,
): Promise<void> {
  const changed = plain(folder);
  // A Project may name its folder through a link or `~`; Git answered with
  // the real one, which is how an agent's session names it.
  const realName = new Map<string, string>();
  for (const query of client.getQueryCache().findAll({
    queryKey: ['git-status'],
  })) {
    const named = folderOf(query);
    const root = (query.state.data as { repoRoot?: string } | null | undefined)
      ?.repoRoot;
    if (named && root) realName.set(named, plain(root));
  }
  await client.invalidateQueries({
    ...options,
    predicate: (query) => {
      const named = folderOf(query);
      if (!named) return false;
      return [named, realName.get(named)].some(
        (name) => name && (within(name, changed) || within(changed, name)),
      );
    },
  });
}

/** The same for every folder, when it is not known which one changed. */
export async function refreshAllFolderReads(
  client: QueryClient,
  options?: FolderRefreshOptions,
): Promise<void> {
  await client.invalidateQueries({
    ...options,
    predicate: (query) => folderOf(query) !== undefined,
  });
}
