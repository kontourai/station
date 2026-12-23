import { parseEngineId } from '@kontourai/station-contracts/agent-identity';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type {
  UsageCoverage,
  UsageProviderCoverage,
  UsageReceipt,
} from '@kontourai/station-contracts/usage-rollup';
import { formatCostAmount } from '@kontourai/station-shared/usage-measurement';
import { formatCost } from '../../lib/cost-formatting';
import { formatDateTime } from '../../utils/relativeTime';
import { BrandIcon } from '../icons/BrandIcon';
import { StatusChip } from '../StatusChip';
import { UsageDetails } from './UsageDetails';
import './UsageRecords.css';

function providerName(provider: string) {
  return engineDisplayLabel(provider) ?? provider;
}

export function UsageProvider({ provider }: { provider: string }) {
  const name = providerName(provider);
  return (
    <span className="usage-provider">
      <BrandIcon
        size={20}
        name={name}
        engineId={parseEngineId(provider) ?? undefined}
      />
      {name}
    </span>
  );
}

const coverageDates = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeZone: 'UTC',
});

// Station validates every provider and omitted receipt against the same UTC days.
function CoveragePeriod({ source }: { source: UsageCoverage }) {
  const {
    window: { from, to },
    droppedReceiptCount: omitted,
  } = source;
  const start = Date.parse(from);
  const end = Date.parse(to);
  return (
    <p className="usage-record__period">
      {Number.isFinite(start) && Number.isFinite(end) && start <= end
        ? `${coverageDates.formatRange(start, end)} UTC`
        : 'Period unknown'}
      {omitted !== undefined && omitted > 0 && (
        <span>
          {omitted === 1
            ? '1 usage record omitted'
            : `${omitted.toLocaleString()} usage records omitted`}
        </span>
      )}
    </p>
  );
}

type CoverageSource = UsageCoverage | UsageProviderCoverage;

function ReportedTurns({ source }: { source: CoverageSource }) {
  const { usageReportedTurnCount: reported, observedTurnCount: observed } =
    source;
  const name =
    'stationId' in source ? source.stationId : providerName(source.provider);
  return (
    <div>
      <dt>Turns reported</dt>
      <dd>
        {reported?.toLocaleString() ?? '—'} /{' '}
        {observed?.toLocaleString() ?? '—'}
      </dd>
      {reported !== undefined &&
        observed !== undefined &&
        observed > 0 &&
        reported <= observed && (
          <dd className="usage-values__meter">
            <meter
              aria-label={`Turns reported by ${name}`}
              value={reported}
              max={observed}
            />
          </dd>
        )}
    </div>
  );
}

function coverageLabel(value: string = 'unknown') {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function CoverageLine({ source }: { source: CoverageSource }) {
  const observed = formatDateTime(source.observedThrough);
  return (
    <div className="usage-record">
      <div className="usage-record__header">
        <strong>
          {'stationId' in source ? (
            source.stationId
          ) : (
            <UsageProvider provider={source.provider} />
          )}
        </strong>
        <StatusChip tone={source.state === 'complete' ? 'positive' : 'caution'}>
          {coverageLabel(source.state)}
        </StatusChip>
      </div>
      {'stationId' in source && <CoveragePeriod source={source} />}
      {source.reason && <p>{source.reason}</p>}
      <dl className="usage-values">
        <ReportedTurns source={source} />
        <div>
          <dt>Freshness</dt>
          <dd>{coverageLabel(source.freshness)}</dd>
        </div>
        <div>
          <dt>Last seen (local)</dt>
          <dd>
            {observed ? (
              <time dateTime={source.observedThrough}>{observed}</time>
            ) : (
              'Unknown'
            )}
          </dd>
        </div>
      </dl>
    </div>
  );
}

export function CoverageRecords({
  coverage,
}: {
  coverage: readonly UsageCoverage[];
}) {
  return coverage.map((item) => (
    <section key={item.stationId} aria-label={item.stationId}>
      <CoverageLine source={item} />
      {item.providers?.map((provider) => (
        <CoverageLine key={provider.provider} source={provider} />
      ))}
    </section>
  ));
}

export function UsageReceiptRecord({
  receipt,
  showEstimates,
}: {
  receipt: UsageReceipt;
  showEstimates: boolean;
}) {
  const retail = receipt.retailEquivalent;
  return (
    <article className="usage-record">
      <div className="usage-record__header">
        <strong>
          <UsageProvider provider={receipt.provider} />
        </strong>
        <StatusChip>{receipt.pricing?.status ?? 'unpriced'}</StatusChip>
      </div>
      <p>
        {receipt.model ?? 'Model unreported'} · {receipt.stationId}
      </p>
      <time dateTime={receipt.observedAt}>
        {formatDateTime(
          receipt.observedAt,
          receipt.observedAt ?? 'Ingestion time unknown',
        )}
      </time>
      <dl className="usage-values">
        <div>
          <dt>Input tokens</dt>
          <dd>{receipt.inputTokens?.toLocaleString() ?? '—'}</dd>
        </div>
        <div>
          <dt>Output tokens</dt>
          <dd>{receipt.outputTokens?.toLocaleString() ?? '—'}</dd>
        </div>
        <div>
          <dt>Reported cost</dt>
          <dd>{formatCost(receipt.reportedCost, 'reported') ?? '—'}</dd>
        </div>
        {showEstimates && receipt.estimatedCost && (
          <div>
            <dt>Estimate</dt>
            <dd>
              {formatCost(receipt.estimatedCost, 'estimated', showEstimates)}
            </dd>
          </div>
        )}
        {showEstimates && (
          <div>
            <dt>Published-rate retail</dt>
            <dd>
              {retail && retail.state !== 'unavailable'
                ? `${formatCostAmount(retail.amount, 6)} ${retail.currency} est. (${retail.state})`
                : 'Unavailable'}
            </dd>
          </div>
        )}
      </dl>
      {showEstimates && retail && retail.state !== 'unavailable' && (
        <UsageDetails label="Rate source">
          <dl className="usage-values">
            <div>
              <dt>Route</dt>
              <dd>{retail.basis.routeId}</dd>
            </div>
            <div>
              <dt>Tariff</dt>
              <dd>{retail.basis.tariffId}</dd>
            </div>
            <div>
              <dt>Source</dt>
              <dd>{retail.basis.sourceUrl}</dd>
            </div>
          </dl>
        </UsageDetails>
      )}
      {(receipt.conversationId || receipt.taskId) && (
        <div className="usage-record__links">
          {receipt.conversationId && (
            <a href={`/chat/${encodeURIComponent(receipt.conversationId)}`}>
              Conversation
            </a>
          )}
          {receipt.taskId && (
            <a href={`/tasks/${encodeURIComponent(receipt.taskId)}`}>Task</a>
          )}
        </div>
      )}
    </article>
  );
}
