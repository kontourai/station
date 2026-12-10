import type { TurnProvenanceEnvelope } from '@kontourai/station-contracts/turn-provenance';
import { formatMeasuredTokens } from '@kontourai/station-shared/usage-measurement';
import { formatDuration } from '../../utils/relativeTime';
import { formatCostBuckets } from '../conversation-stats/cost-buckets';

export function ReplySignature({
  model,
  envelope,
}: {
  model: string | undefined;
  envelope: TurnProvenanceEnvelope | undefined;
}) {
  const usage =
    envelope?.usage.state === 'observed' ? envelope.usage.value : undefined;
  const tokens =
    usage?.totalTokens ??
    (usage?.inputTokens !== undefined && usage.outputTokens !== undefined
      ? usage.inputTokens + usage.outputTokens
      : undefined);
  const metrics = envelope?.replyMetrics;
  const cost = formatCostBuckets(
    metrics?.reportedCost,
    metrics?.estimatedCost,
    'signature',
  );
  return (
    <fieldset className="message-action-bar__meta" aria-label="Reply signature">
      <span>{model ?? 'Model not recorded'}</span>
      <span>
        {tokens === undefined
          ? 'Tokens not reported'
          : `${formatMeasuredTokens(tokens)} tokens`}
      </span>
      <span>{cost ?? 'Cost not reported'}</span>
      <span>
        {metrics?.durationMs === undefined
          ? 'Duration not recorded'
          : formatDuration(metrics.durationMs)}
      </span>
    </fieldset>
  );
}
