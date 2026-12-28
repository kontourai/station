import type { ReactNode } from 'react';
import {
  InboxContextLine,
  type InboxContextPart,
} from '../notifications/inboxContext';
import './ChatNeeds.css';

/**
 * Everything one chat needs the person for, as one card: the chat once, then
 * each thing with its own words and its own buttons. A chat with one thing has
 * the same frame, only without a head, so a second one that comes or goes
 * leaves an answer that is being typed where it is.
 */
export function ChatNeeds({
  title,
  context,
  compactContext,
  several,
  children,
}: {
  /** The chat's name, as its list has it. */
  title: string;
  context: readonly InboxContextPart[];
  compactContext?: boolean | 'with-station';
  several: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className="chat-needs"
      data-several={several || undefined}
      aria-label={several ? title : undefined}
    >
      {several && (
        <div className="chat-needs__head">
          <span className="chat-needs__title">{title}</span>
          <InboxContextLine parts={context} compact={compactContext} />
        </div>
      )}
      {children}
    </section>
  );
}
