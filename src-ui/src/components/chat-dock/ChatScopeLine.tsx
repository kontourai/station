import { type ReactNode, useState } from 'react';
import { Dialog } from '../Dialog';
import { ArrowDownGlyph } from '../icons/Glyph';
import './ChatScope.css';

export interface ChatScope {
  project: string;
  station?: string;
  agent?: string;
  provider?: string;
  model?: string;
  access?: string;
}

/** A loading header cannot keep a dialog open. A collapsed one already offers Resume. */
export function ChatScopeLine({
  scope,
  children,
  labelOnly,
}: {
  scope: ChatScope;
  children?: ReactNode;
  labelOnly?: boolean;
}) {
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const line = (
    <>
      <bdi className="chat-scope__project">{scope.project}</bdi>
      {!labelOnly && <ArrowDownGlyph />}
      {children}
    </>
  );
  if (labelOnly) return <span className="chat-scope">{line}</span>;
  return (
    <>
      <button
        type="button"
        className="chat-scope"
        aria-label={`Chat scope, ${scope.project}`}
        aria-expanded={!!trigger}
        aria-haspopup="dialog"
        data-dock-drag-passthrough=""
        onClick={(event) => setTrigger(event.currentTarget)}
      >
        {line}
      </button>
      {trigger && (
        <Dialog
          title="Chat scope"
          size="sm"
          open
          closeLabel="Close chat scope"
          returnFocusTarget={trigger}
          onClose={() => setTrigger(null)}
        >
          <dl className="chat-scope-details">
            <dt>Station</dt>
            <dd>{scope.station || 'Unavailable'}</dd>
            <dt>Project</dt>
            <dd>{scope.project}</dd>
            <dt>Agent</dt>
            <dd>{scope.agent || 'Unavailable'}</dd>
            <dt>Provider</dt>
            <dd>{scope.provider || 'Not reported'}</dd>
            <dt>Model</dt>
            <dd>{scope.model || 'Not reported'}</dd>
            <dt>Access</dt>
            <dd>{scope.access || 'Not reported'}</dd>
          </dl>
          <p className="chat-scope-note">
            Station checks access to other chats separately, even with full
            engine access.
          </p>
        </Dialog>
      )}
    </>
  );
}
