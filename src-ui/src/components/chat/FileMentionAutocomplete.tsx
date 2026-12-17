import {
  type CodingFileEntry,
  type CodingLocation,
  useCodingFileMentionCandidatesQuery,
} from '@kontourai/station-sdk/coding-file-mentions-query';
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { ComposerAnchoredPopup } from '../ComposerAnchoredPopup';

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

export function FileMentionAutocomplete({
  location,
  requestScope,
  query,
  listboxId,
  keyboardController,
  onActiveDescendantChange,
  onSelect,
  anchorRef,
}: {
  /** The Project and folder the lookup reads in (#2412). */
  location: CodingLocation;
  requestScope: {
    apiBase: string;
    authorityKey: string;
    isCurrent: () => boolean;
  };
  query: string;
  listboxId: string;
  keyboardController: React.MutableRefObject<
    ((key: 'ArrowDown' | 'ArrowUp' | 'Enter') => boolean) | null
  >;
  onActiveDescendantChange: (id: string | undefined) => void;
  onSelect: (entry: CodingFileEntry) => void;
  /** The composer input; the list opens against its capsule. Without it the
   *  list renders in normal flow where it is mounted. */
  anchorRef?: RefObject<HTMLElement | null>;
}) {
  const [selected, setSelected] = useState(0);
  const selectedRef = useRef(0);
  const pendingNavigationRef = useRef(0);
  const [debouncedQuery, setDebouncedQuery] = useState(query);
  useEffect(() => {
    selectedRef.current = 0;
    pendingNavigationRef.current = 0;
    setSelected(0);
    const timer = setTimeout(() => setDebouncedQuery(query), 150);
    return () => clearTimeout(timer);
  }, [query]);
  const querySettling = debouncedQuery !== query;
  const { data, isLoading, isError, isPlaceholderData } =
    useCodingFileMentionCandidatesQuery(location, debouncedQuery, requestScope);
  // While the debounce settles or the next lookup runs, the previous answer
  // stays on screen, narrowed to the current query and marked as updating.
  const pending = querySettling || isPlaceholderData === true;
  const suggestions = useMemo(() => {
    if (isError || !data) return [];
    const needle = normalizeQuery(query);
    // The host ranks best first (#6603); keep its order.
    return flatten(data.entries)
      .filter((entry) => !needle || holdsInOrder(entry.path, needle))
      .slice(0, 8);
  }, [data, isError, query]);
  useEffect(() => {
    if (suggestions.length === 0 || pendingNavigationRef.current === 0) return;
    selectedRef.current = Math.max(
      0,
      Math.min(pendingNavigationRef.current, suggestions.length - 1),
    );
    pendingNavigationRef.current = 0;
    setSelected(selectedRef.current);
  }, [suggestions]);
  const active = Math.min(selected, Math.max(0, suggestions.length - 1));
  const activeOptionId = suggestions.length
    ? `${listboxId}-option-${active}`
    : undefined;
  useEffect(() => {
    onActiveDescendantChange(activeOptionId);
  }, [activeOptionId, onActiveDescendantChange]);
  keyboardController.current = (key) => {
    if (key === 'Enter') {
      if (suggestions[selectedRef.current]) {
        onSelect(suggestions[selectedRef.current]);
        return true;
      }
      return false;
    }
    const delta = key === 'ArrowDown' ? 1 : -1;
    if (suggestions.length === 0) {
      pendingNavigationRef.current = Math.max(
        0,
        pendingNavigationRef.current + delta,
      );
      return true;
    }
    selectedRef.current = Math.max(
      0,
      Math.min(selectedRef.current + delta, suggestions.length - 1),
    );
    setSelected(selectedRef.current);
    return true;
  };
  useEffect(() => {
    return () => {
      keyboardController.current = null;
      onActiveDescendantChange(undefined);
    };
  }, [keyboardController, onActiveDescendantChange]);

  return (
    <ComposerAnchoredPopup
      composerAnchorRef={anchorRef}
      id={listboxId}
      className="file-mention-picker"
      role="listbox"
      label="Files and folders"
      // Pressing anywhere in the list (padding, a status row, the scrollbar)
      // must not move focus out of the composer, which closes the list.
      onPointerDown={(event) => event.preventDefault()}
    >
      {isLoading || pending ? (
        <div className="file-mention-picker__status">Finding files…</div>
      ) : null}
      {isError ? (
        <div className="file-mention-picker__status" role="status">
          Files unavailable
        </div>
      ) : null}
      {!isLoading && !pending && !isError && suggestions.length === 0 ? (
        <div className="file-mention-picker__status">Nothing found</div>
      ) : null}
      {!isLoading && !pending && !isError && data?.partial ? (
        <div className="file-mention-picker__status" role="status">
          Results are incomplete; refine the path
        </div>
      ) : null}
      {suggestions.map((entry, index) => (
        <button
          key={`${entry.type}:${entry.path}`}
          id={`${listboxId}-option-${index}`}
          data-mention-key={`${entry.type}:${entry.path}`}
          type="button"
          role="option"
          aria-selected={index === active}
          className="file-mention-picker__option"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onSelect(entry)}
        >
          <span aria-hidden="true">
            {entry.type === 'directory' ? '▸' : '·'}
          </span>
          <span>{entry.path}</span>
        </button>
      ))}
    </ComposerAnchoredPopup>
  );
}
