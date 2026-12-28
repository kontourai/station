import {
  type MutableRefObject,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { ComposerAnchoredPopup } from './ComposerAnchoredPopup';

export interface AutocompleteItem {
  id: string;
  disabled?: boolean;
  leading?: ReactNode;
  title: string;
  description?: string;
  metadata?: any;
  badge?: string;
  icon?: string;
  isCustomIcon?: boolean;
  isActive?: boolean;
}

export type AutocompleteKey = 'ArrowDown' | 'ArrowUp' | 'Enter' | 'Tab';

/**
 * The input that owns the list forwards its navigation keys here and stops the
 * key when this answers true. The list never listens on the window, so a key
 * meant for another control or for an IME composition is never taken.
 */
export type AutocompleteKeyboardController = (key: AutocompleteKey) => boolean;

interface AutocompleteSelectorProps {
  items: AutocompleteItem[];
  onSelect: (item: AutocompleteItem) => void;
  onClose: () => void;
  emptyMessage?: string;
  maxHeight?: string;
  anchorRef?: RefObject<HTMLElement | null>;
  renderIcon?: (item: AutocompleteItem) => ReactNode;
  /** The listbox's id, for the owning input's `aria-controls`. */
  listboxId?: string;
  keyboardController?: MutableRefObject<AutocompleteKeyboardController | null>;
  /** The highlighted option's id, for the owning input's `aria-activedescendant`. */
  onActiveDescendantChange?: (id: string | undefined) => void;
  /**
   * The highlight returns to the first row when this changes (a new query).
   * Otherwise it stays on the same item while the list refreshes around it.
   */
  resetKey?: unknown;
}

function firstEnabledIndex(items: readonly AutocompleteItem[]): number {
  return items.findIndex((item) => !item.disabled);
}

function resolveActiveIndex(
  items: readonly AutocompleteItem[],
  highlightedId: string | null,
): number {
  if (highlightedId !== null) {
    const index = items.findIndex(
      (item) => item.id === highlightedId && !item.disabled,
    );
    if (index !== -1) return index;
  }
  return firstEnabledIndex(items);
}

/** Scroll the list, never the page, so the highlighted row is visible. */
export function scrollOptionIntoView(
  container: HTMLElement | null,
  option: HTMLElement | null | undefined,
) {
  if (!container || !option) return;
  const top = option.offsetTop;
  const bottom = top + option.offsetHeight;
  if (top < container.scrollTop) container.scrollTop = top;
  else if (bottom > container.scrollTop + container.clientHeight)
    container.scrollTop = bottom - container.clientHeight;
}

export function AutocompleteSelector({
  items,
  onSelect,
  onClose,
  emptyMessage = 'No results found',
  maxHeight,
  anchorRef,
  renderIcon,
  listboxId: providedListboxId,
  keyboardController,
  onActiveDescendantChange,
  resetKey,
}: AutocompleteSelectorProps) {
  const generatedListboxId = useId();
  const listboxId = providedListboxId ?? generatedListboxId;
  const [highlight, setHighlight] = useState<{
    resetKey: unknown;
    id: string | null;
  }>({ resetKey, id: null });
  const highlightedId = Object.is(highlight.resetKey, resetKey)
    ? highlight.id
    : null;
  const activeIndex = resolveActiveIndex(items, highlightedId);
  const activeIndexRef = useRef(activeIndex);
  const itemsRef = useRef(items);
  const resetKeyRef = useRef(resetKey);
  const onSelectRef = useRef(onSelect);
  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  activeIndexRef.current = activeIndex;
  itemsRef.current = items;
  resetKeyRef.current = resetKey;
  onSelectRef.current = onSelect;

  const highlightIndex = useCallback((index: number) => {
    const item = itemsRef.current[index];
    if (!item || item.disabled) return;
    activeIndexRef.current = index;
    setHighlight({ resetKey: resetKeyRef.current, id: item.id });
  }, []);

  const handleKey = useCallback<AutocompleteKeyboardController>(
    (key) => {
      const list = itemsRef.current;
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        const step = key === 'ArrowDown' ? 1 : -1;
        for (
          let next = activeIndexRef.current + step;
          next >= 0 && next < list.length;
          next += step
        ) {
          if (!list[next].disabled) {
            highlightIndex(next);
            break;
          }
        }
        // The list owns the arrows while it is open, even at either end.
        return true;
      }
      const item = list[activeIndexRef.current];
      if (!item || item.disabled) return false;
      onSelectRef.current(item);
      return true;
    },
    [highlightIndex],
  );

  useLayoutEffect(() => {
    if (!keyboardController) return;
    keyboardController.current = handleKey;
    return () => {
      if (keyboardController.current === handleKey)
        keyboardController.current = null;
    };
  }, [keyboardController, handleKey]);

  const activeOptionId =
    activeIndex === -1 ? undefined : `${listboxId}-option-${activeIndex}`;
  useEffect(() => {
    onActiveDescendantChange?.(activeOptionId);
  }, [activeOptionId, onActiveDescendantChange]);
  useEffect(
    () => () => onActiveDescendantChange?.(undefined),
    [onActiveDescendantChange],
  );

  useEffect(() => {
    scrollOptionIntoView(
      containerRef.current,
      itemRefs.current.get(activeIndex),
    );
  }, [activeIndex]);

  if (items.length === 0) {
    return (
      <ComposerAnchoredPopup
        composerAnchorRef={anchorRef}
        onClose={onClose}
        focusOnOpen={false}
        dismissOnOutsidePress={false}
        panelRef={containerRef}
        id={listboxId}
        role="listbox"
        label="Suggestions"
        style={{
          position: 'absolute',
          bottom: '100%',
          left: 0,
          right: 0,
          marginBottom: '8px',
          background: 'var(--bg-secondary)',
          border: '1px solid var(--border-primary)',
          borderRadius: '4px',
          padding: '12px',
          zIndex: 1000,
          boxShadow: '0 -4px 12px rgba(0, 0, 0, 0.1)',
          color: 'var(--text-muted)',
          fontSize: 'var(--st-prose)',
          textAlign: 'center',
        }}
      >
        {emptyMessage}
      </ComposerAnchoredPopup>
    );
  }

  return (
    <ComposerAnchoredPopup
      composerAnchorRef={anchorRef}
      onClose={onClose}
      focusOnOpen={false}
      dismissOnOutsidePress={false}
      id={listboxId}
      role="listbox"
      label="Suggestions"
      panelRef={containerRef}
      style={{
        position: 'absolute',
        bottom: '100%',
        left: 0,
        right: 0,
        marginBottom: '8px',
        background: 'var(--bg-secondary)',
        border: '1px solid var(--border-primary)',
        borderRadius: '4px',
        maxHeight: maxHeight || 'min(300px, 40vh)',
        overflowY: 'auto',
        zIndex: 1000,
        boxShadow: '0 -4px 12px rgba(0, 0, 0, 0.1)',
      }}
    >
      {items.map((item, idx) => (
        <div
          key={item.id}
          id={`${listboxId}-option-${idx}`}
          role="option"
          tabIndex={-1}
          aria-selected={idx === activeIndex}
          aria-disabled={item.disabled || undefined}
          ref={(el) => {
            if (el) itemRefs.current.set(idx, el);
            else itemRefs.current.delete(idx);
          }}
          onMouseDown={(e) => {
            e.preventDefault(); // Prevent blur
            if (!item.disabled) onSelect(item);
          }}
          // Moving over it, not a list that opens under a resting pointer:
          // Enter would run a command nobody chose.
          onMouseMove={() => {
            if (idx !== activeIndex) highlightIndex(idx);
          }}
          style={{
            padding: '10px 12px',
            cursor: item.disabled ? 'not-allowed' : 'pointer',
            opacity: item.disabled ? 0.6 : 1,
            background: idx === activeIndex ? 'var(--bg-hover)' : 'transparent',
            borderBottom:
              idx < items.length - 1
                ? '1px solid var(--border-primary)'
                : 'none',
            borderLeft:
              idx === activeIndex
                ? '3px solid var(--accent-primary, #0066cc)'
                : '3px solid transparent',
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
          }}
        >
          {(item.leading || renderIcon || item.icon) &&
            (item.leading ? (
              item.leading
            ) : renderIcon ? (
              renderIcon(item)
            ) : (
              <div
                style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: '50%',
                  background: 'var(--color-primary)',
                  color: 'var(--bg-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: item.isCustomIcon
                    ? 'var(--st-heading)'
                    : 'var(--st-body)',
                  fontWeight: 600,
                  flexShrink: 0,
                }}
              >
                {item.icon}
              </div>
            ))}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                fontWeight: 600,
                marginBottom: item.description ? '4px' : '0',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <span>{item.title}</span>
              {item.isActive && (
                <span
                  style={{
                    fontSize: 'var(--k-text-sm)',
                    padding: '2px 8px',
                    borderRadius: '12px',
                    background: 'var(--accent-primary)',
                    color: 'white',
                    fontWeight: 500,
                  }}
                >
                  active
                </span>
              )}
              {item.badge && (
                <span
                  style={{
                    fontSize: 'var(--k-text-sm)',
                    padding: '2px 8px',
                    borderRadius: '12px',
                    background: 'var(--accent-primary)',
                    color: 'white',
                    fontWeight: 500,
                  }}
                >
                  {item.badge}
                </span>
              )}
            </div>
            {item.description && (
              <div
                style={{
                  fontSize: 'var(--st-meta)',
                  color: 'var(--text-secondary)',
                }}
              >
                {item.description}
              </div>
            )}
          </div>
        </div>
      ))}
    </ComposerAnchoredPopup>
  );
}

