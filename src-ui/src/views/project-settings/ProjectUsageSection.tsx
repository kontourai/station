import {
  projectUsageTotals,
  type UsageRollupRow,
} from '@kontourai/station-contracts/usage-rollup';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { useUsageRollupQuery } from '@kontourai/station-sdk/usage-rollup-query';
import {
  formatMeasuredTokens,
  UNREPORTED_MEASUREMENT_TEXT,
} from '@kontourai/station-shared/usage-measurement';
import { InlineLink } from '../../components/InlineLink';
import { PageSection } from '../../components/PageSection';
import {
  describeReadFailureDetail,
  Empty,
  ErrorState,
  SkeletonBlock,
  useRetainedReadFailure,
} from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  formatCostBuckets,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import {
  MODEL_NOT_REPORTED,
  modelIdLabels,
} from '../../utils/modelCapabilities';
import { settingsDeepLinkUrl } from '../settings/settings-deep-link';

const DAYS = 30;

function rowEstimates(row: UsageRollupRow) {
  return (
    row.estimatedCostBuckets ?? (row.estimatedCost ? [row.estimatedCost] : [])
  );
}

/** A row priced only by an estimate that is turned off is hidden, not unreported. */
function rowCost(row: UsageRollupRow, showEstimates: boolean): string {
  const reported =
    row.reportedCostBuckets ?? (row.reportedCost ? [row.reportedCost] : []);
  const estimates = rowEstimates(row);
  if (!showEstimates && reported.length === 0 && estimates.length > 0)
    return 'Hidden';
  return (
    formatCostBuckets(reported, estimates, showEstimates) ??
    UNREPORTED_MEASUREMENT_TEXT
  );
}

function isRefusal(error: unknown): boolean {
  return error instanceof StationHttpError && [401, 403].includes(error.status);
}

