import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { ThreadUsageTree } from '@kontourai/station-contracts/thread-usage-tree';
import {
  cacheInclusivePromptTokens,
  cacheInclusiveTotalTokens,
  providerPromptCacheInclusivity,
} from '@kontourai/station-shared/usage-fold';
import {
  conversationStatsMeasurementView,
  describeUnreportedMeasurements,
  enginesReportingTokensSeparately,
  formatMeasuredTokens,
  UNREPORTED_MEASUREMENT_TEXT,
} from '@kontourai/station-shared/usage-measurement';
import type { ChatEngineMcpServer } from '../../contexts/active-chats-state';
import {
  conversationCostSource,
  formatMeasuredCostUsd,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import { modelIdLabels } from '../../utils/modelCapabilities';
import { Button } from '../Button';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import {
  ResponsiveDialogCloseButton,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { describeReadFailure, ErrorState, SkeletonBlock } from '../state';
import { ContextCacheInspector } from './ContextCacheInspector';
import { ContextCompactionControl } from './ContextCompactionControl';
import {
  type EngineMcpReconnect,
  EngineMcpStatusPanel,
} from './EngineMcpStatusPanel';
import { ThreadUsageBreakdown } from './ThreadUsageBreakdown';
import './ConversationStatsModal.css';
import type { ConversationStatsSnapshot } from './types';
import {
  formatAverageTokens,
  formatReportedCost,
  getContextBreakdownEntries,
  getContextWindowColor,
  getModelStatsEntries,
  perTurnCostUsd,
} from './utils';

interface ConversationStatsModalProps {
  context?: { apiBase: string; conversationId: string };
  stats: ConversationStatsSnapshot | null;
  showContextCache?: boolean;
  isVisible: boolean;
  isLoading: boolean;
  /**
   * The stats READ failed  `stats === null` is true for a failed
   * read and for a settled empty one alike, so without this the modal drew
   * "No stats available" — a measurement claim — over a request that never
   * answered.
   */
  error?: unknown;
  onRetry?: () => void;
  onToggle: () => void;
  /** The conversation's usage with its children; absent when it has none. */
  usageTree?: ThreadUsageTree;
  usageTreeLoading?: boolean;
  usageTreeError?: unknown;
  /** The engine's MCP servers as it last reported them (`engine-mcp.status`). */
  engineMcpServers?: readonly ChatEngineMcpServer[];
  /**
   * The session's engine connection name ("Kiro (KAS)"), named in place of
   * the generic label for its provider ("Custom engine" for `acp`).
   */
  engineName?: string;
  /** Restart one of the engine's MCP servers; absent hides the action. */
  onReconnectMcpServer?: EngineMcpReconnect;
  /** The server a reconnect is in flight for. */
  mcpReconnectPendingServer?: string;
  /** What the last reconnect came to, in words. */
  mcpReconnectNotice?: string;
}

function SectionCard({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div
        style={{
          fontWeight: 600,
          marginBottom: '4px',
          color: 'var(--text-secondary)',
        }}
      >
        {title}
      </div>
      <div
        style={{
          fontSize: 'var(--k-text-sm)',
          color: 'var(--text-muted)',
          marginBottom: '8px',
        }}
      >
        {subtitle}
      </div>
      {children}
    </div>
  );
}

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ marginBottom: '4px' }}>
      {label}: {value}
    </div>
  );
}

type TokenFigures = Pick<
  ConversationStatsSnapshot,
  | 'inputTokens'
  | 'outputTokens'
  | 'totalTokens'
  | 'cacheReadTokens'
  | 'cacheWriteTokens'
>;

/**
 * One reporter's token rows. Cache honesty (archive#4196): a summed or
 * "(uncached)" figure appears only when the provider's declared inclusivity
 * ('disjoint') backs it; otherwise the provider's own figures render
 * unsummed, with cache as separate rows.
 */
function TokenRows({
  provider,
  figures,
}: {
  provider: string | undefined;
  figures: TokenFigures;
}) {
  const promptSideTotal = cacheInclusivePromptTokens(provider, figures);
  const cacheInclusiveTotal = cacheInclusiveTotalTokens(provider, figures);
  return (
    <>
      <StatRow
        label={
          providerPromptCacheInclusivity(provider) === 'disjoint'
            ? 'In (uncached)'
            : 'In'
        }
        value={formatMeasuredTokens(figures.inputTokens)}
      />
      {/* Cache rows render only when the engine reported the figure —
          an absent field gets no row rather than an invented zero
          (station#3201). */}
      {figures.cacheReadTokens !== undefined && (
        <StatRow
          label="Cache read"
          value={formatMeasuredTokens(figures.cacheReadTokens)}
        />
      )}
      {figures.cacheWriteTokens !== undefined && (
        <StatRow
          label="Cache write"
          value={formatMeasuredTokens(figures.cacheWriteTokens)}
        />
      )}
      {promptSideTotal !== undefined && (
        <StatRow label="Input total" value={promptSideTotal.toLocaleString()} />
      )}
      <StatRow label="Out" value={formatMeasuredTokens(figures.outputTokens)} />
      {/* When the declared inclusivity backs it, the total includes
          cache; otherwise this is the provider's own figure,
          unsummed. */}
      <div>
        Total:{' '}
        {formatMeasuredTokens(cacheInclusiveTotal ?? figures.totalTokens)}
      </div>
    </>
  );
}

