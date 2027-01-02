import {
  getConversationWorkState,
  setConversationInboxHidden,
  setConversationWorkState,
} from '@kontourai/station-sdk/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { toastStore } from '../../contexts/ToastContext';
import { mayReachStation } from '../../lib/stationOnline';
import { clearSnooze, readSnoozes } from '../../utils/activity-snooze-store';
import {
  dropInboxDismissals,
  inboxDismissalsVersion,
  readHostThirdPartyDismissals,
  subscribeInboxDismissals,
} from '../../utils/inbox-dismissal-store';
import {
  loadPendingSnoozes,
  savePendingSnoozes,
} from '../../utils/pending-chat-snoozes';
import { publishSnoozedChats } from '../../utils/snoozed-chats';
import type { WorkFacts } from '../../views/home/work-facts';
import type { PersonalWork, WorkState } from './useConversationWorkState';
import { useSyncedPins } from './useSyncedPins';
import { workKey } from './work-key';

type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
type Snapshot = WorkState & { activation: string };

export default memo(function LiveConversationWorkState({
  activation,
  scope,
  namespace,
  settlePreview,
  publish,
}: {
  activation: string;
  scope: Scope;
  namespace: string | null;
  settlePreview: boolean;
  publish(state: Snapshot): void;
}) {
  const state = useLiveConversationWorkState(scope, namespace, settlePreview);
  useLayoutEffect(
    () => publish({ ...state, activation }),
    [activation, publish, state],
  );
  return null;
});

/** One person/authority-scoped snapshot shared by inbox hosts. */
function useLiveConversationWorkState(
  scope: Scope,
  namespace: string | null,
  settlePreview: boolean,
) {
  const cache = useQueryClient();
  const apiBase = scope.apiBase;
  const authorityKey = scope.authorityKey;
  const key = useMemo(
    () => ['conversation-work-state', apiBase, authorityKey],
    [apiBase, authorityKey],
  );
  // Whether the read carries `autoSettled` follows the settle preview. When
  // it changes, read again, so nothing read under the old choice is taken
  // for the new one.
  const lastSettlePreview = useRef(settlePreview);
  useEffect(() => {
    if (lastSettlePreview.current === settlePreview) return;
    lastSettlePreview.current = settlePreview;
    void cache.invalidateQueries({
      queryKey: ['conversation-work-state', apiBase, authorityKey],
    });
  }, [settlePreview, cache, apiBase, authorityKey]);
  const query = useQuery({
    queryKey: key,
    enabled: scope.isCurrent(),
    queryFn: ({ signal }) =>
      getConversationWorkState(scope.apiBase, {
        signal,
        requestScope: scope,
      }),
    staleTime: 10_000,
    retry: false,
    refetchInterval: (query) => (query.state.data?.snoozes ? 15_000 : false),
    refetchOnReconnect: 'always',
    refetchOnWindowFocus: 'always',
  });
  const change = useMutation({
    mutationFn: async (input: { conversationId: string; settled: boolean }) => {
      if (!scope.isCurrent())
        throw new Error('Conversation resolution unavailable');
      await setConversationWorkState(
        scope.apiBase,
        input.conversationId,
        input.settled,
        { requestScope: scope },
      );
    },
    onSuccess: () => {
      if (scope.isCurrent()) void cache.invalidateQueries({ queryKey: key });
    },
    onError: () => {
      if (scope.isCurrent())
        toastStore.show('Could not update this conversation. Try again.', {
          tone: 'error',
          duration: 8000,
        });
    },
  });
  const supported = scope.isCurrent() && query.data != null;
  const hiding = useMutation({
    mutationFn: async (input: { sessionId: string; hidden: boolean }) => {
      if (!scope.isCurrent())
        throw new Error('Conversation resolution unavailable');
      await setConversationInboxHidden(
        scope.apiBase,
        input.sessionId,
        input.hidden,
        { requestScope: scope },
      );
    },
    // The row leaves (or returns) at once; the read settles it either way.
    onMutate: (input) => {
      cache.setQueryData<typeof query.data>(key, (data) =>
        data?.hidden
          ? {
              ...data,
              hidden: input.hidden
                ? {
                    ...data.hidden,
                    [input.sessionId]: new Date().toISOString(),
                  }
                : Object.fromEntries(
                    Object.entries(data.hidden).filter(
                      ([id]) => id !== input.sessionId,
                    ),
                  ),
            }
          : data,
      );
    },
    onSettled: () => {
      if (scope.isCurrent()) void cache.invalidateQueries({ queryKey: key });
    },
    onError: () => {
      if (scope.isCurrent())
        toastStore.show('Could not update this session. Try again.', {
          tone: 'error',
          duration: 8000,
        });
    },
  });
  const synced = useSyncedSnoozes(
    scope,
    namespace,
    key,
    supported ? query.data?.snoozes : undefined,
    query.data?.snoozeSnapshot,
    query.data?.keepsTasks === true,
    query.dataUpdatedAt,
  );
  const pins = useSyncedPins(
    scope,
    namespace,
    key,
    supported ? query.data?.pins : undefined,
    query.data?.keepsTasks === true,
    query.dataUpdatedAt,
  );
  const hideSupported = supported && query.data?.hidden != null;
  useMigrateHidden(scope, namespace, key, hideSupported);
  return {
    snoozes: synced,
    pins,
    query,
    change,
    supported,
    canReview: supported && query.data?.canReview === true,
    settled: query.data?.settled ?? EMPTY_SETTLED,
    // #5105: only while both of its previews are on now, whatever an
    // earlier read carried.
    autoSettled: (settlePreview && query.data?.autoSettled) || EMPTY_SETTLED,
    hideSupported,
    hidden: (hideSupported && query.data?.hidden) || EMPTY_SETTLED,
    hide: hiding,
    scopeKey: JSON.stringify([apiBase, authorityKey]),
  };
}