function UsageTable({
  caption,
  rows,
  label,
  showEstimates,
}: {
  caption: string;
  rows: readonly UsageRollupRow[];
  label: (row: UsageRollupRow) => React.ReactNode;
  showEstimates: boolean;
}) {
  return (
    <table className="project-settings__usage-table">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Name</th>
          <th scope="col">Tokens</th>
          <th scope="col">Cost</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <th scope="row">{label(row)}</th>
            <td>{formatMeasuredTokens(projectUsageTotals([row]).total)}</td>
            <td>{rowCost(row, showEstimates)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function useProjectUsage(slug: string, groupBy: 'task' | 'model') {
  const scope = useHostRequestAuthorityScope();
  return useUsageRollupQuery(
    { days: DAYS, groupBy, projectSlug: slug, localOnly: true, pageSize: 100 },
    { requestScope: scope ?? undefined, requireRequestScope: true },
  );
}

function UsageNote({ children }: { children: React.ReactNode }) {
  return <p className="project-settings__usage-note">{children}</p>;
}

/** What the figures leave out: unread records, hidden estimates or no price. */
function UsageNotes({
  coverage,
  rows,
  showEstimates,
}: {
  coverage: readonly { state: string }[];
  rows: readonly UsageRollupRow[];
  showEstimates: boolean;
}) {
  const estimated = rows.filter((row) => rowEstimates(row).length > 0);
  const incomplete =
    coverage.length === 0 || coverage.some(({ state }) => state !== 'complete');
  return (
    <>
      {incomplete && (
        <UsageNote>Some usage may be missing, so totals may be low.</UsageNote>
      )}
      {!showEstimates && estimated.length > 0 && (
        <UsageNote>
          Estimated costs are hidden. Change this in{' '}
          <InlineLink
            to={settingsDeepLinkUrl({
              view: 'chat',
              highlight: 'under-each-answer',
            })}
          >
            Settings › Chat › Under each answer
          </InlineLink>
          .
        </UsageNote>
      )}
      {showEstimates &&
        estimated.some((row) => row.pricingStatus !== 'priced') && (
          <UsageNote>
            Some usage has no price, so estimates may be low.
          </UsageNote>
        )}
    </>
  );
}

function ModelUsage({
  query,
  failure,
  unread,
  showEstimates,
}: {
  query: ReturnType<typeof useProjectUsage>;
  failure: ReturnType<typeof useRetainedReadFailure>;
  unread: boolean;
  showEstimates: boolean;
}) {
  if (unread)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load usage by model"
        description={failure && describeReadFailureDetail(failure.error)}
        retrying={failure?.retrying ?? query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  if (!query.data)
    return <SkeletonBlock count={1} label="Loading usage by model" />;
  const nameOf = modelIdLabels(
    query.data.rows.flatMap(({ model }) => (model ? [model] : [])),
  );
  return (
    <UsageTable
      caption="By model"
      rows={query.data.rows}
      showEstimates={showEstimates}
      label={({ model }) =>
        model ? <span title={model}>{nameOf(model)}</span> : MODEL_NOT_REPORTED
      }
    />
  );
}

/**
 * #5068: what this Project's Sessions used over the last 30 days on this
 * Station, by Task (the Project chats' share, its coordinator's, is its own row) and by model.
 */
export function ProjectUsageSection({ slug }: { slug: string }) {
  const scope = useHostRequestAuthorityScope();
  const showEstimates = useShowEstimatedCosts();
  const byTask = useProjectUsage(slug, 'task');
  const byModel = useProjectUsage(slug, 'model');
  const taskRows = byTask.data?.rows ?? [];
  const modelRows = byModel.data?.rows ?? [];
  const coverage = byTask.data?.coverage ?? [];
  const { total, coordinator } = projectUsageTotals(taskRows);
  const ordered = [...taskRows].sort(
    (a, b) => Number(!!a.taskId) - Number(!!b.taskId),
  );

  // A failed refresh keeps its last answer in the cache. These figures may no
  // longer be this device's to see, so a failure replaces them. A refused model
  // read speaks for the same Project: only a later Task answer outlives it.
  const taskFailure = useRetainedReadFailure(byTask, { held: true });
  const modelFailure = useRetainedReadFailure(byModel, { held: true });
  const failure =
    taskFailure ??
    (isRefusal(modelFailure?.error) &&
    byTask.dataUpdatedAt <= byModel.errorUpdatedAt
      ? modelFailure
      : null);
  // Station answers 200 with no rows when it could not read its own records.
  const unread =
    taskRows.length === 0 &&
    coverage.some(({ state }) => state === 'offline' || state === 'stale');
  // Every Task row has a model row, so an empty answer is a failed one.
  const modelsUnread =
    modelFailure !== null || (!!byModel.data && modelRows.length === 0);

  return (
    <PageSection
      id="section-usage"
      className="project-settings__section"
      title={`Last ${DAYS} days`}
      description="Tokens and cost for this Project's Sessions on this Station."
    >
      {!scope?.isCurrent() ? (
        <Empty label="Connect to this Station to view usage" />
      ) : failure || unread ? (
        <ErrorState
          variant="compact"
          title="Couldn't load usage"
          description={failure && describeReadFailureDetail(failure.error)}
          retrying={failure?.retrying ?? byTask.isFetching}
          onRetry={() => {
            void byTask.refetch();
            void byModel.refetch();
          }}
        />
      ) : !byTask.data ? (
        <SkeletonBlock count={2} label="Loading usage" />
      ) : taskRows.length === 0 ? (
        <Empty
          label="Nothing reported yet"
          description="Usage appears after a Session in this Project reports it."
        />
      ) : (
        <div className="content-stack">
          <dl className="project-settings__usage-totals">
            <div>
              <dt>Total tokens</dt>
              <dd>{formatMeasuredTokens(total)}</dd>
            </div>
            <div>
              <dt>Project chat tokens</dt>
              <dd>{formatMeasuredTokens(coordinator)}</dd>
            </div>
          </dl>
          <UsageNotes
            coverage={coverage}
            rows={modelsUnread ? taskRows : [...taskRows, ...modelRows]}
            showEstimates={showEstimates}
          />
          <UsageTable
            caption="By Task"
            rows={ordered}
            showEstimates={showEstimates}
            label={(row) =>
              row.taskId ? `Task ${row.taskId.slice(0, 8)}` : 'Project chats'
            }
          />
          <ModelUsage
            query={byModel}
            failure={modelFailure}
            unread={modelsUnread}
            showEstimates={showEstimates}
          />
        </div>
      )}
    </PageSection>
  );
}
