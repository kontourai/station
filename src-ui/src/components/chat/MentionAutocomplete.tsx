import {
  type CodingFileEntry,
  type CodingLocation,
  useCodingFileMentionCandidatesQuery,
} from '@kontourai/station-sdk/coding-file-mentions-query';
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { relativeTimeAgoFromIso } from '../../utils/relativeTime';
import { scrollOptionIntoView } from '../AutocompleteSelector';
import { ComposerAnchoredPopup } from '../ComposerAnchoredPopup';
import {
  CHAT_MENTION_INVENTORY_LIMIT,
  type ChatMentionCandidate,
  type ChatMentionScope,
  useChatMentionCandidates,
} from './chatMentionCandidates';
import { CHAT_REFERENCE_GLYPH } from './composer-mentions';
import './MentionAutocomplete.css';

/** File rows when the menu has only files; fewer when chats share it. */
const MAX_FILE_ROWS = 8;
const MAX_SHARED_FILE_ROWS = 5;

const NO_CHATS: ChatMentionCandidate[] = [];

type MentionOption =
  | { kind: 'file'; key: string; entry: CodingFileEntry }
  | {
      kind: 'chat';
      key: string;
      chat: ChatMentionCandidate;
      disabledReason: string | null;
    };

function fileKey(entry: CodingFileEntry): string {
  return `file:${entry.type}:${entry.path}`;
}

function flatten(entries: readonly CodingFileEntry[]): CodingFileEntry[] {
  return entries.flatMap((entry) => [entry, ...flatten(entry.children ?? [])]);
}

