import {
  createContext,
  createElement,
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
import type { InboxPins } from '../../utils/inbox-pin-store';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFacts, WorkFactsById } from '../../views/home/work-facts';
import { latePart } from '../LazyBoundary';

const EMPTY_SETTLED: Readonly<Record<string, string>> = Object.freeze({});
/** What it takes to tell what a row's snooze and pin are kept under. */
export type PersonalWork = Pick<
  HomeWorkItem,
  'id' | 'kind' | 'conversationId' | 'environmentId' | 'controlMode'
>;
export interface WorkState {
  snoozes?: {
    apply(
      local: SnoozeMap,
      items: HomeWorkItem[],
      now: number,
      facts?: WorkFactsById,
    ): void;
    change(
      item: PersonalWork,
      until: number | null,
      facts?: WorkFacts,
    ): boolean;
    /** Whether the Station keeps this row's snooze for all of their devices. */
    keeps(item: PersonalWork, facts?: WorkFacts): boolean;
    /** Whether the person ever put this row off, also when that is over. */
    wasSnoozed(item: PersonalWork, facts?: WorkFacts): boolean;
    /** Moves what this device kept for these rows to the Station. */
    takeOver(items: readonly PersonalWork[], facts?: WorkFactsById): void;
  };
  /** The person's pins on the Station; absent where only the device has them. */
  pins?: {
    /** Puts the Station's answer for its own rows in place of the device's. */
    apply(
      local: InboxPins,
      items: readonly PersonalWork[],
      facts?: WorkFactsById,
    ): void;
    /** False for a row whose pin stays on this device. */
    change(item: PersonalWork, pinned: boolean, facts?: WorkFacts): boolean;
    takeOver(items: readonly PersonalWork[], facts?: WorkFactsById): void;
  };
  taskInboxScope?: string;
  supported: boolean;
  canReview?: boolean;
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
// Without its file the app around it goes on; only settling and hiding wait.
const LiveWorkState = latePart(() => import('./LiveConversationWorkState'));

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
