import { ArrowLeftGlyph } from '../icons/Glyph';
import { ChatsMark } from './ChatsMark';
import type { ChatsMarkKind } from './inbox-toggle-label';

/**
 * What a phone chat bar's Back to Chats button draws: the arrow, and beside it
 * one mark about the chats behind this one (`chatsBehind`, `ChatsMark`).
 *
 * `status` is all of it in words, read out as the button's description; the
 * caller points `aria-describedby` at `statusId` while there is one.
 */
export function ChatsBackMark({
  mark,
  status,
  statusId,
}: {
  mark: ChatsMarkKind | undefined;
  status: string | undefined;
  statusId: string;
}) {
  return (
    <>
      <span className="chats-back__glyph">
        <ArrowLeftGlyph />
      </span>
      <ChatsMark mark={mark} />
      {status && (
        <span id={statusId} className="sr-only">
          {status}
        </span>
      )}
    </>
  );
}
