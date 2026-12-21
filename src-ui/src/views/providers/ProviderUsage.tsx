import {
  useGlobalKnowledgeStatusQuery,
  useUsageRollupQuery,
} from '@kontourai/station-sdk';
import { PageSection } from '../../components/PageSection';
import {
  usageRowCost,
  usageRowValue,
} from '../../components/usage-stats/usage-view-model';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { formatTokenCount } from '../../utils/formatTokenCount';
import type { ProviderConnection } from '../provider-settings/types';

/** Input and output tokens and reported cost from this provider’s receipts. */
function useRecordedUsage(providerId: string) {
  const scope = useHostRequestAuthorityScope();
  const rollup = useUsageRollupQuery(
    {
      days: 7,
      localOnly: true,
      modelConnectionId: providerId,
      groupBy: 'modelConnection',
    },
    { requestScope: scope ?? undefined, requireRequestScope: true },
  );
  const { rows, coverage } = rollup.data ?? {};
  const unavailable = coverage?.some(
    (source) =>
      source.state === 'offline' ||
      source.state === 'stale' ||
      source.freshness === 'stale',
  );
  if (!scope || rollup.isError || !rows || unavailable) {
    const status = scope && rollup.isLoading ? '…' : 'Not available';
    return { tokens: status, cost: status };
  }
  if (rows.length === 0)
    return { tokens: 'Not reported', cost: 'Not reported' };
  const [row] = rows;
  if (rows.length !== 1 || row.modelConnectionId !== providerId) {
    return { tokens: 'Not available', cost: 'Not available' };
  }
  const tokens = usageRowValue(row, 'tokens');
  return {
    tokens:
      tokens === undefined
        ? 'Not reported'
        : `${formatTokenCount(tokens)} tokens`,
    cost: usageRowCost(row, false),
    incomplete:
      !coverage?.length ||
      coverage.some((source) => source.state !== 'complete'),
  };
}

/**
 * The usage side of a proxy's or a local provider's page. A proxy forwards to
 * accounts it holds itself, so what is left is not visible to Station and the
 * page says so; a local provider has nothing to run out of.
 */
export function ProviderUsage({
  provider,
  kind,
}: {
  provider: Pick<ProviderConnection, 'id' | 'name'>;
  kind: 'proxy' | 'local';
}) {
  const { tokens, cost, incomplete } = useRecordedUsage(provider.id);
  const knowledge = useGlobalKnowledgeStatusQuery();
  const indexed =
    kind === 'local' && knowledge.data?.embedding?.id === provider.id
      ? knowledge.data.stats.totalChunks
      : undefined;
  return (
    <PageSection
      title={kind === 'proxy' ? "What's left" : 'Usage'}
      headingAs="h2"
    >
      {kind === 'proxy' && (
        <p className="provider-page__quiet">
          <strong className="provider-page__lead">
            Not visible to Station
          </strong>
          {`${provider.name} holds the real accounts. Check its own dashboard for limits.`}
        </p>
      )}
      {incomplete && (
        <p className="provider-page__quiet provider-page__cost">
          Usage coverage is incomplete.
        </p>
      )}
      <dl className="page-facts provider-page__usage">
        <dt>Recorded, last 7 days</dt>
        <dd>{tokens}</dd>
        <dt>{kind === 'local' ? 'Cost' : 'Reported cost'}</dt>
        <dd>{kind === 'local' ? 'Free · runs locally' : cost}</dd>
        {indexed !== undefined && (
          <>
            <dt>Indexed</dt>
            <dd>{indexed.toLocaleString()} pieces</dd>
          </>
        )}
      </dl>
      {kind === 'proxy' && (
        <p className="provider-page__quiet provider-page__cost">
          Includes input and output recorded by Station's own engine. Other
          engines track their usage separately.
        </p>
      )}
    </PageSection>
  );
}
