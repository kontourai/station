import type { ConversationReadMessage } from '@kontourai/station-contracts/orchestration';
import type { ConversationReviewItem } from '@kontourai/station-sdk/client';
import {
  activeChatDurableId,
  isTurnInFlight,
} from '../../contexts/active-chats-state';
import { activeChatsStore } from '../../contexts/active-chats-store';

export const selectionLimit = 10;
export function currentConversation(session: string | null) {
  if (!session) return null;
  const chat = activeChatsStore.getChatForExecutionSession(session);
  return activeChatDurableId(session, chat);
}

export function draftTarget(session: string | null) {
  const key =
    session && activeChatsStore.getChatKeyForExecutionSession(session);
  if (!key) return null;
  const chat = activeChatsStore.getChatForExecutionSession(key);
  if (
    !chat ||
    chat.replay ||
    chat.peerChat ||
    chat.peerChatInvalid ||
    chat.stationBindingInvalid
  )
    return null;
  const draft = activeChatsStore.captureComposerDraft(key);
  if (!draft) return null;
  const before = chat.input;
  const id = currentConversation(session);
  return {
    append(text: string) {
      return (
        currentConversation(session) === id &&
        activeChatsStore.getChatKeyForExecutionSession(key) === key &&
        draft.replaceInputIfUnchanged(before ? before + '\n\n' + text : text)
      );
    },
  };
}

export function localHold(id: string) {
  return Object.entries(activeChatsStore.forStation().getSnapshot()).some(
    ([key, chat]) =>
      (activeChatDurableId(key, chat) === id || chat.currentSessionId === id) &&
      (isTurnInFlight(chat) ||
        chat.pendingQueueDispatch ||
        chat.queuedMessages.length ||
        chat.unsentMessages?.length ||
        chat.input.trim() ||
        chat.attachments.length ||
        chat.skillExperienceDraft),
  );
}

// The reference reader recognizes Markdown links even inside quotations.
// Pasted excerpts must never confer a grant or introduce another mention.
function quoted(value: string, limit: number, truncated = false) {
  const text = Array.from(
    value.trim().replaceAll('](', '] (').replaceAll('@', '＠'),
  );
  return (
    text.slice(0, limit).join('') +
    (truncated || text.length > limit ? '…' : '')
  );
}

export function excerpts(messages: ConversationReadMessage[]) {
  return messages
    .filter(
      (m) =>
        (m.role === 'user' || m.role === 'assistant') &&
        m.importedFrom === undefined &&
        m.text.trim(),
    )
    .slice(-6)
    .map(
      (m) =>
        (m.role === 'user' ? 'You' : 'Assistant') +
        ' — ' +
        quoted(m.text, 600, !!m.textTruncated),
    );
}

export function draftText(
  rows: ConversationReviewItem[],
  included: Map<string, string[]>,
) {
  return [
    'From my chats (quoted for context)',
    ...rows.map((row) =>
      [
        quoted(row.title || 'Untitled chat', 160) +
          ' · ' +
          quoted(row.projectSlug || 'No project', 80) +
          ' · ' +
          new Date(row.updatedAt).toLocaleString(),
        ...(included.get(row.id) ?? []),
      ]
        .join('\n')
        .split('\n')
        .map((line) => '> ' + line)
        .join('\n'),
    ),
  ].join('\n\n');
}
