import type { TurnProvenanceEnvelope } from '@kontourai/station-contracts/turn-provenance';
import { formatMeasuredTokens } from '@kontourai/station-shared/usage-measurement';
import {
  formatCostBuckets,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import { absoluteTime, formatDuration } from '../../utils/relativeTime';

export function ReplySignature({
  model,
  envelope,
  showTime,
}: {
  model: string | undefined;
  envelope: TurnProvenanceEnvelope | undefined;
  showTime: boolean;
}) {
  const showEstimates = useShowEstimatedCosts();
  const usage =
    envelope?.usage.state === 'observed' ? envelope.usage.value : undefined;
  const tokens =
    usage?.totalTokens ??
    (usage?.inputTokens !== undefined || usage?.outputTokens !== undefined
      ? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)
      : undefined);
  const metrics = envelope?.replyMetrics;
  const cost = formatCostBuckets(
    metrics?.reportedCost,
    metrics?.estimatedCost,
    showEstimates,
    'signature',
  );
  const settledAt =
    showTime && envelope ? Date.parse(envelope.observedAt) : NaN;
  const duration = metrics?.durationMs;
  if (
    !model &&
    tokens === undefined &&
    !cost &&
    duration === undefined &&
    !Number.isFinite(settledAt)
  )
    return null;
  return (
    <fieldset className="message-action-bar__meta" aria-label="Reply signature">
      {model && <span>{model}</span>}
      {tokens !== undefined && (
        <span>{formatMeasuredTokens(tokens)} tokens</span>
      )}
      {cost && <span>{cost}</span>}
      {duration !== undefined && <span>{formatDuration(duration)}</span>}
      {envelope && Number.isFinite(settledAt) && (
        <time dateTime={envelope.observedAt}>{absoluteTime(settledAt)}</time>
      )}
    </fieldset>
  );
}
