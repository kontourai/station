import { LiveStatusGlyph } from '../status/LiveStatusGlyph';
import type { ChatsMarkKind } from './inbox-toggle-label';

/**
 * The one mark a button that opens the chats wears (`chatsMark`). A full dot:
 * a chat needs the person. The turning ring of a working row: one is working.
 * An empty ring: one has replies not read yet. Only the first that applies,
 * and no number: the bell and the list have those, and the button says all of
 * it in words.
 */
export function ChatsMark({ mark }: { mark: ChatsMarkKind | undefined }) {
  return mark ? (
    <span className="chats-mark" data-mark={mark} aria-hidden="true">
      {mark === 'working' && <LiveStatusGlyph kind="working" />}
    </span>
  ) : null;
}
