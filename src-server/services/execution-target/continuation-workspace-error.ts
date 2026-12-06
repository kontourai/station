import type { ContinuationWorkspaceRefusalCode } from '@kontourai/station-contracts/execution-target';

export class ContinuationWorkspaceError extends Error {
  constructor(
    readonly code: ContinuationWorkspaceRefusalCode,
    message: string,
  ) {
    super(message);
    this.name = 'ContinuationWorkspaceError';
  }
}

export function legacyWorktreeContinuationRefusal(): ContinuationWorkspaceError {
  return new ContinuationWorkspaceError(
    'continuation_workspace_corrupt_worktree_binding',
    'This Session ran in the Project folder before worktree isolation was enforced. Start a fresh Session with worktree isolation to give it its own checkout.',
  );
}
