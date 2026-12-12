import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { UsageRollupRow } from '@kontourai/station-contracts/usage-rollup';
import { useApiQuery } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import {
  useEngineAccountsQuery,
  useEngineAccountUsageQuery,
} from '@kontourai/station-sdk/engine-accounts';
import {
  fetchUsageRollup,
  type UsageRollupQuery,
  useUsageRollupQuery,
} from '@kontourai/station-sdk/usage-rollup-query';
import { usageRowCost, usageRowValue } from './usage-view-model';

type LocalQuery = Pick<
  UsageRollupQuery,
  'days' | 'projectSlug' | 'pageSize'
> & {
  localOnly: true;
};

export function OutsideEngineUsage({
  rows,
  query,
  scope,
  showEstimates,
}: {
  rows: UsageRollupRow[];
  query: LocalQuery;
  scope: ApiRequestScope;
  showEstimates: boolean;
}) {
  if (!rows.length) return null;
  return (
    <div className="usage-rollup__table-wrap">
      <table className="usage-views__outside-engines">
        <caption>Outside engines, by engine and provider</caption>
        <thead>
          <tr>
            <th scope="col">Engine</th>
            <th scope="col">Current subscription</th>
            <th scope="col">Tokens</th>
            <th scope="col">Cost</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const source = usageCostSource(row, showEstimates, true);
            return (
              <tr key={row.key}>
                <th scope="row">
                  {engineDisplayLabel(row.provider) ?? row.provider}
                </th>
                <td>
                  {(row.provider === 'claude' ||
                    row.provider === 'codex' ||
                    row.provider === 'muse') &&
                  row.receiptCount > 0 ? (
                    <Subscription
                      key={row.provider}
                      row={row}
                      query={query}
                      scope={scope}
                    />
                  ) : (
                    '—'
                  )}
                </td>
                <td>
                  {usageRowValue(row, 'tokens')?.toLocaleString() ??
                    'Not reported'}
                </td>
                <td>
                  {usageRowCost(row, showEstimates)}
                  {source !== '—' && (
                    <div className="usage-views__cost-source">{source}</div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Subscription({
  query,
  row,
  scope,
}: {
  query: LocalQuery;
  row: UsageRollupRow;
  scope: ApiRequestScope;
}) {
  const rollup = useUsageRollupQuery(
    { ...query, groupBy: 'connection', provider: row.provider },
    { requestScope: scope, requireRequestScope: true },
  );
  const matches = rollup.isSuccess && rollup.data.rows.length === 1;
  const only = matches ? rollup.data.rows[0] : undefined;
  if (!only?.connectionId || only.receiptCount !== row.receiptCount) return '—';

  return (
    <AccountPlan
      key={only.connectionId}
      connectionId={only.connectionId}
      query={query}
      row={row}
      scope={scope}
    />
  );
}

function AccountPlan({
  connectionId,
  query,
  row,
  scope,
}: {
  connectionId: string;
  query: LocalQuery;
  row: UsageRollupRow;
  scope: ApiRequestScope;
}) {
  const accounts = useEngineAccountsQuery(connectionId, scope, true);
  // The default account selector can point to a different credential folder
  // today. Only a recorded saved profile can identify the same account here.
  const eligible =
    accounts.isSuccess && accounts.data.engine === row.provider
      ? accounts.data.accounts.filter(
          (account) =>
            account.ref !== null &&
            account.authState === 'authenticated' &&
            (row.provider === 'muse' || account.providerAllowance?.enabled),
        )
      : [];
  const refs = eligible.map(({ ref }) => ref);
  const tokens = usageRowValue(row, 'tokens');
  // A connection can contain usage from several profiles over the period.
  // Only ask a provider for the current plan of the account that covers the
  // entire engine row. Account labels alone don't establish attribution.
  const attribution = useApiQuery(
    [
      'usage-engine-account-attribution',
      scope.apiBase,
      scope.authorityKey,
      query,
      row.provider,
      row.receiptCount,
      tokens ?? null,
      connectionId,
      refs,
    ],
    async (signal) => {
      const candidates = await Promise.all(
        refs.map(async (ref) => ({
          ref,
          rows: (
            await fetchUsageRollup(
              {
                ...query,
                groupBy: 'provider',
                provider: row.provider,
                connectionId,
                credentialProfileRef: ref,
              },
              { requestScope: scope, signal },
            )
          ).rows,
        })),
      );
      const matched = candidates.filter(
        ({ rows }) =>
          rows.length === 1 &&
          rows[0].receiptCount === row.receiptCount &&
          usageRowValue(rows[0], 'tokens') === tokens,
      );
      return matched.length === 1 ? matched[0] : null;
    },
    {
      enabled: refs.length > 0,
      staleTime: 30_000,
      refetchInterval: 30_000,
      retry: false,
      keepPreviousData: false,
    },
  );
  const account =
    attribution.isSuccess && attribution.data
      ? eligible.find(({ ref }) => ref === attribution.data?.ref)
      : undefined;
  const usage = useEngineAccountUsageQuery(
    connectionId,
    account?.ref ?? null,
    scope,
    Boolean(account),
  );
  const plan = account && usage.isSuccess ? usage.data.planLabel : undefined;
  if (!plan || !account) return '—';
  return account.providerAllowance
    ? `${account.providerAllowance.provider} · ${plan}`
    : plan;
}

export function usageCostSource(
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
