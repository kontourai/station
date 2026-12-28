import { useMessageSearchQuery } from '@kontourai/station-sdk';
import { useEffect, useMemo, useState } from 'react';
import { openChatsStore } from '../../contexts/open-chats-store';
import { useIsStationMember } from '../../hooks/useStationPolicyReadOnly';
import type { SessionIconAgent } from '../../utils/sessionDisplay';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import { Button } from '../Button';
import { readFailureRetryable } from '../state';
import type { useInboxScope } from './InboxScopeFilter';
import { savedFileChatOf } from './savedFileChats';
import { namesMatchInboxTerm } from './useFilteredInboxGroups';

const TYPING_PAUSE_MS = 250;
const MESSAGE_ROWS = 20;
/** After an outage: soon at first, then less often. */
const TRY_AGAIN_MS = [5_000, 10_000, 30_000, 60_000] as const;
const NO_AGENTS: readonly SessionIconAgent[] = [];
/** The server's own floor for a search inside messages. */
const SHORTEST_SEARCH = 2;

interface MessageRow {
  key: string;
  title: string;
  excerpt: string;
  open: () => void;
}

/**
 * What a search finds beyond the names in the list: words inside messages,
 * and chats the filter hides. One row per chat; a chat already listed by its
 * name is not listed again.
 */
export function useChatListSearchMore(
  query: string,
  items: HomeWorkItem[],
  scope: ReturnType<typeof useInboxScope>,
  workFacts?: WorkFactsById,
  agents: readonly SessionIconAgent[] = NO_AGENTS,
) {
  const [settled, setSettled] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSettled(query.trim()), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [query]);
  const term = query.trim().toLocaleLowerCase();
  // RD-7: the search inside messages is the owner's.
  const member = useIsStationMember();
  const search = useMessageSearchQuery(settled, {
    enabled: Boolean(term) && !member,
    retry: false,
  });
  // What was found for the text before is right only where it has the new one.
  const answered = settled === query.trim();
  const found = useMemo(
    () =>
      answered
        ? search.data?.matches
        : search.data?.matches.filter(({ excerpt }) =>
            excerpt.toLocaleLowerCase().includes(term),
          ),
    [answered, search.data, term],
  );
  const failed = Boolean(term) && search.isError;
  const { refetch, errorUpdatedAt } = search;
  // A plain no stays one; anything else may be over soon.
  const mayRecover = failed && readFailureRetryable(search.error);
  const attempt = Math.min(search.errorUpdateCount, TRY_AGAIN_MS.length) - 1;
  // It tries again by itself; Retry is only for who won't wait.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new failure sets the next try.
  useEffect(() => {
    if (!mayRecover) return;
    const again = () => void refetch();
    const timer = setTimeout(again, TRY_AGAIN_MS[Math.max(attempt, 0)]);
    window.addEventListener('online', again);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('online', again);
    };
  }, [mayRecover, attempt, errorUpdatedAt, refetch]);
  const { messages, outside } = useMemo(() => {
    const messages: MessageRow[] = [];
    const outside = new Set<string>();
    if (!term) return { messages, outside: 0 };
    const shown = new Set(scope.items);
    const byConversation = new Map(
      items.map((item) => [item.conversationId ?? item.id, item]),
    );
    for (const item of items)
      if (
        !shown.has(item) &&
        namesMatchInboxTerm(item, workFacts?.get(item.id), term)
      )
        outside.add(item.id);
    const seen = new Set<string>();
    for (const match of found ?? []) {
      // A chat on another Station opens from its own row, not from here.
      if (match.sourceInstanceId) continue;
      if (seen.has(match.conversationId)) continue;
      seen.add(match.conversationId);
      const item = byConversation.get(match.conversationId);
      // The index does not always hold the agent; the chat's row does.
      const agentSlug = match.agentSlug ?? item?.agentSlug;
      if (!agentSlug) continue;
      if (!item) {
        if (scope.effectiveValue !== 'all') continue;
      } else if (!shown.has(item)) {
        outside.add(item.id);
        continue;
      } else if (namesMatchInboxTerm(item, workFacts?.get(item.id), term))
        continue;
      if (messages.length < MESSAGE_ROWS)
        messages.push({
          key: match.conversationId,
          title:
            item?.title ??
            `Chat with ${agents.find(({ slug }) => slug === agentSlug)?.name ?? agentSlug}`,
          excerpt: match.excerpt,
          open: () =>
            openChatsStore.focus({
              conversationId: match.conversationId,
              agentSlug,
              projectSlug: match.projectSlug,
              messageId: match.messageId,
            }),
        });
    }
    return { messages, outside: outside.size };
  }, [agents, found, items, scope, term, workFacts]);
  // Not answered yet: nobody can say that nothing matches.
  const searching =
    !member &&
    term.length >= SHORTEST_SEARCH &&
    (!answered || (search.isFetching && !found));
  return {
    messages,
    outside,
    searching,
    /** The search reads Session messages; a chat kept as a file has none there. */
    namesOnly:
      term.length < SHORTEST_SEARCH
        ? undefined
        : member
          ? 'Chats are searched by name only.'
          : items.some((item) => savedFileChatOf(item)?.isFork === false)
            ? 'Older chats are searched by name only.'
            : undefined,
    failed,
    retry: () => void refetch(),
  };
}

export function ChatListSearchMore({
  more: { messages, outside, searching, namesOnly, failed, retry },
  inProject,
  onShowAll,
}: {
  more: ReturnType<typeof useChatListSearchMore>;
  /** The filter is one Project, so what it hides is in the others. */
  inProject: boolean;
  onShowAll: () => void;
}) {
  return (
    <>
      {messages.length > 0 && (
        <section className="chat-dock-inbox__group" aria-label="In messages">
          <h3 className="chat-dock-inbox__group-label">In messages</h3>
          {messages.map((row) => (
            <button
              key={row.key}
              type="button"
              className="chat-list-message chat-dock-inbox__item"
              onClick={row.open}
            >
              <strong>{row.title}</strong>
              <span>{row.excerpt}</span>
            </button>
          ))}
        </section>
      )}
      {/* Always there, so that what it comes to say is read out. */}
      <p className="chat-list-note" role="status">
        {searching ? (
          'Searching inside messages…'
        ) : failed ? (
          <>
            Couldn't search inside messages.
            <Button variant="ghost" size="sm" onClick={retry}>
              Retry
            </Button>
          </>
        ) : null}
      </p>
      {namesOnly && !searching && <p className="chat-list-note">{namesOnly}</p>}
      {outside > 0 && (
        <p className="chat-list-note">
          <button
            type="button"
            className="chat-list-hidden-note"
            onClick={onShowAll}
          >
            {outside} more{' '}
            {inProject ? 'in other Projects' : 'outside this filter'} · Show
          </button>
        </p>
      )}
    </>
  );
}