/**
 * The composer's ranking rule. It lives with the list every user of it
 * already loads, so it adds no lazy chunk of its own (a new chunk's name grew
 * the cold Home entry, #6616).
 *
 * One ranking rule for the composer's menus and the lists that search the
 * same catalogs (slash commands, `@` file suggestions, the `/model` picker,
 * skills). A result's place comes from how well the query matches, never from
 * where its source happened to list it, so the best match is always first.
 *
 * Tiers, best first:
 *   0 exact            the whole name is the query
 *   1 prefix           the name starts with the query
 *   2 word boundary    a word inside the name starts with the query
 *   3 contains         the query appears anywhere in the name
 *   4 fuzzy            the query's characters appear in order, starting at a word
 *   5 description      a word in the description starts with the query
 *   6 description text the description contains a query of 3+ characters
 *
 * Aliases rank as names. Descriptions only ever add results below every name
 * match. Ties fall back to the earlier match, the shorter text, the label in
 * code-unit order and finally the input order, so equal input gives equal
 * output.
 */
export type SearchFieldKind = 'name' | 'alias' | 'description';

export interface SearchField {
  text: string | null | undefined;
  kind: SearchFieldKind;
  /** Allow in-order character matches. Defaults to true for names and aliases. */
  fuzzy?: boolean;
}

