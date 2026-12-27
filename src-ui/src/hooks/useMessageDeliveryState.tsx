import type { TurnDeliveryOutcome } from '@kontourai/station-contracts/orchestration';
import { useCallback, useSyncExternalStore } from 'react';
import { useOptionalConversationConnection } from '../components/conversation/ConversationConnectionContext';
import type { StationConnection } from '../connections/station-connection';
import { activeChatsStore } from '../contexts/active-chats-store';
import type { OutboundDispatchTurn } from '../lib/outboundQueue';
import {
  type MessageDeliveryState,
  messageDeliveryStateFor,
} from '../utils/messageDeliveryState';

/**
 * One transcript message's delivery state, kept current with its chat. The
 * render seam for a bubble: `useMessageDeliveryState(chatKey, message)`.
 *
 * Reads the chat store directly rather than through `ActiveChatsProvider`:
 * a bubble renders on surfaces (and in tests) without that provider, and a
 * chat the store does not hold simply has no delivery facts. The selected
 * value is a string, so a store update that leaves it unchanged re-renders
 * nothing.
 */
export function useMessageDeliveryState(
  chatKey: string,
  message: { role: string; clientId?: string; turnId?: string },
): MessageDeliveryState | undefined {
  const { role, clientId, turnId } = message;
  const select = () =>
    role === 'user'
      ? messageDeliveryStateFor(activeChatsStore.getSnapshot()[chatKey], {
          role,
          clientId,
          turnId,
        })
      : undefined;
  return useSyncExternalStore(activeChatsStore.subscribe, select, select);
}

/**
 * The user's path out of `unconfirmed`: ask Station again about one
 * message's key. Applies the answer to the message's outbox row and to the
 * chat's record for its bubble; never resends (a message Station never
 * received becomes not sent, retried with the same key by the user).
 */
export function useRecheckMessageDelivery(
  chatKey: string,
): (
  clientTurnId: string,
  byItself?: boolean,
) => Promise<TurnDeliveryOutcome | undefined> {
  const connection = useOptionalConversationConnection()?.station;
  return useCallback(
    (clientTurnId: string, byItself?: boolean) =>
      recheckChatMessageDelivery(chatKey, clientTurnId, connection, byItself),
    [chatKey, connection],
  );
}

export async function recheckChatMessageDelivery(
  chatKey: string,
  clientTurnId: string,
  connection?: StationConnection,
  byItself?: boolean,
): Promise<TurnDeliveryOutcome | undefined> {
  const { recheckChatMessageDelivery: recheck } = await import(
    '../lib/chatDeliveryRecheck'
  );
  return recheck(chatKey, clientTurnId, connection, byItself);
}

/**
 * The durable outbound queue projected as a React external store.
 *
 * `outboundDispatch` already publishes every durable transition through
 * `subscribe`, so a consumer that wants the current queue does not need to
 * poll IndexedDB — it needs to read a cached projection and be told when that
 * projection changed. This module is the cache and nothing else.
 *
 * This module holds only what `useSyncExternalStore` needs synchronously. The reading half — the subscription, the IndexedDB read and
 * its serialization — is `lib/outboundQueueSnapshotSource`, loaded on the
 * first subscription.
 *
 * `getSnapshot` must return a referentially stable value between
 * notifications or React re-renders forever, so the cached object is replaced
 * only when a read settles, never minted per call.
 */
interface OutboundQueueSnapshot {
  /**
   * `pending` until the first read settles — the consumer cannot yet claim
   * the queue is empty. `error` means the read failed and `turns` is the last
   * value that was actually observed, never an invented empty queue.
   */
  status: 'pending' | 'ready' | 'error';
  turns: readonly OutboundDispatchTurn[];
}

const PENDING: OutboundQueueSnapshot = { status: 'pending', turns: [] };

let cached: OutboundQueueSnapshot = PENDING;
const listeners = new Set<() => void>();

const source = () => import('../lib/outboundQueueSnapshotSource');

/** Called by the source once a read settles. */
export function publishOutboundQueueSnapshot(
  next: OutboundQueueSnapshot,
): void {
  cached = next;
  for (const listener of listeners) listener();
}

export function getOutboundQueueSnapshot(): OutboundQueueSnapshot {
  return cached;
}

function subscribeOutboundQueueSnapshot(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    void source().then((module) => module.attachOutboundQueueSource());
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      void source().then((module) => module.detachOutboundQueueSource());
    }
  };
}

function noSubscription(): () => void {
  return () => {};
}

function readPending(): OutboundQueueSnapshot {
  return PENDING;
}

/**
 * `enabled: false` never opens the queue: no dynamic import, no IndexedDB
 * read, no cross-tab channel. The projection stays `pending`, which is what a
 * disabled React Query reported, so a consumer gating on "not yet known"
 * behaves as it did. Both branches are module constants, so flipping the flag
 * re-subscribes and nothing else does.
 */
export function useOutboundQueueSnapshot(
  enabled = true,
): OutboundQueueSnapshot {
  const read = enabled ? getOutboundQueueSnapshot : readPending;
  return useSyncExternalStore(
    enabled ? subscribeOutboundQueueSnapshot : noSubscription,
    read,
    read,
  );
}
