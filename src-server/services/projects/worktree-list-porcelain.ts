/** Parse Git's NUL-delimited worktree list, preserving literal folder names. */
export function parseWorktreeList(
  output: string,
): Array<{ path: string; branch?: string; prunable: boolean }> {
  return output.split('\0\0').flatMap((block) => {
    const fields = block.split('\0');
    const first = fields[0];
    if (!first?.startsWith('worktree ')) return [];
    const branch = fields.find((field) =>
      field.startsWith('branch refs/heads/'),
    );
    return [
      {
        path: first.slice('worktree '.length),
        branch: branch?.slice('branch refs/heads/'.length),
        prunable: fields.some(
          (field) => field === 'prunable' || field.startsWith('prunable '),
        ),
      },
    ];
  });
}
