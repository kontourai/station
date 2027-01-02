import {
  type AnalyticsSavedView,
  type AnalyticsViewDefinition,
  parseAnalyticsViewDefinition,
  resolveAnalyticsViewWindows,
} from '@kontourai/station-contracts/analytics-views';
import type { UsageRollupRow } from '@kontourai/station-contracts/usage-rollup';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  exportSavedAnalyticsView,
  type PrivateInsightsAuthority,
  type PrivateInsightsSource,
  usePrivateInsightsInventory,
  usePrivateInsightsResult,
  usePrivateInsightsSyncWindow,
  usePrivateOutcomesResult,
  useSavedAnalyticsViewMutation,
} from '@kontourai/station-sdk/private-insights-query';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useEffect, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import {
  formatCostBuckets,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import { describeStationFailure } from '../../utils/stationFailure';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { UsageRowName } from '../usage-stats/UsageRowName';
import { usageGroupLabels } from '../usage-stats/usage-view-model';
import './PersonalInsights.css';
import { DateField } from '../DateField';
import { AnalyticsSourceSetup } from './AnalyticsSourceSetup';

function errorText(error: unknown, action?: { kind: 'read' }) {
  if (error instanceof StationHttpError) {
    if (error.code === 'private_usage_operational_consent_required')
      return 'This grant permits usage only. Create and approve a new grant with optional terminal outcome permission.';
    if (error.code === 'private_usage_provision_required')
      return 'An operator must prepare private storage before this source can sync.';
    if (error.code === 'private_usage_sync_required')
      return 'Sync this source before querying the selected window.';
    if (error.code === 'saved_view_conflict')
      return 'This view changed elsewhere. Reload it before saving again.';
  }
  return describeStationFailure(error, undefined, undefined, undefined, action)
    .body;
}
// A refused or expired index stays pinned to its selection; asking again
// repeats the refusal until the source is synced or the results refreshed.
function canRetryRead(error: unknown) {
  return (
    !(error instanceof StationHttpError) ||
    error.status === 429 ||
    error.status >= 500
  );
}
// Lines may break between amounts, never between an amount and its currency.
function keepAmountsWhole(costs: string | undefined) {
  return costs
    ?.split(' · ')
    .map((cost) => cost.replaceAll(' ', '\u00a0'))
    .join(' · ');
}
const groupLabels: Record<AnalyticsViewDefinition['groupBy'], string> = {
  engine: 'Engine',
  day: 'Day',
  provider: 'Provider',
  model: 'Model',
  station: 'Station',
};
const measureLabels: Record<AnalyticsViewDefinition['measure'], string> = {
  completed: 'Completed turns',
  aborted: 'Aborted turns',
  failed: 'Failed turns',
  inputTokens: 'Input tokens',
  outputTokens: 'Output tokens',
  cacheReadTokens: 'Cache read tokens',
  cacheWriteTokens: 'Cache write tokens',
  reportedCost: 'Reported cost',
  estimatedCost: 'Estimated cost',
};
const fresh = (): AnalyticsViewDefinition => ({
  title: 'Personal usage',
  sources: [],
  range: { kind: 'relative', days: 14 },
  groupBy: 'model',
  measure: 'reportedCost',
  timeZone: 'UTC',
});
const signature = (d: AnalyticsViewDefinition) =>
  JSON.stringify({ ...d, title: undefined });
function value(
  row: UsageRollupRow | undefined,
  measure: AnalyticsViewDefinition['measure'],
  showEstimates: boolean,
) {
  if (
    !row ||
    measure === 'completed' ||
    measure === 'aborted' ||
    measure === 'failed'
  )
    return '—';
  if (measure === 'reportedCost' || measure === 'estimatedCost') {
    const single = row[measure];
    const buckets =
      measure === 'reportedCost'
        ? row.reportedCostBuckets
        : row.estimatedCostBuckets;
    const costs = single ? [single] : buckets;
    return (
      keepAmountsWhole(
        measure === 'reportedCost'
          ? formatCostBuckets(costs, undefined, showEstimates)
          : formatCostBuckets(undefined, costs, showEstimates),
      ) ?? '—'
    );
  }
  return row[measure] === undefined ? '—' : row[measure]!.toLocaleString();
}
function WindowResult(props: Parameters<typeof UsageWindowResult>[0]) {
  return props.definition.kind === 'outcomes' ? (
    <OutcomeWindowResult {...props} />
  ) : (
    <UsageWindowResult {...props} />
  );
}
function OutcomeWindowResult({
  scope,
  source,
  window,
  definition,
  selection,
  label,
}: Parameters<typeof UsageWindowResult>[0]) {
  const result = usePrivateOutcomesResult(
    scope,
    source.recipientId,
    { ...window, groupBy: definition.groupBy === 'day' ? 'day' : 'engine' },
    selection,
  );
  const data = result.data;
  return (
    <section className="personal-insights-result" aria-label={label}>
      <h5>
        {label} · {window.from} – {window.to} UTC
      </h5>
      <p>
        How kept turns ended for this source. Coverage is unknown, so counts are
        not full reliability or error rates.
      </p>
      {result.error ? (
        <ErrorState
          variant="compact"
          title="Couldn't load outcomes"
          description={`${errorText(result.error, { kind: 'read' })} Older results stay hidden until this source refreshes.`}
          onRetry={() => void result.refetch()}
        />
      ) : !data ? (
        <SkeletonBlock count={1} label="Private terminal outcomes" />
      ) : (
        <>
          <p>
            Observed turns (denominator): {data.observedTurns.toLocaleString()}{' '}
            · retained for {data.coverage.retentionDays} days
          </p>
          {!data.rows.length ? (
            <p>Nothing reported for this period.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th scope="col">{groupLabels[definition.groupBy]}</th>
                  <th scope="col">{measureLabels[definition.measure]}</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.key}>
                    <th scope="row">{row.key}</th>
                    <td>
                      {definition.measure === 'completed'
                        ? row.completed
                        : definition.measure === 'aborted'
                          ? row.aborted
                          : row.failed}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}
function UsageWindowResult({
  scope,
  source,
  window,
  definition,
  selection,
  label,
  interval,
}: {
  scope: PrivateInsightsAuthority;
  source: AnalyticsViewDefinition['sources'][number];
  window: { from: string; to: string };
  definition: AnalyticsViewDefinition;
  selection: string;
  label: string;
  interval: number;
}) {
  const showEstimates = useShowEstimatedCosts();
  const [cursor, setCursor] = useState<{
    selection: string;
    indexId: string;
    summaryId?: string;
    after: string;
  }>();
  const windowSelection = `${selection}:${window.from}:${window.to}`;
  const page = cursor?.selection === windowSelection ? cursor : undefined;
  const result = usePrivateInsightsResult(
    scope,
    source.recipientId,
    {
      ...window,
      mode: 'summary',
      groupBy: definition.groupBy === 'engine' ? undefined : definition.groupBy,
      provider: source.provider,
      model: source.model,
      accountKey: source.accountKey,
      ...(page
        ? {
            indexId: page.indexId,
            summaryId: page.summaryId,
            after: page.after,
          }
        : {}),
    },
    selection,
    interval,
  );
  const data = result.data ?? result.historical;
  const modelLabel =
    definition.groupBy === 'model' && data?.summary?.rows
      ? usageGroupLabels(data.summary.rows, 'model')
      : undefined;
  const historical = !!result.historical && !result.data;
  return (
    <section className="personal-insights-result" aria-label={label}>
      <h5>
        {label} · {window.from} – {window.to} UTC
      </h5>
      {result.error && !historical ? (
        <p role="alert">
          This source couldn't be refreshed.{' '}
          {errorText(result.error, { kind: 'read' })}
        </p>
      ) : !data ? (
        <SkeletonBlock count={1} label="Private source results" />
      ) : data.phase === 'indexing' ? (
        <SkeletonBlock count={1} label="Preparing captured history…" />
      ) : data.summary?.phase === 'aggregating' ? (
        <p role="status">
          Calculating totals · {data.summary.scanned.toLocaleString()} receipts
          processed
        </p>
      ) : (
        <>
          <p className="personal-insights-coverage">
            {historical
              ? `Saved snapshot from ${new Date(data.receivedAt).toLocaleString()}. Refresh failed, so current access isn't confirmed. `
              : ''}
            Kept records only · may be incomplete.{' '}
            {data.asOf.freshness === 'behind-current-source-head'
              ? 'New usage is available; sync to refresh this snapshot.'
              : 'Snapshot matched the source when checked.'}
          </p>
          {!data.summary?.rows.length ? (
            <p>Nothing reported for this period.</p>
          ) : (
            <section
              className="personal-insights-table"
              aria-label={`${label} table`}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need to scroll wide tables.
              tabIndex={0}
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">{groupLabels[definition.groupBy]}</th>
                    <th scope="col">{measureLabels[definition.measure]}</th>
                    <th scope="col">Pricing</th>
                  </tr>
                </thead>
                <tbody>
                  {data.summary.rows.map((row) => (
                    <tr key={row.key}>
                      <th scope="row" className="personal-insights-name">
                        {modelLabel && row.key.startsWith('model:') ? (
                          <UsageRowName
                            row={row}
                            group="model"
                            name={modelLabel(row)}
                          />
                        ) : (
                          row.key.slice(row.key.indexOf(':') + 1)
                        )}
                      </th>
                      <td>{value(row, definition.measure, showEstimates)}</td>
                      <td>
                        {row.pricingStatus}
                        {showEstimates && row.estimatedCostBuckets?.length ? (
                          <details className="editor-disclosure">
                            <summary>Price provenance</summary>
                            {row.estimatedCostBuckets.map((b, i) => (
                              <div
                                key={`${b.pricingSnapshotId}:${i}`}
                                className="personal-insights-name"
                              >
                                {b.pricingSnapshotId} · {b.currency}
                                {b.pricingSnapshotSource
                                  ? ` · ${b.pricingSnapshotSource}`
                                  : ''}
                                {b.pricingSnapshotCapturedAt
                                  ? ` · ${b.pricingSnapshotCapturedAt}`
                                  : ''}
                              </div>
                            ))}
                          </details>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
          {data.nextAfter ? (
            <Button
              onClick={() =>
                setCursor({
                  selection: windowSelection,
                  indexId: data.indexId,
                  summaryId: data.summary?.id,
                  after: data.nextAfter!,
                })
              }
            >
              More groups
            </Button>
          ) : null}
          {page ? (
            <Button variant="ghost" onClick={() => setCursor(undefined)}>
              First groups
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}
function SourceResults({
  scope,
  metadata,
  source,
  definition,
  selection,
  refresh,
  fanout,
  paused,
  onBusy,
}: {
  scope: PrivateInsightsAuthority;
  metadata?: PrivateInsightsSource;
  source: AnalyticsViewDefinition['sources'][number];
  definition: AnalyticsViewDefinition;
  selection: string;
  refresh: () => void;
  fanout: number;
  paused: boolean;
  onBusy: (value: boolean) => void;
}) {
  const sync = usePrivateInsightsSyncWindow(scope);
  const controller = useRef<
    | { controller: AbortController; authorityKey: string; selection: string }
    | undefined
  >(undefined);
  const [progress, setProgress] = useState<string>();
  useEffect(
    () => () => {
      const active = controller.current;
      if (
        active?.authorityKey === scope.authorityKey &&
        active.selection === selection
      )
        active.controller.abort();
    },
    [scope.authorityKey, selection],
  );
  const [syncError, setSyncError] = useState<string>();
  const windows = resolveAnalyticsViewWindows(
    definition,
    new Date().toISOString().slice(0, 10),
  );
  const [drill, setDrill] = useState(false);
  const [receiptCursor, setReceiptCursor] = useState<{
    selection: string;
    indexId: string;
    after: string;
  }>();
  const receiptSelection = `${selection}:${windows.primary.from}:${windows.primary.to}`;
  const receiptPage =
    receiptCursor?.selection === receiptSelection ? receiptCursor : undefined;
  const receipt = usePrivateInsightsResult(
    drill && !paused && definition.kind !== 'outcomes' ? scope : undefined,
    source.recipientId,
    {
      ...windows.primary,
      provider: source.provider,
      model: source.model,
      accountKey: source.accountKey,
      ...(receiptPage
        ? { indexId: receiptPage.indexId, after: receiptPage.after }
        : {}),
    },
    `${receiptSelection}:receipts`,
    Math.max(2000, fanout * 2000),
  );
  return (
    <article className="personal-insights-source">
      <header>
        <h4>
          {metadata?.origin
            ? `${new URL(metadata.origin).hostname} · ${metadata.stationId}`
            : source.recipientId}
        </h4>
        <ActionRow
          overflowLabel="More source actions"
          primary={
            <Button
              disabled={paused && !sync.isPending}
              pending={sync.isPending}
              pendingLabel="Syncing history…"
              onClick={async () => {
                setSyncError(undefined);
                onBusy(true);
                try {
                  const active = new AbortController();
                  controller.current = {
                    controller: active,
                    authorityKey: scope.authorityKey,
                    selection,
                  };
                  await sync.mutateAsync({
                    id: source.recipientId,
                    windows: [
                      windows.primary,
                      ...(windows.comparison ? [windows.comparison] : []),
                    ],
                    signal: active.signal,
                    onProgress: (value) =>
                      setProgress(`${value.pages} pages processed`),
                  });
                  refresh();
                } catch (e) {
                  setSyncError(
                    e instanceof DOMException && e.name === 'AbortError'
                      ? 'Sync stopped. The unfinished page can be resumed.'
                      : describeStationFailure(e).body,
                  );
                } finally {
                  onBusy(false);
                }
              }}
            >
              Sync source
            </Button>
          }
          secondary={
            sync.isPending ? (
              <Button
                variant="ghost"
                onClick={() => controller.current?.controller.abort()}
              >
                Stop sync
              </Button>
            ) : undefined
          }
        />
      </header>
      {sync.isPending && progress ? <p role="status">{progress}</p> : null}
      {syncError ? <p role="alert">{syncError}</p> : null}
      {sync.data ? (
        <p role="status">
          {sync.data.phase === 'facts-captured'
            ? 'Capture completed. Source access is checked when results load.'
            : 'The history window is not yet complete.'}
        </p>
      ) : null}
      {paused ? (
        <p role="status">
          History sync is running. Results will refresh when it finishes.
        </p>
      ) : metadata?.ready === false ? (
        <p>
          Source confirmation or renewed access is required before querying.
        </p>
      ) : (
        <>
          <WindowResult
            scope={scope}
            source={source}
            window={windows.primary}
            definition={definition}
            selection={`${selection}:primary`}
            label="Selected period"
            interval={Math.max(2000, fanout * 2000)}
          />
          {windows.comparison ? (
            <>
              <p>Coverage may differ between periods.</p>
              <WindowResult
                scope={scope}
                source={source}
                window={windows.comparison}
                definition={definition}
                selection={`${selection}:comparison`}
                label="Comparison period"
                interval={Math.max(2000, fanout * 2000)}
              />
            </>
          ) : null}
          {definition.kind !== 'outcomes' ? (
            <ActionRow
              overflowLabel="More receipt actions"
              primary={
                <Button variant="ghost" onClick={() => setDrill(!drill)}>
                  {drill ? 'Hide receipts' : 'View receipts'}
                </Button>
              }
              secondary={
                drill && receipt.data?.nextAfter ? (
                  <Button
                    onClick={() =>
                      setReceiptCursor({
                        selection: receiptSelection,
                        indexId: receipt.data!.indexId,
                        after: receipt.data!.nextAfter!,
                      })
                    }
                  >
                    More receipts
                  </Button>
                ) : undefined
              }
              overflow={
                drill && receiptPage
                  ? [
                      {
                        key: 'first',
                        label: 'First receipts',
                        onSelect: () => setReceiptCursor(undefined),
                      },
                    ]
                  : []
              }
            />
          ) : null}
          {!drill || definition.kind === 'outcomes' ? null : receipt.error ? (
            <ErrorState
              variant="compact"
              title="Couldn't load receipts"
              description={errorText(receipt.error, { kind: 'read' })}
              onRetry={
                canRetryRead(receipt.error)
                  ? () =>
                      void receipt.refetch().catch(() => {
                        // receipt.error renders a repeated failure.
                      })
                  : undefined
              }
              retrying={receipt.isFetching}
            />
          ) : !receipt.data || receipt.data.phase === 'indexing' ? (
            <SkeletonBlock count={1} label="Preparing captured history…" />
          ) : !receipt.data.receipts.length ? (
            <Empty variant="compact" label="Nothing reported for this period" />
          ) : (
            <section
              className="personal-insights-table"
              aria-label="Receipts"
              // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need to scroll wide tables.
              tabIndex={0}
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">Conversation</th>
                    <th scope="col">Task</th>
                    <th scope="col">Model</th>
                    <th scope="col">Input</th>
                    <th scope="col">Reported</th>
                  </tr>
                </thead>
                <tbody>
                  {receipt.data.receipts.map((r) => (
                    <tr key={r.id}>
                      <td className="personal-insights-name">
                        {r.conversationId ?? r.threadId ?? 'Unknown'}
                      </td>
                      <td className="personal-insights-name">
                        {r.taskId ?? 'Unknown'}
                      </td>
                      <td className="personal-insights-name">
                        {r.model ?? 'Unattributed'}
                      </td>
                      <td>
                        {r.inputTokens === undefined
                          ? '—'
                          : r.inputTokens.toLocaleString()}
                      </td>
                      <td>
                        {r.reportedCost
                          ? `${r.reportedCost.amount}\u00a0${r.reportedCost.currency}`
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </>
      )}
    </article>
  );
}
interface Editor {
  scope: string;
  draft: AnalyticsViewDefinition;
  baseline: string;
  saved?: AnalyticsSavedView;
  applied?: AnalyticsViewDefinition;
}
export function PersonalInsights() {
  const showEstimates = useShowEstimatedCosts();
  const scope = useHostRequestAuthorityScope();
  const scopeKey = JSON.stringify([scope?.apiBase, scope?.authorityKey]);
  const inventory = usePrivateInsightsInventory(scope ?? undefined);
  const mutation = useSavedAnalyticsViewMutation(scope ?? undefined);
  const [editor, setEditor] = useState<Editor>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState<{ scope: string; id: string }>();
  const [message, setMessage] = useState<string>();
  const initial = fresh();
  const current = editor?.scope === scopeKey ? editor : undefined;
  const draft = current?.draft ?? initial;
  const dirty = !!current && JSON.stringify(draft) !== current.baseline;
  const { guard, DiscardModal } = useUnsavedGuard(dirty);
  useEffect(() => {
    if (
      scope?.isCurrent() &&
      inventory.views.data &&
      (!editor || editor.scope !== scopeKey)
    ) {
      const saved = [...inventory.views.data].sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      )[0];
      const definition = saved?.definition ?? fresh();
      setEditor({
        scope: scopeKey,
        draft: definition,
        baseline: JSON.stringify(definition),
        saved,
        applied: saved ? definition : undefined,
      });
    }
  }, [scope, scopeKey, inventory.views.data, editor]);
  const change = (next: AnalyticsViewDefinition) =>
    setEditor({
      ...(current ?? { scope: scopeKey, baseline: JSON.stringify(initial) }),
      draft: next,
    });
  const load = (saved?: AnalyticsSavedView) =>
    guard(() => {
      const definition = saved?.definition ?? fresh();
      setEditor({
        scope: scopeKey,
        draft: definition,
        baseline: JSON.stringify(definition),
        saved,
        applied: saved ? definition : undefined,
      });
      setRefresh((n) => n + 1);
      setMessage(undefined);
    });
  const valid = (() => {
    try {
      const checked = parseAnalyticsViewDefinition(draft);
      const identities = checked.sources.map(
        (source) =>
          inventory.sources.data?.find((item) => item.id === source.recipientId)
            ?.stationId,
      );
      if (
        identities.some((id) => !id) ||
        new Set(identities).size !== identities.length
      )
        return undefined;
      return checked;
    } catch {
      return undefined;
    }
  })();
  const applied = current?.applied;
  const show =
    valid &&
    applied &&
    signature(draft) === signature(applied) &&
    scope?.isCurrent();
  const save = async () => {
    if (!valid) return;
    setMessage(undefined);
    try {
      const result = await mutation.mutateAsync(
        current?.saved
          ? {
              kind: 'update',
              id: current.saved.id,
              revision: current.saved.revision,
              definition: valid,
            }
          : {
              kind: 'create',
              operationId: randomCorrelationId(),
              definition: valid,
            },
      );
      if ('definition' in result)
        setEditor({
          scope: scopeKey,
          draft: result.definition,
          baseline: JSON.stringify(result.definition),
          saved: result,
          applied: result.definition,
        });
    } catch (e) {
      setMessage(errorText(e));
    }
  };
  return (
    <section className="personal-insights" aria-label="Personal Insights">
      <header>
        <h3>Private usage</h3>
        <p>
          Usage from the sources you added. Connected-Station totals and
          reliability are shown separately.
        </p>
      </header>
      {!scope?.isCurrent() ? (
        <p>Choose an authenticated Station to use private Insights.</p>
      ) : (
        <>
          {inventory.views.error || inventory.sources.error ? (
            <p role="alert">
              Private sources or saved views are unavailable. Sign in as
              yourself; Station operator access doesn't include personal
              history.
            </p>
          ) : null}
          <AnalyticsSourceSetup
            key={scopeKey}
            scope={scope}
            sources={inventory.sources.data ?? []}
          />
          <div className="personal-insights-controls">
            <label>
              Saved view
              <select
                value={current?.saved?.id ?? ''}
                onChange={(e) =>
                  load(
                    inventory.views.data?.find((v) => v.id === e.target.value),
                  )
                }
              >
                <option value="">New view</option>
                {inventory.views.data?.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.definition.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              View name
              <input
                value={draft.title}
                maxLength={120}
                onChange={(e) => change({ ...draft, title: e.target.value })}
              />
            </label>
            <label>
              Period
              <select
                value={
                  draft.range.kind === 'relative' ? draft.range.days : 'custom'
                }
                onChange={(e) =>
                  change({
                    ...draft,
                    range:
                      e.target.value === 'custom'
                        ? {
                            kind: 'fixed',
                            from: new Date().toISOString().slice(0, 10),
                            to: new Date().toISOString().slice(0, 10),
                          }
                        : {
                            kind: 'relative',
                            days: Number(e.target.value) as 7 | 14 | 30 | 90,
                          },
                  })
                }
              >
                {[7, 14, 30, 90].map((n) => (
                  <option key={n} value={n}>
                    Last {n} UTC days
                  </option>
                ))}
                <option value="custom">Custom UTC dates</option>
              </select>
            </label>
            {draft.range.kind === 'fixed' ? (
              <>
                <label>
                  From
                  <DateField
                    value={draft.range.from}
                    onChange={(e) =>
                      change({
                        ...draft,
                        range: {
                          kind: 'fixed',
                          from: e.target.value,
                          to:
                            draft.range.kind === 'fixed'
                              ? draft.range.to
                              : e.target.value,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  To
                  <DateField
                    value={draft.range.to}
                    onChange={(e) =>
                      change({
                        ...draft,
                        range: {
                          kind: 'fixed',
                          from:
                            draft.range.kind === 'fixed'
                              ? draft.range.from
                              : e.target.value,
                          to: e.target.value,
                        },
                      })
                    }
                  />
                </label>
              </>
            ) : null}
            <label>
              Data population
              <select
                value={draft.kind ?? 'usage'}
                onChange={(e) =>
                  change({
                    ...draft,
                    kind: e.target.value === 'outcomes' ? 'outcomes' : 'usage',
                    measure:
                      e.target.value === 'outcomes'
                        ? 'completed'
                        : 'reportedCost',
                    groupBy: e.target.value === 'outcomes' ? 'engine' : 'model',
                    sources: draft.sources.map((s) => ({
                      recipientId: s.recipientId,
                    })),
                  })
                }
              >
                <option value="usage">Usage receipts</option>
                <option value="outcomes">
                  Terminal outcomes (requires optional consent)
                </option>
              </select>
            </label>
            <label>
              Group by
              <select
                value={draft.groupBy}
                onChange={(e) =>
                  change({
                    ...draft,
                    groupBy: e.target
                      .value as AnalyticsViewDefinition['groupBy'],
                  })
                }
              >
                {(draft.kind === 'outcomes'
                  ? ['engine', 'day']
                  : ['day', 'provider', 'model', 'station']
                ).map((v) => (
                  <option key={v} value={v}>
                    {groupLabels[v as AnalyticsViewDefinition['groupBy']]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Measure
              <select
                value={draft.measure}
                onChange={(e) =>
                  change({
                    ...draft,
                    measure: e.target
                      .value as AnalyticsViewDefinition['measure'],
                  })
                }
              >
                {(draft.kind === 'outcomes'
                  ? ['completed', 'aborted', 'failed']
                  : [
                      'inputTokens',
                      'outputTokens',
                      'cacheReadTokens',
                      'cacheWriteTokens',
                      'reportedCost',
                      ...(showEstimates || draft.measure === 'estimatedCost'
                        ? ['estimatedCost']
                        : []),
                    ]
                ).map((v) => (
                  <option
                    key={v}
                    value={v}
                    disabled={v === 'estimatedCost' && !showEstimates}
                  >
                    {measureLabels[v as AnalyticsViewDefinition['measure']]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Compare
              <select
                value={draft.comparison?.kind ?? 'none'}
                onChange={(e) =>
                  change({
                    ...draft,
                    comparison:
                      e.target.value === 'none'
                        ? undefined
                        : e.target.value === 'previous'
                          ? { kind: 'previous' }
                          : {
                              kind: 'fixed',
                              from: new Date().toISOString().slice(0, 10),
                              to: new Date().toISOString().slice(0, 10),
                            },
                  })
                }
              >
                <option value="none">Selected period only</option>
                <option value="previous">Previous period</option>
                <option value="fixed">Custom UTC dates</option>
              </select>
            </label>
            {draft.comparison?.kind === 'fixed' ? (
              <>
                <label>
                  Comparison from
                  <DateField
                    value={draft.comparison.from}
                    onChange={(e) =>
                      change({
                        ...draft,
                        comparison: {
                          kind: 'fixed',
                          from: e.target.value,
                          to:
                            draft.comparison?.kind === 'fixed'
                              ? draft.comparison.to
                              : e.target.value,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  Comparison to
                  <DateField
                    value={draft.comparison.to}
                    onChange={(e) =>
                      change({
                        ...draft,
                        comparison: {
                          kind: 'fixed',
                          from:
                            draft.comparison?.kind === 'fixed'
                              ? draft.comparison.from
                              : e.target.value,
                          to: e.target.value,
                        },
                      })
                    }
                  />
                </label>
              </>
            ) : null}
          </div>
          <fieldset>
            <legend>Sources (up to four)</legend>
            {inventory.sources.isFetching ? (
              <SkeletonBlock count={1} label="Enrolled sources" />
            ) : !inventory.sources.data?.length ? (
              <Empty
                variant="compact"
                label="Enroll a private source to begin."
              />
            ) : (
              inventory.sources.data.map((item) => {
                const selected = draft.sources.find(
                  (s) => s.recipientId === item.id,
                );
                return (
                  <div
                    key={item.id}
                    className="personal-insights-source-choice"
                  >
                    <label className="personal-insights-check">
                      <input
                        type="checkbox"
                        checked={!!selected}
                        disabled={
                          !selected &&
                          (!item.ready || draft.sources.length >= 4)
                        }
                        onChange={(e) =>
                          change({
                            ...draft,
                            sources: e.target.checked
                              ? [...draft.sources, { recipientId: item.id }]
                              : draft.sources.filter(
                                  (s) => s.recipientId !== item.id,
                                ),
                          })
                        }
                      />
                      {item.origin
                        ? new URL(item.origin).hostname
                        : 'Unconfirmed address'}{' '}
                      · {item.stationId}
                      {item.operationalConsent
                        ? ' · terminal outcomes permitted'
                        : ' · usage only'}
                      {!item.ready ? ' · needs confirmation' : ''}
                    </label>
                    {selected && draft.kind !== 'outcomes' ? (
                      <>
                        <label>
                          Provider attribution
                          <input
                            value={selected.provider ?? ''}
                            onChange={(e) =>
                              change({
                                ...draft,
                                sources: draft.sources.map((s) =>
                                  s.recipientId === item.id
                                    ? {
                                        ...s,
                                        provider: e.target.value || undefined,
                                        accountKey: e.target.value
                                          ? s.accountKey
                                          : undefined,
                                      }
                                    : s,
                                ),
                              })
                            }
                          />
                        </label>
                        <label>
                          Model attribution
                          <input
                            value={selected.model ?? ''}
                            onChange={(e) =>
                              change({
                                ...draft,
                                sources: draft.sources.map((s) =>
                                  s.recipientId === item.id
                                    ? {
                                        ...s,
                                        model: e.target.value || undefined,
                                      }
                                    : s,
                                ),
                              })
                            }
                          />
                        </label>
                        <label>
                          Reported account key
                          <input
                            value={selected.accountKey ?? ''}
                            disabled={!selected.provider}
                            maxLength={200}
                            onChange={(e) =>
                              change({
                                ...draft,
                                sources: draft.sources.map((s) =>
                                  s.recipientId === item.id
                                    ? {
                                        ...s,
                                        accountKey: e.target.value || undefined,
                                      }
                                    : s,
                                ),
                              })
                            }
                          />
                        </label>
                      </>
                    ) : null}
                  </div>
                );
              })
            )}
          </fieldset>
          {!valid && draft.sources.length > 1 ? (
            <p role="status">
              This selection can't be applied. Check that each source is
              available and choose one connection per Station.
            </p>
          ) : null}
          <p>Each Station is counted separately; overlaps aren't removed.</p>
          <details className="editor-disclosure">
            <summary>About these numbers</summary>
            <p>
              Two connections to the same Station can't be combined. A copied
              Station with a different identity is counted as a separate
              Station. Project and engine filters need sources that report them.
              A dash (—) means not reported.
            </p>
          </details>
          <ActionRow
            className="personal-insights-actions"
            overflowLabel="More view actions"
            primary={
              <Button
                disabled={!valid}
                pending={mutation.isPending}
                pendingLabel="Saving…"
                onClick={() => void save()}
              >
                {current?.saved ? 'Update view' : 'Save view'}
              </Button>
            }
            secondary={
              <Button
                disabled={!valid}
                onClick={() => {
                  setEditor({
                    ...(current ?? {
                      scope: scopeKey,
                      baseline: JSON.stringify(initial),
                    }),
                    scope: scopeKey,
                    draft,
                    baseline: current?.baseline ?? JSON.stringify(initial),
                    applied: valid,
                  });
                  setRefresh((n) => n + 1);
                }}
              >
                Apply view
              </Button>
            }
            overflow={
              current?.saved
                ? [
                    {
                      key: 'refresh',
                      label: 'Refresh results',
                      disabled: !applied,
                      onSelect: () => setRefresh((n) => n + 1),
                    },
                    {
                      key: 'reload',
                      label: 'Reload saved view',
                      onSelect: async () => {
                        try {
                          const result = await inventory.views.refetch({
                            throwOnError: true,
                          });
                          if (!scope.isCurrent()) return;
                          load(
                            result.data?.find(
                              (v) => v.id === current.saved!.id,
                            ),
                          );
                        } catch (e) {
                          setMessage(errorText(e));
                        }
                      },
                    },
                    {
                      key: 'export',
                      label: 'Export definition',
                      onSelect: async () => {
                        try {
                          const data = await exportSavedAnalyticsView(
                            scope,
                            current.saved!.id,
                          );
                          if (!scope.isCurrent()) return;
                          const url = URL.createObjectURL(
                            new Blob([JSON.stringify(data, null, 2)], {
                              type: 'application/json',
                            }),
                          );
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = 'station-insights-view.json';
                          a.click();
                          URL.revokeObjectURL(url);
                        } catch (e) {
                          setMessage(errorText(e));
                        }
                      },
                    },
                    {
                      key: 'delete',
                      label: 'Delete view',
                      tone: 'danger',
                      onSelect: async () => {
                        try {
                          await mutation.mutateAsync({
                            kind: 'delete',
                            id: current.saved!.id,
                            revision: current.saved!.revision,
                          });
                          load();
                        } catch (e) {
                          setMessage(errorText(e));
                        }
                      },
                    },
                  ]
                : [
                    {
                      key: 'refresh',
                      label: 'Refresh results',
                      disabled: !applied,
                      onSelect: () => setRefresh((n) => n + 1),
                    },
                  ]
            }
          />
          {message ? <p role="alert">{message}</p> : null}
          {dirty ? <p>Unsaved view changes.</p> : null}
          {!show && applied ? (
            <p>Apply the changed selection before displaying results.</p>
          ) : null}
          {show ? (
            <div aria-live="polite">
              {applied.sources.map((source) => (
                <SourceResults
                  key={`${scopeKey}:${source.recipientId}`}
                  scope={scope}
                  metadata={inventory.sources.data?.find(
                    (s) => s.id === source.recipientId,
                  )}
                  source={source}
                  definition={applied}
                  selection={`${scopeKey}:${current?.saved?.id ?? 'draft'}:${refresh}:${signature(applied)}`}
                  refresh={() => setRefresh((n) => n + 1)}
                  fanout={applied.sources.length * (applied.comparison ? 2 : 1)}
                  paused={busy?.scope === scopeKey}
                  onBusy={(value) =>
                    setBusy((current) =>
                      value
                        ? { scope: scopeKey, id: source.recipientId }
                        : current?.scope === scopeKey &&
                            current.id === source.recipientId
                          ? undefined
                          : current,
                    )
                  }
                />
              ))}
            </div>
          ) : null}
        </>
      )}
      <DiscardModal />
    </section>
  );
}
