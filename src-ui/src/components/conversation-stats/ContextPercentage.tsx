import { reportsEngineTokens } from '@kontourai/station-contracts/runtime';
import {
  StationHttpError,
  useConversationUsageTreeQuery,
} from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { createContext, type ReactNode, useContext, useEffect } from 'react';
import type { StationConnection } from '../../connections/station-connection';
import type { ChatLiveUsage } from '../../contexts/active-chats-state';
import { useStats } from '../../contexts/StatsContext';
import { Button } from '../Button';
import { LazyBoundary } from '../LazyBoundary';
import { Empty, ErrorState, Skeleton, SkeletonList } from '../state';
import {
  ChatUsageAccount,
  type ChatUsageAccountBinding,
} from './ChatUsageAccount';
import { ChatContextMeter } from './ChatUsageContext';
import { formatReportedCost, getContextWindowColor } from './utils';
import './ContextPercentage.css';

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

/** What the context share of one conversation is derived from. */
export interface ContextPercentageSource {
  agentSlug: string;
  conversationId: string;
  apiBase: string;
  messageCount?: number;
  /** A current provider observation can update the meter before refetch. */
  liveUsage?: Pick<
    ChatLiveUsage,
    'contextTokens' | 'contextWindowTokens' | 'contextPercent' | 'reportedCost'
  >;
}

interface ChatUsageSource extends ContextPercentageSource {
  scope?: ApiRequestScope;
  account?: ChatUsageAccountBinding;
  threadId?: string;
  engineName?: string;
  modelLabel?: { id: string; name: string };
  poll?: boolean;
  showContextCache?: boolean;
}

interface ContextPercentageProps extends ContextPercentageSource {
  onClick?: () => void;
  showContextCache?: boolean;
  /** Server-owned policy/result, supplied by the existing stats/composer owner. */
  compaction?: { threshold: number; state: string };
}

function contextPercentage(
  contextTokens: number | undefined,
  contextWindowTokens: number | undefined,
): number | undefined {
  if (
    typeof contextTokens !== 'number' ||
    !Number.isFinite(contextTokens) ||
    contextTokens < 0 ||
    typeof contextWindowTokens !== 'number' ||
    !Number.isFinite(contextWindowTokens) ||
    contextWindowTokens <= 0
  ) {
    return undefined;
  }
  return Math.round((contextTokens / contextWindowTokens) * 10_000) / 100;
}

/**
 * The share of the context window a conversation uses, or `null` while it is
 * unknown: a current provider observation first, then the stats read (which
 * refetches as messages arrive). One derivation for the composer's meter and
 * the phone's Actions sheet, so the two can never disagree.
 */
export function useContextPercentage(
  source: ContextPercentageSource,
): number | null {
  return useContextMeter(source).percentage;
}

/**
 * The meter's figures: the context share (see {@link useContextPercentage})
 * and the engine-reported cost. Both come from the live observation first,
 * then from the conversation's stats, so a reopened conversation (whose live
 * state is empty) still shows the credits its engine reported.
 */
function useContextMeter(
  {
    agentSlug = '',
    conversationId = '',
    apiBase,
    messageCount,
    liveUsage,
  }: Partial<ContextPercentageSource>,
  readTarget?: StationConnection | null,
  poll?: boolean,
): {
  percentage: number | null;
  reportedCost: ChatLiveUsage['reportedCost'] | undefined;
  stats: ReturnType<typeof useStats>['stats'];
  loading: boolean;
  error: ReturnType<typeof useStats>['error'];
  refetch: ReturnType<typeof useStats>['refetch'];
} {
  const { stats, refetch, loading, error } = useStats(
    agentSlug,
    conversationId,
    apiBase,
    Boolean(conversationId),
    poll ? 2_000 : undefined,
    readTarget,
  );
  useEffect(() => {
    if (messageCount !== undefined && messageCount > 0) {
      refetch();
    }
  }, [messageCount, refetch]);
  const percentage =
    contextPercentage(
      liveUsage?.contextTokens,
      liveUsage?.contextWindowTokens,
    ) ??
    // An engine that reports its own reading rather than the token pair.
    contextPercentage(liveUsage?.contextPercent, 100) ??
    contextPercentage(stats?.contextWindowPercentage, 100) ??
    null;
  // The stats carry the session's folded total per unit; the first unit is
  // the one the meter has room for.
  const stored = stats?.reportedCosts?.[0];
  const reportedCost =
    liveUsage?.reportedCost ??
    (stored
      ? { amount: stored.amount, unit: stored.unit, scope: 'session' as const }
      : undefined);
  return { percentage, reportedCost, stats, loading, error, refetch };
}

