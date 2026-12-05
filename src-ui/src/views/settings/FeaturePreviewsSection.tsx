import {
  useFeaturePreviewsQuery,
  useUpdateFeaturePreviewMutation,
} from '@kontourai/station-sdk';
import { useEffect } from 'react';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { Toggle } from '../../components/Toggle';
import { WriteOutcome } from '../../components/WriteOutcome';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';
import { COORDINATOR_PRODUCT_NAME } from '../../lib/productNames';
import { SettingsPageRow as PageRow } from './SettingsPageRow';
import { SettingsSection } from './SettingsSection';

/**
 * Feature previews as a Settings section (archive#3313, IA option A) — the
 * content of the retired standalone /feature-previews view. Previews are
 * server-persisted toggles: a preview appears here only while this Station
 * build offers it, and enabling one is what unlocks any surface gated on its
 * preview flag (see useSurfaceVisibilityFlags).
 */
/** How long Saved stays beside a switch. */
const SAVED_SHOWN_MS = 3_000;

/**
 * One preview's switch and the truth about its save. A save that timed out may
 * have landed, so the Station's own setting is read again before anything
 * says otherwise, and the switch shows what that read found: it never keeps
 * saying off for a preview that is on. A person's own Check reads it again.
 */
function PreviewSwitch({
  preview,
  readPreviews,
}: {
  preview: { id: string; label: string; enabled: boolean };
  readPreviews: () => Promise<{
    isError: boolean;
    data?: ReadonlyArray<{ id: string; enabled: boolean }>;
  }>;
}) {
  const update = useUpdateFeaturePreviewMutation();
  const save = useConfirmedWrite<boolean, unknown>({
    write: (enabled) =>
      new Promise<unknown>((resolve, reject) =>
        update.mutate(
          { id: preview.id, enabled },
          { onSuccess: resolve, onError: reject },
        ),
      ),
    readBack: async (enabled) => {
      const answer = await readPreviews();
      const found = answer.data?.find((row) => row.id === preview.id);
      if (answer.isError || !found) return 'unknown';
      return found.enabled === enabled ? 'applied' : 'not-applied';
    },
  });
  const { state, reset } = save;
  useEffect(() => {
    if (state.kind !== 'saved') return;
    const timer = setTimeout(reset, SAVED_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [state.kind, reset]);
  return (
    <>
      <WriteOutcome
        state={state}
        onCheck={() => void save.check()}
        onRetry={() => void save.retry()}
      />
      <Toggle
        checked={preview.enabled}
        disabled={save.pending}
        label={`Enable ${preview.label}`}
        onChange={(enabled) => void save.run(enabled)}
      />
    </>
  );
}

export function FeaturePreviewsSection() {
  const previews = useFeaturePreviewsQuery();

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
        <p className="settings__field-hint">
          Try features that are still being evaluated.
        </p>
        {previews.isLoading ? (
          <SkeletonList
            count={4}
            withIcon={false}
            label="Loading feature previews"
          />
        ) : previews.error && (previews.data ?? []).length === 0 ? (
          <ErrorState
            title="Could not load feature previews"
            description="Station could not determine which previews this instance currently offers."
            action={
              <button type="button" onClick={() => previews.refetch()}>
                Retry
              </button>
            }
          />
        ) : (previews.data ?? []).length === 0 ? (
          <Empty
            variant="prominent"
            label="No previews are currently offered"
            description="Previews appear here only when this Station build can exercise them."
          />
        ) : (
          <>
            {(previews.data ?? []).map((preview) => (
              <PageRow
                key={preview.id}
                title={
                  // Server strings cannot carry the product name; Home uses it.
                  preview.id === 'coordinator-session'
                    ? `${preview.label} (${COORDINATOR_PRODUCT_NAME})`
                    : preview.label
                }
                description={preview.description}
                control={
                  <PreviewSwitch
                    preview={preview}
                    readPreviews={() => previews.refetch()}
                  />
                }
              />
            ))}
          </>
        )}
      </div>
    </SettingsSection>
  );
}
