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
          onMouseEnter={() => {
            highlightIndex(idx);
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