export const SEARCH_TIER = {
  exact: 0,
  prefix: 1,
  wordBoundary: 2,
  contains: 3,
  fuzzy: 4,
  description: 5,
  descriptionContains: 6,
} as const;

/** Shorter queries match a description only at a word start. */
const MIN_DESCRIPTION_CONTAINS = 3;

export interface SearchMatch {
  tier: number;
  /** Where the match starts (fuzzy: how far it spreads). Lower is better. */
  position: number;
  /** Length of the matched field's text. Shorter is better. */
  length: number;
}

const FIELD_RANK: Record<SearchFieldKind, number> = {
  name: 0,
  alias: 1,
  description: 2,
};

/** Longer texts are not fuzzy-scanned: the result would be noise anyway. */
const MAX_FUZZY_TEXT = 512;

function isWordChar(character: string): boolean {
  return /[\p{L}\p{N}]/u.test(character);
}

function isWordStart(text: string, index: number): boolean {
  if (index <= 0) return true;
  const previous = text[index - 1];
  const current = text[index];
  if (!isWordChar(previous)) return true;
  // camelCase and PascalCase humps: `ChatInputArea` has words at C, I and A.
  return (
    previous === previous.toLowerCase() &&
    previous !== previous.toUpperCase() &&
    current === current.toUpperCase() &&
    current !== current.toLowerCase()
  );
}

function wordBoundaryIndex(
  text: string,
  lower: string,
  needle: string,
  from: number,
): number {
  let index = lower.indexOf(needle, from);
  while (index !== -1) {
    if (isWordStart(text, index)) return index;
    index = lower.indexOf(needle, index + 1);
  }
  return -1;
}

