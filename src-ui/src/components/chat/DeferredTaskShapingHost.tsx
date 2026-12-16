import {
  type ComponentType,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import { showChatPageOrDock } from '../../app-shell/chat-placement';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { navigationStore } from '../../contexts/navigation-store';
import { toastStore } from '../../contexts/ToastContext';
import { openNewChatDraft } from '../../lib/newChatIntent';
import {
  TASK_SHAPING_EVENT,
  type TaskShapingRequest,
} from '../../lib/task-shaping';

export interface TaskShapingOperation {
  request: TaskShapingRequest;
  authority: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  signal: AbortSignal;
  isCurrent: () => boolean;
  beforeFocus: () => boolean;
  finish: () => void;
}

const COLD_TASK_DOCK_FRAMES = 600;

const RETRY_NEW_TASK = 'Open Chat, then choose New Task again.';

export function TaskShapingHost() {
  const authority = useHostRequestAuthorityScope();
  const navigation = useNavigationActions();
  const pending = useRef<TaskShapingOperation | null>(null);
  const pendingDraft = useRef<TaskShapingRequest | null>(null);
  const [operation, setOperation] = useState<TaskShapingOperation | null>(null);
  const [Controller, setController] = useState<ComponentType<{
    operation: TaskShapingOperation | null;
  }> | null>(null);

  const start = useEffectEvent(async (request: TaskShapingRequest) => {
    if (pending.current) return;
    const { projectSlug, source, initialPrompt } = request;
    const openingDraft = pendingDraft.current;
    if (openingDraft) {
      if (
        source ||
        projectSlug !== openingDraft.projectSlug ||
        initialPrompt !== openingDraft.initialPrompt
      )
        toastStore.show(RETRY_NEW_TASK);
      return;
    }
    if (!source) {
      pendingDraft.current = request;
      try {
        showChatPageOrDock(() => navigation.setDockState(true, true));
        const location = navigationStore.captureLocation();
        const isCurrent = () =>
          pendingDraft.current === request &&
          authority?.isCurrent() !== false &&
          navigationStore.isCurrentLocation(location);
        const opened = await openNewChatDraft(
          {
            taskShaping: true,
            initialPrompt,
            selection: { context: projectSlug ?? '__global__' },
          },
          undefined,
          COLD_TASK_DOCK_FRAMES,
          isCurrent,
        );
        if (!opened && isCurrent()) toastStore.show(RETRY_NEW_TASK);
      } finally {
        if (pendingDraft.current === request) pendingDraft.current = null;
      }
      return;
    }
    if (!authority?.isCurrent()) {
      toastStore.show('Reconnect to this Station, then choose New Task again.');
      return;
    }
    const location = navigationStore.captureLocation();
    const lifetime = new AbortController();
    const unsubscribe = navigationStore.subscribe(() => {
      if (!navigationStore.isCurrentLocation(location)) current.finish();
    });
    const current: TaskShapingOperation = {
      request: { ...request, source: { ...source } },
      authority,
      signal: lifetime.signal,
      isCurrent: () => pending.current === current && authority.isCurrent(),
      beforeFocus: () => {
        if (!current.isCurrent() || lifetime.signal.aborted) return false;
        unsubscribe();
        return true;
      },
      finish: () => {
        lifetime.abort();
        if (pending.current !== current) return;
        pending.current = null;
        setOperation(null);
      },
    };
    lifetime.signal.addEventListener('abort', unsubscribe, { once: true });
    pending.current = current;
    setOperation(current);
    if (Controller) return;
    try {
      const { TaskShapingController } = await import('./TaskShapingComposer');
      if (current.isCurrent()) {
        setController(() => TaskShapingController);
        return;
      }
    } catch {
      if (current.isCurrent())
        toastStore.show('Could not open Task tools. Choose New Task again.');
    }
    current.finish();
  });
  useEffect(() => {
    const current = pending.current;
    if (current && (!authority?.isCurrent() || !current.isCurrent()))
      current.finish();
  }, [authority]);
  useEffect(() => {
    const open = (event: Event) => {
      void start((event as CustomEvent<TaskShapingRequest>).detail);
    };
    window.addEventListener(TASK_SHAPING_EVENT, open);
    return () => {
      window.removeEventListener(TASK_SHAPING_EVENT, open);
      const current = pending.current;
      pending.current = null;
      current?.finish();
      pendingDraft.current = null;
    };
  }, []);
  return Controller ? <Controller operation={operation} /> : null;
}
