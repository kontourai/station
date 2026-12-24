import {
  createContext,
  createElement,
  lazy,
  type ReactNode,
  Suspense,
  useContext,
  useMemo,
  useState,
} from 'react';
import { AfterFirstView } from '../../app-shell/AfterFirstView';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import type { SnoozeMap } from '../../utils/activity-snooze-store';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFacts, WorkFactsById } from '../../views/home/work-facts';

const EMPTY_SETTLED: Readonly<Record<string, string>> = Object.freeze({});
export interface WorkState {
  snoozes?: {
    apply(
      local: SnoozeMap,
      items: HomeWorkItem[],
      now: number,
      facts?: WorkFactsById,
    ): void;
    change(
      item: HomeWorkItem,
      until: number | null,
      facts?: WorkFacts,
    ): boolean;
  };
  taskInboxScope?: string;
  supported: boolean;
  settled: Readonly<Record<string, string>>;
  /**
   * #5105: when each chat was settled because its pull requests merged. A
   * chat's settlement was automatic while this equals its `settled` time.
   */
  autoSettled?: Readonly<Record<string, string>>;
  /** The host keeps hidden third-party Sessions per person (`hidden` present). */
  hideSupported: boolean;
  /** Hidden third-party Session thread id to when it was hidden. */
  hidden: Readonly<Record<string, string>>;
  query: { isError: boolean; dataUpdatedAt?: number; refetch(): unknown };
  change: {
    isPending: boolean;
    mutate(input: { conversationId: string; settled: boolean }): void;
    mutateAsync?(input: {
      conversationId: string;
      settled: boolean;
    }): Promise<unknown>;
  };
  hide: {
    mutate(input: { sessionId: string; hidden: boolean }): void;
    mutateAsync?(input: {
      sessionId: string;
      hidden: boolean;
    }): Promise<unknown>;
  };
  /** The host authority this state belongs to. */
  scopeKey: string | null;
}
const inactive: WorkState = {
  supported: false,
  settled: EMPTY_SETTLED,
  hideSupported: false,
  hidden: EMPTY_SETTLED,
  query: { isError: false, refetch: () => undefined },
  change: { isPending: false, mutate: () => undefined },
  hide: { mutate: () => undefined },
  scopeKey: null,
};
const WorkStateContext = createContext(inactive);
const LiveWorkState = lazy(() => import('./LiveConversationWorkState'));

export function ConversationWorkStateProvider({
  children,
}: {
  children: ReactNode;
}) {
  const flags = useSurfaceVisibilityFlags();
  const scope = useHostRequestAuthorityScope();
  const { namespace } = useAuthorityPersistence();
  const [snapshot, publish] = useState<WorkState & { activation: string }>();
  const activation = scope?.isCurrent()
    ? JSON.stringify([scope.apiBase, scope.authorityKey, namespace])
    : null;
  // Loading or switching the preview never suspends or remounts the app.
  const value = snapshot?.activation === activation ? snapshot : inactive;
  const taskInboxScope =
    namespace && scope?.isCurrent()
      ? JSON.stringify([scope.apiBase, scope.authorityKey, namespace])
      : undefined;
  const state = useMemo(
    () => (taskInboxScope ? { ...value, taskInboxScope } : value),
    [value, taskInboxScope],
  );
  return createElement(
    WorkStateContext.Provider,
    { value: state },
    children,
    // Open and Settled graduated (2026-12-21), so every Station reads its
    // work state. It is not needed for the first view: reading it after
    // keeps cold Home to its own requests and chunks.
    activation &&
      scope &&
      createElement(
        AfterFirstView,
        null,
        createElement(
          Suspense,
          { fallback: null },
          createElement(LiveWorkState, {
            key: activation,
            activation,
            scope,
            namespace,
            settlePreview: flags.has('settle-when-done'),
            publish,
          }),
        ),
      ),
  );
}
export function useConversationWorkState(): WorkState {
  return useContext(WorkStateContext);
}

/**
 * The Session a person hides when this row is a third-party Session of this
 * host: its thread id. `null` for owned work and for rows from another
 * Station, which keep their existing put-away actions.
 */
export function inboxHideTarget(
  item: Pick<
    HomeWorkItem,
    'kind' | 'id' | 'controlMode' | 'environmentId' | 'orchestrationThreadId'
  >,
  facts?: Pick<WorkFacts, 'hostDetails'>,
): string | null {
  if (
    item.controlMode !== 'read-only-attached' ||
    item.kind === 'remote-session' ||
    item.kind === 'task' ||
    item.environmentId ||
    facts?.hostDetails === false
  )
    return null;
  return (
    item.orchestrationThreadId ??
    (item.kind === 'orchestration' ? item.id : null)
  );
}

/** Whether this row's Session is hidden on the host and still third-party. */
export function isHostHidden(
  item: Parameters<typeof inboxHideTarget>[0],
  hidden: Readonly<Record<string, string>>,
  facts?: Pick<WorkFacts, 'hostDetails'>,
) {
  const target = inboxHideTarget(item, facts);
  return target !== null && Object.hasOwn(hidden, target);
}
