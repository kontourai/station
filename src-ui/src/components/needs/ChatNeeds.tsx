import type { ReactNode } from 'react';
import {
  isPlainLeftClick,
  navigateToAttentionTarget,
} from '../../utils/attentionOpen';
import { ArrowRightGlyph } from '../icons/Glyph';
import {
  InboxContextLine,
  type InboxContextPart,
} from '../notifications/inboxContext';
import './ChatNeeds.css';

/**
 * Everything one chat needs the person for, as one card: the chat once, then
 * each thing with its own words and its own buttons. A chat with one thing is
 * drawn the same way, only without a frame around it, so a second one that
 * comes or goes leaves an answer that is being typed where it is.
 */
export function ChatNeeds({
  title,
  href,
  onOpen,
  context,
  compactContext,
  several,
  children,
}: {
  /** The chat's name, as its list has it; none for what belongs to no chat. */
  title?: string;
  /** Where its name leads. */
  href?: string;
  onOpen?: () => void;
  context: readonly InboxContextPart[];
  compactContext?: boolean | 'with-station';
  several: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className="chat-needs"
      data-several={several || undefined}
      aria-label={title}
    >
      {title && (
        <div className="chat-needs__head">
          {href ? (
            <a
              className="chat-needs__title"
              href={href}
              onClick={(event) => {
                if (!isPlainLeftClick(event)) return;
                event.preventDefault();
                navigateToAttentionTarget(href);
                onOpen?.();
              }}
            >
              {title}
              <ArrowRightGlyph className="chat-needs__arrow" />
            </a>
          ) : (
            <span className="chat-needs__title">{title}</span>
          )}
          <InboxContextLine parts={context} compact={compactContext} />
        </div>
      )}
      {children}
    </section>
  );
}
