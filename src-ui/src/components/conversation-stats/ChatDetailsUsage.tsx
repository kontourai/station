import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { reportsEngineTokens } from '@kontourai/station-contracts/runtime';
import {
  StationHttpError,
  useConversationUsageTreeQuery,
} from '@kontourai/station-sdk';
import { Button } from '../Button';
import { LazyBoundary } from '../LazyBoundary';
import { Empty, ErrorState, Skeleton, SkeletonList } from '../state';
import { ACCOUNT_UNBOUND, ChatUsageAccount } from './ChatUsageAccount';
import { ChatContextMeter } from './ChatUsageContext';
import { useSharedChatUsage } from './sharedChatUsage';
import './ChatUsageBase.css';

const loadConversationUsage = () =>
  import('./ConversationUsage').then((module) => ({
    default: module.ConversationUsage,
  }));

const loadContextCache = () =>
  import('./ContextCacheInspector').then((module) => ({
    default: module.ContextCacheInspector,
  }));

const loadUsageInventory = () =>
  import('./ChatUsageInventory').then((module) => ({
    default: module.ChatUsageInventory,
  }));

const loadRelayUsage = () =>
  import('./ChatRelayUsage').then((module) => ({
    default: module.ChatRelayUsage,
  }));

export function ChatDetailsUsage() {
  const usage = useSharedChatUsage();
  const relay =
    usage?.readTarget?.routeKind === 'relay' ? usage.readTarget : undefined;
  const tree = useConversationUsageTreeQuery(
    usage?.source.conversationId ?? '',
    usage?.source.apiBase ?? '',
    {
      enabled: Boolean(usage?.source.conversationId),
      refetchInterval: 15_000,
      readTarget: usage?.readTarget ?? undefined,
    },
  );
  if (relay && usage)
    return (
      <LazyBoundary
        load={loadRelayUsage}
        pending={<SkeletonList count={1} label="Loading chat usage" />}
        componentProps={{
          station: relay,
          tree: tree.data,
          percentage: usage.meter.percentage,
          loading: tree.isLoading,
        }}
      />
    );
  if (!usage)
    return (
      <Empty
        variant="compact"
        label="No usage yet"
        description="It appears after the first answer."
      />
    );
  const { percentage, stats, loading, error, refetch } = usage.meter;
  if (percentage === null && !stats && loading)
    return <SkeletonList count={1} label="Loading chat usage" />;
  if (percentage === null && !stats && error)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load this chat’s usage"
        action={<Button onClick={() => void refetch()}>Retry</Button>}
      />
    );
  const {
    account,
    threadId,
    engineName,
    modelLabel,
    liveUsage,
    apiBase,
    conversationId,
  } = usage.source;
  const provider = usage.source.provider ?? stats?.measurement?.provider;
  // Every figure names the engine it belongs to.
  const label = provider
    ? (engineDisplayLabel(provider) ?? engineName ?? provider)
    : engineName;
  const awaiting = percentage === null && Boolean(stats?.contextAwaiting);
  const scope = usage.readTarget?.requestScope ?? usage.source.scope;
  const treeError =
    tree.error instanceof StationHttpError &&
    (tree.error.status === 404 || tree.error.status === 422)
      ? undefined
      : tree.error;
  const reportsStats = stats && !stats.notFound;
  const sparse =
    stats !== null &&
    !stats.notFound &&
    stats.turns !== undefined &&
    stats.toolCalls !== undefined &&
    !reportsEngineTokens(stats) &&
    !stats.engines?.some(reportsEngineTokens);
  return (
    <div className="conversation-usage">
      {awaiting && stats?.contextAwaiting && (
        <div>
          <p>
            Waiting for{' '}
            {label ??
              engineDisplayLabel(stats.contextAwaiting.provider) ??
              stats.contextAwaiting.provider}
          </p>
          <div className="conversation-usage__awaiting" aria-hidden="true" />
        </div>
      )}
      {(percentage !== null || label) && !awaiting && (
        <ChatContextMeter
          percentage={percentage}
          contextTokens={liveUsage?.contextTokens}
          contextWindow={liveUsage?.contextWindowTokens}
          engineName={label}
          provider={provider}
          stats={stats ?? undefined}
          compaction={
            !usage.readTarget || usage.readTarget.routeKind === 'host'
              ? { apiBase, conversationId }
              : undefined
          }
        />
      )}
      {account && scope ? (
        <ChatUsageAccount binding={account} scope={scope} />
      ) : (
        // No binding is a fact about the chat, the same for every reader;
        // what an admin alone may see is decided inside ChatUsageAccount.
        <p>Account limits · {ACCOUNT_UNBOUND}</p>
      )}
      {/* A heading only over something: with nothing reported and the
          context meter shown, the block is left out. */}
      {(reportsStats || (percentage === null && !label)) && (
        <h4>This chat so far</h4>
      )}
      {reportsStats ? (
        <LazyBoundary
          load={loadConversationUsage}
          shareAcrossMounts
          surface={{ id: 'chat-usage', label: 'chat usage' }}
          pending={<SkeletonList count={1} label="Loading chat usage" />}
          componentProps={{
            stats,
            tree: tree.data,
            treeError,
            treeLoading: tree.isLoading,
            retryTree: () => void tree.refetch(),
            engineName,
            modelLabel,
            accountKind: account?.kind,
            hasContext: percentage !== null,
            sparse,
          }}
        />
      ) : percentage === null && !label ? (
        <Empty variant="compact" label="Usage hasn’t been reported" />
      ) : null}
      {(sparse || !reportsStats) && scope && threadId && (
        <LazyBoundary
          load={loadUsageInventory}
          componentProps={{ scope, sessionId: threadId }}
          surface={{ id: 'chat-usage-inventory', label: 'tool call outcomes' }}
          pending={
            <Skeleton variant="line" aria-label="Reading tool call outcomes" />
          }
        />
      )}
      {usage.source.showContextCache && scope && (
        <LazyBoundary
          load={loadContextCache}
          componentProps={{ apiBase, conversationId, requestScope: scope }}
          surface={{ id: 'context-cache', label: 'context and cache' }}
          pending={<SkeletonList count={1} label="Reading context and cache" />}
        />
      )}
    </div>
  );
}
