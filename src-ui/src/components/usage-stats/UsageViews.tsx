import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { UsageRollupRow } from '@kontourai/station-contracts/usage-rollup';
import { useApiQuery, useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import {
  fetchUsageRollup,
  useUsageRollupQuery,
} from '@kontourai/station-sdk/usage-rollup-query';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { isDeclaredUsageProvider } from '@kontourai/station-shared/usage-fold';
import { Field, Input, Select } from '@kontourai/ui/react';
import { type ReactNode, useId, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useProjects } from '../../contexts/ProjectsContext';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import {
  formatCostBuckets,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import { Button } from '../Button';
import { InlineLink } from '../InlineLink';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { Tabs, tabElementId, tabPanelElementId } from '../Tabs';
import { EstimatedCostsSetting } from './EstimatedCostsSetting';
import { UsageViewChart } from './UsageViewChart';
import {
  defaultUsageView,
  formatUsageValue,
  groupLabels,
  readPersonalUsageViews,
  type UsageGroup,
  type UsageMeasure,
  type UsageViewDefinition,
  usageGroupLabel,
  usageMeasures,
  usagePeriods,
  usagePresets,
  usageRowCost,
  usageRowValue,
  writePersonalUsageViews,
} from './usage-view-model';
import './UsageRollupPanel.css';

type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

export function UsageViews() {
  const scope = useHostRequestAuthorityScope();
  const { observation } = useAuthorityPersistence();
  const personOnStation = observation
    ? `v1|env=${encodeURIComponent(observation.environmentId)}|principal=${encodeURIComponent(observation.principal.kind)}:${encodeURIComponent(observation.principal.id)}`
    : undefined;
  const previews = useFeaturePreviewsQuery();
  const agentEnabled =
    previews.data?.some(
      (preview) => preview.id === 'usage-by-agent' && preview.enabled,
    ) ?? false;
  if (!scope?.isCurrent())
    return <Empty label="Connect to this Station to view usage." />;
  return (
    <StationUsageViews
      key={JSON.stringify([scope.apiBase, scope.authorityKey, personOnStation])}
      scope={scope}
      agentEnabled={agentEnabled}
      personOnStation={personOnStation}
    />
  );
}

function StationUsageViews({
  scope,
  agentEnabled,
  personOnStation,
}: {
  scope: Scope;
  agentEnabled: boolean;
  personOnStation?: string;
}) {
  const tabId = useId();
  const stationName = useActiveStationName();
  const { projects } = useProjects();
  const showEstimates = useShowEstimatedCosts();
  const [saved, setSaved] = useState(() =>
    personOnStation ? readPersonalUsageViews(personOnStation) : [],
  );
  const [selected, setSelected] = useState<string>('day');
  const [draft, setDraft] = useState<UsageViewDefinition>(defaultUsageView);
  const [name, setName] = useState('');
  const [saveError, setSaveError] = useState(false);
  const [creating, setCreating] = useState(false);
  const active = !agentEnabled && draft.groupBy === 'agent' ? 'day' : selected;
  const activeSaved = saved.find((view) => view.id === active);
  const config =
    active !== selected
      ? defaultUsageView
      : {
          ...draft,
          measure:
            !showEstimates && draft.measure === 'estimatedCost'
              ? ('tokens' as const)
              : draft.measure,
        };
  const allowedGroups = (Object.keys(groupLabels) as UsageGroup[]).filter(
    (group) => group !== 'agent' || agentEnabled,
  );
  const tabs = [
    ...usagePresets
      .filter((group) => group !== 'agent' || agentEnabled)
      .map((key) => ({ key, label: `By ${groupLabels[key].toLowerCase()}` })),
    ...saved
      .filter((view) => view.groupBy !== 'agent' || agentEnabled)
      .map((view) => ({ key: view.id, label: view.name })),
    ...(creating && active === 'new'
      ? [{ key: 'new', label: 'New view' }]
      : []),
  ];
  const select = (key: string) => {
    const stored = saved.find((view) => view.id === key);
    setSelected(key);
    setDraft(
      stored ?? {
        ...defaultUsageView,
        days: draft.days,
        groupBy: key as UsageGroup,
      },
    );
    setName(stored?.name ?? '');
    setCreating(false);
    setSaveError(false);
  };
  const edit = (changes: Partial<UsageViewDefinition>) => {
    if (active !== selected) setSelected(active);
    setDraft({ ...(active === selected ? draft : config), ...changes });
  };
  const startCustom = () => {
    setSelected('new');
    setCreating(true);
    setName('');
    setDraft(config);
    setSaveError(false);
  };
  const save = () => {
    const title = name.trim();
    if (!title || !personOnStation || !scope.isCurrent()) return;
    const view = {
      ...draft,
      id: activeSaved?.id ?? `saved-${randomCorrelationId()}`,
      name: title,
    };
    const latest = readPersonalUsageViews(personOnStation);
    const next = activeSaved
      ? latest.map((item) => (item.id === view.id ? view : item))
      : [...latest, view];
    if (!writePersonalUsageViews(personOnStation, next)) {
      setSaveError(true);
      return;
    }
    setSaved(next);
    setSelected(view.id);
    setCreating(false);
    setSaveError(false);
  };

  return (
    <section className="usage-views" aria-label="Usage views">
      <div className="usage-views__header">
        <div className="usage-views__title">
          <h2>Usage</h2>
          <p>Recorded on {stationName || 'this Station'}.</p>
        </div>
        <EstimatedCostsSetting />
        <fieldset className="usage-views__period" aria-label="Period">
          {usagePeriods.map((days) => (
            <Button
              key={days}
              size="sm"
              variant="secondary"
              aria-pressed={config.days === days}
              onClick={() => edit({ days })}
            >
              {days} days
            </Button>
          ))}
        </fieldset>
      </div>
      <div className="usage-views__tabs">
        <Tabs
          id={tabId}
          aria-label="Views"
          items={tabs}
          activeKey={active}
          onSelect={select}
          activation="manual"
        />
        <Button size="sm" onClick={startCustom} disabled={!personOnStation}>
          New view
        </Button>
      </div>
      <div
        className="usage-views__panel"
        role="tabpanel"
        id={tabPanelElementId(tabId, active)}
        aria-labelledby={tabElementId(tabId, active)}
      >
        <div className="usage-views__controls">
          <Field label="Show" htmlFor={`${tabId}-measure`}>
            <Select
              id={`${tabId}-measure`}
              value={config.measure}
              onChange={(event) =>
                edit({ measure: event.target.value as UsageMeasure })
              }
            >
              {(Object.keys(usageMeasures) as UsageMeasure[])
                .filter(
                  (measure) => showEstimates || measure !== 'estimatedCost',
                )
                .map((measure) => (
                  <option key={measure} value={measure}>
                    {usageMeasures[measure]}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Over" htmlFor={`${tabId}-over`}>
            <Select
              id={`${tabId}-over`}
              value={config.groupBy}
              onChange={(event) =>
                edit({ groupBy: event.target.value as UsageGroup })
              }
            >
              {allowedGroups.map((group) => (
                <option key={group} value={group}>
                  {groupLabels[group]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Split by" htmlFor={`${tabId}-split`}>
            <Select
              id={`${tabId}-split`}
              value={config.splitBy}
              onChange={(event) =>
                edit({
                  splitBy: event.target.value === 'provider' ? 'provider' : '',
                })
              }
            >
              <option value="">None</option>
              <option value="provider">Engine</option>
            </Select>
          </Field>
          <Field label="Filter" htmlFor={`${tabId}-filter`}>
            <Select
              id={`${tabId}-filter`}
              value={config.projectSlug}
              onChange={(event) => edit({ projectSlug: event.target.value })}
            >
              <option value="">All projects</option>
              {config.projectSlug &&
                !projects.some(
                  (project) => project.slug === config.projectSlug,
                ) && (
                  <option value={config.projectSlug}>
                    {config.projectSlug}
                  </option>
                )}
              {projects.map((project) => (
                <option key={project.slug} value={project.slug}>
                  {project.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Chart" htmlFor={`${tabId}-chart`}>
            <Select
              id={`${tabId}-chart`}
              value={config.chart}
              onChange={(event) =>
                edit({
                  chart: event.target.value === 'table' ? 'table' : 'bars',
                })
              }
            >
              <option value="bars">
                {config.splitBy && config.groupBy !== 'provider'
                  ? 'Stacked bars'
                  : 'Bars'}
              </option>
              <option value="table">Table</option>
            </Select>
          </Field>
        </div>
        {(creating || activeSaved) && active === selected && (
          <form
            className="usage-views__controls"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <Field label="View name" htmlFor={`${tabId}-name`}>
              <Input
                id={`${tabId}-name`}
                value={name}
                maxLength={80}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </Field>
            <Button type="submit" size="sm">
              {activeSaved ? 'Save changes to view' : 'Save view'}
            </Button>
            {saveError && (
              <ErrorState variant="compact" title="Couldn't save this view" />
            )}
          </form>
        )}
        <UsageViewResults
          scope={scope}
          config={config}
          showEstimates={showEstimates}
        />
      </div>
      <footer>
        What goes to Kontour is set in{' '}
        <InlineLink to="/settings?view=telemetry&highlight=usage-telemetry">
          Privacy &amp; sharing › Usage sharing
        </InlineLink>
        .
      </footer>
    </section>
  );
}

function UsageViewResults({
  scope,
  config,
  showEstimates,
}: {
  scope: Scope;
  config: UsageViewDefinition;
  showEstimates: boolean;
}) {
  const query = {
    days: config.days,
    groupBy: config.groupBy,
    projectSlug: config.projectSlug || undefined,
    localOnly: true,
    pageSize: 1,
  } as const;
  const projectsRollup = useUsageRollupQuery(
    { ...query, groupBy: 'project' },
    { requestScope: scope, requireRequestScope: true },
  );
  const rollup = useUsageRollupQuery(query, {
    requestScope: scope,
    requireRequestScope: true,
  });
  const data = scope.isCurrent() && !rollup.error ? rollup.data : undefined;
  const providers = [
    ...new Set(
      data?.coverage.flatMap(
        (source) =>
          source.providers?.map((provider) => provider.provider) ?? [],
      ) ?? [],
    ),
  ]
    .filter(isDeclaredUsageProvider)
    .sort();
  const providerSplit = useApiQuery(
    [
      'usage-view-split',
      scope.apiBase,
      scope.authorityKey,
      query.days,
      query.groupBy,
      query.projectSlug ?? null,
      providers,
    ],
    (signal) =>
      Promise.all(
        providers.map(async (provider) => ({
          provider,
          rows: (
            await fetchUsageRollup(
              { ...query, provider },
              { requestScope: scope, signal },
            )
          ).rows,
        })),
      ),
    {
      enabled:
        config.splitBy === 'provider' &&
        config.groupBy !== 'provider' &&
        providers.length > 0 &&
        scope.isCurrent(),
      staleTime: 30_000,
      refetchInterval: 30_000,
      retry: false,
    },
  );
  if (!scope.isCurrent()) return null;
  if (rollup.error)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load this usage view"
        action={
          <Button size="sm" onClick={() => void rollup.refetch()}>
            Retry
          </Button>
        }
      />
    );
  if (config.splitBy && providerSplit.error)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load the engine split"
        action={
          <Button size="sm" onClick={() => void providerSplit.refetch()}>
            Retry
          </Button>
        }
      />
    );
  if (!data || (config.splitBy && providerSplit.isLoading))
    return <SkeletonBlock count={1} label="Loading usage view" />;
  if (!data.rows.length)
    return (
      <Empty
        label={
          config.projectSlug
            ? 'No usage for this project in this period'
            : 'No usage recorded in this period'
        }
      />
    );

  const grouping = groupLabels[config.groupBy];
  const isSplit = config.splitBy && config.groupBy !== 'provider';
  const split = isSplit ? (providerSplit.data ?? []) : [];
  const isPartial =
    !data.coverage.length ||
    data.coverage.some((source) => source.state !== 'complete');
  const rows = data.rows.map((row) => {
    const parts = split.flatMap(({ provider, rows }, color) => {
      const result = rows.find((candidate) => candidate.key === row.key);
      return result ? [{ provider, color, row: result }] : [];
    });
    const completeSplit =
      parts.reduce((count, part) => count + part.row.receiptCount, 0) ===
      row.receiptCount;
    return { row, parts: completeSplit ? parts : [] };
  });
  const partialSplit = isSplit && rows.some(({ parts }) => !parts.length);
  const text = (row: UsageRollupRow) =>
    formatUsageValue(usageRowValue(row, config.measure), config.measure);
  const title = `${usageMeasures[config.measure]} by ${grouping.toLowerCase()}`;
  return (
    <>
      {isPartial && <p>Usage coverage is incomplete.</p>}
      {partialSplit && <p>Some usage could not be split by engine.</p>}
      <UsageSummary
        rows={data.rows}
        projectRows={projectsRollup.data?.rows}
        projectStatus={
          projectsRollup.error ? (
            <ErrorState
              variant="compact"
              title="Project usage is unavailable"
              action={
                <Button size="sm" onClick={() => void projectsRollup.refetch()}>
                  Retry
                </Button>
              }
            />
          ) : projectsRollup.isLoading ? (
            <SkeletonBlock count={1} label="Loading project usage" />
          ) : undefined
        }
        days={config.days}
        showEstimates={showEstimates}
      />
      {config.chart === 'table' ? (
        <div className="usage-rollup__table-wrap">
          <table aria-label={title}>
            <thead>
              <tr>
                <th scope="col">{grouping}</th>
                {isSplit && <th scope="col">Engine</th>}
                <th scope="col">{usageMeasures[config.measure]}</th>
                <th scope="col">Cost</th>
                <th scope="col">Cost source</th>
              </tr>
            </thead>
            <tbody>
              {rows.flatMap(({ row, parts }) =>
                (parts.length ? parts : [{ provider: 'All', row }]).map(
                  (part) => (
                    <tr key={JSON.stringify([row.key, part.provider])}>
                      <th scope="row">
                        {usageGroupLabel(row, config.groupBy)}
                      </th>
                      {isSplit && (
                        <td>
                          {engineDisplayLabel(part.provider) ?? part.provider}
                        </td>
                      )}
                      <td>{text(part.row)}</td>
                      <td>{usageRowCost(part.row, showEstimates)}</td>
                      <td>
                        {usageCostSource(
                          part.row,
                          showEstimates,
                          part.provider !== 'All' ||
                            config.groupBy === 'provider',
                        )}
                      </td>
                    </tr>
                  ),
                ),
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <h3>
            {isSplit
              ? config.groupBy === 'day'
                ? `${usageMeasures[config.measure]} per day, by engine`
                : `${title}, by engine`
              : title}
          </h3>
          {split.length > 0 && (
            <ul className="usage-views__legend" aria-label="Engines">
              {split.map(({ provider }, color) => (
                <li key={provider}>
                  <span
                    className="usage-chart__bar"
                    data-color={color % 4}
                    aria-hidden="true"
                  />
                  {engineDisplayLabel(provider) ?? provider}
                </li>
              ))}
            </ul>
          )}
          <UsageViewChart
            label={title}
            vertical={config.groupBy === 'day'}
            marks={rows.map(({ row, parts }) => {
              const value = usageRowValue(row, config.measure);
              const segments = parts.map((part) => ({
                key: part.provider,
                value: usageRowValue(part.row, config.measure) ?? 0,
                color: part.color,
              }));
              const matches =
                value !== undefined &&
                segments.reduce((total, part) => total + part.value, 0) ===
                  value;
              return {
                key: row.key,
                label: usageGroupLabel(row, config.groupBy),
                value,
                measurement: text(row),
                detail: [
                  usageRowCost(row, showEstimates),
                  ...(matches
                    ? parts.map(
                        (part) =>
                          `${engineDisplayLabel(part.provider) ?? part.provider} ${text(part.row)}`,
                      )
                    : []),
                ].join(' · '),
                segments: matches && segments.length ? segments : undefined,
              };
            })}
          />
        </>
      )}
    </>
  );
}

function usageCostSource(
  row: UsageRollupRow,
  showEstimates: boolean,
  singleEngine: boolean,
): string {
  const sources: string[] = [];
  if (row.reportedCostBuckets?.length || row.reportedCost) {
    const engine = singleEngine
      ? (engineDisplayLabel(row.provider) ?? row.provider)
      : undefined;
    sources.push(engine ? `Reported by ${engine}` : 'Reported by engines');
  }
  if (
    showEstimates &&
    (row.estimatedCostBuckets?.length || row.estimatedCost)
  ) {
    sources.push('Station estimate · API prices');
  }
  return sources.join(' · ') || '—';
}

function UsageSummary({
  rows,
  projectRows,
  projectStatus,
  days,
  showEstimates,
}: {
  rows: UsageRollupRow[];
  projectRows?: UsageRollupRow[];
  projectStatus?: ReactNode;
  days: UsageViewDefinition['days'];
  showEstimates: boolean;
}) {
  const { projects } = useProjects();
  const reported = new Map<string, number>();
  const estimated = new Map<string, number>();
  let tokens: number | undefined;
  for (const row of rows) {
    const value = usageRowValue(row, 'tokens');
    if (value !== undefined) tokens = (tokens ?? 0) + value;
    for (const [totals, buckets] of [
      [
        reported,
        row.reportedCostBuckets ?? (row.reportedCost ? [row.reportedCost] : []),
      ],
      [
        estimated,
        row.estimatedCostBuckets ??
          (row.estimatedCost ? [row.estimatedCost] : []),
      ],
    ] as const) {
      for (const { currency, amount } of buckets)
        totals.set(currency, (totals.get(currency) ?? 0) + amount);
    }
  }
  const busiest = projectRows?.reduce<
    { slug: string; tokens: number } | undefined
  >((top, row) => {
    const value = usageRowValue(row, 'tokens');
    return row.projectSlug &&
      value !== undefined &&
      (!top || value > top.tokens)
      ? { slug: row.projectSlug, tokens: value }
      : top;
  }, undefined);
  const cost = formatCostBuckets(
    Array.from(reported, ([currency, amount]) => ({ currency, amount })),
    Array.from(estimated, ([currency, amount]) => ({ currency, amount })),
    showEstimates,
  );
  return (
    <dl className="usage-views__summary">
      <div>
        <dt>Tokens, {days} days</dt>
        <dd>{tokens?.toLocaleString() ?? 'Not reported'}</dd>
      </div>
      <div>
        <dt>Cost, {days} days</dt>
        <dd>{cost ?? 'Not reported'}</dd>
      </div>
      <div>
        <dt>Busiest project</dt>
        <dd>
          {projectStatus ??
            (busiest
              ? (projects.find((project) => project.slug === busiest.slug)
                  ?.name ?? busiest.slug)
              : 'Not reported')}
        </dd>
      </div>
    </dl>
  );
}
