/** The workspace of a turn whose folder identity could not be read. It may be any. */
export const UNKNOWN_WORKSPACE_KEY = 'unknown';

type WorkspaceState = {
  activeThreads: Set<string>;
  starting: number;
  exclusive: boolean;
  waiters: Array<() => void>;
};

/** Serializes destructive workspace operations against every turn using that workspace. */
export class WorkspaceExecutionBarrier {
  private readonly states = new Map<string, WorkspaceState>();
  private readonly workspaceByThread = new Map<string, string>();

  async runTurnStart<T>(
    workspaceKey: string,
    threadId: string,
    operation: () => Promise<T>,
    retain: () => boolean,
  ): Promise<T> {
    for (;;) {
      const blocking = this.exclusiveFor(workspaceKey);
      if (!blocking) break;
      await this.wait(blocking);
    }
    const state = this.state(workspaceKey);
    state.starting += 1;
    this.workspaceByThread.set(threadId, workspaceKey);
    try {
      const result = await operation();
      if (retain()) state.activeThreads.add(threadId);
      else this.workspaceByThread.delete(threadId);
      return result;
    } catch (error) {
      if (retain()) {
        state.activeThreads.add(threadId);
        this.workspaceByThread.set(threadId, workspaceKey);
      } else {
        state.activeThreads.delete(threadId);
        this.workspaceByThread.delete(threadId);
      }
      throw error;
    } finally {
      state.starting -= 1;
      this.drain(workspaceKey, state);
    }
  }

  async runExclusive<T>(
    workspaceKey: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const unknown = this.states.get(UNKNOWN_WORKSPACE_KEY);
    if (unknown && (unknown.starting > 0 || unknown.activeThreads.size > 0))
      throw new WorkspaceExecutionUnknownError();
    const state = this.state(workspaceKey);
    if (state.exclusive || state.starting > 0 || state.activeThreads.size > 0)
      throw new WorkspaceExecutionBusyError();
    state.exclusive = true;
    try {
      return await operation();
    } finally {
      state.exclusive = false;
      this.drain(workspaceKey, state);
    }
  }

  releaseThread(threadId: string): void {
    const workspaceKey = this.workspaceByThread.get(threadId);
    if (!workspaceKey) return;
    this.workspaceByThread.delete(threadId);
    const state = this.states.get(workspaceKey);
    if (!state) return;
    state.activeThreads.delete(threadId);
    this.drain(workspaceKey, state);
  }

  /** The restore this turn must wait for: with an unknown workspace, any. */
  private exclusiveFor(workspaceKey: string): WorkspaceState | undefined {
    if (workspaceKey === UNKNOWN_WORKSPACE_KEY)
      return [...this.states.values()].find((state) => state.exclusive);
    const state = this.states.get(workspaceKey);
    return state?.exclusive ? state : undefined;
  }

  private wait(state: WorkspaceState): Promise<void> {
    return new Promise((resolve) => state.waiters.push(resolve));
  }

  private drain(key: string, state: WorkspaceState): void {
    if (state.exclusive || state.starting > 0 || state.activeThreads.size > 0)
      return;
    const waiters = state.waiters.splice(0);
    for (const resolve of waiters) resolve();
    if (waiters.length === 0) this.states.delete(key);
  }

  private state(key: string): WorkspaceState {
    let state = this.states.get(key);
    if (!state) {
      state = {
        activeThreads: new Set(),
        starting: 0,
        exclusive: false,
        waiters: [],
      };
      this.states.set(key, state);
    }
    return state;
  }
}

export class WorkspaceExecutionBusyError extends Error {
  constructor() {
    super('workspace_has_active_turn');
    this.name = 'WorkspaceExecutionBusyError';
  }
}

export class WorkspaceExecutionUnknownError extends Error {
  constructor() {
    super('workspace_of_active_turn_unknown');
    this.name = 'WorkspaceExecutionUnknownError';
  }
}
