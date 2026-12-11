import type { TurnProvenanceEnvelope } from '@kontourai/station-contracts/turn-provenance';
import { formatMeasuredTokens } from '@kontourai/station-shared/usage-measurement';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import { formatCostBuckets } from '../../lib/cost-formatting';
import { absoluteTime, formatDuration } from '../../utils/relativeTime';
import {
  CalendarGlyph,
  ChartGlyph,
  EngineGlyph,
  MoneyGlyph,
  TimeGlyph,
} from '../icons/Glyph';
import { DEFAULT_REPLY_SIGNATURE } from './reply-signature-fields';

export function ReplySignature({
  model,
  envelope,
  customizable,
}: {
  model: string | undefined;
  envelope: TurnProvenanceEnvelope | undefined;
  customizable: boolean;
}) {
  const { replySignature, showEstimatedCosts } = useDeviceSettings();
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

  return (
    <fieldset className="message-action-bar__meta" aria-label="Reply signature">
      {fields.model && model && (
        <span>
          <EngineGlyph />
          {model}
        </span>
      )}
      {cost && (
        <span>
          <MoneyGlyph />
          {cost}
        </span>
      )}
      {duration !== undefined && (
        <span>
          <TimeGlyph />
          {formatDuration(duration)}
        </span>
      )}
      {tokens !== undefined && (
        <span>
          <ChartGlyph />
          {formatMeasuredTokens(tokens)} tokens
        </span>
      )}
      {envelope && Number.isFinite(settledAt) && (
        <time dateTime={envelope.observedAt}>
          <CalendarGlyph />
          {absoluteTime(settledAt)}
        </time>
      )}
    </fieldset>
  );
}
