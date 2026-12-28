import { notificationSessionHref } from '@kontourai/station-contracts/notification';
import { useState } from 'react';
import { Button } from '../Button';
import { unsentChat } from '../notifications/unsent-here';
import type { UnsentMessage } from '../notifications/unsent-messages';
import { NeedMark } from './NeedRow';
import './needs.css';
import type { OutboundStationIdentity } from '../../lib/outboundQueue';
import { showUnsent } from '../../lib/showUnsent';
import { navigateToAttentionTarget } from '../../utils/attentionOpen';
import { formatNotificationTime } from '../../utils/notifications';
import {
  describeStationFailure,
  STATION_FAILURE_UNREACHABLE,
} from '../../utils/stationFailure';

/**
 * A message that never left this device: what it says, and the way to its chat,
 * where it can be sent. With `station` it can also be dealt with here.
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
  const [busy, setBusy] = useState<'send' | 'discard'>();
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
    setBusy(action);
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
      // It is still not sent, so the line goes on beginning with that.
      const { body } = describeStationFailure(error);
      setFailure(
        `Not sent · ${
          action === 'discard'
            ? 'it couldn’t be discarded'
            : body === STATION_FAILURE_UNREACHABLE
              ? 'Station couldn’t be reached'
              : body
        }`,
      );
    } finally {
      setBusy(undefined);
    }
  };
  // Only these words are the sign; the rest of the line says why.
  const [, sign, why] = /^(Not sent)?(.*)$/.exec(failure ?? message.why)!;
  // Where it can't be sent from here, this is the way on, and stands first:
  // the first button is never the one that throws the message away.
  const first = !(station && send);
  const open = (
    <Button
      size="sm"
      className="need-row__do"
      variant={first ? 'secondary' : 'ghost'}
      aria-label={`Open chat: ${message.text}`}
      onClick={openChat}
    >
      Open chat
    </Button>
  );
  return (
    <li className="need-row need-row--unsent">
      {/* The chat list's sign for "Not sent". */}
      <NeedMark kind="failed" />
      <button type="button" className="need-row__text" onClick={openChat}>
        <span className="need-row__title">{message.text}</span>
        <span className="need-row__detail" role="status">
          {sign && <span className="need-row__unsent">{sign}</span>}
          {why}
        </span>
      </button>
      <span className="need-row__time">
        {formatNotificationTime(new Date(message.at).toISOString())}
      </span>
      <span className="need-row__answers">
        {first && open}
        {station && send && (
          <Button
            size="sm"
            className="need-row__do"
            pending={busy === 'send'}
            disabled={busy !== undefined}
            aria-label={`Send now: ${message.text}`}
            onClick={() => void run('send')}
          >
            Send now
          </Button>
        )}
        {station && (
          <Button
            size="sm"
            className="need-row__do"
            variant="ghost"
            pending={busy === 'discard'}
            disabled={busy !== undefined}
            aria-label={`Discard: ${message.text}`}
            onClick={() => void run('discard')}
          >
            Discard
          </Button>
        )}
        {!first && open}
      </span>
    </li>
  );
}
