import { useConversationInventoryQuery } from '@kontourai/station-sdk';
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { hasOwnChat } from '../../views/home/own-chat';
import type { useHomeViewModel } from '../../views/home/useHomeViewModel';
import { Button } from '../Button';
import { SparkleGlyph } from '../icons/Glyph';
import './StartSuggestion.css';

export type Newcomer = Pick<
  ReturnType<typeof useHomeViewModel>,
  'workItems' | 'workFacts' | 'unreadPending'
>;

/**
 * One job to start with, for somebody who has no chat of their own yet: it
 * stands after the empty box's question, in the look of a chat's suggested
 * next prompt. It fills the box and starts nothing. Tab leads past it, on to
 * the Agent and Start; Right in the empty box takes it, as in a chat.
 */
export function StartSuggestion({
  newcomer: { workItems, workFacts, unreadPending },
  ready,
  place,
  field,
  draft,
}: {
  newcomer: Newcomer;
  /** An agent can start, and the box has nothing else to say. */
  ready: boolean;
  /** Where the chat runs: `project` is a Project's own folder. */
  place: string;
  field: RefObject<HTMLTextAreaElement | null>;
  draft: {
    read: () => string;
    set: (text: string) => void;
    subscribe: (listener: () => void) => () => void;
  };
}) {
  const empty = useSyncExternalStore(
    draft.subscribe,
    () => draft.read() === '',
  );
  // Home's own read of them, without asking again.
  const { data: inventory } = useConversationInventoryQuery({ enabled: false });
  const shown =
    ready &&
    empty &&
    !unreadPending &&
    !hasOwnChat(workItems, inventory, workFacts);
  const text =
    place === 'project'
      ? 'Explain what this project does'
      : 'Plan a small app for this weekend';
  const use = () => {
    flushSync(() => draft.set(text));
    // At the end, so one can go on writing.
    field.current?.focus();
    field.current?.setSelectionRange(text.length, text.length);
  };
  const take = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.key !== 'ArrowRight' ||
      event.shiftKey ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.isComposing
    )
      return;
    event.preventDefault();
    use();
  });
  useEffect(() => {
    const box = field.current;
    if (!shown || !box) return;
    const onKeyDown = (event: KeyboardEvent) => take(event);
    box.addEventListener('keydown', onKeyDown);
    return () => box.removeEventListener('keydown', onKeyDown);
  }, [field, shown]);
  return shown ? (
    <Button
      variant="ghost"
      className="start-suggestion"
      aria-label={`Use suggestion: ${text}`}
      onClick={use}
    >
      <SparkleGlyph />
      <span>
        Try: <span className="start-suggestion__job">{text}</span>
      </span>
    </Button>
  ) : null;
}
