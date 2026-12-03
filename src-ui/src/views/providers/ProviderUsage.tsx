import {
  useGlobalKnowledgeStatusQuery,
  useUsageRollupQuery,
} from '@kontourai/station-sdk';
import { PageSection } from '../../components/PageSection';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { formatTokenCount } from '../../utils/formatTokenCount';
import type { ProviderConnection } from '../provider-settings/types';

/** Tokens sent and what they cost, for the last seven days, read from receipts. */
function useSentLastWeek(providerId: string) {
  const scope = useHostRequestAuthorityScope();
  const rollup = useUsageRollupQuery(
    { days: 7, modelConnectionId: providerId, groupBy: 'modelConnection' },
    { requestScope: scope ?? undefined, requireRequestScope: true },
  );
  const rows = rollup.data?.rows ?? [];
  const tokens = rows.reduce(
    (sum, row) => sum + (row.inputTokens ?? 0) + (row.outputTokens ?? 0),
    0,
  );
  const priced = rows.flatMap((row) =>
    row.reportedCost ? [row.reportedCost] : [],
  );
  const currency = priced[0]?.currency;
  const cost =
    currency && priced.every((entry) => entry.currency === currency)
      ? `${priced.reduce((sum, entry) => sum + entry.amount, 0).toFixed(2)} ${currency}`
      : undefined;
  return { rollup, tokens, cost };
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
  const { rollup, tokens, cost } = useSentLastWeek(provider.id);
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
      <dl className="provider-page__facts provider-page__usage">
        <dt>Sent, last 7 days</dt>
        <dd>
          {rollup.isLoading
            ? '…'
            : rollup.isError
              ? 'Not available'
              : `${formatTokenCount(tokens)} tokens`}
        </dd>
        <dt>Cost</dt>
        <dd>
          {kind === 'local' ? 'Free · runs locally' : (cost ?? 'Not priced')}
        </dd>
        {indexed !== undefined && (
          <>
            <dt>Indexed</dt>
            <dd>{indexed.toLocaleString()} pieces</dd>
          </>
        )}
      </dl>
      {kind === 'proxy' && (
        <p className="provider-page__quiet provider-page__cost">
          Counts what Station's own engine sent. An engine that connects through
          it counts its own.
        </p>
      )}
    </PageSection>
  );
}
