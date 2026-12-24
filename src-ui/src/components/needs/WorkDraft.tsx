import type { HomeWorkItem } from '../../views/home/home-view-model';
import {
  DraftMarker,
  useHasUnsentComposerDraft,
} from '../chat-dock/ChatDockInboxRows';

/** The chat list's pencil, for a chat with a message not sent yet. */
export function WorkDraft({ item }: { item: HomeWorkItem }) {
  if (!useHasUnsentComposerDraft(item)) return null;
  return (
    <>
      <DraftMarker />
      <span className="sr-only">, unsent draft</span>
    </>
  );
}
