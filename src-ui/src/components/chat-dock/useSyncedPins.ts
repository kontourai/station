import {
  type ConversationWorkState,
  setConversationWorkState,
} from '@kontourai/station-sdk/client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  inboxPinKey,
  readInboxPins,
  unpinInboxItem,
} from '../../utils/inbox-pin-store';
import {
  loadPendingPins,
  type PendingPins,
  savePendingPins,
} from '../../utils/pending-chat-pins';
import type { WorkState } from './useConversationWorkState';
import { workKey } from './work-key';

type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

/** A chat just started may take a moment until the Station knows it. */
const UNKNOWN_CHAT_MS = 5 * 60_000;

/**
 * The person's pins, kept on the Station and shown on all their devices. A
 * choice made here shows at once and is sent until the Station has it, also
 * after a reload; of two devices the later choice stands. Pins this browser
 * kept from before are handed over with the time they were made.
 */
export function useSyncedPins(
  scope: Scope,
  namespace: string | null,
  key: readonly string[],
  records: ConversationWorkState['pins'],
  tasks: boolean,
  refreshedAt: number,
): WorkState['pins'] {
  const cache = useQueryClient();
  const [pending, setPending] = useState(() => loadPendingPins(namespace));
  const writing = useRef(new Set<string>());
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (!namespace || !records || !scope.isCurrent()) return;
    savePendingPins(namespace, pending);
    // Each poll or reconnect sends again what has not arrived.
    void refreshedAt;
    if (navigator.onLine === false) return;
    for (const [id, choice] of Object.entries(pending)) {
      if (writing.current.has(id)) continue;
      writing.current.add(id);
      const settle = (done: boolean) => {
        writing.current.delete(id);
        if (!active.current || !scope.isCurrent() || !done) return;
        void cache.invalidateQueries({ queryKey: key });
        setPending((current) => {
          // Chosen again while this was on its way: that one is still to go.
          if (current[id] !== choice) return { ...current };
          const { [id]: _sent, ...rest } = current;
          return rest;
        });
      };
      void setConversationWorkState(
        scope.apiBase,
        id,
        { pinned: choice.pinned, ago: Math.max(0, Date.now() - choice.at) },
        { requestScope: scope },
      ).then(
        () => {
          cache.setQueryData<ConversationWorkState>(key, (current) => {
            if (!current?.pins) return current;
            const { [id]: before, ...pins } = current.pins;
            return {
              ...current,
              pins: choice.pinned
                ? { ...pins, [id]: before ?? choice.at }
                : pins,
            };
          });
          settle(true);
        },
        (error: { status?: number }) =>
          settle(
            error?.status === 404
              ? Date.now() - choice.at > UNKNOWN_CHAT_MS
              : [400, 401, 403, 410].includes(error?.status ?? 0),
          ),
      );
    }
  }, [cache, key, namespace, pending, records, refreshedAt, scope]);

  return useMemo<WorkState['pins']>(() => {
    if (!namespace || !records) return;
    const choose = (id: string, choice: PendingPins[string]) =>
      setPending((current) => ({ ...current, [id]: choice }));
    return {
      apply(local, items, facts) {
        for (const item of items) {
          const id = workKey(item, facts?.get(item.id), tasks);
          if (!id) continue;
          const choice = pending[id];
          const pinnedAt = choice
            ? choice.pinned
              ? (records[id] ?? choice.at)
              : undefined
            : records[id];
          const device = inboxPinKey(item);
          if (pinnedAt !== undefined) local[device] = { pinnedAt };
          else delete local[device];
        }
      },
      change(item, pinned, facts) {
        const id = workKey(item, facts, tasks);
        if (!id) return false;
        if (active.current && scope.isCurrent())
          choose(id, { pinned, at: Date.now() });
        return true;
      },
      takeOver(items, facts) {
        if (!active.current || !scope.isCurrent()) return;
        const local = readInboxPins(namespace);
        for (const item of items) {
          const device = inboxPinKey(item);
          const id =
            Object.hasOwn(local, device) &&
            workKey(item, facts?.get(item.id), tasks);
          if (!id) continue;
          // Saved as pending first, so closing the page here loses nothing.
          const choice = { pinned: true, at: local[device].pinnedAt };
          savePendingPins(namespace, {
            [id]: choice,
            ...loadPendingPins(namespace),
          });
          setPending((current) => ({ [id]: choice, ...current }));
          unpinInboxItem(item, namespace);
        }
      },
    };
  }, [records, pending, namespace, scope, tasks]);
}
