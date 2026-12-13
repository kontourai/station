import { Select } from '@kontourai/ui/react';
import { useRef } from 'react';
import { Button } from '../../components/Button';
import { FilteredEmpty } from '../../components/state';

interface Filters {
  query: string;
  enabledOnly: boolean;
}

export default function FeaturePreviewFilters({
  filters: { query, enabledOnly },
  onChange,
  count,
  total,
  enabled,
}: {
  filters: Filters;
  onChange: (filters: Filters) => void;
  count: number;
  total: number;
  enabled: number;
}) {
  const search = useRef<HTMLInputElement>(null);
  const clear = () => {
    onChange({ query: '', enabledOnly: false });
    search.current?.focus();
  };

  return (
    <div className="content-stack">
      <div className="filter-toolbar">
        <input
          ref={search}
          type="search"
          className="control control--input"
          aria-label="Search previews"
          placeholder="Search"
          value={query}
          onChange={(event) =>
            onChange({ query: event.target.value, enabledOnly })
          }
        />
        <Select
          aria-label="Preview status"
          value={enabledOnly ? 'enabled' : 'all'}
          onChange={(event) =>
            onChange({ query, enabledOnly: event.target.value === 'enabled' })
          }
        >
          <option value="all">All previews</option>
          <option value="enabled">Enabled only</option>
        </Select>
      </div>
      <div role="status">
        {count === 0 ? (
          <FilteredEmpty
            query={query}
            title={
              enabledOnly ? 'No enabled previews match' : 'No matching previews'
            }
            clearLabel="Clear filters"
            onClear={clear}
          />
        ) : query.trim() || enabledOnly ? (
          <div className="settings__row-controls">
            <span className="settings__field-hint">
              {count} of {total} previews
            </span>
            <Button variant="ghost" tone="link" size="sm" onClick={clear}>
              Clear filters
            </Button>
          </div>
        ) : (
          <p className="settings__field-hint">
            {enabled} of {total} previews enabled
          </p>
        )}
      </div>
    </div>
  );
}
