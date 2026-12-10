import {
  StationHttpError,
  useConversationUsageTreeQuery,
} from '@kontourai/station-sdk';
import { createContext, type ReactNode, useContext, useEffect } from 'react';
import type { StationConnection } from '../../connections/station-connection';
import type { ChatLiveUsage } from '../../contexts/active-chats-state';
import { useStats } from '../../contexts/StatsContext';
import { Button } from '../Button';
import { ErrorState, SkeletonList } from '../state';
import { ConversationUsage } from './ConversationUsage';
import { formatReportedCost, getContextWindowColor } from './utils';
import './ContextPercentage.css';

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
    undefined,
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
  source: ContextPercentageSource;
  meter: ReturnType<typeof useContextMeter>;
  readTarget: StationConnection | null;
} | null>(null);

export function SharedChatUsage({
  source,
  readTarget,
  children,
}: {
  source?: ContextPercentageSource;
  readTarget: StationConnection | null;
  children: ReactNode;
}) {
  const meter = useContextMeter(source ?? {}, readTarget);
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
      readTarget: usage?.readTarget ?? undefined,
    },
  );
  if (relay) return <p>Usage for this chat stays on {relay.stationName}.</p>;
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
  if (percentage === null && !stats) return <>Usage unavailable</>;
  const contextTokens =
    usage.source.liveUsage?.contextTokens ?? stats?.contextTokens;
  const contextWindow = usage.source.liveUsage?.contextWindowTokens;
  const treeError =
    tree.error instanceof StationHttpError && tree.error.status === 404
      ? undefined
      : tree.error;
  return (
    <>
      {percentage !== null && (
        <div className="chat-details-usage__context">
          <span>Context</span>
          <meter
            min={0}
            max={100}
            value={Math.min(100, percentage)}
            aria-label="Context used"
          />
          <span>
            {Math.round(percentage)}% full
            {contextTokens !== undefined &&
              contextWindow !== undefined &&
              ` · ${contextTokens.toLocaleString()} of ${contextWindow.toLocaleString()} tokens`}
          </span>
        </div>
      )}
      {stats && (
        <ConversationUsage
          stats={stats}
          tree={tree.data}
          treeError={treeError}
          treeLoading={tree.isLoading}
          retryTree={() => void tree.refetch()}
        />
      )}
    </>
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
