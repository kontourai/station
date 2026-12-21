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

export function UsageProvider({ provider }: { provider: string }) {
  const name = engineDisplayLabel(provider) ?? provider;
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

function CoverageLine({
  source,
}: {
  source: UsageCoverage | UsageProviderCoverage;
}) {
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
          {source.state}
        </StatusChip>
      </div>
      {source.reason && <p>{source.reason}</p>}
      <dl className="usage-values">
        <div>
          <dt>Turns reported</dt>
          <dd>
            {source.usageReportedTurnCount ?? '—'} /{' '}
            {source.observedTurnCount ?? '—'}
          </dd>
        </div>
        <div>
          <dt>Freshness</dt>
          <dd>{source.freshness ?? 'Unknown'}</dd>
        </div>
        <div>
          <dt>Observed through</dt>
          <dd>{source.observedThrough ?? 'Unknown'}</dd>
        </div>
        <div>
          <dt>Window</dt>
          <dd>
            {source.window.from} to {source.window.to}
          </dd>
        </div>
      </dl>
      {'droppedReceiptCount' in source &&
        source.droppedReceiptCount !== undefined && (
          <p>
            {source.droppedReceiptCount} usage records omitted
            {source.droppedReceiptWindow && (
              <>
                {' '}
                for {source.droppedReceiptWindow.from} to{' '}
                {source.droppedReceiptWindow.to}
              </>
            )}
          </p>
        )}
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
