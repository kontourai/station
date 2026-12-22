import type { ConversationStatsResponse } from '@kontourai/station-contracts/runtime';
import { formatMeasuredTokens } from '@kontourai/station-shared/usage-measurement';
import { BrandIcon } from '../icons/BrandIcon';
import { EngineGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import { Skeleton } from '../state';
import { ContextUsedMeter } from './ContextUsedMeter';
import './ContextPercentage.css';
import './ChatUsageBase.css';

const loadCompaction = () => import('./ChatUsageCompaction');

function combine(first?: number, second?: number): number | undefined {
  if (first === undefined || second === undefined) return undefined;
  return first + second;
}

export function ChatContextMeter({
  percentage,
  contextTokens,
  contextWindow,
  engineName,
  provider,
  stats,
  compaction,
}: {
  percentage: number | null;
  contextTokens?: number;
  contextWindow?: number;
  engineName?: string;
  provider?: string;
  stats?: ConversationStatsResponse;
  compaction?: { apiBase: string; conversationId: string };
}) {
  const station = stats?.measurement?.source === 'station-memory';
  const entries = station
    ? [
        {
          label: 'Conversation',
          value: combine(
            stats?.userMessageTokens,
            stats?.assistantMessageTokens,
          ),
        },
        {
          label: 'Instructions and tools',
          value: combine(stats?.systemPromptTokens, stats?.mcpServerTokens),
        },
        { label: 'Files', value: stats?.contextFilesTokens },
      ].sort((a, b) => (b.value ?? -1) - (a.value ?? -1))
    : [];
  const max = Math.max(1, ...entries.map(({ value }) => value ?? 0));
  return (
    <section className="conversation-usage" aria-label="Context">
      <div className="chat-details-usage__context">
        <h4 className="chat-details-usage__engine">
          {provider && (
            <BrandIcon
              name=""
              engineId={provider}
              size={20}
              fallback={<EngineGlyph />}
            />
          )}
          {engineName ? `Context · ${engineName}` : 'Context'}
        </h4>
        {percentage === null ? (
          <span>
            {stats?.contextTokens === undefined
              ? 'Context not reported'
              : `${stats.contextTokens.toLocaleString()} tokens · Window unknown`}
          </span>
        ) : (
          <>
            <ContextUsedMeter percentage={percentage} />
            <span>
              {Math.round(percentage)}% full
              {contextTokens !== undefined &&
              contextTokens >= 0 &&
              Number.isFinite(contextTokens) &&
              contextWindow !== undefined &&
              Number.isFinite(contextWindow) &&
              contextWindow > 0
                ? ` · ${contextTokens.toLocaleString()} of ${contextWindow.toLocaleString()} tokens`
                : ''}
            </span>
          </>
        )}
        {!station &&
          engineName &&
          stats?.measurement?.provider === 'claude' && (
            <p>{engineName} compacts it on its own.</p>
          )}
      </div>
      {entries.some(({ value }) => value !== undefined) && (
        <>
          <h4>What fills it · estimate</h4>
          <dl className="chat-usage-context__parts">
            {entries.map(({ label, value }) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  <span>{formatMeasuredTokens(value)}</span>
                  {value !== undefined && (
                    <meter min={0} max={max} value={value} aria-label={label} />
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {station && compaction && (
        <LazyBoundary
          load={loadCompaction}
          componentProps={compaction}
          surface={{ id: 'chat-compaction', label: 'context compaction' }}
          pending={
            <Skeleton variant="line" aria-label="Loading context compaction" />
          }
        />
      )}
    </section>
  );
}
