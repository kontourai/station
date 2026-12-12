export function projectWorktreesQueryKey(
  apiBase: string | undefined,
  authorityKey: string | undefined,
  slug?: string,
) {
  const prefix = ['project-worktrees', apiBase, authorityKey] as const;
  return slug === undefined ? prefix : ([...prefix, slug] as const);
}
