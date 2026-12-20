import { Count } from '../Count';
import { ArrowLeftGlyph } from '../icons/Glyph';

/**
 * What a phone chat bar's Back to Chats button draws: the arrow, and beside it
 * one mark about the chats behind this one. The mark is a green dot while any
 * of them is working, the dot the dock's menu puts on a working chat's row,
 * and the number of chats with replies not read yet. The chat on screen is
 * not counted (`chatsBehind`): it has its own status in front of the person.
 *
 * The bars used to wear three marks: a green count of working chats over the
 * arrow, an orange dot for unread replies under it, and on the minimised bar
 * an orange dot on ⋯ for either. None said what it counted, and the working
 * count was usually the chat on screen.
 *
 * `status` is the same facts in words (`chatsBehind`), read out as the
 * button's description; the caller points `aria-describedby` at `statusId`
 * while there is one.
 */
export function ChatsBackMark({
  working,
  unread,
  status,
  statusId,
}: {
  working: number;
  unread: number;
  status: string | undefined;
  statusId: string;
}) {
  return (
    <>
      <span className="chats-back__glyph">
        <ArrowLeftGlyph />
      </span>
      {(working > 0 || unread > 0) && (
        <span className="chats-back__behind" aria-hidden="true">
          {working > 0 && <span className="chat-dock__working-glyph" />}
          {unread > 0 && (
            // Two characters at most, so the count never takes the title's room.
            <Count attention value={unread > 9 ? '9+' : unread} />
          )}
        </span>
      )}
      {status && (
        <span id={statusId} className="sr-only">
          {status}
        </span>
      )}
    </>
  );
}