const ChatUsageContext = createContext<{
  source: ChatUsageSource;
  meter: ReturnType<typeof useContextMeter>;
  readTarget: StationConnection | null;
} | null>(null);

export function SharedChatUsage({
  source,
  readTarget,
  children,
}: {
  source?: ChatUsageSource;
  readTarget: StationConnection | null;
  children: ReactNode;
}) {
  const meter = useContextMeter(source ?? {}, readTarget, source?.poll);
  return (
    <ChatUsageContext.Provider
      value={source ? { source, meter, readTarget } : null}
    >
      {children}
    </ChatUsageContext.Provider>
  );
}

export function ChatDetailsUsage() {
  const usage = useContext(ChatUsageContext);
  const relay =
    usage?.readTarget?.routeKind === 'relay' ? usage.readTarget : undefined;
  const tree = useConversationUsageTreeQuery(
    usage?.source.conversationId ?? '',
    usage?.source.apiBase ?? '',
    {
      enabled: Boolean(usage) && !relay,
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
          conversationId: usage.source.conversationId,
        }}
      />
    );
  if (!usage) return <>Usage unavailable</>;
  const { percentage, stats, loading, error, refetch } = usage.meter;
  if (percentage === null && !stats && loading)
    return <SkeletonList count={1} label="Loading chat usage" />;
  if (percentage === null && !stats && error)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load chat usage"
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
    !reportsEngineTokens(stats) &&
    !stats.engines?.some(reportsEngineTokens);
  return (
    <div className="conversation-usage">
      {percentage !== null && (
        <ChatContextMeter
          percentage={percentage}
          contextTokens={liveUsage?.contextTokens ?? stats?.contextTokens}
          contextWindow={liveUsage?.contextWindowTokens}
          engineName={engineName}
          stats={stats ?? undefined}
          compaction={
            !usage.readTarget || usage.readTarget.routeKind === 'host'
              ? { apiBase, conversationId }
              : undefined
          }
        />
      )}
      {account && scope && <ChatUsageAccount binding={account} scope={scope} />}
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
      ) : percentage === null ? (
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

/** The live engine-reported cost, in the engine's unit, for the meter's label. */
function reportedCostLabel(
  cost: ChatLiveUsage['reportedCost'] | undefined,
): string {
  if (!cost) return '';
  return ` · ${formatReportedCost(cost)} ${cost.scope === 'turn' ? 'last turn' : 'this session'}`;
}

/**
 * Context usage beside Send. The ring contains the rounded percentage;
 * its tooltip names the exact share and activation opens conversation stats.
 */
export function ContextPercentage(props: ContextPercentageProps) {
  const shared = useContext(ChatUsageContext);
  return shared?.source.conversationId === props.conversationId &&
    shared.source.agentSlug === props.agentSlug &&
    shared.source.apiBase === props.apiBase ? (
    <ContextPercentageButton {...props} meter={shared.meter} />
  ) : (
    <ContextPercentageRead {...props} />
  );
}

function ContextPercentageRead(props: ContextPercentageProps) {
  const meter = useContextMeter(props);
  return <ContextPercentageButton {...props} meter={meter} />;
}

function ContextPercentageButton({
  meter: { percentage, reportedCost },
  onClick,
  showContextCache,
  compaction,
}: Pick<
  ContextPercentageProps,
  'onClick' | 'showContextCache' | 'compaction'
> & {
  meter: ReturnType<typeof useContextMeter>;
}) {
  if (percentage === null)
    return showContextCache && onClick ? (
      <Button variant="ghost" className="context-meter" onClick={onClick}>
        Context
      </Button>
    ) : null;

  const label = `Context ${percentage.toFixed(1)}% used${reportedCostLabel(reportedCost)}${compaction ? ` · Compaction ${compaction.state} at ${compaction.threshold}%` : ''}`;
  return (
    <Button
      variant="ghost"
      onClick={onClick}
      disabled={!onClick}
      className="context-meter"
      aria-label={label}
      title={label}
    >
      <svg
        className="context-meter__ring"
        viewBox="0 0 40 40"
        aria-hidden="true"
      >
        <circle className="context-meter__track" cx="20" cy="20" r="17" />
        <circle
          className="context-meter__fill"
          cx="20"
          cy="20"
          r="17"
          pathLength="100"
          strokeDasharray={`${Math.min(percentage, 100)} 100`}
          style={{ stroke: getContextWindowColor(percentage) }}
        />
      </svg>
      <span className="context-meter__value" aria-hidden="true">
        {Math.round(percentage)}%
      </span>
    </Button>
  );
}