const EMPTY_SETTLED: Readonly<Record<string, string>> = Object.freeze({});
type ConversationState = NonNullable<
  Awaited<ReturnType<typeof getConversationWorkState>>
>;

function useSyncedSnoozes(
  scope: Scope,
  namespace: string | null,
  key: readonly string[],
  records: ConversationState['snoozes'],
  snapshot: number | undefined,
  tasks: boolean,
  refreshedAt: number,
) {
  const cache = useQueryClient();
  const [pending, setPending] = useState(() => loadPendingSnoozes(namespace));
  const writing = useRef(new Set<string>());
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (!namespace || !records || !scope.isCurrent()) return;
    savePendingSnoozes(namespace, pending);
    // A successful poll or reconnect retries unsent actions even when
    // structural sharing kept the previous records object.
    void refreshedAt;
    for (const [id, change] of Object.entries(pending)) {
      if (writing.current.has(id)) continue;
      const finish = (accepted: boolean) => {
        writing.current.delete(id);
        if (!active.current || !scope.isCurrent()) return;
        setPending((current) => {
          const next = { ...current };
          if (accepted && current[id] && current[id] !== change) {
            // Wake was chosen while the preceding snooze was in flight.
            next[id] = {
              ...current[id],
              expectedRevision: change.expectedRevision + 1,
            };
          } else delete next[id];
          return next;
        });
      };
      if (
        (records[id]?.revision ?? 0) !== change.expectedRevision ||
        (change.snoozeUntil !== null && change.snoozeUntil <= Date.now())
      ) {
        finish(false);
        continue;
      }
      if (!mayReachStation()) continue;
      writing.current.add(id);
      void setConversationWorkState(scope.apiBase, id, change, {
        requestScope: scope,
      }).then(
        () => {
          if (!active.current || !scope.isCurrent()) return;
          cache.setQueryData<ConversationState>(key, (current) => {
            if (
              !current?.snoozes ||
              (current.snoozes[id]?.revision ?? 0) !== change.expectedRevision
            )
              return current;
            return {
              ...current,
              snoozes: {
                ...current.snoozes,
                [id]: {
                  until: change.snoozeUntil,
                  revision: change.expectedRevision + 1,
                },
              },
            };
          });
          finish(true);
          void cache.invalidateQueries({ queryKey: key });
          // The number on the bell goes with it.
          void cache.invalidateQueries({ queryKey: ['attention'] });
        },
        (error: { status?: number }) => {
          writing.current.delete(id);
          if (!active.current || !scope.isCurrent()) return;
          if ([400, 401, 403, 404, 409, 410].includes(error?.status ?? 0)) {
            finish(false);
            void cache.invalidateQueries({ queryKey: key });
            // Woken since (409) or deleted (410): nothing the person can do.
            if (error.status !== 409 && error.status !== 410)
              toastStore.show('Could not update this snooze.', {
                tone: 'error',
                duration: 8000,
              });
          }
        },
      );
    }
  }, [cache, key, namespace, pending, records, refreshedAt, scope]);

  useEffect(() => {
    const known = new Map<string, number>();
    for (const [id, { until }] of Object.entries(records ?? {}))
      if (until !== null) known.set(id, until);
    // What this device has just chosen holds before the Station answers.
    for (const [id, { snoozeUntil }] of Object.entries(pending))
      if (snoozeUntil === null) known.delete(id);
      else known.set(id, snoozeUntil);
    return publishSnoozedChats(known);
  }, [pending, records]);

  return useMemo<WorkState['snoozes']>(() => {
    if (!namespace || !records || snapshot === undefined) return;
    const untilFor = (id: string) => {
      const entry = records[id];
      return pending[id]?.expectedRevision === (entry?.revision ?? 0)
        ? pending[id].snoozeUntil
        : entry?.until;
    };
    const change = (
      item: PersonalWork,
      snoozeUntil: number | null,
      facts?: WorkFacts,
    ) => {
      const id = workKey(item, facts, tasks);
      if (!id) return false;
      if (!active.current || !scope.isCurrent()) return true;
      const now = Date.now();
      if (Object.hasOwn(readSnoozes(now, namespace), item.id))
        clearSnooze(item.id, now, namespace);
      if (snoozeUntil || (untilFor(id) ?? 0) > now)
        setPending((current) => ({
          ...current,
          [id]: {
            snoozeUntil,
            snapshot,
            expectedRevision: records[id]?.revision ?? 0,
          },
        }));
      return true;
    };
    return {
      apply(local, items, now, facts) {
        for (const item of items) {
          const id = workKey(item, facts?.get(item.id), tasks);
          if (!id) continue;
          const until = untilFor(id);
          if (until === undefined) continue;
          if (until && until > now) local[item.id] = until;
          else delete local[item.id];
        }
      },
      change,
      keeps: (item, facts) => Boolean(workKey(item, facts, tasks)),
      wasSnoozed(item, facts) {
        const id = workKey(item, facts, tasks);
        return Boolean(id && (pending[id] || records[id]));
      },
      takeOver(items, facts) {
        if (!active.current || !scope.isCurrent()) return;
        const now = Date.now();
        const local = readSnoozes(now, namespace);
        for (const item of items) {
          const kept = Object.hasOwn(local, item.id) ? local[item.id] : 0;
          const id = kept && workKey(item, facts?.get(item.id), tasks);
          if (!id) continue;
          const until = untilFor(id);
          // The later time wins, but nothing woken since is put back.
          if (until === null || (until ?? 0) >= kept)
            clearSnooze(item.id, now, namespace);
          else change(item, kept, facts?.get(item.id));
        }
      },
    };
  }, [records, pending, namespace, scope, snapshot, tasks]);
}