/** The tightest in-order span of `needle` in `lower` that starts at a word. */
function fuzzySpan(text: string, lower: string, needle: string): number {
  if (needle.length < 2 || lower.length > MAX_FUZZY_TEXT) return -1;
  let best = -1;
  for (let start = 0; start < lower.length; start++) {
    if (lower[start] !== needle[0] || !isWordStart(text, start)) continue;
    let cursor = start + 1;
    let matched = 1;
    while (cursor < lower.length && matched < needle.length) {
      if (lower[cursor] === needle[matched]) matched++;
      cursor++;
    }
    if (matched < needle.length) break;
    const span = cursor - start;
    if (best === -1 || span < best) best = span;
  }
  return best;
}

/** How one field matches an already lower-cased, trimmed query, or null. */
export function matchField(
  field: SearchField,
  needle: string,
): SearchMatch | null {
  const text = field.text;
  if (!text || !needle) return null;
  const lower = text.toLowerCase();
  const length = text.length;
  if (field.kind === 'description') {
    const index = wordBoundaryIndex(text, lower, needle, 0);
    if (index !== -1)
      return { tier: SEARCH_TIER.description, position: index, length };
    const contains =
      needle.length >= MIN_DESCRIPTION_CONTAINS ? lower.indexOf(needle) : -1;
    return contains === -1
      ? null
      : { tier: SEARCH_TIER.descriptionContains, position: contains, length };
  }
  if (lower === needle) return { tier: SEARCH_TIER.exact, position: 0, length };
  if (lower.startsWith(needle))
    return { tier: SEARCH_TIER.prefix, position: 0, length };
  const boundary = wordBoundaryIndex(text, lower, needle, 1);
  if (boundary !== -1)
    return { tier: SEARCH_TIER.wordBoundary, position: boundary, length };
  const contains = lower.indexOf(needle);
  if (contains !== -1)
    return { tier: SEARCH_TIER.contains, position: contains, length };
  if (field.fuzzy === false) return null;
  const span = fuzzySpan(text, lower, needle);
  return span === -1
    ? null
    : { tier: SEARCH_TIER.fuzzy, position: span, length };
}

interface RankedEntry<T> {
  item: T;
  index: number;
  label: string;
  match: SearchMatch;
  fieldRank: number;
}

function compareMatches<T>(a: RankedEntry<T>, b: RankedEntry<T>): number {
  return (
    compareFieldMatches(a, b) ||
    (a.label < b.label ? -1 : a.label > b.label ? 1 : 0) ||
    a.index - b.index
  );
}

function compareFieldMatches(
  a: { match: SearchMatch; fieldRank: number },
  b: { match: SearchMatch; fieldRank: number },
): number {
  return (
    a.match.tier - b.match.tier ||
    a.fieldRank - b.fieldRank ||
    a.match.position - b.match.position ||
    a.match.length - b.match.length
  );
}

/** The best match among an item's fields, or null when none matches. */
function bestFieldMatch(
  fields: readonly SearchField[],
  needle: string,
): { match: SearchMatch; fieldRank: number } | null {
  let best: { match: SearchMatch; fieldRank: number } | null = null;
  for (const field of fields) {
    const match = matchField(field, needle);
    if (!match) continue;
    const candidate = { match, fieldRank: FIELD_RANK[field.kind] };
    if (!best || compareFieldMatches(candidate, best) < 0) best = candidate;
  }
  return best;
}

/**
 * The items that match `query`, best first. An empty query keeps every item in
 * its input order.
 */
export function rankSearchResults<T>(
  items: readonly T[],
  query: string,
  fields: (item: T) => readonly SearchField[],
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...items];
  const ranked: RankedEntry<T>[] = [];
  items.forEach((item, index) => {
    const itemFields = fields(item);
    const best = bestFieldMatch(itemFields, needle);
    if (!best) return;
    const label = (
      itemFields.find((field) => field.kind === 'name')?.text ?? ''
    ).toLowerCase();
    ranked.push({ item, index, label, ...best });
  });
  return ranked.sort(compareMatches).map((entry) => entry.item);
}
