import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import {
  type ContextType,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';
import {
  TURN_NOTICE_MAX_MS,
  TURN_NOTICE_MS,
  TURN_NOTICE_WAIT_MS,
  type TurnNotice,
  turnNoticeContent,
} from './turn-notices';

// Provider CLIs (e.g. Codex) emit colorized stderr; piped verbatim into a toast
// the ANSI escape sequences render as literal `[31m…` garbage. Strip all CSI
// sequences so error text is human-readable.
// Build the CSI matcher from the ESC code point so no raw control char
// lives in source (and no lint suppression is needed).
const ANSI_CSI_PATTERN = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`,
  'g',
);

export function stripAnsi(input: string): string {
  return input.replace(ANSI_CSI_PATTERN, '');
}

/**
 * A toast action's failure the user can act on. Its message replaces the
 * generic "Action failed" line, so an Undo that is no longer valid can say why.
 */
export class ToastActionError extends Error {}

/**
 * Why a toast left the screen: `closed` covers expiry, the close button and
 * Dismiss all; `scope` is a Station change, after which work captured for the
 * previous Station must not run.
 */
export type ToastDismissReason = 'closed' | 'scope';

export type ToastAction = {
  label: string;
  onClick: () => unknown;
  touchTarget?: boolean;
  /** Safe to run from the whole card. Commands require their own control. */
  opensDestination?: boolean;
  /** `danger` is an approval's Deny: the secondary shape in the danger ink. */
  variant?: 'primary' | 'secondary' | 'danger';
  /**
   * Shown as an item of the card's one menu (named by
   * `Toast.actionsMenuLabel`) instead of a labelled button, so a card never
   * grows past two labelled buttons (#3045). An approval's session grants sit
   * here.
   */
  inMenu?: boolean;
};

type Presentation = 'grouped' | 'compact';

type ToastTone = 'info' | 'success' | 'warning' | 'error';

/** Everything about a notice but its words. */
interface ToastCall {
  tone?: ToastTone;
  sessionId?: string;
  duration?: number;
  actions?: ToastAction[];
}

/**
 * Refuses `showToast(message, 'error')`. It read as a failure and was filed as
 * plain information, under a chat called "error".
 */
type NotAKind<Session extends string> = Session extends ToastTone
  ? never
  : unknown;

type Toast = {
  id: string;
  stationScope?: string;
  dedupeKey?: string;
  undo?: boolean;
  occurrences?: number;
  pendingAction?: number;
  actionError?: string;
  message: string;
  sessionId?: string;
  duration?: number;
  type?: ToastTone | 'tool-approval' | 'tool-activity' | 'turn-activity';
  toolName?: string;
  needsAttention?: boolean;
  /** This toast says that the chat `sessionId` was started. */
  startsChat?: boolean;
  /**
   * #1545: a bounded, single-line, redacted preview naming which command, or
   * which file, the tool call will touch — derived by
   * `@kontourai/station-shared/tool-request-preview`, never composed here. The
   * tool name alone cannot tell an operator whether they are approving
   * `git status` or `rm -rf /`. It is not the whole call: for a write it names
   * the file and never the content (see that module's docblock).
   */
  toolPreview?: string;
  /**
   * A 'tool-approval' toast's own request: `sessionId` is the request's
   * thread, this is its `requestId`. The toast is dismissed by this identity
   * (`dismissApprovalRequest`), never only through a chat's side map — a map
   * that a conversation switch, a handoff or a closed tab resets or removes
   * left the toast, and the header "Approval needed" count, outliving its
   * request.
   */
  approvalRequestId?: string;
  agentName?: string;
  conversationTitle?: string;
  actions?: ToastAction[];
  /** Names the menu that holds the `inMenu` actions. */
  actionsMenuLabel?: string;
  onNavigate?: () => void;
  /** The chats a 'turn-activity' notice speaks for, newest first. */
  turns?: (TurnNotice & { at: number })[];
  /** Where several of them are listed. */
  openAll?: () => void;
  /** Opaque metadata from server-side notifications (e.g. navigateTo for cross-project routing) */
  metadata?: Record<string, unknown>;
};

export type ToastOptions = {
  id?: string;
  /**
   * Says that the chat `sessionId` was started. The toast of that chat's turn
   * ending takes its place, so a chat has one toast, whichever comes first.
   */
  startsChat?: boolean;
  stationScope?: string;
  dedupeKey?: string;
  undo?: boolean;
  message: string;
  tone?: ToastTone;
  duration?: number;
  sessionId?: string;
  actions?: ToastAction[];
  detail?: string;
  /** Runs once when this toast leaves the screen, for any reason. */
  onDismiss?: (reason: ToastDismissReason) => void;
};

type Expiration = {
  remaining: number;
  /** What a notice others keep joining has left in all. */
  budget?: number;
  started?: number;
  visible: boolean;
  paused: Set<string>;
};
const ordinary = (toast: Toast) =>
  ['info', 'success', 'warning', 'error'].includes(toast.type ?? 'info');

class ToastStore {
  private toasts: Toast[] = [];
  private history: (Toast & {
    timestamp: number;
    dismissed: boolean;
    presentation?: Presentation;
  })[] = [];
  private listeners = new Set<() => void>();
  private historyListeners = new Set<() => void>();
  private snapshot = this.toasts;
  private historySnapshot = this.history;
  private timeouts = new Map<string, ReturnType<typeof setTimeout>>();
  private maxHistory = 100;
  private expirations = new Map<string, Expiration>();
  private dismissHandlers = new Map<
    string,
    (reason: ToastDismissReason) => void
  >();
  private stationScope =
    typeof location === 'undefined' ? 'local' : location.origin;
  private hidden = typeof document !== 'undefined' && document.hidden;

  constructor() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        this.hidden = document.hidden;
        for (const id of this.expirations.keys()) this.schedule(id);
      });
    }
  }

  isCurrentScope(scope?: string) {
    return scope === undefined || scope === this.stationScope;
  }

  bindScope(scope: string) {
    if (scope === this.stationScope) return;
    this.clear();
    this.history = [];
    this.stationScope = scope;
    this.notifyHistory();
  }

  private waits = new Map<string, ReturnType<typeof setTimeout>>();

  /** Lets go of the chats a notice has not been able to show for a minute. */
  private watchWait(id: string) {
    clearTimeout(this.waits.get(id));
    this.waits.delete(id);
    const toast = this.toasts.find((item) => item.id === id);
    if (!toast?.turns || this.expirations.get(id)?.visible !== false) return;
    const oldest = Math.min(...toast.turns.map(({ at }) => at));
    this.waits.set(
      id,
      setTimeout(
        () => {
          this.keepTurns(id, ({ at }) => Date.now() - at < TURN_NOTICE_WAIT_MS);
          this.watchWait(id);
        },
        Math.max(0, oldest + TURN_NOTICE_WAIT_MS - Date.now()),
      ),
    );
  }

  private schedule(id: string) {
    this.watchWait(id);
    const timer = this.timeouts.get(id);
    if (timer) clearTimeout(timer);
    this.timeouts.delete(id);
    const expiration = this.expirations.get(id);
    if (!expiration) return;
    if (expiration.started !== undefined) {
      const passed = Date.now() - expiration.started;
      expiration.remaining = Math.max(0, expiration.remaining - passed);
      if (expiration.budget !== undefined)
        expiration.budget = Math.max(0, expiration.budget - passed);
      expiration.started = undefined;
    }
    if (
      !expiration.visible ||
      expiration.paused.size ||
      this.hidden ||
      !Number.isFinite(expiration.remaining)
    )
      return;
    expiration.started = Date.now();
    this.timeouts.set(
      id,
      setTimeout(() => this.dismiss(id), expiration.remaining),
    );
  }

  private resetExpiration(toast: Toast) {
    // Counts what has passed so far off the budget.
    this.schedule(toast.id);
    const previous = this.expirations.get(toast.id);
    const timer = this.timeouts.get(toast.id);
    if (timer) clearTimeout(timer);
    this.timeouts.delete(toast.id);
    this.expirations.delete(toast.id);
    const paused = new Set(previous?.paused);
    paused.delete('action');
    const budget = toast.turns
      ? (previous?.budget ?? TURN_NOTICE_MAX_MS)
      : undefined;
    this.expirations.set(toast.id, {
      budget,
      remaining:
        !toast.duration || toast.duration <= 0
          ? Infinity
          : budget !== undefined
            ? Math.min(budget, toast.duration)
            : toast.actions?.length ||
                toast.onNavigate ||
                toast.metadata?.navigateTo
              ? Math.max(12000, toast.duration)
              : toast.duration,
      visible: previous?.visible ?? false,
      paused,
    });
    this.schedule(toast.id);
  }

  setVisible(id: string, visible: boolean) {
    const expiration = this.expirations.get(id);
    if (!expiration || expiration.visible === visible) return;
    expiration.visible = visible;
    this.schedule(id);
  }

  pause(id: string, reason: string, paused: boolean) {
    const expiration = this.expirations.get(id);
    if (!expiration) return;
    if (paused) expiration.paused.add(reason);
    else expiration.paused.delete(reason);
    this.schedule(id);
  }

  /** A "Started" toast whose chat already says how its turn ended. */
  private alreadyEnded({ id, startsChat, sessionId }: ToastOptions): boolean {
    const ended =
      startsChat === true &&
      this.toasts.some((item) =>
        item.turns?.some(({ chatKey }) => chatKey === sessionId),
      );
    if (ended && id) this.dismiss(id);
    return ended;
  }

  upsert(
    options: ToastOptions,
    metadata?: Record<string, unknown>,
    repeat = false,
  ) {
    const scope = options.stationScope ?? this.stationScope;
    if (scope !== this.stationScope) return options.id ?? '';
    if (this.alreadyEnded(options)) return options.id ?? '';
    const existing = this.toasts.find(
      (item) =>
        ordinary(item) &&
        (options.id
          ? item.id === options.id
          : options.dedupeKey &&
            item.dedupeKey === options.dedupeKey &&
            item.sessionId === options.sessionId),
    );
    const id = existing?.id ?? options.id ?? randomCorrelationId();
    const toast: Toast = {
      id,
      stationScope: scope,
      dedupeKey: options.dedupeKey,
      undo: options.undo,
      message: stripAnsi(options.message),
      type: options.tone ?? 'info',
      sessionId: options.sessionId,
      startsChat: options.startsChat,
      duration: options.duration ?? 5000,
      actions: options.actions,
      metadata: options.detail
        ? { detail: stripAnsi(options.detail) }
        : metadata,
      occurrences: existing
        ? (existing.occurrences ?? 1) +
          (repeat || (!options.id && options.dedupeKey) ? 1 : 0)
        : 1,
    };
    if (existing) {
      this.toasts = this.toasts.map((item) =>
        item === existing ? toast : item,
      );
      this.history = this.history.map((item) =>
        item.id === id
          ? {
              ...toast,
              timestamp: repeat ? Date.now() : item.timestamp,
              dismissed: false,
            }
          : item,
      );
    } else {
      this.toasts.push(toast);
      this.history = this.history.filter((item) => item.id !== id);
      this.history.unshift({
        ...toast,
        timestamp: Date.now(),
        dismissed: false,
      });
    }
    if (options.onDismiss) this.dismissHandlers.set(id, options.onDismiss);
    this.resetExpiration(toast);
    this.limitTransients();
    this.notify();
    this.notifyHistory();
    return id;
  }

  private limitTransients() {
    const transients = this.toasts.filter(
      (item) =>
        item.type !== 'tool-approval' &&
        !item.undo &&
        item.pendingAction === undefined,
    );
    for (const item of transients.slice(
      0,
      Math.max(0, transients.length - this.maxHistory),
    ))
      this.dismiss(item.id);
  }

  update(id: string, patch: Partial<Omit<ToastOptions, 'id'>>) {
    const toast = this.toasts.find((item) => item.id === id && ordinary(item));
    if (
      !toast ||
      (patch.stationScope && patch.stationScope !== this.stationScope)
    )
      return;
    this.upsert({
      id,
      stationScope: toast.stationScope,
      message: toast.message,
      tone: toast.type as ToastTone,
      duration: toast.duration,
      actions: toast.actions,
      dedupeKey: toast.dedupeKey,
      startsChat: toast.startsChat,
      undo: toast.undo,
      sessionId: toast.sessionId,
      detail:
        typeof toast.metadata?.detail === 'string'
          ? toast.metadata.detail
          : undefined,
      ...patch,
    });
  }

  runAction(id: string, index: number) {
    const toast = this.toasts.find((item) => item.id === id);
    const action = toast?.actions?.[index];
    if (
      !toast ||
      !action ||
      toast.pendingAction !== undefined ||
      (toast.stationScope && toast.stationScope !== this.stationScope)
    )
      return;
    const publish = () => {
      this.history = this.history.map((item) =>
        item.id === id ? { ...item, ...toast } : item,
      );
      this.notify();
      this.notifyHistory();
    };
    const fail = (error?: unknown) => {
      if (!this.toasts.includes(toast)) return;
      toast.pendingAction = undefined;
      toast.actionError =
        error instanceof ToastActionError && error.message
          ? error.message
          : 'Action failed. Try again.';
      toast.duration = 0;
      this.resetExpiration(toast);
      publish();
    };
    try {
      const result = action.onClick();
      if (!this.toasts.includes(toast)) {
        if (result) void Promise.resolve(result).catch(() => undefined);
        return;
      }
      if (
        result instanceof Promise ||
        (typeof result === 'object' &&
          result !== null &&
          'then' in result &&
          typeof result.then === 'function')
      ) {
        toast.pendingAction = index;
        toast.actionError = undefined;
        this.pause(id, 'action', true);
        publish();
        void Promise.resolve(result).then(() => {
          if (this.toasts.includes(toast)) this.dismiss(id);
        }, fail);
      } else if (this.toasts.includes(toast)) this.dismiss(id);
    } catch (error) {
      fail(error);
    }
  }

  private runDismissHandler(id: string, reason: ToastDismissReason) {
    const handler = this.dismissHandlers.get(id);
    if (!handler) return;
    this.dismissHandlers.delete(id);
    handler(reason);
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  subscribeHistory = (listener: () => void) => {
    this.historyListeners.add(listener);
    return () => this.historyListeners.delete(listener);
  };

  getSnapshot = () => {
    return this.snapshot;
  };

  getHistorySnapshot = () => {
    return this.historySnapshot;
  };

  private notify = () => {
    this.snapshot = [...this.toasts];
    this.listeners.forEach((listener) => listener());
  };

  private notifyHistory = () => {
    // A message that left the screen is gone: what matters later is an entry
    // in the Inbox, not a copy of its pop-up.
    this.history = this.history
      .filter((item) => !item.dismissed)
      .sort((a, b) => b.timestamp - a.timestamp);
    this.historySnapshot = [...this.history];
    this.historyListeners.forEach((listener) => listener());
  };

  show<Session extends string = string>(
    message: string,
    sessionOrOptions?: (Session & NotAKind<Session>) | ToastCall,
    ownDuration?: number,
    ownActions?: ToastAction[],
    metadata?: Record<string, unknown>,
    ownTone?: ToastTone,
  ) {
    const {
      sessionId,
      duration = 5000,
      actions,
      tone = 'info',
    }: ToastCall = typeof sessionOrOptions === 'object'
      ? sessionOrOptions
      : {
          sessionId: sessionOrOptions,
          duration: ownDuration,
          actions: ownActions,
          tone: ownTone,
        };
    const clean = stripAnsi(message);
    const existing =
      actions?.length || metadata
        ? undefined
        : this.toasts.find(
            (toast) =>
              ordinary(toast) &&
              !toast.metadata &&
              !toast.dedupeKey &&
              !this.dismissHandlers.has(toast.id) &&
              !toast.actions?.length &&
              toast.type === tone &&
              toast.message === clean &&
              toast.sessionId === sessionId,
          );
    return this.upsert(
      {
        id: existing?.id,
        message: clean,
        sessionId,
        duration,
        actions,
        tone,
      },
      metadata,
      Boolean(existing),
    );
  }

  showToolApproval(options: {
    sessionId: string;
    /** See `Toast.approvalRequestId`. */
    requestId?: string;
    toolName: string;
    /** See `Toast.toolPreview`. */
    toolPreview?: string;
    server?: string;
    tool?: string;
    agentName: string;
    conversationTitle?: string;
    actions: ToastAction[];
    /** See `Toast.actionsMenuLabel`. */
    actionsMenuLabel?: string;
    onNavigate?: () => void;
  }) {
    const id = `approval-${Date.now()}-${Math.random()}`;

    // Format tool display: [server] tool or just toolName
    const toolDisplay =
      options.server && options.tool
        ? `[${options.server}] ${options.tool}`
        : options.toolName;

    const conversationInfo = options.conversationTitle || 'Conversation';

    const toast: Toast = {
      id,
      stationScope: this.stationScope,
      message: `${options.agentName} wants to use ${toolDisplay}`,
      sessionId: options.sessionId,
      type: 'tool-approval',
      ...(options.requestId ? { approvalRequestId: options.requestId } : {}),
      toolName: toolDisplay,
      ...(options.toolPreview ? { toolPreview: options.toolPreview } : {}),
      agentName: options.agentName,
      conversationTitle: conversationInfo,
      actions: options.actions,
      ...(options.actionsMenuLabel
        ? { actionsMenuLabel: options.actionsMenuLabel }
        : {}),
      onNavigate: options.onNavigate,
      duration: 0, // No auto-dismiss for approvals
    };

    this.toasts.push(toast);
    this.history.unshift({ ...toast, timestamp: Date.now(), dismissed: false });

    this.notify();
    this.notifyHistory();

    return id;
  }

  showToolActivity(options: {
    sessionId: string;
    toolName: string;
    agentName: string;
    conversationTitle?: string;
    detail?: string;
    status: 'completed' | 'cancelled' | 'error' | 'unresolved';
    onNavigate?: () => void;
    duration?: number;
  }) {
    const id = `tool-${Date.now()}-${Math.random()}`;
    const verb =
      options.status === 'error'
        ? 'failed'
        : options.status === 'cancelled'
          ? 'cancelled'
          : // station#1558: the session ended with this call still open, so
            // there is no outcome to name. "reported no result for" says
            // exactly what happened — it does not claim the tool failed, and
            // it does not claim it finished.
            options.status === 'unresolved'
            ? 'reported no result for'
            : 'finished';

    const toast: Toast = {
      id,
      stationScope: this.stationScope,
      message: `${options.agentName} ${verb} ${options.toolName}`,
      sessionId: options.sessionId,
      type: 'tool-activity',
      needsAttention: options.status !== 'completed',
      toolName: options.toolName,
      agentName: options.agentName,
      conversationTitle: options.conversationTitle,
      onNavigate: options.onNavigate,
      duration:
        options.duration ??
        (options.status === 'error'
          ? 9000
          : options.status === 'cancelled' || options.status === 'unresolved'
            ? 7000
            : 6000),
      metadata: options.detail ? { detail: options.detail } : undefined,
    };

    this.toasts.push(toast);
    this.history.unshift({ ...toast, timestamp: Date.now(), dismissed: false });

    this.resetExpiration(toast);
    this.limitTransients();
    this.notify();
    this.notifyHistory();

    return id;
  }

  /**
   * A background chat's turn ended and it needs its user: finished, failed,
   * stopped, or replied on its own. Composed by `turnAttentionNotifications`;
   * this only stores and times it. `Open` and the conversation link both run
   * `onNavigate`.
   */
  showTurnActivity(
    options: TurnNotice & {
      failed: boolean;
      /** Where several chats are listed; else the newest one opens. */
      openAll?: () => void;
    },
  ) {
    const { failed, openAll = options.onNavigate, ...said } = options;
    const turn = {
      ...said,
      at: Date.now(),
      message: stripAnsi(said.message),
      ...(said.detail ? { detail: stripAnsi(said.detail) } : {}),
    };
    for (const started of this.toasts.filter(
      (item) => item.startsChat && item.sessionId === turn.chatKey,
    ))
      this.dismiss(started.id);
    // A chat has one state: what it said before goes from the other notice.
    this.settleTurns(
      (sessionId) => sessionId === turn.sessionId,
      ({ needsAttention }) => needsAttention !== failed,
    );
    const joined = this.toasts.find(
      (item) => item.turns && item.needsAttention === failed,
    );
    const toast: Toast = {
      id: joined?.id ?? `turn-${randomCorrelationId()}`,
      stationScope: this.stationScope,
      type: 'turn-activity',
      needsAttention: failed,
      message: '',
      duration: failed ? TURN_NOTICE_MS.failed : TURN_NOTICE_MS.finished,
    };
    this.setTurns(toast, openAll, [
      turn,
      // A chat that ends another turn is still one chat.
      ...(joined?.turns ?? []).filter(
        ({ sessionId }) => sessionId !== turn.sessionId,
      ),
    ]);
    this.resetExpiration(toast);
    this.limitTransients();
    return toast.id;
  }

  /** Takes the chats the person has seen since out of the notices about them. */
  settleTurns(
    seen: (sessionId: string) => boolean,
    of: (toast: Toast) => boolean = () => true,
  ) {
    for (const toast of [...this.toasts])
      if (of(toast))
        this.keepTurns(toast.id, ({ sessionId }) => !seen(sessionId));
  }

  private keepTurns(
    id: string,
    keep: (turn: TurnNotice & { at: number }) => boolean,
  ) {
    const toast = this.toasts.find((item) => item.id === id);
    if (!toast?.turns || !toast.openAll) return;
    const left = toast.turns.filter(keep);
    if (left.length === toast.turns.length) return;
    if (left.length === 0) this.dismiss(id);
    else this.setTurns({ ...toast }, toast.openAll, left);
  }

  /** Whether any notice still speaks for a chat (`settleTurns`). */
  hasTurns(): boolean {
    return this.toasts.some((toast) => toast.turns);
  }

  private setTurns(
    toast: Toast,
    openAll: () => void,
    turns: NonNullable<Toast['turns']>,
  ) {
    Object.assign(
      toast,
      { sessionId: undefined, metadata: undefined, turns, openAll },
      turnNoticeContent(turns, toast.needsAttention === true, openAll),
    );
    const { id } = toast;
    if (this.toasts.some((item) => item.id === id)) {
      this.toasts = this.toasts.map((item) => (item.id === id ? toast : item));
      this.history = this.history.map((item) =>
        item.id === id ? { ...item, ...toast } : item,
      );
    } else {
      this.toasts.push(toast);
      this.history.unshift({
        ...toast,
        timestamp: Date.now(),
        dismissed: false,
      });
    }
    this.notify();
    this.notifyHistory();
  }

  // Keep callbacks only in the live Station. Changing display never settles a write.
  present(ids: string[], presentation: Presentation) {
    if (!ids.length) return;
    const selected = new Set(ids);
    let changed = false;
    this.history = this.history.map((item) => {
      if (
        item.dismissed ||
        !selected.has(item.id) ||
        item.presentation === presentation ||
        item.type === 'tool-approval' ||
        Boolean(item.undo) !== (presentation === 'compact')
      )
        return item;
      changed = true;
      return { ...item, presentation };
    });
    if (changed) this.notifyHistory();
  }

  dismiss(id: string) {
    this.expirations.delete(id);
    const timeout = this.timeouts.get(id);
    if (timeout) {
      clearTimeout(timeout);
      this.timeouts.delete(id);
    }

    // Mark as dismissed in history
    const historyItem = this.history.find((h) => h.id === id);
    if (historyItem) {
      historyItem.dismissed = true;
      historyItem.actions = undefined;
      historyItem.onNavigate = undefined;
      historyItem.metadata = undefined;
      this.notifyHistory();
    }

    this.toasts = this.toasts.filter((t) => t.id !== id);
    this.notify();
    this.runDismissHandler(id, 'closed');
  }

  /**
   * Dismiss every approval toast for one request, by the request's identity.
   * Idempotent, and independent of any chat's state: a request settles
   * whether or not the chat that first showed it is still open or still
   * bound to that thread.
   */
  dismissApprovalRequest(threadId: string, requestId: string) {
    for (const item of this.history) {
      if (
        item.type === 'tool-approval' &&
        !item.dismissed &&
        item.sessionId === threadId &&
        item.approvalRequestId === requestId
      )
        this.dismiss(item.id);
    }
  }

  clear() {
    this.timeouts.forEach((timeout) => clearTimeout(timeout));
    this.timeouts.clear();
    this.expirations.clear();
    const closing = this.toasts.map((toast) => toast.id);
    this.toasts = [];
    this.notify();
    for (const id of closing) this.runDismissHandler(id, 'scope');
  }

  // Dismiss every currently-visible notification at once. The container renders
  // from history (filtered by `dismissed`), so clearing live toasts alone is not
  // enough — mark the active history entries dismissed too.
  dismissAll() {
    this.timeouts.forEach((timeout) => clearTimeout(timeout));
    this.timeouts.clear();
    this.expirations.clear();
    const closing = this.toasts.map((toast) => toast.id);
    this.toasts = [];
    for (const item of this.history) {
      if (!item.dismissed) item.dismissed = true;
      item.actions = undefined;
      item.onNavigate = undefined;
      item.metadata = undefined;
    }
    this.notify();
    this.notifyHistory();
    for (const id of closing) this.runDismissHandler(id, 'closed');
  }

  clearHistory() {
    this.history = [];
    this.notifyHistory();
  }
}

export const toastStore = new ToastStore();

const ToastContext = createContext<{
  upsertToast: (options: ToastOptions) => string;
  updateToast: (id: string, patch: Partial<Omit<ToastOptions, 'id'>>) => void;
  /**
   * Say what kind it is: `showToast('Saved', { tone: 'success' })`. The second
   * place is a chat's ID or that object, and never a kind on its own.
   */
  showToast: <Session extends string = string>(
    message: string,
    sessionOrOptions?: (Session & NotAKind<Session>) | ToastCall,
    duration?: number,
    actions?: ToastAction[],
    tone?: ToastTone,
  ) => string;
  showToolApproval: (options: {
    sessionId: string;
    toolName: string;
    /** See `Toast.toolPreview`. */
    toolPreview?: string;
    server?: string;
    tool?: string;
    agentName: string;
    conversationTitle?: string;
    actions: ToastAction[];
    onNavigate?: () => void;
  }) => string;
  showToolActivity: (options: {
    sessionId: string;
    toolName: string;
    agentName: string;
    conversationTitle?: string;
    detail?: string;
    status: 'completed' | 'cancelled' | 'error' | 'unresolved';
    onNavigate?: () => void;
    duration?: number;
  }) => string;
  dismissToast: (id: string) => void;
  dismissAllToasts: () => void;
  clearToasts: () => void;
  clearHistory: () => void;
} | null>(null);

export function ToastProvider({
  children,
  stationScope = typeof location === 'undefined' ? 'local' : location.origin,
}: {
  children: ReactNode;
  stationScope?: string;
}) {
  useLayoutEffect(() => {
    toastStore.bindScope(stationScope);
  }, [stationScope]);
  const upsertToast = useCallback(
    (options: ToastOptions) =>
      toastStore.upsert({
        ...options,
        stationScope: options.stationScope ?? stationScope,
      }),
    [stationScope],
  );
  const updateToast = useCallback(
    (id: string, patch: Partial<Omit<ToastOptions, 'id'>>) =>
      toastStore.update(id, {
        ...patch,
        stationScope: patch.stationScope ?? stationScope,
      }),
    [stationScope],
  );
  const showToast = useCallback(
    (
      message: string,
      sessionOrOptions?: string | ToastCall,
      duration?: number,
      actions?: ToastAction[],
      tone?: ToastTone,
    ) => {
      if (!toastStore.isCurrentScope(stationScope)) return '';
      return toastStore.show(
        message,
        sessionOrOptions,
        duration,
        actions,
        undefined,
        tone,
      );
    },
    [stationScope],
  );

  const showToolApproval = useCallback(
    (options: {
      sessionId: string;
      toolName: string;
      server?: string;
      tool?: string;
      agentName: string;
      conversationTitle?: string;
      actions: ToastAction[];
      onNavigate?: () => void;
    }) => {
      if (!toastStore.isCurrentScope(stationScope)) return '';
      return toastStore.showToolApproval(options);
    },
    [stationScope],
  );

  const showToolActivity = useCallback(
    (options: {
      sessionId: string;
      toolName: string;
      agentName: string;
      conversationTitle?: string;
      detail?: string;
      status: 'completed' | 'cancelled' | 'error' | 'unresolved';
      onNavigate?: () => void;
      duration?: number;
    }) => {
      if (!toastStore.isCurrentScope(stationScope)) return '';
      return toastStore.showToolActivity(options);
    },
    [stationScope],
  );

  const dismissToast = useCallback((id: string) => {
    toastStore.dismiss(id);
  }, []);

  const dismissAllToasts = useCallback(() => {
    toastStore.dismissAll();
  }, []);

  const clearToasts = useCallback(() => {
    toastStore.clear();
  }, []);

  const clearHistory = useCallback(() => {
    toastStore.clearHistory();
  }, []);

  // archive#3796: one memoised value per provider — a fresh object literal
  // here republishes the context to every consumer on any render of this
  // provider, whatever the render was actually about.
  const value = useMemo(
    () => ({
      upsertToast,
      updateToast,
      showToast,
      showToolApproval,
      showToolActivity,
      dismissToast,
      dismissAllToasts,
      clearToasts,
      clearHistory,
    }),
    [
      upsertToast,
      updateToast,
      showToast,
      showToolApproval,
      showToolActivity,
      dismissToast,
      dismissAllToasts,
      clearToasts,
      clearHistory,
    ],
  );

  return (
    <ToastContext.Provider value={value}>{children}</ToastContext.Provider>
  );
}

export function useToast(optional: true): ContextType<typeof ToastContext>;
export function useToast(
  optional?: false,
): NonNullable<ContextType<typeof ToastContext>>;
export function useToast(optional = false) {
  const context = useContext(ToastContext);
  if (!context && !optional) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return context;
}

export function useNotificationHistory() {
  return useSyncExternalStore(
    toastStore.subscribeHistory,
    toastStore.getHistorySnapshot,
  );
}
