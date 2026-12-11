import type { TurnDeliveryOutcome } from '@kontourai/station-contracts/orchestration';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Button } from '../components/Button';
import { LAST_MESSAGE_UNCONFIRMED_LABEL } from '../components/chat/deliveryLabels';
import { useOptionalConversationConnection } from '../components/conversation/ConversationConnectionContext';
import { WarningGlyph } from '../components/icons/Glyph';
import { outboundStationIdentity } from '../connections/station-state';
import { activeChatsStore } from '../contexts/active-chats-store';
import { toastStore } from '../contexts/ToastContext';
import type { OutboundDispatchTurn } from '../lib/outboundQueue';
import {
  type MessageDeliveryState,
  messageDeliveryStateFor,
} from '../utils/messageDeliveryState';
import { describeStationFailure } from '../utils/stationFailure';
import type { WorkFacts } from '../views/home/work-facts';
import { useBackgroundStatusReconciliation } from './useBackgroundStatusReconciliation';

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
): (clientTurnId: string) => Promise<TurnDeliveryOutcome | undefined> {
  const connection = useOptionalConversationConnection()?.station;
  return useCallback(
    (clientTurnId: string) =>
      recheckChatMessageDelivery(chatKey, clientTurnId, connection),
    [chatKey, connection],
  );
}

/**
 * `useRecheckMessageDelivery`'s work for a caller that checks messages of
 * several chats at once (an inbox row whose conversation two chats hold).
 */
