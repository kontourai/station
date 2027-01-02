import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { draftAwaitsPerson, sameDraft } from '../../lib/personalDraft';
import { saveWordsSince, wordsSince } from './useRoomDraft';

/** Each text on a line of its own, in the order they were written. */
const inOrder = (...texts: string[]) => texts.filter(Boolean).join('\n');

/**
 * Writing on in a message box while the message before is being sent.
 *
 * The box's own text (`draft`) stays the message on its way, which a refusal
 * or a retry still needs. Meanwhile the box shows `next`; Enter puts that in
 * line. Once the first was sent, the next one goes by itself. If it was not,
 * all of them are back in the box in order, so that none overtakes another.
 *
 * They are saved as they are typed, so a reload keeps them. They then wait for
 * the message before them as well, and go into the box; nothing is sent by
 * itself on a page where nobody pressed Send.
 *
 * The main chat does the same outside React (`hooks/composer-outgoing.ts`).
 * That file is part of Home's first load and must have no second importer.
 */
export function useWritingOn<Along = undefined>({
  writer,
  sending,
  held,
  draft,
  fill,
  send,
}: {
  /** The box's `personalDraftKey`: these words are its writer's only. */
  writer: string | undefined;
  sending: boolean;
  /** `draft` is not settled or not back yet: nothing later may go or show. */
  held: boolean;
  draft: string;
  /** Puts a text into the box, with what was chosen for it. */
  fill(text: string, along?: Along): void;
  /** Sends the box's text. False when it could not even start. */
  send(): boolean;
}) {
  const [next, setNext] = useState(() => wordsSince(writer));
  const [line, setLine] = useState<{ text: string; along: Along }[]>([]);
  const [goOn, setGoOn] = useState(false);
  /** `next` was typed before this page opened. */
  const [fromBefore, setFromBefore] = useState(!!next);
  const [writtenBy, setWrittenBy] = useState(writer);
  /** The key whose saved words are among these, once its writer is known. */
  const [read, setRead] = useState(writer);
  const outcome = useRef<'sent' | 'not-sent'>(undefined);
  /** Everything written since `draft` was sent. */
  const since = inOrder(...line.map(({ text }) => text), next);
  if (writer && writer !== writtenBy) {
    setWrittenBy(writer);
    const mine = !writtenBy || sameDraft(writtenBy, writer);
    const kept = read === writer && mine ? '' : wordsSince(writer);
    if (!mine || kept) {
      setLine([]);
      setNext(inOrder(kept, mine ? since : ''));
      setFromBefore(!!kept);
    }
    if (!draftAwaitsPerson(writer)) setRead(writer);
  }
  useLayoutEffect(() => saveWordsSince(writer, since), [writer, since]);
  const clear = () => {
    setLine([]);
    setNext('');
    setFromBefore(false);
  };
  useLayoutEffect(() => {
    if (sending || held) return;
    const how = outcome.current;
    outcome.current = undefined;
    if (!(how || fromBefore) || !since) return;
    const [first, ...rest] = line;
    if (how === 'sent' && first) {
      fill(first.text, first.along);
      setLine(rest);
      setGoOn(true);
    } else {
      fill(inOrder(how === 'sent' ? '' : draft, since));
      clear();
    }
  });
  const sendFirst = useEffectEvent(() => {
    if (send()) return;
    fill(inOrder(draft, since));
    clear();
  });
  useLayoutEffect(() => {
    if (!goOn) return;
    setGoOn(false);
    sendFirst();
  }, [goOn]);
  return {
    next,
    setNext,
    since,
    /** How many texts wait in line behind the one being sent. */
    waiting: line.length,
    clear,
    putInLine: (along: Along) => {
      if (!next.trim()) return;
      setLine((current) => [...current, { text: next, along }]);
      setNext('');
    },
    /** Says how the send ended, before `sending` turns false. */
    ended: (how: 'sent' | 'not-sent') => {
      outcome.current = how;
    },
  };
}
