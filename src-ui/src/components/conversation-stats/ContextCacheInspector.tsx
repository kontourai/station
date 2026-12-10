import type {
  ConversationContextCacheView,
  ConversationPromptTokenBreakdown,
} from '@kontourai/station-contracts/conversation-context-boundary';
import { getJson, readEnvelopeOrThrow } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { formatMeasuredTokens } from '@kontourai/station-shared/usage-measurement';
import { useQuery } from '@tanstack/react-query';
import { Button } from '../Button';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import './ContextPercentage.css';

const labels: Record<keyof ConversationPromptTokenBreakdown, string> = {
  systemAndTools: 'System and tool definitions',
  memoryAndBrief: 'Memory and briefs',
  messages: 'Messages',
  toolWork: 'Tool work',
  delegated: 'Delegated work',
};
const cacheLabels = { warm: 'Warm', cold: 'Cold', unknown: 'Unknown' };
const modeLabels = {
  'tool-folding': 'Tool folding',
  summary: 'Summary',
  'full-history': 'Off',
};

export function ContextCacheInspector({
  apiBase,
  conversationId,
  requestScope,
}: {
  apiBase: string;
  conversationId: string;
  requestScope?: ApiRequestScope;
}) {
  const target = useOptionalConversationConnection();
  const scope =
    requestScope ?? target?.station?.requestScope ?? target?.requestScope;
  const enabled = Boolean(scope?.apiBase === apiBase && conversationId);
  const query = useQuery({
    queryKey: ['context-cache', apiBase, scope?.authorityKey, conversationId],
    enabled,
    refetchInterval: 2000,
    retry: false,
    queryFn: async ({ signal }) => {
      const url =
        apiBase +
        '/api/orchestration/conversations/' +
        encodeURIComponent(conversationId) +
        '/context-cache';
      const response = await getJson(url, { requestScope: scope, signal });
      if (response.status === 404) return null;
      const data =
        await readEnvelopeOrThrow<ConversationContextCacheView>(response);
      if (!data) throw new Error('Context and cache data is unavailable.');
      return data;
    },
  });
  if (!enabled || query.data === null) return null;
  if (query.isPending)
    return <SkeletonBlock label="Reading context and cache" />;
  if (query.isError)
    return (
      <ErrorState
        variant="compact"
        title="Could not read context and cache"
        action={<Button onClick={() => void query.refetch()}>Retry</Button>}
      />
    );
  const { prompt, compaction } = query.data;
  const share = prompt?.contextWindowTokens
    ? Math.round((prompt.inputTokens / prompt.contextWindowTokens) * 100)
    : undefined;
  const rate = prompt?.cache.readRate;
  return (
    <section className="content-stack">
      <h3>Context and cache</h3>
      {share !== undefined && (
        <div className="chat-details-usage__context">
          <meter
            min={0}
            max={100}
            value={Math.min(100, share)}
            aria-label="Context window used"
          />
          <span>{share}%</span>
        </div>
      )}
      {prompt ? (
        <dl className="context-cache-rows">
          <div>
            <dt>Input tokens</dt>
            <dd>{formatMeasuredTokens(prompt.inputTokens)}</dd>
          </div>
          <div>
            <dt>Cache</dt>
            <dd>{cacheLabels[prompt.cache.state]}</dd>
          </div>
          <div>
            <dt>Cache read</dt>
            <dd>{formatMeasuredTokens(prompt.cache.readTokens)}</dd>
          </div>
          <div>
            <dt>Cache write</dt>
            <dd>{formatMeasuredTokens(prompt.cache.writeTokens)}</dd>
          </div>
          {rate !== undefined && (
            <div>
              <dt>Cache hit rate</dt>
              <dd>{Math.round(rate * 100)}%</dd>
            </div>
          )}
        </dl>
      ) : (
        <Empty label="Waiting for model usage" />
      )}
      {prompt?.estimatedTokens && (
        <>
          <h4>Estimated input tokens</h4>
          <dl className="context-cache-rows">
            {(
              Object.keys(labels) as Array<
                keyof ConversationPromptTokenBreakdown
              >
            ).map((key) => (
              <div key={key}>
                <dt>{labels[key]}</dt>
                <dd>{formatMeasuredTokens(prompt.estimatedTokens?.[key])}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <dl className="context-cache-rows">
        <div>
          <dt>Compaction</dt>
          <dd>{modeLabels[compaction.mode]}</dd>
        </div>
        {compaction.summary?.autoEnabled && (
          <div>
            <dt>Summary threshold</dt>
            <dd>{compaction.summary.threshold}%</dd>
          </div>
        )}
      </dl>
    </section>
  );
}
