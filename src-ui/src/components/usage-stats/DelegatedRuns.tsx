import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { sessionLifecycleOutcome } from '@kontourai/station-contracts/session-lifecycle';
import { MS_PER_DAY } from '@kontourai/station-contracts/time';
import {
  useFeaturePreviewsQuery,
  useOrchestrationSessionsQuery,
} from '@kontourai/station-sdk';
import { Field, Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { pairedStationName } from '../../utils/pairedStationName';
import { STATION_FLEET_PREVIEW } from '../../views/station/station-sections';
import {
  Empty,
  FilteredEmpty,
  ReadFailure,
  SkeletonBlock,
  useRetainedReadFailure,
} from '../state';
import { UsageViewChart } from './UsageViewChart';
import { usagePeriods } from './usage-view-model';

type Days = (typeof usagePeriods)[number];
type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

export function useDelegatedRunsEnabled() {
  const previews = useFeaturePreviewsQuery();
  return previews.data?.some(
    (preview) => preview.id === STATION_FLEET_PREVIEW && preview.enabled,
  );
}

interface Run {
  station: string;
  label: string;
  started: number;
  updated: number;
  outcome: string;
}

function runOutcome(state: OrchestrationSessionSummary['lifecycleState']) {
  if (!state) return 'Unknown';
  switch (sessionLifecycleOutcome(state)) {
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Canceled';
    default:
      return 'Open';
  }
}

// A continuation shares its dispatch. Peer task IDs are only unique within
// that destination. Use the sender's authorized records, never a second copy
// from the remote inventory or a usage receipt for each turn.
function selectDelegatedRuns(sessions: OrchestrationSessionSummary[]): Run[] {
  const runs = new Map<string, Run>();
  for (const {
    delegation,
    createdAt,
    updatedAt,
    lifecycleState,
    threadId,
  } of sessions) {
    if (!delegation) continue;
    const {
      environmentKind: kind,
      environmentId,
      environmentName,
      taskId,
    } = delegation;
    const remote = kind === 'peer' || kind === 'ssh';
    const station = remote
      ? JSON.stringify([kind, environmentId || threadId])
      : 'local';
    const key = JSON.stringify([station, taskId]);
    const prior = runs.get(key);
    const created = Date.parse(createdAt);
    const started =
      prior &&
      Number.isFinite(prior.started) &&
      (!Number.isFinite(created) || prior.started < created)
        ? prior.started
        : created;
    const updated = Date.parse(updatedAt) || created;
    if (prior && prior.updated > updated) {
      prior.started = started;
      continue;
    }
    runs.set(key, {
      station,
      label:
        kind === 'peer'
          ? pairedStationName(environmentName)
          : kind === 'ssh'
            ? environmentName?.trim() || 'SSH computer'
            : 'This Station',
      started,
      updated,
      outcome: runOutcome(lifecycleState),
    });
  }
  return [...runs.values()];
}

// Give each destination one stable label across filters and date ranges.
function destinationLabels(runs: Run[]) {
  const labels = new Map<string, string>();
  const stations = new Map<string, Run>();
  for (const run of runs) {
    const prior = stations.get(run.station);
    if (!prior || prior.started < run.started) stations.set(run.station, run);
  }
  const reserved = new Set([
    'This Station',
    'Everywhere',
    'Unavailable Station',
  ]);
  const used = new Set<string>();
  for (const key of [...stations.keys()].sort()) {
    const { label } = stations.get(key)!;
    const base =
      key !== 'local' && reserved.has(label) ? `Remote · ${label}` : label;
    let name = base;
    let suffix = 2;
    while (used.has(name)) name = `${base} (${suffix++})`;
    used.add(name);
    labels.set(key, name);
  }
  return labels;
}

function groupRuns(
  runs: Run[],
  labels: Map<string, string>,
  station: string,
  group: string,
  days: Days,
  now: number,
) {
  const until = (Math.floor(now / MS_PER_DAY) + 1) * MS_PER_DAY;
  const from = until - days * MS_PER_DAY;
  const rows = new Map<string, number>();
  let count = 0;
  let undated = 0;
  for (const run of runs) {
    if (station && station !== run.station) continue;
    if (!Number.isFinite(run.started)) {
      undated++;
      continue;
    }
    if (run.started < from || run.started >= until) continue;
    count++;
    const key =
      group === 'Station'
        ? run.station
        : group === 'Outcome'
          ? run.outcome
          : new Date(run.started).toISOString().slice(0, 10);
    rows.set(key, (rows.get(key) ?? 0) + 1);
  }
  const marks = [...rows]
    .sort(([a, x], [b, y]) => (group === 'Day' ? a.localeCompare(b) : y - x))
    .map(([key, value]) => ({
      key,
      label: labels.get(key) ?? key,
      value,
      measurement: `${value.toLocaleString()} ${value === 1 ? 'run' : 'runs'}`,
    }));
  return { count, marks, undated };
}

export function DelegatedRuns({ days }: { days?: Days }) {
  const scope = useHostRequestAuthorityScope();
  if (!scope?.isCurrent())
    return <Empty label="Connect to this Station to view delegated runs." />;
  return (
    <RunChart
      key={JSON.stringify([scope.apiBase, scope.authorityKey])}
      scope={scope}
      days={days}
    />
  );
}

function RunChart({ scope, days }: { scope: Scope; days?: Days }) {
  const id = useId();
  const [period, setPeriod] = useState<Days>(14);
  const [group, setGroup] = useState('Station');
  const [station, setStation] = useState('');
  const now = useCoarseNow();
  const query = useOrchestrationSessionsQuery(
    { select: selectDelegatedRuns, retry: false },
    scope,
  );
  const failure = useRetainedReadFailure(query, { held: true });
  if (failure)
    return (
      <ReadFailure
        thing="delegated runs"
        failure={failure}
        onRetry={() => void query.refetch()}
      />
    );
  if (!query.data)
    return <SkeletonBlock count={2} label="Loading delegated runs" />;
  if (!query.data.length)
    return (
      <Empty variant="compact" label="Tasks you delegate will appear here." />
    );

  const labels = destinationLabels(query.data);
  const { count, marks, undated } = groupRuns(
    query.data,
    labels,
    station,
    group,
    days ?? period,
    now,
  );

  return (
    <section
      className="usage-views__panel delegated-runs"
      aria-label="Delegated runs"
    >
      <div className="usage-views__controls delegated-runs__controls">
        {days === undefined && (
          <Field label="Period" htmlFor={`${id}-period`}>
            <Select
              id={`${id}-period`}
              value={period}
              onChange={(event) =>
                setPeriod(Number(event.target.value) as Days)
              }
            >
              {usagePeriods.map((value) => (
                <option key={value} value={value}>
                  {value} days
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Group by" htmlFor={`${id}-group`}>
          <Select
            id={`${id}-group`}
            value={group}
            onChange={(event) => setGroup(event.target.value)}
          >
            <option>Station</option>
            <option>Outcome</option>
            <option>Day</option>
          </Select>
        </Field>
        <Field label="Runs on" htmlFor={`${id}-station`}>
          <Select
            id={`${id}-station`}
            value={station}
            onChange={(event) => setStation(event.target.value)}
          >
            <option value="">Everywhere</option>
            {station && !labels.has(station) && (
              <option value={station}>Unavailable Station</option>
            )}
            {[...labels].map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {count ? (
        <>
          <div className="usage-views__title">
            <h3>
              {count.toLocaleString()} delegated {count === 1 ? 'run' : 'runs'}
            </h3>
          </div>
          <UsageViewChart
            label={`Delegated runs by ${group.toLowerCase()}`}
            hint={
              group === 'Outcome'
                ? 'Paired tasks show the original outcome. Open the chat for later replies.'
                : 'By start date (UTC) · Tokens and costs are recorded where the task ran.'
            }
            marks={marks}
            showValues
          />
        </>
      ) : station ? (
        <FilteredEmpty
          query={labels.get(station) ?? 'Unavailable Station'}
          noun="this period"
          onClear={() => setStation('')}
        />
      ) : (
        <Empty variant="compact" label="0 delegated runs in this period" />
      )}
      {undated > 0 && <small>{undated} omitted without a start date.</small>}
    </section>
  );
}
