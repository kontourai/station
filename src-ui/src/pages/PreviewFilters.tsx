import { Select } from '@kontourai/ui/react';
import { DateField } from '../components/DateField';
import { ErrorState } from '../components/state';
import { notificationCategoryLabel } from '../utils/notificationLabels';
import {
  EMPTY_NOTIFICATION_HISTORY_FILTERS,
  hasNotificationHistoryFilters,
  isNotificationHistoryDateRangeValid,
  type NotificationHistoryFilters,
} from './previewHistoryFilters';
export function PreviewFilters({
  categories,
  projects,
  filters,
  onChange,
}: {
  categories: string[];
  /** The Projects rows belong to, `none` included when a row has none. */
  projects: readonly { slug: string; name: string }[];
  filters: NotificationHistoryFilters;
  onChange: (filters: NotificationHistoryFilters) => void;
}) {
  const active = hasNotificationHistoryFilters(filters);
  const validRange = isNotificationHistoryDateRangeValid(filters);

  return (
    <section
      className="notifications-page__filters"
      aria-label="Filter notifications"
    >
      <div className="notifications-page__filter-row">
        <Select
          aria-label="Project"
          value={filters.project}
          onChange={(event) =>
            onChange({ ...filters, project: event.target.value })
          }
        >
          <option value="">All projects</option>
          {projects.map(({ slug, name }) => (
            <option key={slug} value={slug}>
              {name}
            </option>
          ))}
          {filters.project &&
            !projects.some(({ slug }) => slug === filters.project) && (
              <option value={filters.project}>Selected project</option>
            )}
        </Select>
        <div className="notifications-page__date-filter">
          <label className="notifications-page__date-field">
            <span>From</span>
            <DateField
              className="notifications-page__date-input"
              value={filters.from}
              max={filters.to || undefined}
              aria-invalid={!validRange}
              onChange={(event) =>
                onChange({ ...filters, from: event.currentTarget.value })
              }
            />
          </label>
          <label className="notifications-page__date-field">
            <span>To</span>
            <DateField
              className="notifications-page__date-input"
              value={filters.to}
              min={filters.from || undefined}
              aria-invalid={!validRange}
              onChange={(event) =>
                onChange({ ...filters, to: event.currentTarget.value })
              }
            />
          </label>
        </div>
      </div>
      {(categories.length > 0 || active) && (
        <div className="notifications-page__chip-row">
          {categories.length > 0 && (
            <fieldset className="notifications-page__category-filter">
              <legend className="sr-only">Categories</legend>
              <div className="notifications-page__category-chips">
                {categories.map((category) => {
                  const selected = filters.categories.includes(category);
                  return (
                    <button
                      key={category}
                      type="button"
                      className="notifications-page__category-chip"
                      aria-pressed={selected}
                      onClick={() =>
                        onChange({
                          ...filters,
                          categories: selected
                            ? filters.categories.filter(
                                (value) => value !== category,
                              )
                            : [...filters.categories, category],
                        })
                      }
                    >
                      {notificationCategoryLabel(category)}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}
          {active && (
            <button
              type="button"
              className="notifications-page__reset-filters"
              onClick={() => onChange(EMPTY_NOTIFICATION_HISTORY_FILTERS)}
            >
              Clear filters
            </button>
          )}
        </div>
      )}
      {!validRange && (
        <ErrorState
          variant="compact"
          title="From date must be on or before To date."
        />
      )}
    </section>
  );
}
