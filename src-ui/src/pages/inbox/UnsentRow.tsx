import { notificationSessionHref } from '@kontourai/station-contracts/notification';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { WarningGlyph } from '../../components/icons/Glyph';
import {
  RowMenu,
  type RowMenuItem,
} from '../../components/notifications/RowMenu';
import type { UnsentMessage } from '../../components/notifications/unsent-messages';
import type { OutboundStationIdentity } from '../../lib/outboundQueue';
import { navigateToAttentionTarget } from '../../utils/attentionOpen';
import { formatNotificationTime } from '../../utils/notifications';
import { describeStationFailure } from '../../utils/stationFailure';

/** A message that never left: what it says, and to send it or let it go. */
export function UnsentRow({
  message,
  station,
}: {
  message: UnsentMessage;
  station: OutboundStationIdentity;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const { id, conversationId, send } = message;
  const openChat = () =>
    navigateToAttentionTarget(
      notificationSessionHref({
        sessionId: conversationId ?? message.sessionId,
      }),
    );
  const run = async (action: 'send' | 'discard') => {
    if (busy) return;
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
  const menu: RowMenuItem[] = [
    { id: 'open', label: 'Open chat', onSelect: openChat },
    {
      id: 'discard',
      label: 'Discard message',
      danger: true,
      onSelect: () => void run('discard'),
    },
  ];
  return (
    <li className="need-row inbox-page__unsent">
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
      <span className="inbox-page__unsent-menu">
        <RowMenu items={menu} label={`Actions for ${message.text}`} />
      </span>
      <Button
        size="sm"
        className="need-row__do"
        pending={busy}
        aria-label={`${send ? 'Send now' : 'Open'}: ${message.text}`}
        onClick={() => (send ? void run('send') : openChat())}
      >
        {send ? 'Send now' : 'Open'}
      </Button>
    </li>
  );
}
