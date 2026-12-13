import { Empty, Skeleton } from '@kontourai/ui/react';
import React, { type ReactNode, useEffect, useState } from 'react';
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
  onSelect: (item: AutoSelectItem<T>) => void;
  onClose: () => void;
  renderIcon?: (item: AutoSelectItem<T>) => ReactNode;
  renderMetadata?: (item: AutoSelectItem<T>) => ReactNode;
  showCancel?: boolean;
}

export function AutoSelectModal<T = any>({
  isOpen,
  title,
  placeholder = 'Search...',
  items,
  loading = false,
  emptyMessage = 'No items found',
  onSelect,
  onClose,
  renderIcon,
  renderMetadata,
  showCancel = false,
}: AutoSelectModalProps<T>) {
  const [search, setSearch] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (isOpen) {
      setSearch('');
      setSelectedIndex(0);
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

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => Math.min(prev + 1, filteredItems.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter' && filteredItems[selectedIndex]) {
      e.preventDefault();
      onSelect(filteredItems[selectedIndex]);
    }
  };

  if (!isOpen) return null;

  return (
    <PackageDialog
      title={title}
      className="auto-select-dialog"
      onClose={onClose}
      footer={
        showCancel && (
          <ActionControl type="button" onClick={onClose} variant="secondary">
            Cancel
          </ActionControl>
        )
      }
      headerContent={
        <input
          type="text"
          aria-label={placeholder || 'Search'}
          placeholder={placeholder}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            // A new query is a new list: the highlight returns to its
            // first row instead of pointing past a shorter list.
            setSelectedIndex(0);
          }}
          onKeyDown={handleKeyDown}
          className="auto-select-modal__search"
        />
      }
    >
      <div className="auto-select-modal__content">
        {loading ? (
          // A non-verbal wait: kit skeleton rows hold the list's shape instead
          // of a bespoke "Loading..." sentence (the SHELL-13 rule). The
          // accessible name carries the wait for screen readers without
          // printing a wait sentence on screen.
          <div
            className="auto-select-modal__loading"
            role="status"
            aria-label="Loading items"
          >
            {Array.from({ length: 4 }, (_, i) => (
              <div className="auto-select-modal__skeleton-row" key={i}>
                <Skeleton
                  variant="circle"
                  className="auto-select-modal__skeleton-icon"
                />
                <span className="auto-select-modal__skeleton-lines">
                  <Skeleton variant="line" />
                  <Skeleton
                    variant="line"
                    className="auto-select-modal__skeleton-line--short"
                  />
                </span>
              </div>
            ))}
          </div>
        ) : filteredItems.length === 0 ? (
          // Two different facts. A source with nothing in it keeps the
          // caller's own message; a search that matched nothing in a source
          // that has items says so and offers the way back.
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
                      setSearch('');
                      setSelectedIndex(0);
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
              onMouseEnter={() => setSelectedIndex(idx)}
              className={`auto-select-modal__item ${idx === selectedIndex ? 'auto-select-modal__item--selected' : ''}`}
            >
              {renderIcon && (
                <div className="auto-select-modal__icon">
                  {renderIcon(item)}
                </div>
              )}

              <div className="auto-select-modal__item-content">
                <div className="auto-select-modal__item-header">
                  <div className="auto-select-modal__item-title">
                    {item.isActive && (
                      <span className="auto-select-modal__active-indicator">
                        ●
                      </span>
                    )}
                    {item.title}
                    {item.badge && (
                      <span className="auto-select-modal__badge">
                        {item.badge}
                      </span>
                    )}
                  </div>
                  {item.timestamp && (
                    <div className="auto-select-modal__timestamp">
                      {item.timestamp}
                    </div>
                  )}
                </div>

                {item.subtitle && (
                  <div className="auto-select-modal__subtitle">
                    {item.subtitle}
                  </div>
                )}
                {item.description && (
                  <div className="auto-select-modal__description">
                    {item.description}
                  </div>
                )}
                {renderMetadata?.(item)}
              </div>
            </button>
          ))
        )}
      </div>
    </PackageDialog>
  );
}