export async function recheckChatMessageDelivery(
  chatKey: string,
  clientTurnId: string,
  connection?: NonNullable<
    ReturnType<typeof useOptionalConversationConnection>
  >['station'],
): Promise<TurnDeliveryOutcome | undefined> {
  const { recheckOutboundTurn } = await import('../lib/deliveryLookup');
  const chatOwner = activeChatsStore.getSnapshot()[chatKey];
  if (connection && !connection.isCurrent()) return;
  const outcome = connection
    ? await recheckOutboundTurn(clientTurnId, {
        station: outboundStationIdentity(connection),
        requestScope: connection.requestScope,
        conversationId: chatOwner?.conversationId,
      })
    : await recheckOutboundTurn(clientTurnId);
  if (connection && !connection.isCurrent()) return;
  if (outcome) {
    const chat = activeChatsStore.getSnapshot()[chatKey];
    activeChatsStore.updateChat(chatKey, {
      deliveryChecks: {
        ...(chat?.deliveryChecks ?? {}),
        [clientTurnId]: outcome,
      },
      ...(outcome === 'started'
        ? {
            localSendKeys: chat?.localSendKeys?.filter(
              (key) => key !== clientTurnId,
            ),
          }
        : {}),
    });
  }
  return outcome;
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

const OPEN_TO_CHECK = 'Open the chat to check it.';

/** How long after a settling Check its answer is still news. */
const RESULT_FRESH_MS = 15_000;

/**
 * #5398: the inbox row's flag for a conversation that holds a message this
 * device sent whose delivery nothing can confirm. The row keeps the status
 * its ladder gives it (Done, Failed, Idle…) and its lane; this line says the
 * rest. Check asks Station once about the newest unconfirmed messages the
 * row lists (at most `CHECK_LIMIT`), each through the chat that holds it
 * (two chats can hold one conversation), and reports the most serious
 * answer (`inboxCheckResult`); it never resends. The message's own delivery
 * note in the chat has the same Check and the other recovery actions.
 *
 * A Check whose every answer settles its message removes the flag, and with
 * it this line. That answer is then said once more through the shared
 * notifications, which are announced. Only that: a flag that leaves the
 * screen for any other reason (navigation, a filter, a closed dock) says
 * nothing, and neither does an answer that leaves the flag in place.
 *
 * `checkable` is false for a row this Station cannot check from here (a
 * conversation on another Station): the flag says to open the chat instead.
 */
export function UnconfirmedDeliveryFlag({
  turns,
  checkable,
  title,
  id,
  checkTurn,
}: {
  turns: NonNullable<WorkFacts['unconfirmedDelivery']>;
  checkable: boolean;
  checkTurn?: (
    turn: NonNullable<WorkFacts['unconfirmedDelivery']>[number],
  ) => Promise<TurnDeliveryOutcome | undefined>;
  /** The row's title, so each row's Check has its own accessible name. */
  title: string;
  /** The flag text's id, which the row's open button is described by. */
  id: string;
}) {
  const connection = useOptionalConversationConnection()?.station;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const titleRef = useRef(title);
  titleRef.current = title;
  /** The last Check's answer, when every message it asked about settled. */
  const settled = useRef<{ text: string; at: number } | null>(null);
  const flagRef = useRef<HTMLDivElement>(null);
  const checkRef = useRef<HTMLButtonElement>(null);
  /** A press while a Check runs is ignored, so one press is one lookup each. */
  const running = useRef(false);
  /** Check held keyboard focus when its answer settled the message. */
  const focusedAtSettle = useRef(false);
  const checkDeliveries = async () => {
    const { checkInboxDeliveries } = await import('../lib/deliveryLookup');
    return checkInboxDeliveries(
      turns,
      checkTurn ??
        ((turn) =>
          recheckChatMessageDelivery(
            turn.chatSessionId,
            turn.clientTurnId,
            connection,
          )),
    );
  };
  useEffect(() => {
    // The row outlives its flag; it takes focus back when the flag goes.
    const row = flagRef.current?.closest('.inbox-row');
    return () => {
      const answer = settled.current;
      if (!answer || Date.now() - answer.at >= RESULT_FRESH_MS) return;
      toastStore.show(
        `${titleRef.current.replace(/[.!?]+$/, '')}: ${answer.text}`,
      );
      if (
        focusedAtSettle.current &&
        row?.isConnected &&
        (!document.activeElement || document.activeElement === document.body)
      )
        row.querySelector<HTMLButtonElement>('.inbox-row__open')?.focus();
    };
  }, []);
  useBackgroundStatusReconciliation({
    active: checkable && turns.length > 0,
    resetKey: turns.map((turn) => turn.clientTurnId).join(','),
    initialDelayMs: 2_500,
    intervalsMs: [4_000, 8_000],
    check: async () => {
      if (running.current) return 'pending';
      running.current = true;
      try {
        return (await checkDeliveries()).settled ? 'settled' : 'pending';
      } finally {
        running.current = false;
      }
    },
  });
  const run = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setResult(null);
    settled.current = null;
    try {
      const result = await checkDeliveries();
      const text = result.describe();
      setResult(text);
      if (text && result.settled) {
        settled.current = { text, at: Date.now() };
        focusedAtSettle.current = document.activeElement === checkRef.current;
      }
    } catch (error) {
      // The same translation the message's own Check uses.
      setResult(describeStationFailure(error).body);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return (
    <div
      ref={flagRef}
      className="inbox-row__flag"
      data-testid="inbox-row-unconfirmed-flag"
    >
      <WarningGlyph className="inbox-row__flag-glyph" />
      <span id={id} className="inbox-row__flag-text">
        {LAST_MESSAGE_UNCONFIRMED_LABEL}
        {checkable ? '' : `. ${OPEN_TO_CHECK}`}
      </span>
      {checkable && (
        // Never `disabled` while it runs: a disabled button drops keyboard
        // focus to the page, and the next Tab would start from the top.
        <Button
          ref={checkRef}
          variant="ghost"
          tone="link"
          className="inbox-row__flag-action"
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          aria-label={`Check delivery in ${title}`}
          onClick={() => void run()}
        >
          Check
        </Button>
      )}
      <span className="inbox-row__flag-result" role="status">
        {result}
      </span>
    </div>
  );
}
