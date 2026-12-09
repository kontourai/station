export type ProjectWorktreeSize =
  | { state: 'measured'; bytes: number; measuredAt: string }
  | {
      state: 'partial';
      atLeastBytes: number;
      stoppedBy: 'time' | 'entries' | 'other-device';
    }
  | { state: 'unreadable' }
  | { state: 'not-measured' };

export interface ProjectWorktreeSizesRead {
  sizes: Array<{ conversationId: string; size: ProjectWorktreeSize }>;
  complete: boolean;
}
