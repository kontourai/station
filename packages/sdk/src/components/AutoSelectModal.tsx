import { Badge, Empty, Input, Skeleton } from '@kontourai/ui/react';
import React, {
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { ActionControl } from './ActionControl';
import './AutoSelectModal.css';
import { PackageDialog } from './PackageDialog';

export interface AutoSelectItem<T = any> {
  id: string;
  title: string;
  subtitle?: string;
  description?: string;
  metadata?: T;
  badge?: string;
  timestamp?: string;
  isActive?: boolean;
}

interface AutoSelectModalProps<T = any> {
  isOpen: boolean;
  title: string;
  placeholder?: string;
  items: AutoSelectItem<T>[];
  loading?: boolean;
  emptyMessage?: string;
  error?: ReactNode;
  onSelect: (item: AutoSelectItem<T>) => void;
  onClose: () => void;
  renderIcon?: (item: AutoSelectItem<T>) => ReactNode;
  renderMetadata?: (item: AutoSelectItem<T>) => ReactNode;
  showCancel?: boolean;
  footer?: ReactNode;
}

export function AutoSelectModal<T = any>({
  isOpen,
  title,
  placeholder = 'Search...',
  items,
  loading = false,
  emptyMessage = 'No items found',
  error,
  onSelect,
  onClose,
  renderIcon,
  renderMetadata,
  showCancel = false,
  footer,
}: AutoSelectModalProps<T>) {
  const searchId = useId();
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string>();
  const selectedRow = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (isOpen) {
      setSearch('');
      setSelectedId(undefined);
    }
  }, [isOpen]);

  // One normalized query serves both matching and which empty state shows, so
  // a search of only spaces is no search: every item matches and the source's
  // own empty message can never stand in for "nothing matches".
  const query = search.trim().toLowerCase();
  const filteredItems = items.filter(
    (item) =>
      item.title.toLowerCase().includes(query) ||
      item.subtitle?.toLowerCase().includes(query) ||
      item.description?.toLowerCase().includes(query),
  );

  const selectedIndex =
    loading || !filteredItems.length
      ? -1
      : Math.max(
          0,
          filteredItems.findIndex((item) => item.id === selectedId),
        );
  const selected = filteredItems[selectedIndex];
  // Pin the first match too, including when the previous item disappears.
  if (!loading && selectedId !== selected?.id) setSelectedId(selected?.id);

  useEffect(() => {
    if (selectedIndex >= 0)
      selectedRow.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedIndex]);

  const hasError = Boolean(error);
  const previousError = useRef(false);
  useEffect(() => {
    if (
      previousError.current &&
      !hasError &&
      document.activeElement === document.body
    ) {
      document.getElementById(searchId)?.focus();
    }
    previousError.current = hasError;
  }, [hasError, searchId]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!selected) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = selectedIndex + (e.key === 'ArrowDown' ? 1 : -1);
      setSelectedId(filteredItems[next]?.id ?? selected.id);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      onSelect(selected);
    }
  };

  if (!isOpen) return null;

  return (
    <PackageDialog
      title={title}
      className="auto-select-dialog"
      onClose={onClose}
      footer={
        footer ??
        (showCancel && (
          <ActionControl type="button" onClick={onClose} variant="secondary">
            Cancel
          </ActionControl>
        ))
      }
      headerContent={
        <Input
          id={searchId}
          type="text"
          aria-label={placeholder || 'Search'}
          placeholder={placeholder}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setSelectedId(undefined);
          }}
          onKeyDown={handleKeyDown}
          className="auto-select__search"
        />
      }
    >
      <div className="auto-select__results">
        {!loading && error}
        {loading ? (
          <div
            className="auto-select__loading"
            role="status"
            aria-label="Loading items"
          >
            {Array.from({ length: 4 }, (_, i) => (
              <div className="auto-select__skeleton-row" key={i}>
                <Skeleton
                  variant="circle"
                  className="auto-select__skeleton-icon"
                />
                <span className="auto-select__skeleton-lines">
                  <Skeleton variant="line" />
                  <Skeleton
                    variant="line"
                    className="auto-select__skeleton-line--short"
                  />
                </span>
              </div>
            ))}
          </div>
        ) : error && !items.length ? null : filteredItems.length === 0 ? (
          <div role="status">
            {items.length > 0 && query ? (
              <Empty
                variant="compact"
                label="Nothing matches this search"
                action={
                  <ActionControl
                    variant="ghost"
                    tone="link"
                    size="sm"
                    onClick={() => {
                      document.getElementById(searchId)?.focus();
                      setSearch('');
                      setSelectedId(undefined);
                    }}
                  >
                    Clear search
                  </ActionControl>
                }
              />
            ) : (
              <Empty variant="compact" label={emptyMessage} />
            )}
          </div>
        ) : (
          filteredItems.map((item, idx) => (
            <button
              type="button"
              key={item.id}
              onClick={() => onSelect(item)}
              ref={idx === selectedIndex ? selectedRow : undefined}
              onMouseMove={() => setSelectedId(item.id)}
              onFocus={() => setSelectedId(item.id)}
              className="auto-select__item"
              data-selected={idx === selectedIndex}
            >
              {renderIcon && (
                <div className="auto-select__icon">{renderIcon(item)}</div>
              )}

              <div className="auto-select__item-content">
                <div className="auto-select__item-header">
                  <div className="auto-select__item-title">
                    {item.isActive && (
                      <span className="auto-select__active-indicator">●</span>
                    )}
                    <span>{item.title}</span>
                    {item.badge && <Badge value={item.badge} />}
                  </div>
                  {item.timestamp && (
                    <div className="auto-select__timestamp">
                      {item.timestamp}
                    </div>
                  )}
                </div>

                {item.subtitle && (
                  <div className="auto-select__subtitle">{item.subtitle}</div>
                )}
                {item.description && (
                  <div className="auto-select__description">
                    {item.description}
                  </div>
                )}
                {renderMetadata && (
                  <div className="auto-select__metadata">
                    {renderMetadata(item)}
                  </div>
                )}
              </div>
            </button>
          ))
        )}
      </div>
    </PackageDialog>
  );
}
