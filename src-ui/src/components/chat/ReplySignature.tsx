import type { TurnProvenanceEnvelope } from '@kontourai/station-contracts/turn-provenance';
import { formatMeasuredTokens } from '@kontourai/station-shared/usage-measurement';
import {
  formatCostBuckets,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import { absoluteTime, formatDuration } from '../../utils/relativeTime';
import {
  CalendarGlyph,
  ChartGlyph,
  EngineGlyph,
  MoneyGlyph,
  TimeGlyph,
} from '../icons/Glyph';
import {
  DEFAULT_REPLY_SIGNATURE,
  useReplySignature,
} from './reply-signature-fields';

export function ReplySignature({
  model,
  envelope,
  customizable,
}: {
  model: string | undefined;
  envelope: TurnProvenanceEnvelope | undefined;
  customizable: boolean;
}) {
  const replySignature = useReplySignature();
  const showEstimatedCosts = useShowEstimatedCosts();
  const fields = customizable
    ? { ...DEFAULT_REPLY_SIGNATURE, ...replySignature }
    : DEFAULT_REPLY_SIGNATURE;
  const usage =
    fields.tokens && envelope?.usage.state === 'observed'
      ? envelope.usage.value
      : undefined;
  const tokens =
    usage?.totalTokens ??
    (usage?.inputTokens !== undefined || usage?.outputTokens !== undefined
      ? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)
      : undefined);
  const metrics = envelope?.replyMetrics;
  const cost = fields.cost
    ? formatCostBuckets(
        metrics?.reportedCost,
        metrics?.estimatedCost,
        showEstimatedCosts,
        'signature',
      )
    : undefined;
  const settledAt =
    fields.time && envelope ? Date.parse(envelope.observedAt) : NaN;
  const duration = fields.duration ? metrics?.durationMs : undefined;
  const time = absoluteTime(settledAt);
  const modelName = fields.model ? model : undefined;
  if (
    !modelName &&
    !cost &&
    duration === undefined &&
    tokens === undefined &&
    !time
  )
    return null;

  return (
    <fieldset className="message-action-bar__meta" aria-label="Reply signature">
      {modelName && (
        <span>
          <EngineGlyph />
          <span className="sr-only">Model: </span>
          <span>{modelName}</span>
        </span>
      )}
      {cost && (
        <span
          title={
            cost.includes(' est.')
              ? 'Estimated at API prices. Flat-rate subscriptions bill separately.'
              : undefined
          }
        >
          <MoneyGlyph />
          <span className="sr-only">Cost: </span>
          <span>{cost}</span>
        </span>
      )}
      {duration !== undefined && (
        <span>
          <TimeGlyph />
          <span className="sr-only">Duration: </span>
          <span>{formatDuration(duration)}</span>
        </span>
      )}
      {tokens !== undefined && (
        <span>
          <ChartGlyph />
          {formatMeasuredTokens(tokens)} tokens
        </span>
      )}
      {envelope && time && (
        <time dateTime={envelope.observedAt}>
          <CalendarGlyph />
          <span className="sr-only">Settled at: </span>
          <span>{time}</span>
        </time>
      )}
    </fieldset>
  );
}
