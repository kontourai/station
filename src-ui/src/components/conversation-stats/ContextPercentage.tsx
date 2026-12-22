import { type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import type { StationConnection } from '../../connections/station-connection';
import type { ChatLiveUsage } from '../../contexts/active-chats-state';
import { useStats } from '../../contexts/StatsContext';
import { Button } from '../Button';
import { ChatDetailsIntentContext } from '../chat-dock/chatDetailsIntent';
import { LazyBoundary } from '../LazyBoundary';
import {
  ChatUsageContext,
  type ChatUsageSource,
  type ContextMeter,
  type ContextPercentageSource,
} from './sharedChatUsage';
import { formatReportedCost, getContextWindowColor } from './utils';
import './ContextPercentage.css';

const loadContextUsagePopover = () =>
  import('./ContextUsagePopover').then((module) => ({
    default: module.ContextUsagePopover,
  }));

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
 * The meter's figures: the share of the context window the conversation
 * uses (`null` while unknown; a current provider observation first, then the
 * stats read, which refetches as messages arrive) and the engine-reported
 * cost. Both come from the live observation first,
 * then from the conversation's stats, so a reopened conversation (whose live
 * state is empty) still shows the credits its engine reported.
 */
function useContextMeter(
  {
    agentSlug = '',
    conversationId = '',
    apiBase,
    messageCount,
    provider,
    threadId,
    liveUsage,
  }: Partial<ContextPercentageSource>,
  readTarget?: StationConnection | null,
  poll?: boolean,
  /**
   * Chat workspace: while a new engine's context is awaited (after Start fresh
   * or a switch) the old figure is not shown. Without the preview the meter
   * keeps the last figure, as on main.
   */
  awaitingHidesFigure = false,
): ContextMeter {
  const { stats, refetch, loading, error } = useStats(
    agentSlug,
    conversationId,
    apiBase,
    Boolean(conversationId),
    poll ? 2_000 : undefined,
    readTarget,
  );
  useEffect(() => {
    if (threadId || (messageCount !== undefined && messageCount > 0)) {
      refetch();
    }
  }, [messageCount, refetch, threadId]);
  // A handoff can keep the same chat and agent query key while its first
  // successor read is pending. Never give the new engine the old window.
  const measured = stats?.measurement?.provider;
  const previousEngine = Boolean(provider && measured && measured !== provider);
  const percentage =
    contextPercentage(
      liveUsage?.contextTokens,
      liveUsage?.contextWindowTokens,
    ) ??
    // An engine that reports its own reading rather than the token pair.
    contextPercentage(liveUsage?.contextPercent, 100) ??
    (previousEngine || (awaitingHidesFigure && stats?.contextAwaiting)
      ? undefined
      : contextPercentage(stats?.contextWindowPercentage, 100)) ??
    null;
  // The folded chat cost may span engines. Only live cost has a session scope.
  const stored =
    previousEngine || (stats?.engines?.length ?? 0) > 1
      ? undefined
      : stats?.reportedCosts?.[0];
  const reportedCost =
    liveUsage?.reportedCost ??
    (stored
      ? { amount: stored.amount, unit: stored.unit, scope: 'session' as const }
      : undefined);
  return {
    percentage,
    reportedCost,
    stats: previousEngine ? null : stats,
    loading,
    error,
    refetch,
  };
}

export function SharedChatUsage({
  source,
  readTarget,
  redesigned = false,
  children,
}: {
  source?: ChatUsageSource;
  readTarget: StationConnection | null;
  /** The Chat workspace preview is on (see `useContextMeter`). */
  redesigned?: boolean;
  children: ReactNode;
}) {
  const meter = useContextMeter(
    source ?? {},
    readTarget,
    source?.poll,
    redesigned,
  );
  return (
    <ChatUsageContext.Provider
      value={source ? { source, meter, readTarget } : null}
    >
      {children}
    </ChatUsageContext.Provider>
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
  // The Details intent is provided only with Chat workspace on.
  const redesigned = useContext(ChatDetailsIntentContext) !== null;
  const meter = useContextMeter(props, undefined, undefined, redesigned);
  return <ContextPercentageButton {...props} meter={meter} />;
}

function ContextPercentageButton({
  meter: { percentage, reportedCost, stats },
  onClick,
  showContextCache,
  compaction,
}: Pick<
  ContextPercentageProps,
  'onClick' | 'showContextCache' | 'compaction'
> & {
  meter: ReturnType<typeof useContextMeter>;
}) {
  const openDetails = useContext(ChatDetailsIntentContext);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [popover, setPopover] = useState(false);
  const awaiting =
    openDetails && percentage === null ? stats?.contextAwaiting : undefined;
  if (percentage === null && !awaiting && !showContextCache) return null;

  const label = awaiting
    ? `Context: waiting for ${awaiting.provider}`
    : percentage === null
      ? 'Context'
      : `Context ${percentage.toFixed(1)}% used${reportedCostLabel(reportedCost)}${compaction ? ` · Compaction ${compaction.state} at ${compaction.threshold}%` : ''}`;
  const openUsage = () => {
    if (openDetails) setPopover(true);
    else onClick?.();
  };
  return (
    <>
      <Button
        ref={buttonRef}
        variant="ghost"
        onClick={openUsage}
        disabled={!onClick && !openDetails}
        className="context-meter"
        aria-label={label}
        title={label}
        aria-haspopup={openDetails ? 'dialog' : undefined}
        aria-expanded={openDetails ? popover : undefined}
      >
        {percentage === null && !awaiting ? (
          'Context'
        ) : (
          <>
            <svg
              className="context-meter__ring"
              viewBox="0 0 40 40"
              aria-hidden="true"
            >
              <circle
                className="context-meter__track"
                cx="20"
                cy="20"
                r="17"
                strokeDasharray={awaiting ? '3 4' : undefined}
              />
              {percentage !== null && (
                <circle
                  className="context-meter__fill"
                  cx="20"
                  cy="20"
                  r="17"
                  pathLength="100"
                  strokeDasharray={`${Math.min(percentage, 100)} 100`}
                  style={{ stroke: getContextWindowColor(percentage) }}
                />
              )}
            </svg>
            <span className="context-meter__value" aria-hidden="true">
              {percentage === null ? '–' : `${Math.round(percentage)}%`}
            </span>
          </>
        )}
      </Button>
      {popover && openDetails && (
        <LazyBoundary
          load={loadContextUsagePopover}
          pending={null}
          surface={{ id: 'context-usage', label: 'context usage' }}
          componentProps={{
            stats,
            percentage,
            anchorRef: buttonRef,
            onClose: () => setPopover(false),
            onDetails: () =>
              openDetails({ section: 'usage' }, buttonRef.current ?? undefined),
          }}
        />
      )}
    </>
  );
}
