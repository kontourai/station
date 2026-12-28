import { Count } from '../Count';
import { ArrowLeftGlyph } from '../icons/Glyph';
import { WorkingMark } from '../status/WorkingMark';

/**
 * What a phone chat bar's Back to Chats button draws: the arrow, and beside it
 * one mark about the chats behind this one: a ring that turns while any of them
 * is working, as on their rows, and in it the number of chats with replies not
 * read yet. Its place is kept, so the title never moves. The chat on screen is
 * not counted (`chatsBehind`): its own status is in front of the person.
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
      <BehindMark working={working} unread={unread} />
      {status && (
        <span id={statusId} className="sr-only">
          {status}
        </span>
      )}
    </>
  );
}

/**
 * The one sign for the chats behind a button, on a phone and on a computer: a
 * ring that turns while they work, and in it how many have unread replies.
 */
export function BehindMark({
  working,
  unread,
}: {
  working: number;
  unread: number;
}) {
  return (
    <span className="chats-back__behind" aria-hidden="true">
      <WorkingMark working={working > 0} />
      {/* Two characters at most, so it fits in the ring. Grey: it says what is
          new, not that somebody is needed. */}
      <span className="chats-back__unread">
        {unread > 0 && <Count value={unread > 9 ? '9+' : unread} />}
      </span>
    </span>
  );
}