/** The host's query normalization: `/` separators, no leading `./`. */
function normalizeQuery(query: string): string {
  return query
    .replaceAll('\\', '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '')
    .toLocaleLowerCase();
}

/**
 * Every row the host ranks for a query holds the query's characters in
 * order, so this keeps a fresh answer unchanged and narrows a held answer
 * (from a shorter query) to rows that can still match while the next lookup
 * is pending.
 */
function holdsInOrder(path: string, needle: string): boolean {
  const haystack = path.replaceAll('\\', '/').toLocaleLowerCase();
  let at = 0;
  for (const char of needle) {
    at = haystack.indexOf(char, at);
    if (at === -1) return false;
    at += 1;
  }
  return true;
}

/**
 * The `@` menu (#6606): one list with a Files group (the chat's Project
 * folder, when it has one) and a Chats group (other chats a message can
 * reference). The composer keeps focus and drives the list through
 * `keyboardController`; the highlighted row is named by
 * `aria-activedescendant`. A chat that cannot be chosen stays in the list,
 * disabled, with its reason as visible text.
 */
export function MentionAutocomplete({
  files,
  chats,
  query,
  listboxId,
  keyboardController,
  onActiveDescendantChange,
  onSelectFile,
  onSelectChat,
  onChatsUnavailable,
  anchorRef,
}: {
  /** The Project and folder file lookups read in; absent without one. */
  files: {
    location: CodingLocation;
    requestScope: ChatMentionScope;
  } | null;
  /** Absent where chat references cannot be written at all. */
  chats: {
    scope: ChatMentionScope;
    activeConversationId?: string;
    /** Why this chat cannot be referenced into the current draft, if so. */
    blockReason: (conversationId: string) => string | null;
  } | null;
  query: string;
  listboxId: string;
  keyboardController: React.MutableRefObject<
    ((key: 'ArrowDown' | 'ArrowUp' | 'Enter') => boolean) | null
  >;
  onActiveDescendantChange: (id: string | undefined) => void;
  onSelectFile: (entry: CodingFileEntry) => void;
  onSelectChat: (chat: ChatMentionCandidate) => void;
  /** This Station never admits chat references (every chat is ineligible). */
  onChatsUnavailable?: () => void;
  /** The composer input; the list opens against its capsule. Without it the
   *  list renders in normal flow where it is mounted. */
  anchorRef?: RefObject<HTMLElement | null>;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const activeIndexRef = useRef(0);
  const pendingNavigationRef = useRef(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const [debouncedQuery, setDebouncedQuery] = useState(query);
  useEffect(() => {
    activeIndexRef.current = 0;
    pendingNavigationRef.current = 0;
    setSelectedKey(null);
    const timer = setTimeout(() => setDebouncedQuery(query), 150);
    return () => clearTimeout(timer);
  }, [query]);
  const querySettling = debouncedQuery !== query;
  const fileQuery = useCodingFileMentionCandidatesQuery(
    files?.location,
    debouncedQuery,
    files?.requestScope,
  );
  const chatState = useChatMentionCandidates({
    scope: chats?.scope,
    query,
    activeConversationId: chats?.activeConversationId,
    enabled: chats !== null,
  });
  const chatsUnavailable = chatState.status === 'unavailable';
  useEffect(() => {
    if (chatsUnavailable) onChatsUnavailable?.();
  }, [chatsUnavailable, onChatsUnavailable]);
  // With files beside them, the Chats group shows once it has a chat or a
  // failure to report. Alone, it also says it is loading or found nothing.
  const showChats =
    chats !== null &&
    !chatsUnavailable &&
    (chatState.status === 'failed' ||
      (chatState.status === 'ready' && chatState.candidates.length > 0) ||
      !files);
  const fileRows = showChats && files ? MAX_SHARED_FILE_ROWS : MAX_FILE_ROWS;
  // While the debounce settles or the next lookup runs, the previous answer
  // stays on screen, narrowed to the current query and marked as updating.
  const filesPending = querySettling || fileQuery.isPlaceholderData === true;
  const fileSuggestions = useMemo(() => {
    if (!files || fileQuery.isError || !fileQuery.data) return [];
    const needle = normalizeQuery(query);
    // The host ranks best first (#6603); keep its order.
    return flatten(fileQuery.data.entries)
      .filter((entry) => !needle || holdsInOrder(entry.path, needle))
      .slice(0, fileRows);
  }, [fileQuery.data, fileQuery.isError, files, fileRows, query]);
  const chatCandidates =
    showChats && chatState.status === 'ready' ? chatState.candidates : NO_CHATS;
  const blockReason = chats?.blockReason;
  const options = useMemo<MentionOption[]>(
    () => [
      ...fileSuggestions.map(
        (entry): MentionOption => ({
          kind: 'file',
          key: fileKey(entry),
          entry,
        }),
      ),
      ...chatCandidates.map(
        (chat): MentionOption => ({
          kind: 'chat',
          key: `chat:${chat.id}`,
          chat,
          disabledReason: chat.eligible
            ? (blockReason?.(chat.id) ?? null)
            : 'Can’t be mentioned on this Station',
        }),
      ),
    ],
    [fileSuggestions, chatCandidates, blockReason],
  );
  const enabledIndexes = useMemo(
    () =>
      options.flatMap((option, index) =>
        option.kind === 'chat' && option.disabledReason ? [] : [index],
      ),
    [options],
  );
  // Arrows pressed before the first results arrived land once they do.
  useEffect(() => {
    if (enabledIndexes.length === 0 || pendingNavigationRef.current === 0)
      return;
    const step = Math.min(
      pendingNavigationRef.current,
      enabledIndexes.length - 1,
    );
    pendingNavigationRef.current = 0;
    const index = enabledIndexes[step]!;
    activeIndexRef.current = index;
    setSelectedKey(options[index]!.key);
  }, [enabledIndexes, options]);
  // The highlight follows its row when the list refreshes; a vanished or
  // disabled row hands it back to the first row that can be chosen.
  const keyedIndex =
    selectedKey === null
      ? -1
      : options.findIndex(
          (option, index) =>
            option.key === selectedKey && enabledIndexes.includes(index),
        );
  const active = keyedIndex === -1 ? (enabledIndexes[0] ?? -1) : keyedIndex;
  activeIndexRef.current = active;
  const activeOptionId =
    active >= 0 ? `${listboxId}-option-${active}` : undefined;
  useEffect(() => {
    onActiveDescendantChange(activeOptionId);
  }, [activeOptionId, onActiveDescendantChange]);
  useEffect(() => {
    if (!activeOptionId) return;
    scrollOptionIntoView(
      panelRef.current,
      document.getElementById(activeOptionId),
    );
  }, [activeOptionId]);
  const select = (option: MentionOption) => {
    if (option.kind === 'file') onSelectFile(option.entry);
    else if (!option.disabledReason) onSelectChat(option.chat);
  };
  const rendersNothing = !files && (chats === null || chatsUnavailable);
  keyboardController.current = (key) => {
    if (rendersNothing) return false;
    if (key === 'Enter') {
      const option = options[activeIndexRef.current];
      if (!option || activeIndexRef.current < 0) return false;
      select(option);
      return true;
    }
    const delta = key === 'ArrowDown' ? 1 : -1;
    if (enabledIndexes.length === 0) {
      pendingNavigationRef.current = Math.max(
        0,
        pendingNavigationRef.current + delta,
      );
      return true;
    }
    const position = Math.max(
      0,
      enabledIndexes.indexOf(activeIndexRef.current),
    );
    const next =
      enabledIndexes[
        Math.max(0, Math.min(position + delta, enabledIndexes.length - 1))
      ]!;
    activeIndexRef.current = next;
    setSelectedKey(options[next]!.key);
    return true;
  };
  useEffect(() => {
    return () => {
      keyboardController.current = null;
      onActiveDescendantChange(undefined);
    };
  }, [keyboardController, onActiveDescendantChange]);

  if (rendersNothing) return null;
  const filesGroupId = `${listboxId}-files`;
  const chatsGroupId = `${listboxId}-chats`;
  // Named by what it can offer, so the name holds while results arrive.
  const label =
    files && chats && !chatsUnavailable
      ? 'Mention a file or chat'
      : files
        ? 'Files and folders'
        : 'Chats';
  const fileLoading = fileQuery.isLoading || filesPending;
  const optionId = (key: string) =>
    `${listboxId}-option-${options.findIndex((option) => option.key === key)}`;

  return (
    <ComposerAnchoredPopup
      composerAnchorRef={anchorRef}
      id={listboxId}
      panelRef={panelRef}
      className="file-mention-picker mention-picker"
      role="listbox"
      label={label}
      // Pressing anywhere in the list (padding, a heading, a status row, the
      // scrollbar) must not move focus out of the composer, which closes it.
      onPointerDown={(event) => event.preventDefault()}
    >
      {files && (
        <fieldset
          aria-labelledby={showChats ? filesGroupId : undefined}
          className="mention-picker__group"
        >
          {showChats && (
            <div
              id={filesGroupId}
              role="presentation"
              className="mention-picker__heading"
            >
              Files
            </div>
          )}
          {fileLoading ? (
            <div className="file-mention-picker__status">Finding files…</div>
          ) : null}
          {fileQuery.isError ? (
            <div className="file-mention-picker__status" role="status">
              Files unavailable
            </div>
          ) : null}
          {!fileLoading &&
          !fileQuery.isError &&
          fileSuggestions.length === 0 ? (
            <div className="file-mention-picker__status">
              {showChats ? 'No matching files' : 'Nothing found'}
            </div>
          ) : null}
          {!fileLoading && !fileQuery.isError && fileQuery.data?.partial ? (
            <div className="file-mention-picker__status" role="status">
              Results are incomplete; refine the path
            </div>
          ) : null}
          {fileSuggestions.map((entry) => {
            const key = fileKey(entry);
            const id = optionId(key);
            return (
              <button
                key={key}
                id={id}
                data-mention-key={key}
                type="button"
                role="option"
                aria-selected={id === activeOptionId}
                className="file-mention-picker__option"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => onSelectFile(entry)}
              >
                <span aria-hidden="true">
                  {entry.type === 'directory' ? '▸' : '·'}
                </span>
                <span>{entry.path}</span>
              </button>
            );
          })}
        </fieldset>
      )}
      {showChats && (
        <fieldset
          aria-labelledby={chatsGroupId}
          className="mention-picker__group"
        >
          <div
            id={chatsGroupId}
            role="presentation"
            className="mention-picker__heading"
          >
            Chats
          </div>
          {chatState.status === 'loading' ? (
            <div className="file-mention-picker__status">Finding chats…</div>
          ) : null}
          {chatState.status === 'failed' ? (
            <div className="file-mention-picker__status" role="status">
              Chats unavailable
            </div>
          ) : null}
          {chatState.status === 'ready' && chatState.candidates.length === 0 ? (
            <div className="file-mention-picker__status">
              {!query.trim()
                ? 'No other chats yet'
                : chatState.searching
                  ? 'Searching chats…'
                  : chatState.windowFull
                    ? `No match in the ${CHAT_MENTION_INVENTORY_LIMIT} most recent chats`
                    : 'No matching chats'}
            </div>
          ) : null}
          {options.map((option) => {
            if (option.kind !== 'chat') return null;
            const { chat, disabledReason } = option;
            const id = optionId(option.key);
            const when = relativeTimeAgoFromIso(chat.updatedAt);
            const detail =
              disabledReason ??
              (chat.excerpt
                ? chat.excerpt
                : [chat.projectSlug, when].filter(Boolean).join(' · '));
            return (
              <button
                key={option.key}
                id={id}
                data-mention-key={option.key}
                type="button"
                role="option"
                aria-selected={id === activeOptionId}
                aria-disabled={disabledReason ? true : undefined}
                className="file-mention-picker__option mention-picker__chat"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => select(option)}
              >
                <span aria-hidden="true">{CHAT_REFERENCE_GLYPH}</span>
                <span className="mention-picker__chat-text">
                  <span className="mention-picker__chat-title">
                    {chat.title}
                  </span>
                  {detail && (
                    <span className="mention-picker__chat-detail">
                      {detail}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </fieldset>
      )}
    </ComposerAnchoredPopup>
  );
}
