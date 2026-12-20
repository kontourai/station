import type { SessionInventoryLiveItem } from '@kontourai/station-basis-pane/session-inventory-view';
import { useCallback, useRef, useSyncExternalStore } from 'react';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { backgroundTasksStore } from '../../contexts/background-tasks-store';
import { selectSessionInventoryLiveNow } from './sessionInventoryLiveProjection';

export type SessionInventoryLiveOverlay = {
  running: readonly ReturnType<typeof selectSessionInventoryLiveNow>[number][];
  pendingApprovalIds: readonly string[];
};
const EMPTY: SessionInventoryLiveOverlay = {
  running: [],
  pendingApprovalIds: [],
};
const floors = new Map<
  string,
  { authorityKey: string; startedAfter: number }
>();

/** Activation-only, captured-session Live projection. No cache or persistence. */
export function useSessionInventoryLive(
  requestScope: { authorityKey: string; isCurrent?: () => boolean } | undefined,
  sessionId: string,
  chatStoreId?: string,
) {
  const cache = useRef<{
    encoded: string;
    value: SessionInventoryLiveOverlay;
    inputs: readonly unknown[];
  } | null>(null);
  const subscribe = useCallback((listener: () => void) => {
    const a = backgroundTasksStore.subscribe(listener);
    const b = activeChatsStore.subscribe(listener);
    return () => {
      a();
      b();
    };
  }, []);
  const snapshot = useCallback(() => {
    if (!requestScope?.isCurrent?.() || !chatStoreId) return EMPTY;
    const floorKey = `${chatStoreId}\u0000${sessionId}`;
    const previousFloor = floors.get(floorKey);
    if (
      !previousFloor ||
      previousFloor.authorityKey !== requestScope.authorityKey
    )
      floors.set(floorKey, {
        authorityKey: requestScope.authorityKey,
        startedAfter: Date.now(),
      });
    const startedAfter = floors.get(floorKey)!.startedAfter;
    const raw = backgroundTasksStore.getSnapshot();
    const chat = activeChatsStore.getSnapshot()[chatStoreId];
    const provider = chat?.backgroundTasks;
    // The chat store notifies on every streamed token, which touches neither
    // the task records nor the settled messages this reads: with the same
    // inputs, the answer is the one already computed.
    const inputs = [
      chatStoreId,
      sessionId,
      requestScope.authorityKey,
      startedAfter,
      raw,
      provider,
      chat?.messages,
    ] as const;
    if (cache.current?.inputs.every((input, index) => input === inputs[index]))
      return cache.current.value;
    const next = selectSessionInventoryLiveNow(raw, sessionId, provider).filter(
      (entry) =>
        entry.startedAt !== undefined && entry.startedAt >= startedAfter,
    );
    const pendingApprovalIds = [
      ...new Set(
        (chat?.messages ?? [])
          .filter((message) => message.sessionId === sessionId)
          .flatMap((message) => message.contentParts ?? [])
          .flatMap((part) =>
            part.needsApproval && part.approvalId ? [part.approvalId] : [],
          ),
      ),
    ];
    const encoded = JSON.stringify([
      next.map((entry) => [entry.id, entry.state]),
      pendingApprovalIds,
    ]);
    if (cache.current?.encoded === encoded) {
      cache.current = { ...cache.current, inputs };
      return cache.current.value;
    }
    const value = { running: next, pendingApprovalIds };
    cache.current = { encoded, value, inputs };
    return value;
  }, [chatStoreId, requestScope, sessionId]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function sessionInventoryLiveItems(
  live: SessionInventoryLiveOverlay,
): readonly SessionInventoryLiveItem[] {
  return [
    ...live.running.map((entry) => ({
      key: entry.id,
      kind: entry.kind === 'tool' ? ('tool' as const) : ('agent' as const),
      label: entry.kind === 'tool' ? 'Running tool' : 'Running delegate',
    })),
    ...live.pendingApprovalIds.map((key) => ({
      key,
      kind: 'approval' as const,
      label: 'Pending request',
    })),
  ];
}
