import {
  type ReactNode,
  type RefObject,
  useEffect,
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

interface AutocompleteSelectorProps {
  items: AutocompleteItem[];
  onSelect: (item: AutocompleteItem) => void;
  onClose: () => void;
  emptyMessage?: string;
  maxHeight?: string;
  anchorRef?: RefObject<HTMLElement | null>;
  renderIcon?: (item: AutocompleteItem) => ReactNode;
}

export function AutocompleteSelector({
  items,
  onSelect,
  onClose,
  emptyMessage = 'No results found',
  maxHeight,
  anchorRef,
  renderIcon,
}: AutocompleteSelectorProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const selectedIndexRef = useRef(0);
  const itemsRef = useRef<AutocompleteItem[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  selectedIndexRef.current = selectedIndex;
  itemsRef.current = items;

  // Reset selection when items change
  useEffect(() => {
    setSelectedIndex(items.findIndex((item) => !item.disabled));
  }, [items]);

  // Scroll selected item into view
  useEffect(() => {
    const selectedElement = itemRefs.current.get(selectedIndex);
    if (selectedElement && containerRef.current) {
      const container = containerRef.current;
      const elementTop = selectedElement.offsetTop;
      const elementBottom = elementTop + selectedElement.offsetHeight;
      const containerScrollTop = container.scrollTop;
      const containerHeight = container.clientHeight;

      // Scroll up if element is above visible area
      if (elementTop < containerScrollTop) {
        container.scrollTop = elementTop;
      }
      // Scroll down if element is below visible area
      else if (elementBottom > containerScrollTop + containerHeight) {
        container.scrollTop = elementBottom - containerHeight;
      }
    }
  }, [selectedIndex]);

  // Keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        setSelectedIndex((prev) => {
          for (let next = prev + 1; next < itemsRef.current.length; next++) {
            if (!itemsRef.current[next].disabled) return next;
          }
          return prev;
        });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setSelectedIndex((prev) => {
          for (let next = prev - 1; next >= 0; next--) {
            if (!itemsRef.current[next].disabled) return next;
          }
          return prev;
        });
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        const item = itemsRef.current[selectedIndexRef.current];
        if (item && !item.disabled) {
          e.preventDefault();
          e.stopPropagation();
          onSelect(item);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onSelect]);

  if (items.length === 0) {
    return (
      <ComposerAnchoredPopup
        composerAnchorRef={anchorRef}
        onClose={onClose}
        focusOnOpen={false}
        dismissOnOutsidePress={false}
        panelRef={containerRef}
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
          role="option"
          tabIndex={-1}
          aria-selected={idx === selectedIndex}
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
            if (!item.disabled) setSelectedIndex(idx);
          }}
          style={{
            padding: '10px 12px',
            cursor: item.disabled ? 'not-allowed' : 'pointer',
            opacity: item.disabled ? 0.6 : 1,
            background:
              idx === selectedIndex ? 'var(--bg-hover)' : 'transparent',
            borderBottom:
              idx < items.length - 1
                ? '1px solid var(--border-primary)'
                : 'none',
            borderLeft:
              idx === selectedIndex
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
