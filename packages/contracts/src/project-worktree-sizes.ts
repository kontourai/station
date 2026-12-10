export type ProjectWorktreeSize =
  | { state: 'measured'; bytes: number; measuredAt: string }
  | {
      state: 'partial';
      atLeastBytes: number;
      stoppedBy:
        | 'time'
        | 'entries'
        | 'other-device'
        | 'changed'
        | 'links-changed'
        | 'link-limit'
        | 'directory-limit';
    }
  | { state: 'unreadable' }
  | {
      state: 'not-measured';
      reason: 'queued' | 'turn-running' | 'settling' | 'busy';
    };

export interface ProjectWorktreeSizesRead {
  sizes: Array<{ conversationId: string; size: ProjectWorktreeSize }>;
  complete: boolean;
}
