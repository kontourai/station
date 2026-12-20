export interface WorktreeListEntry {
  path: string;
  branch?: string;
  head?: string;
  prunable: boolean;
  locked?: true;
  lockReason?: string;
}

/** Parse Git's NUL-delimited worktree list, preserving literal folder names. */
export function parseWorktreeList(output: string): WorktreeListEntry[] {
  return output.split('\0\0').flatMap((block) => {
    const fields = block.split('\0');
    const first = fields[0];
    if (!first?.startsWith('worktree ')) return [];
    const head = fields.find((field) => field.startsWith('HEAD '));
    const branch = fields.find((field) =>
      field.startsWith('branch refs/heads/'),
    );
    const lock = fields.find(
      (field) => field === 'locked' || field.startsWith('locked '),
    );
    return [
      {
        path: first.slice('worktree '.length),
        branch: branch?.slice('branch refs/heads/'.length),
        ...(head ? { head: head.slice('HEAD '.length) } : {}),
        ...(lock === undefined ? {} : { locked: true }),
        ...(lock?.startsWith('locked ')
          ? { lockReason: lock.slice('locked '.length) }
          : {}),
        prunable: fields.some(
          (field) => field === 'prunable' || field.startsWith('prunable '),
        ),
      },
    ];
  });
}
