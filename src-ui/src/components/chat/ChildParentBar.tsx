import { CHAT_INPUT_MAX_CHARS } from '@shared/chat-input-limits';
import { useId, useRef, useState } from 'react';
import { useOnline } from '../../hooks/useOnline';
import { revealChatMessage } from '../../lib/chat-message-link';
import { Button } from '../Button';
import type { AskParent } from '../chat-dock/ChildChatNavigationContext';
import {
  ArrowLeftGlyph,
  CloseGlyph,
  MessageGlyph,
  SendGlyph,
} from '../icons/Glyph';
import './ChildParentBar.css';

export interface ParentActions {
  title: string;
  open: () => void;
  ask?: AskParent;
}

export function ChildParentBar({
  parent,
  name,
  status,
  identity,
  draft,
  disabledReason,
}: {
  parent: ParentActions;
  name: string;
  status: string;
  identity?: string;
  draft?: string;
  disabledReason?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<Awaited<ReturnType<AskParent>>>();
  const request = useRef(false);
  const reasonId = useId();
  const online = useOnline();
  const prefix = 'For “' + name + '”: ';
  const error = !online
    ? 'Offline'
    : feedback?.kind === 'failed'
      ? feedback.reason
      : undefined;
  const showField = parent.ask && expanded;
  const submit = async () => {
    if (request.current || !parent.ask || !text.trim() || !online) return;
    request.current = true;
    setSending(true);
    try {
      const result = await parent.ask(prefix + text);
      setFeedback(result);
      if (result.kind !== 'failed') {
        setText('');
        setExpanded(false);
      }
    } catch {
      setFeedback({
        kind: 'failed',
        reason:
          "Couldn't confirm delivery. Check the parent before sending again.",
      });
    } finally {
      request.current = false;
      setSending(false);
    }
  };
  return (
    <div className="child-parent-bar">
      <div className="child-parent-bar__row">
        <strong>{identity || 'Sub-agent'}</strong>
        <span>{status}</span>
      </div>
      {draft && (
        <details>
          <summary>View draft</summary>
          <p>{draft}</p>
        </details>
      )}
      {showField && (
        <>
          <div className="child-parent-bar__row">
            <strong>To “{parent.title}”</strong>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Close request"
              disabled={sending}
              onClick={() => setExpanded(false)}
            >
              <CloseGlyph />
            </Button>
          </div>
          <label className="child-parent-bar__field">
            <strong>{prefix}</strong>
            <textarea
              aria-label="Message to parent chat"
              aria-describedby={reasonId}
              rows={2}
              maxLength={Math.max(0, CHAT_INPUT_MAX_CHARS - prefix.length)}
              readOnly={sending}
              value={text}
              onChange={(event) => {
                setText(event.currentTarget.value);
                setFeedback(undefined);
              }}
            />
          </label>
          <span id={reasonId}>
            Your message appears in the parent chat. The parent decides whether
            to pass it on.
          </span>
        </>
      )}
      <div className="child-parent-bar__row child-parent-bar__actions">
        <Button variant="secondary" size="sm" onClick={parent.open}>
          <ArrowLeftGlyph />
          Open parent
        </Button>
        {showField ? (
          <Button
            variant="primary"
            size="sm"
            pending={sending}
            disabled={!online || !text.trim() || sending}
            onClick={() => void submit()}
          >
            <SendGlyph />
            Send to parent
          </Button>
        ) : (
          parent.ask && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setExpanded(true);
                setFeedback(undefined);
              }}
            >
              <MessageGlyph />
              Ask through parent
            </Button>
          )
        )}
      </div>
      <div className="child-parent-bar__feedback" role="status">
        {showField ? (
          error
        ) : feedback?.kind === 'sent' ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              parent.open();
              requestAnimationFrame(() =>
                revealChatMessage(feedback.messageId),
              );
            }}
          >
            Sent to “{parent.title}”
          </Button>
        ) : feedback?.kind === 'queued' ? (
          <>Waiting in “{parent.title}”</>
        ) : (
          disabledReason
        )}
      </div>
    </div>
  );
}
