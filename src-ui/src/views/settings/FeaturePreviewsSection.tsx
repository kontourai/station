import {
  useFeaturePreviewsQuery,
  useUpdateFeaturePreviewMutation,
} from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { useRef, useState } from 'react';
import { Button } from '../../components/Button';
import {
  Empty,
  ErrorState,
  FilteredEmpty,
  HeldReadNote,
  SkeletonList,
} from '../../components/state';
import { Toggle } from '../../components/Toggle';
import { WriteOutcome } from '../../components/WriteOutcome';
import {
  useConfirmedWrite,
  type WriteState,
} from '../../hooks/useConfirmedWrite';
import { COORDINATOR_PRODUCT_NAME } from '../../lib/productNames';
import { describeStationFailure } from '../../utils/stationFailure';
import { SettingsPageRow as PageRow } from './SettingsPageRow';
import { SettingsSection } from './SettingsSection';

/**
 * One preview's row, its switch and the truth about its save. A save that
 * timed out may have landed, so the Station's own setting is read again
 * before anything says otherwise. A read that merely lacks the change
 * proves nothing (it can be stale), so it stays Couldn't confirm; only a
 * read that shows the setting this switch asked for confirms it. Saved shows
 * only while the switch itself shows the saved value.
 */
function PreviewRow({
  preview,
  title,
  matches,
  readPreviews,
}: {
  preview: {
    id: string;
    label: string;
    description: string;
    enabled: boolean;
  };
  title: string;
  matches: boolean;
  readPreviews: () => Promise<{
    isError: boolean;
    data?: ReadonlyArray<{ id: string; enabled: boolean }>;
  }>;
}) {
  const update = useUpdateFeaturePreviewMutation();
  const wasEnabled = useRef(preview.enabled);
  const wanted = useRef(preview.enabled);
  const save = useConfirmedWrite<boolean, unknown>({
    write: (enabled) => {
      wasEnabled.current = preview.enabled;
      wanted.current = enabled;
      return new Promise<unknown>((resolve, reject) =>
        update.mutate(
          { id: preview.id, enabled },
          { onSuccess: resolve, onError: reject },
        ),
      );
    },
    readBack: async (enabled) => {
      const answer = await readPreviews();
      const found = answer.data?.find((row) => row.id === preview.id);
      if (answer.isError || !found) return 'unknown';
      // This switch was flipped to change the setting, so the setting being
      // as asked for, when it was not before, is this write's own effect.
      return found.enabled === enabled && wasEnabled.current !== enabled
        ? 'applied'
        : 'absent';
    },
  });
  const { state } = save;
  // Saved only once the switch shows the saved value; until then Station is
  // still reading it back.
  const shown: WriteState =
    state.kind === 'saved' && preview.enabled !== wanted.current
      ? { kind: 'checking' }
      : state;
  // Keep an in-flight write and its outcome visible when the refreshed
  // catalog drops this switch from the enabled list.
  if (!matches && shown.kind === 'idle') return null;
  return (
    <PageRow
      title={title}
      description={preview.description}
      outcome={
        shown.kind === 'idle' ? undefined : (
          <WriteOutcome
            state={shown}
            onCheck={() => void save.check()}
            onRetry={() => void save.retry()}
          />
        )
      }
      control={
        <Toggle
          checked={preview.enabled}
          disabled={save.pending}
          label={`Enable ${preview.label}`}
          onChange={(enabled) => void save.run(enabled)}
        />
      }
    />
  );
}

export function FeaturePreviewsSection() {
  const previews = useFeaturePreviewsQuery();
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [enabledOnly, setEnabledOnly] = useState(false);
  const catalog = previews.data ?? [];
  const showFilters = catalog.some(
    ({ id, enabled }) => id === 'settings-overview' && enabled,
  );
  const needle = query.trim().toLowerCase();
  const rows = catalog.map((preview) => {
    const title =
      preview.id === 'coordinator-session'
        ? `${preview.label} (${COORDINATOR_PRODUCT_NAME})`
        : preview.label;
    const matches =
      !showFilters ||
      ((!enabledOnly || preview.enabled) &&
        `${title} ${preview.description}`.toLowerCase().includes(needle));
    return { preview, title, matches };
  });
  const count = rows.filter((row) => row.matches).length;
  const clear = () => {
    setQuery('');
    setEnabledOnly(false);
    search.current?.focus();
  };

  return (
    <SettingsSection
      icon="⚗"
      title="Feature previews"
      id="section-feature-previews"
    >
      {/* The catalog-completeness gate keys off data-catalog-id; the rows
          themselves are per-preview and server-derived, so the one catalog
          entry sits on the section body in every state.

          `id`/`tabIndex` are what `PageRow` gives every other catalog entry,
          and `?highlight=` is a live pattern (CoreUpdateLaunchCheck,
          views/task-experiences.ts) that resolves through
          `document.getElementById(<catalog id>)` and silently does nothing
          when the element is absent — this was the only entry not going
          through `PageRow`, so its highlight link went nowhere. */}
      <div
        id="feature-previews"
        data-catalog-id="feature-previews"
        tabIndex={-1}
      >
        {showFilters ? (
          <div className="content-stack">
            <div className="filter-toolbar">
              <input
                ref={search}
                type="search"
                className="control control--input"
                aria-label="Search previews"
                placeholder="Search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <Select
                aria-label="Preview status"
                value={enabledOnly ? 'enabled' : 'all'}
                onChange={(event) =>
                  setEnabledOnly(event.target.value === 'enabled')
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
                    enabledOnly
                      ? 'No enabled previews match'
                      : 'No matching previews'
                  }
                  clearLabel="Clear filters"
                  onClear={clear}
                />
              ) : needle || enabledOnly ? (
                <div className="settings__row-controls">
                  <span className="settings__field-hint">
                    {count} of {catalog.length} previews
                  </span>
                  <Button variant="ghost" tone="link" size="sm" onClick={clear}>
                    Clear filters
                  </Button>
                </div>
              ) : (
                <p className="settings__field-hint">
                  {catalog.filter((item) => item.enabled).length} of{' '}
                  {catalog.length} previews enabled
                </p>
              )}
            </div>
          </div>
        ) : (
          <p className="settings__field-hint">
            Try features that are still being evaluated.
          </p>
        )}
        {previews.isLoading ? (
          <SkeletonList
            count={4}
            withIcon={false}
            label="Loading feature previews"
          />
        ) : previews.error && catalog.length === 0 ? (
          // The family's failed read: what the shared translator can safely
          // say about this failure, and its ghost Retry with a spinner.
          <ErrorState
            variant="compact"
            title="Couldn't load feature previews"
            description={describeStationFailure(previews.error).body}
            retrying={previews.isFetching}
            onRetry={() => void previews.refetch()}
          />
        ) : catalog.length === 0 ? (
          <Empty
            variant="prominent"
            label="No previews are currently offered"
            description="Previews appear here only when this Station build can exercise them."
          />
        ) : (
          <>
            <HeldReadNote
              since={previews.dataUpdatedAt}
              failed={Boolean(previews.error)}
              retrying={previews.isFetching}
              onRefresh={() => void previews.refetch()}
            />
            {rows.map(({ preview, title, matches }) => (
              <PreviewRow
                key={preview.id}
                preview={preview}
                title={title}
                matches={matches}
                readPreviews={() => previews.refetch()}
              />
            ))}
          </>
        )}
      </div>
    </SettingsSection>
  );
}