export function ConversationStatsModal({
  context,
  stats,
  showContextCache,
  isVisible,
  isLoading,
  error,
  onRetry,
  onToggle,
  usageTree,
  usageTreeLoading,
  usageTreeError,
  engineMcpServers,
  engineName,
  onReconnectMcpServer,
  mcpReconnectPendingServer,
  mcpReconnectNotice,
}: ConversationStatsModalProps) {
  const target = useOptionalConversationConnection();
  const showEstimates = useShowEstimatedCosts();
  if (!isVisible) return null;

  const modelName = modelIdLabels(Object.keys(stats?.modelStats ?? {}));
  const unreportedNote = stats
    ? describeUnreportedMeasurements(
        conversationStatsMeasurementView(stats),
        (provider) => engineName?.trim() || engineDisplayLabel(provider),
      )
    : null;

  /**
   * Cache honesty (archive#4196). The provider is only meaningful on an
   * engine-events view — Station's own memory accounting has no cache
   * concept and keeps its plain labels. The "(uncached)" qualifier on the
   * In rows is shown only when the declaration backs it — a label must
   * never claim more than the declared inclusivity does.
   */
  const usageProvider =
    stats?.measurement?.source === 'engine-events'
      ? stats.measurement.provider
      : undefined;
  const cacheInclusivity = providerPromptCacheInclusivity(usageProvider);
  // #5389: several engines reported tokens, each on its own scale, so the
  // chat-wide token fields are absent and each engine gets its own rows.
  const perEngineTokens = stats
    ? enginesReportingTokensSeparately(stats)
    : undefined;

  /**
   * archive#3201 pins absent ≠ zero, and a section of nothing but dashes is
   * the honest render of an unmeasured class — but a card whose EVERY figure
   * is a dash reads as broken data, not absent data (an ACP session reports
   * context occupancy only, so three cards sat fully dashed above a footnote
   * that alone carried the information). A section collapses only when every
   * figure it shows is unreported; a mixed section keeps its dashes so a
   * measured field stays distinguishable from an unmeasured one. Token
   * counts collapse on a `station-memory` view too: there, as on an
   * engine-events view, an absent count was never reported (#5390). Its cost
   * card stays, because that cost is Station's own price.
   */
  const engineEventsView = stats?.measurement?.source === 'engine-events';
  const tokenUsageReported = stats
    ? perEngineTokens !== undefined ||
      [
        stats.inputTokens,
        stats.outputTokens,
        stats.totalTokens,
        stats.cacheReadTokens,
        stats.cacheWriteTokens,
      ].some((value) => value !== undefined)
    : false;
  const averagesReported = stats
    ? stats.turns > 0 &&
      (!engineEventsView ||
        [
          stats.userMessageTokens,
          stats.assistantMessageTokens,
          stats.inputTokens,
        ].some((value) => value !== undefined))
    : false;
  const costSource = conversationCostSource(stats?.measurement);
  const costVisible = costSource === 'reported' || showEstimates;
  const showCost =
    costVisible && (!engineEventsView || stats?.estimatedCost !== undefined);

  return (
    <ResponsiveDialogSurface
      layer="dialog"
      onClose={onToggle}
      ariaLabelledBy="conversation-statistics-title"
      overlayStyle={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.5)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      panelStyle={{
        background: 'var(--bg-secondary)',
        border: '1px solid var(--border-primary)',
        borderRadius: '12px',
        padding: '24px',
        fontSize: 'var(--st-body)',
        color: 'var(--text-primary)',
        minWidth: 'min(320px, 90vw)',
        maxHeight: '90dvh',
        overflowY: 'auto',
        boxShadow: '0 8px 32px rgba(0,0,0,0.3)',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '16px',
        }}
      >
        <h3
          id="conversation-statistics-title"
          style={{ margin: 0, fontSize: 'var(--st-heading)' }}
        >
          Conversation Statistics
        </h3>
        <ResponsiveDialogCloseButton
          onClick={onToggle}
          label="Close conversation statistics"
        />
      </div>
      {isLoading ? (
        <SkeletonBlock count={3} label="Loading conversation statistics" />
      ) : error ? (
        <ErrorState
          variant="compact"
          title="Couldn't load conversation statistics"
          description={describeReadFailure(error)}
          action={
            onRetry ? (
              <Button size="sm" onClick={onRetry}>
                Retry
              </Button>
            ) : undefined
          }
        />
      ) : stats ? (
        <div>
          {engineMcpServers && engineMcpServers.length > 0 && (
            <EngineMcpStatusPanel
              servers={engineMcpServers}
              onReconnect={onReconnectMcpServer}
              pendingServer={mcpReconnectPendingServer}
              notice={mcpReconnectNotice}
            />
          )}
          {stats.contextWindowPercentage !== undefined && (
            <div
              style={{
                marginBottom: '16px',
                padding: '12px',
                background: 'var(--bg-primary)',
                borderRadius: '8px',
              }}
            >
              <div
                style={{
                  fontWeight: 600,
                  marginBottom: '4px',
                  color: 'var(--text-secondary)',
                }}
              >
                Context Window Usage
              </div>
              <div
                style={{
                  fontSize: 'var(--k-text-sm)',
                  color: 'var(--text-muted)',
                  marginBottom: '8px',
                }}
              >
                {stats.contextTokens !== undefined
                  ? `${stats.contextTokens.toLocaleString()} tokens (all messages + system instructions + tools)`
                  : 'As the engine reported it'}
              </div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  marginBottom: '12px',
                }}
              >
                <div
                  style={{
                    flex: 1,
                    height: '6px',
                    background: 'var(--border-primary)',
                    borderRadius: '3px',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    className="conversation-stats__context-fill"
                    style={{
                      transform: `scaleX(${Math.min(stats.contextWindowPercentage, 100) / 100})`,
                      background: getContextWindowColor(
                        stats.contextWindowPercentage,
                      ),
                    }}
                  />
                </div>
                <span style={{ fontWeight: 600 }}>
                  {(stats.contextWindowPercentage ?? 0).toFixed(1)}%
                </span>
              </div>
              {getContextBreakdownEntries(stats).length > 0 && (
                <div
                  style={{
                    fontSize: 'var(--k-text-sm)',
                    paddingTop: '8px',
                    borderTop: '1px solid var(--border-primary)',
                  }}
                >
                  <div
                    style={{
                      fontWeight: 600,
                      marginBottom: '6px',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    Context Breakdown
                  </div>
                  {getContextBreakdownEntries(stats).map((entry) => (
                    <div
                      key={entry.label}
                      style={{
                        marginBottom: '3px',
                        display: 'flex',
                        justifyContent: 'space-between',
                      }}
                    >
                      <span>{entry.label}:</span>
                      <span style={{ fontWeight: 600 }}>
                        {entry.value.toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {(tokenUsageReported || averagesReported) && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: '16px',
                marginBottom: '16px',
              }}
            >
              {tokenUsageReported && (
                <SectionCard
                  title="Total LLM Consumption"
                  subtitle={
                    perEngineTokens
                      ? 'Each engine counts tokens its own way, so there is no total across engines'
                      : 'Tokens sent/received across all API calls'
                  }
                >
                  {perEngineTokens ? (
                    perEngineTokens.map((engine) => (
                      <div
                        key={engine.provider}
                        style={{ marginBottom: '8px' }}
                      >
                        <div style={{ fontWeight: 600, marginBottom: '4px' }}>
                          {engineDisplayLabel(engine.provider) ??
                            engine.provider}
                        </div>
                        <TokenRows
                          provider={engine.provider}
                          figures={engine}
                        />
                      </div>
                    ))
                  ) : (
                    <TokenRows provider={usageProvider} figures={stats} />
                  )}
                </SectionCard>
              )}
              {averagesReported && (
                <SectionCard
                  title="Per Turn Averages"
                  subtitle="Average tokens per conversation turn"
                >
                  <StatRow
                    label="User"
                    value={
                      formatAverageTokens(
                        stats.userMessageTokens,
                        stats.turns,
                      ) ?? UNREPORTED_MEASUREMENT_TEXT
                    }
                  />
                  <StatRow
                    label="Assistant"
                    value={
                      formatAverageTokens(
                        stats.assistantMessageTokens,
                        stats.turns,
                      ) ?? UNREPORTED_MEASUREMENT_TEXT
                    }
                  />
                  <div>
                    {cacheInclusivity === 'disjoint'
                      ? 'Total In (uncached)'
                      : 'Total In'}
                    :{' '}
                    {formatAverageTokens(stats.inputTokens, stats.turns) ??
                      UNREPORTED_MEASUREMENT_TEXT}
                  </div>
                </SectionCard>
              )}
            </div>
          )}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '16px',
              marginBottom: '16px',
            }}
          >
            <SectionCard
              title="Activity"
              subtitle="Conversation activity metrics"
            >
              <div style={{ marginBottom: '4px' }}>Turns: {stats.turns}</div>
              <div>Tool Calls: {stats.toolCalls}</div>
            </SectionCard>
            {showCost && (
              <SectionCard title="Cost" subtitle="Total and per-turn cost">
                <div style={{ marginBottom: '4px' }}>
                  Total:{' '}
                  {formatMeasuredCostUsd(
                    stats.estimatedCost,
                    costSource,
                    showEstimates,
                  )}
                </div>
                <div>
                  Per Turn:{' '}
                  {formatMeasuredCostUsd(
                    perTurnCostUsd(stats),
                    costSource,
                    showEstimates,
                  )}
                </div>
              </SectionCard>
            )}
            {stats.reportedCosts && stats.reportedCosts.length > 0 && (
              <SectionCard
                title="Engine-reported usage"
                subtitle="In the engine's own units"
              >
                {stats.reportedCosts.map((cost) => (
                  <div key={cost.unit} style={{ marginBottom: '4px' }}>
                    {formatReportedCost(cost)}
                  </div>
                ))}
              </SectionCard>
            )}
          </div>
          {/* The usage tree reads engine events; Station's own turns keep
              their usage in its memory store, so for a Station chat with no
              children the tree's root would say "not reported" under the
              figures above (#5390). Until the tree has loaded, a Station chat
              is not known to have children, so nothing is shown meanwhile. */}
          {!(
            stats.measurement?.source === 'station-memory' &&
            (usageTreeLoading || usageTree?.root.children.length === 0)
          ) && (
            <ThreadUsageBreakdown
              tree={usageTree}
              isLoading={usageTreeLoading}
              error={usageTreeError}
            />
          )}
          {unreportedNote && (
            <div
              style={{
                marginBottom: '16px',
                fontSize: 'var(--k-text-sm)',
                lineHeight: 1.5,
                color: 'var(--text-muted)',
              }}
            >
              {unreportedNote}
            </div>
          )}
          {stats.modelStats &&
            getModelStatsEntries(stats.modelStats).length > 0 && (
              <div>
                <div
                  style={{
                    fontWeight: 600,
                    marginBottom: '8px',
                    color: 'var(--text-secondary)',
                  }}
                >
                  Per-Model Breakdown
                </div>
                {getModelStatsEntries(stats.modelStats).map(
                  ([modelId, modelStat]) => (
                    <div
                      key={modelId}
                      style={{
                        marginBottom: '12px',
                        padding: '8px',
                        background: 'var(--bg-primary)',
                        borderRadius: '6px',
                        fontSize: 'var(--st-meta)',
                      }}
                    >
                      <div
                        style={{
                          fontWeight: 600,
                          marginBottom: '6px',
                          fontSize: 'var(--k-text-sm)',
                          opacity: 0.8,
                        }}
                      >
                        {modelName(modelId)}
                      </div>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '1fr 1fr',
                          gap: '8px',
                        }}
                      >
                        <div>
                          <div
                            style={{
                              fontSize: 'var(--k-text-sm)',
                              color: 'var(--text-muted)',
                              marginBottom: '2px',
                            }}
                          >
                            Consumed
                          </div>
                          <div>
                            In: {formatMeasuredTokens(modelStat.inputTokens)}
                          </div>
                          <div>
                            Out: {formatMeasuredTokens(modelStat.outputTokens)}
                          </div>
                          <div>
                            Total: {formatMeasuredTokens(modelStat.totalTokens)}
                          </div>
                        </div>
                        <div>
                          <div
                            style={{
                              fontSize: 'var(--k-text-sm)',
                              color: 'var(--text-muted)',
                              marginBottom: '2px',
                            }}
                          >
                            Stats
                          </div>
                          <div>Turns: {modelStat.turns}</div>
                          <div>Tool Calls: {modelStat.toolCalls}</div>
                          {costVisible && (
                            <div style={{ marginTop: '4px' }}>
                              Cost:{' '}
                              {formatMeasuredCostUsd(
                                modelStat.estimatedCost,
                                costSource,
                                showEstimates,
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  ),
                )}
              </div>
            )}
        </div>
      ) : (
        <div>No stats available</div>
      )}
      {context && (!target?.station || target.station.routeKind === 'host') && (
        <>
          {showContextCache && <ContextCacheInspector {...context} />}
          <ContextCompactionControl {...context} />
        </>
      )}
    </ResponsiveDialogSurface>
  );
}
