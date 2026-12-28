import { notificationSessionHref } from '@kontourai/station-contracts/notification';
import { useState } from 'react';
import {
  type AnchoredMenuAction,
  AnchoredMenuActions,
} from '../AnchoredMenuActions';
import { Button } from '../Button';
import { WarningGlyph } from '../icons/Glyph';
import { unsentChat } from '../notifications/unsent-here';
import type { UnsentMessage } from '../notifications/unsent-messages';
import './needs.css';
import type { OutboundStationIdentity } from '../../lib/outboundQueue';
import { showUnsent } from '../../lib/showUnsent';
import { navigateToAttentionTarget } from '../../utils/attentionOpen';
import { formatNotificationTime } from '../../utils/notifications';
import { describeStationFailure } from '../../utils/stationFailure';

/**
 * A message that never left this device: what it says, and the way to its chat,
 * where it can be sent. With `station` its menu can also deal with it here.
 */
export function UnsentRow({
  message,
  station,
  onOpen,
}: {
  message: UnsentMessage;
  station?: OutboundStationIdentity;
  onOpen?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const { id, conversationId, send } = message;
  const openChat = () => {
    const chat = unsentChat(message);
    showUnsent(chat);
    navigateToAttentionTarget(notificationSessionHref({ sessionId: chat }));
    onOpen?.();
  };
  const run = async (action: 'send' | 'discard') => {
    if (busy || !station) return;
    setBusy(true);
    setFailure(undefined);
    try {
      const { outboundDispatch } = await import('../../lib/outboundQueue');
      // The same key goes out again, so it can only arrive once.
      if (action === 'discard')
        await outboundDispatch.discard(id, station, conversationId);
      else if (send === 'held')
        await outboundDispatch.sendHeld(id, station, conversationId);
      else await outboundDispatch.retry(id, station, conversationId);
    } catch (error) {
      setFailure(describeStationFailure(error).body);
    } finally {
      setBusy(false);
    }
  };
  const menu: AnchoredMenuAction[] = [
    ...(send
      ? [
          {
            id: 'send',
            label: 'Send again',
            onSelect: () => void run('send'),
          },
        ]
      : []),
    {
      id: 'discard',
      label: 'Discard message',
      danger: true,
      onSelect: () => void run('discard'),
    },
  ];
  return (
    <li className="need-row">
      <span className="need-row__mark" aria-hidden="true">
        <WarningGlyph />
      </span>
      <button type="button" className="need-row__text" onClick={openChat}>
        <span className="need-row__title">{message.text}</span>
        <span className="need-row__detail" role="status">
          {failure ?? message.why}
        </span>
      </button>
      <span className="need-row__time">
        {formatNotificationTime(new Date(message.at).toISOString())}
      </span>
      {/* Visible on touch as well: Discard is half of this decision. */}
      {station && (
        <span className="need-row__own-menu">
          <AnchoredMenuActions
            items={menu}
            label={`Actions for ${message.text}`}
          />
        </span>
      )}
      <Button
        size="sm"
        className="need-row__do"
        pending={busy}
        aria-label={`Open chat: ${message.text}`}
        onClick={openChat}
      >
        Open chat
      </Button>
    </li>
  );
}
