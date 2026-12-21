import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { StationConnection } from '../../connections/station-connection';
import type { ChatLiveUsage } from '../../contexts/active-chats-state';
import { useStats } from '../../contexts/StatsContext';
import { Button } from '../Button';
import { ChatDetailsIntentContext } from '../chat-dock/chatDetailsIntent';
import { LazyBoundary } from '../LazyBoundary';
import type { ChatUsageAccountBinding } from './ChatUsageAccount';
import { formatReportedCost, getContextWindowColor } from './utils';
import './ContextPercentage.css';

const loadContextUsagePopover = () =>
  import('./ContextUsagePopover').then((module) => ({
    default: module.ContextUsagePopover,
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
  /**
   * Chat details: while a new engine's context is awaited (after Start fresh
   * or a switch) the old figure is not shown. Without the preview the meter
   * keeps the last figure, as on main.
   */
  awaitingHidesFigure = false,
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
    (awaitingHidesFigure && stats?.contextAwaiting
      ? undefined
      : contextPercentage(stats?.contextWindowPercentage, 100)) ??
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
  redesigned = false,
  children,
}: {
  source?: ChatUsageSource;
  readTarget: StationConnection | null;
  /** The Chat details preview is on (see `useContextMeter`). */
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

export function useSharedChatUsage() {
  return useContext(ChatUsageContext);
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
  // The Details intent is provided only with Chat details on.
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
