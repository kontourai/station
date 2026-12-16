import { chatBelongsToStation } from '../../connections/station-state';
import type { ActiveChatsMap } from '../../contexts/active-chats-state';

export function surfaceDraftTarget(
  chats: ActiveChatsMap,
  active: string | null | undefined,
  projectSlug?: string | null,
) {
  if (!active || projectSlug === undefined) return;
  const matches = Object.entries(chats).filter(
    ([id, chat]) =>
      (id === active || chat.conversationId === active) &&
      (chat.projectSlug ?? null) === projectSlug,
  );
  if (matches.length !== 1) return;
  const [id, chat] = matches[0]!;
  if (
    chat.replay ||
    chat.stationConnectionUnavailable ||
    !chatBelongsToStation(chat)
  )
    return;
  return id;
}