// One migration per authority, irrespective of how many inbox surfaces are mounted.
function useMigrateHidden(
  scope: Scope,
  namespace: string | null,
  key: readonly string[],
  supported: boolean,
) {
  const cache = useQueryClient();
  const version = useSyncExternalStore(
    subscribeInboxDismissals,
    inboxDismissalsVersion,
    inboxDismissalsVersion,
  );
  const migrating = useRef(false);
  useEffect(() => {
    void version;
    if (!supported || migrating.current || !scope.isCurrent()) return;
    const ids = readHostThirdPartyDismissals(namespace);
    if (!ids.length) return;
    migrating.current = true;
    const move = async () => {
      const done: string[] = [];
      for (const id of ids) {
        if (!scope.isCurrent()) return;
        try {
          await setConversationInboxHidden(scope.apiBase, id, true, {
            requestScope: scope,
          });
          done.push(id);
        } catch (error) {
          const refusal = error as { status?: number; code?: string };
          if (
            refusal.status === 404 &&
            refusal.code !== 'feature_preview_disabled'
          )
            done.push(id);
        }
      }
      if (!done.length || !scope.isCurrent()) return;
      void cache.invalidateQueries({ queryKey: key });
      try {
        dropInboxDismissals(done, namespace);
      } catch {
        // A later change retries anything this browser couldn't drop.
      }
    };
    void move().finally(() => {
      migrating.current = false;
    });
  }, [cache, scope, namespace, key, version, supported]);
}
