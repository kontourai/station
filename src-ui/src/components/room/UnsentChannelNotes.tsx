import { type ReactNode, useState } from 'react';
import { copyToClipboard } from '../../lib/clipboard';
import type { UnsentChannelMessage } from '../../lib/unsentChannelMessages';
import { Button } from '../Button';
import { useUnsentChannelMessages } from './useUnsentChannelMessages';
import './UnsentChannelNotes.css';

function NotSent({ why }: { why: string }) {
  return (
    <>
      <b>Not sent</b> · {why}
    </>
  );
}

/** Why a channel message is still its author's to decide about. */
export function unsentReason(
  { refused }: UnsentChannelMessage,
  mayWrite: boolean,
): ReactNode {
  // An archived channel takes nothing either, whatever became of the send.
  if (!mayWrite || refused === 'access')
    return <NotSent why="You can’t write here any more" />;
  if (refused === 'other') return <NotSent why="Station didn’t accept it" />;
  return 'Send not confirmed';
}

export function CopyWords({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => void copyToClipboard(text).then(setCopied)}
    >
      {copied ? 'Copied' : 'Copy'}
    </Button>
  );
}

/**
 * The browser's store doesn't take the message, so closing the window loses it.
 * Once it is kept after all the words go, and their place stays: the
 * conversation above doesn't move.
 */
export function OnlyKeptHere({ now, text }: { now: boolean; text: string }) {
  const [shown, setShown] = useState(now);
  if (now && !shown) setShown(true);
  if (!shown) return null;
  return (
    <span className={`only-kept-here${now ? '' : ' only-kept-here--over'}`}>
      <span>Only kept in this window.</span>
      <CopyWords text={text} />
    </span>
  );
}

/**
 * Unsent messages whose channel can't show them: it was deleted, or its author
 * may no longer open it. They can't go out from here, only be copied or dropped.
 */
export function UnsentChannelNotes({
  messages,
  onDiscard,
}: {
  messages: readonly UnsentChannelMessage[];
  onDiscard(kept: UnsentChannelMessage): void;
}) {
  if (!messages.length) return null;
  return (
    <ul className="unsent-channel-notes" aria-label="Messages not sent">
      {messages.map((kept) => (
        <li key={kept.message.intentId}>
          <p className="unsent-channel-notes__where">
            {kept.channelName
              ? `Not sent in #${kept.channelName}`
              : 'Not sent in a channel'}
          </p>
          <p className="unsent-channel-notes__words">{kept.message.text}</p>
          <div className="unsent-channel-notes__buttons">
            <CopyWords text={kept.message.text} />
            <Button variant="ghost" size="sm" onClick={() => onDiscard(kept)}>
              Discard
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** The same for a whole Project that its author can't open any more. */
export function UnsentProjectNotes({
  slug,
  partition,
}: {
  slug: string;
  partition: string | undefined;
}) {
  const { all, drop } = useUnsentChannelMessages({ partition, project: slug });
  return <UnsentChannelNotes messages={all} onDiscard={drop} />;
}
