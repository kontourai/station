import {
  isPluginVisibilityForbidden,
  usePluginVisibilityQuery,
} from '@kontourai/station-sdk';
import { useMemo } from 'react';
import {
  useConversationInbox,
  visibleInboxEntries,
} from '../../hooks/useConversationInbox';
import { needsEngineHelp } from './engineHelp';
import { HeldForOwnerNote } from './HeldForOwnerNote';
import { type HeldMessages, QueuedMessages } from './QueuedMessages';
import './ConversationInboxMessages.css';
import { Tag } from '../Tag';

type QueuedMessagesProps = Parameters<typeof QueuedMessages>[0];

/**
 * The one pending-message surface above the composer: this browser's queued
 * follow-ups and the ones Station holds in the conversation's server inbox
 * (#3868), in one list. Nothing renders while neither holds anything, and a
 * background read of the inbox changes nothing on screen unless its answer
 * does.
 */
export function ConversationInboxMessages({
  conversationId,
  conversationActive,
  onResend,
  models,
  chatModel,
  engine,
  ...queue
}: Omit<QueuedMessagesProps, 'held'> & {
  /** Absent for a replay or a conversation Station has not named yet. */
  conversationId?: string;
  /** The conversation is working, so Station may start holding follow-ups. */
  conversationActive?: boolean;
  /** Restore an unknown message for explicit review; false preserves a busy composer. */
  onResend?: (message: string) => boolean;
  models?: HeldMessages['models'];
  chatModel?: string;
}) {
  const inbox = useConversationInbox(conversationId ?? '', {
    active: conversationActive,
  });
  const { entries, queueSteerTarget } = inbox;
  const visible = useMemo(() => visibleInboxEntries(entries), [entries]);
  // Only the host supplies engine actions. Share Settings' operator read
  // while a message needs help and withhold the actions until it succeeds.
  const operator = usePluginVisibilityQuery({
    enabled: Boolean(engine?.open && visible.some(needsEngineHelp)),
  });
  const displayEntries = useMemo(
    () =>
      (entries ?? []).filter(
        (entry) => entry.kind === 'display' && entry.state === 'sent',
      ),
    [entries],
  );
  const { remove, refresh, removing, removalError, lostSightOfEntries } = inbox;
  const held: HeldMessages = {
    entries: visible,
    note: <HeldForOwnerNote entries={visible} />,
    unavailable: lostSightOfEntries,
    reading: Boolean(conversationId) && inbox.availability === 'loading',
    removing,
    removalError,
    onRemove: (key) => {
      void remove(key).catch(() => undefined);
    },
    onRetry: refresh,
    models,
    chatModel,
    ...(inbox.supportsQueueControls
      ? {
          updating: inbox.updating,
          updateError: inbox.updateError,
          onChooseModel: (entry, model, all) => {
            void inbox
              .updateQueue({ kind: 'choose-model', ...entry, model, all })
              .catch(() => undefined);
          },
        }
      : {}),
    ...(queue.nextFirst && inbox.supportsQueueControls
      ? {
          updating: inbox.updating,
          updateError: inbox.updateError,
          resendError: inbox.resendError,
          onSendAgain: (key, previous, message) =>
            inbox.updateQueue({ kind: 'resend', key, previous, message }),
          onEdit: (key, previous, message) =>
            inbox.updateQueue({ kind: 'edit', key, previous, message }),
          onMove: (key, neighbor, direction) => {
            void inbox
              .updateQueue({ kind: 'move', key, neighbor, direction })
              .catch(() => undefined);
          },
          ...(queueSteerTarget
            ? {
                onSteer: (source, message) => {
                  void inbox
                    .updateQueue({
                      kind: 'promote',
                      source,
                      message,
                      expectedTurn: queueSteerTarget,
                    })
                    .catch(() => undefined);
                },
              }
            : {}),
        }
      : {}),
    ...(onResend
      ? {
          onResend: (entry) => {
            if (entry.clientTurnId && onResend(entry.message))
              void remove(entry.clientTurnId).catch(() => undefined);
          },
        }
      : {}),
  };
  return (
    <>
      {displayEntries.length > 0 && (
        <section
          className="conversation-inbox-notes"
          aria-label="Display-only entries"
        >
          {displayEntries.map((entry) => (
            <div
              className="conversation-inbox-note"
              key={entry.clientTurnId ?? `${entry.createdAt}:${entry.message}`}
            >
              <span className="conversation-inbox-note__body">
                {entry.message}
              </span>
              <span className="conversation-inbox-note__kind">
                <Tag>Display only</Tag>
              </span>
            </div>
          ))}
        </section>
      )}
      <QueuedMessages
        {...queue}
        conversationId={conversationId}
        engine={
          operator.isSuccess
            ? engine
            : {
                name: engine?.name,
                available: engine?.available,
                // A pending or unavailable read says nothing about who is here.
                askOwner:
                  !engine?.open || isPluginVisibilityForbidden(operator.error),
              }
        }
        held={held}
      />
    </>
  );
}
