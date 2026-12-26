import { LiveStatusGlyph } from './LiveStatusGlyph';

/**
 * That chats work, without a number: the one number on a screen is the bell's.
 * Its place stays the same while none does, so nothing beside it moves. `words`
 * says how many, unless the control around it already does.
 */
export function WorkingMark({
  working,
  words,
}: {
  working: boolean;
  words?: string;
}) {
  return (
    <span
      className="working-mark"
      {...(working && words
        ? { role: 'img', 'aria-label': words, title: words }
        : { 'aria-hidden': true })}
    >
      {working && <LiveStatusGlyph kind="working" />}
    </span>
  );
}
