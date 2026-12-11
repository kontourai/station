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
  dispose: () => void;
}

const COLD_TASK_DOCK_FRAMES = 600;

export function TaskShapingHost() {
  const authority = useHostRequestAuthorityScope();
  const navigation = useNavigationActions();
  const pending = useRef<TaskShapingOperation | null>(null);
  const pendingDraft = useRef<{
    controller: AbortController;
    projectSlug?: string;
  } | null>(null);
  const [operation, setOperation] = useState<TaskShapingOperation | null>(null);
  const [Controller, setController] = useState<ComponentType<{
    operation: TaskShapingOperation | null;
  }> | null>(null);

  const start = useEffectEvent(async (request: TaskShapingRequest) => {
    if (pending.current) return;
    if (pendingDraft.current) {
      if (
        request.source ||
        request.projectSlug !== pendingDraft.current.projectSlug
      )
        toastStore.show(
          'Chat is opening for New Task. Try again when it opens.',
        );
      return;
    }
    if (!request.source) {
      const draft = {
        controller: new AbortController(),
        projectSlug: request.projectSlug,
      };
      pendingDraft.current = draft;
      try {
        showChatPageOrDock(() => navigation.setDockState(true, true));
        const location = navigationStore.captureLocation();
        const isCurrent = () =>
          !draft.controller.signal.aborted &&
          authority?.isCurrent() !== false &&
          navigationStore.isCurrentLocation(location);
        const opened = await openNewChatDraft(
          {
            taskShaping: true,
            selection: { context: request.projectSlug ?? '__global__' },
          },
          undefined,
          COLD_TASK_DOCK_FRAMES,
          isCurrent,
        );
        if (!opened && isCurrent())
          toastStore.show('Open Chat, then choose New Task again.');
      } finally {
        if (pendingDraft.current === draft) pendingDraft.current = null;
      }
      return;
    }
    if (!authority?.isCurrent()) {
      toastStore.show('Reconnect to this Station, then choose New Task again.');
      return;
    }
    const location = navigationStore.captureLocation();
    const lifetime = new AbortController();
    let navigationCurrent = true;
    const unsubscribe = navigationStore.subscribe(() => {
      if (!navigationStore.isCurrentLocation(location)) {
        navigationCurrent = false;
        current.finish();
      }
    });
    const current: TaskShapingOperation = {
      request: { ...request, source: { ...request.source } },
      authority,
      signal: lifetime.signal,
      isCurrent: () => pending.current === current && authority.isCurrent(),
      beforeFocus: () => {
        if (!current.isCurrent() || !navigationCurrent) return false;
        unsubscribe();
        return true;
      },
      finish: () => {
        lifetime.abort();
        if (pending.current !== current) return;
        pending.current = null;
        setOperation(null);
      },
      dispose: () => lifetime.abort(),
    };
    lifetime.signal.addEventListener('abort', unsubscribe, { once: true });
    pending.current = current;
    setOperation(current);
    if (Controller) return;
    try {
      const module = await import('./TaskShapingComposer');
      if (!current.isCurrent()) {
        current.finish();
        return;
      }
      setController(() => module.TaskShapingController);
    } catch {
      if (current.isCurrent())
        toastStore.show('Could not open Task tools. Choose New Task again.');
      current.finish();
    }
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
      current?.dispose();
      pendingDraft.current?.controller.abort();
      pendingDraft.current = null;
    };
  }, []);
  return Controller ? <Controller operation={operation} /> : null;
}
