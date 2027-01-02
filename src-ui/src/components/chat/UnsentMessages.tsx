import { useState, useSyncExternalStore } from 'react';
import { outboundStationIdentity } from '../../connections/station-state';
import type { UnsentMessageRecord } from '../../contexts/active-chats-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { copyToClipboard } from '../../lib/clipboard';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import { recordedDeliveryPort } from '../conversation/DeliveryPort';
import { MessageDeliveryNote } from './message-bubble/MessageDeliveryNote';
import './UnsentMessages.css';

interface UnsentMessagesProps {
  sessionId: string;
  messages: UnsentMessageRecord[];
}

/**
 * The permanently refused follow-ups this chat is still holding for the user
 * (archive#3706). Each row is user-authored text whose queue entry was dropped
 * and whose optimistic bubble was rolled back — this surface is the only
 * durable place it still exists, so every affordance here is about getting the
 * text back out, never about resending it: the refusal was permanent for this
 * conversation, and a Send now would re-offer the exact send that was refused.
 *
 * Rows leave only by the user's own Discard, keyed on the record's `id`.
 */
export function UnsentMessages({ sessionId, messages }: UnsentMessagesProps) {
  const station = useOptionalConversationConnection()?.station;
  const conversationId = useSyncExternalStore(
    activeChatsStore.subscribe,
    () => activeChatsStore.getSnapshot()[sessionId]?.conversationId,
  );
  // Copy feedback is per-row and transient; `id` is the row key (`at` is a
  // timestamp, not an identity — archive#3706).
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const discard = (id: string) => {
    if (station && !station.isCurrent()) return;
    const chat = activeChatsStore.getSnapshot()[sessionId];
    activeChatsStore.updateChat(sessionId, {
      unsentMessages: (chat?.unsentMessages ?? []).filter(
        (record) => record.id !== id,
      ),
    });
    // The same message's durable not-sent copy (keyed alike) goes with it.
    void import('../../lib/outboundQueue')
      .then(({ outboundDispatch }) =>
        station
          ? outboundDispatch.discard(
              id,
              outboundStationIdentity(station),
              conversationId,
            )
          : outboundDispatch.discard(id),
      )
      .catch(() => undefined);
  };

  const copy = async (record: UnsentMessageRecord) => {
    // The row itself keeps showing the full text, so a refused clipboard
    // write costs nothing — and claiming "Copied" here would be false.
    setCopiedId((await copyToClipboard(record.content)) ? record.id : null);
  };

  if (messages.length === 0) return null;
  return (
    <section className="unsent-messages" aria-label="Unsent messages">
      <div className="unsent-messages__list">
        {messages.map((record) => (
          <div className="unsent-message" key={record.id}>
            <div className="unsent-message__body">
              <span className="unsent-message__text">{record.content}</span>
              <MessageDeliveryNote
                variant="inline"
                state="not-sent"
                port={recordedDeliveryPort}
              />
              <span className="unsent-message__reason">{record.reason}</span>
            </div>
            <div className="unsent-message__actions">
              <button
                type="button"
                className="unsent-message__action"
                onClick={() => void copy(record)}
              >
                {copiedId === record.id ? 'Copied' : 'Copy'}
              </button>
              <button
                type="button"
                className="unsent-message__action"
                onClick={() => discard(record.id)}
                aria-label="Discard unsent message"
              >
                Discard
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export default UnsentMessages;
