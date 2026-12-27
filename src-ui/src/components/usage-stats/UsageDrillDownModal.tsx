import {
  cacheInclusivePromptTokens,
  providerPromptCacheInclusivity,
} from '@kontourai/station-shared/usage-fold';
import { formatMeasuredCostUsd } from '@kontourai/station-shared/usage-measurement';
import { useShowEstimatedCosts } from '../../lib/cost-formatting';
import { AgentIcon } from '../icons/AgentIcon';
import {
  AgentGlyph,
  CheckGlyph,
  CloseGlyph,
  FolderGlyph,
  InboxGlyph,
  MessageGlyph,
  MoneyGlyph,
  OutboxGlyph,
  TargetGlyph,
} from '../icons/Glyph';
import {
  ResponsiveDialogCloseButton,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { StatCard } from './StatCard';
import {
  formatRecordedCost as formatCostForDisplay,
  getAgentModelBreakdown,
  getTotalUsageConversations,
  getUsageModelDisplayName,
} from './utils';

type DrillDownType = 'model' | 'agent' | null;

export function UsageDrillDownModal({
  agents,
  id,
  models,
  onClose,
  type,
  usageStats,
}: {
  agents: any[];
  id: string;
  models: any[];
  onClose: () => void;
  type: DrillDownType;
  usageStats: any;
}) {
  const showEstimates = useShowEstimatedCosts();
  const formatRecordedCost = (
    stats: Parameters<typeof formatCostForDisplay>[0],
  ) => formatCostForDisplay(stats, showEstimates);
  if (type === 'model') {
    const modelStats = usageStats.byModel[id];
    // A historical model bucket may include old persisted usage with no
    // provider identity, or multiple providers under the same model id. In
    // either case its cache components remain useful facts, but a cache-
    // inclusive prompt sum would be a guess. Require the aggregator's
    // single-provider attribution AND the declaration it recorded to still
    // match the shared authority before asking the shared derivation to sum.
    const cacheProvider =
      modelStats.cacheProviderAttribution === 'single' &&
      modelStats.cacheProvider !== undefined &&
      modelStats.cacheInclusivity ===
        providerPromptCacheInclusivity(modelStats.cacheProvider)
        ? modelStats.cacheProvider
        : undefined;
    const cacheInclusivity = cacheProvider
      ? modelStats.cacheInclusivity
      : undefined;
    const inputMeasured =
      modelStats.inputTokens > 0 || modelStats.tokenReports?.input > 0;
    const outputMeasured =
      modelStats.outputTokens > 0 || modelStats.tokenReports?.output > 0;
    const promptTotal = cacheInclusivePromptTokens(cacheProvider, {
      ...modelStats,
      inputTokens: inputMeasured ? modelStats.inputTokens : undefined,
    });
    const modelInfo = models.find(
      (model) => model.id === id || model.originalId === id,
    );
    const displayName = getUsageModelDisplayName(models, id);
    const agentsUsingModel = Object.entries(usageStats.byAgent)
      .filter(([, stats]: [string, any]) => stats.models?.[id])
      .map(([agentId, stats]: [string, any]) => ({
        agentId,
        agentName: agentId,
        messages: stats.models[id].messages,
        cost: stats.models[id].cost,
        reportedCostUsd: stats.models[id].reportedCostUsd,
        estimatedCostUsd: stats.models[id].estimatedCostUsd,
      }))
      .sort((a, b) => b.messages - a.messages);

    return (
      <ResponsiveDialogSurface
        layer="dialog"
        onClose={onClose}
        ariaLabelledBy="model-usage-title"
        overlayClassName="drill-down-overlay"
        panelClassName="drill-down-modal"
      >
        <div className="drill-down-header">
          <h3 id="model-usage-title">
            <AgentGlyph /> {displayName}
          </h3>
          <ResponsiveDialogCloseButton
            onClick={onClose}
            label="Close model usage details"
          />
        </div>
        <div className="drill-down-content">
          <div className="drill-down-stats-grid">
            <StatCard
              icon={<MessageGlyph />}
              label="Messages"
              value={modelStats.messages.toLocaleString()}
              color="var(--accent-primary)"
            />
            <StatCard
              icon={<InboxGlyph />}
              label={
                cacheInclusivity === 'disjoint'
                  ? 'Input tokens (uncached)'
                  : 'Input tokens'
              }
              value={
                inputMeasured
                  ? modelStats.inputTokens.toLocaleString()
                  : 'Not reported'
              }
            />
            {modelStats.cacheReadTokens !== undefined && (
              <StatCard
                icon={<InboxGlyph />}
                label="Cache read tokens"
                value={modelStats.cacheReadTokens.toLocaleString()}
              />
            )}
            {modelStats.cacheWriteTokens !== undefined && (
              <StatCard
                icon={<InboxGlyph />}
                label="Cache write tokens"
                value={modelStats.cacheWriteTokens.toLocaleString()}
              />
            )}
            {promptTotal !== undefined && (
              <StatCard
                icon={<InboxGlyph />}
                label="Prompt total"
                value={promptTotal.toLocaleString()}
              />
            )}
            <StatCard
              icon={<OutboxGlyph />}
              label="Output tokens"
              value={
                outputMeasured
                  ? modelStats.outputTokens.toLocaleString()
                  : 'Not reported'
              }
            />
            <StatCard
              icon={<MoneyGlyph />}
              label="Recorded cost"
              value={formatRecordedCost(modelStats)}
            />
          </div>

          {agentsUsingModel.length > 0 && (
            <div className="drill-down-section">
              <h4>Agents using this model</h4>
              <div className="drill-down-list">
                {agentsUsingModel.map((entry) => (
                  <div key={entry.agentId} className="drill-down-list-item">
                    <span className="drill-down-list-name">
                      {entry.agentName}
                    </span>
                    <span className="drill-down-list-stats">
                      {entry.messages} msgs · {formatRecordedCost(entry)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="drill-down-section">
            <h4>Model details</h4>
            <div className="drill-down-details">
              <div>
                <strong>Model ID:</strong> {id}
              </div>
              {modelInfo?.originalId && (
                <div>
                  <strong>Original ID:</strong> {modelInfo.originalId}
                </div>
              )}
              <div>
                <strong>Display name:</strong> {displayName}
              </div>
              {typeof modelInfo?.inputCostPer1kTokens === 'number' && (
                <div>
                  <strong>Input rate</strong>{' '}
                  {formatMeasuredCostUsd(modelInfo.inputCostPer1kTokens)} per 1K
                  tokens
                </div>
              )}
              {typeof modelInfo?.outputCostPer1kTokens === 'number' && (
                <div>
                  <strong>Output rate</strong>{' '}
                  {formatMeasuredCostUsd(modelInfo.outputCostPer1kTokens)} per
                  1K tokens
                </div>
              )}
              {modelInfo?.supportsStreaming !== undefined && (
                <div>
                  <strong>Streaming:</strong>{' '}
                  {modelInfo.supportsStreaming ? (
                    <>
                      <CheckGlyph /> Supported
                    </>
                  ) : (
                    <>
                      <CloseGlyph /> Not supported
                    </>
                  )}
                </div>
              )}
              {modelInfo?.supportsVision !== undefined && (
                <div>
                  <strong>Vision:</strong>{' '}
                  {modelInfo.supportsVision ? (
                    <>
                      <CheckGlyph /> Supported
                    </>
                  ) : (
                    <>
                      <CloseGlyph /> Not supported
                    </>
                  )}
                </div>
              )}
              {modelInfo?.maxTokens && (
                <div>
                  <strong>Max Tokens:</strong>{' '}
                  {modelInfo.maxTokens.toLocaleString()}
                </div>
              )}
            </div>
          </div>
        </div>
      </ResponsiveDialogSurface>
    );
  }

  if (type === 'agent') {
    const agentStats = usageStats.byAgent[id];
    const agentName = id;
    const agent = agents.find((entry) => entry.slug === id || entry.id === id);
    const conversationCount = getTotalUsageConversations({
      totalConversations: agentStats.conversations,
      totalSessions: agentStats.sessions,
    });
    const modelBreakdown = getAgentModelBreakdown({ agentStats, models });

    return (
      <ResponsiveDialogSurface
        layer="dialog"
        onClose={onClose}
        ariaLabelledBy="agent-usage-title"
        overlayClassName="drill-down-overlay"
        panelClassName="drill-down-modal"
      >
        <div className="drill-down-header">
          <h3
            id="agent-usage-title"
            style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
          >
            {agent ? (
              <AgentIcon agent={agent} size="medium" />
            ) : (
              <TargetGlyph />
            )}{' '}
            {agent?.name || agentName}
          </h3>
          <ResponsiveDialogCloseButton
            onClick={onClose}
            label="Close agent usage details"
          />
        </div>
        <div className="drill-down-content">
          <div className="drill-down-stats-grid">
            <StatCard
              icon={<MessageGlyph />}
              label="Messages"
              value={agentStats.messages.toLocaleString()}
              color="var(--accent-primary)"
            />
            <StatCard
              icon={<FolderGlyph />}
              label="Conversations"
              value={conversationCount.toLocaleString()}
            />
            <StatCard
              icon={<MoneyGlyph />}
              label="Recorded cost"
              value={formatRecordedCost(agentStats)}
            />
          </div>

          {modelBreakdown.length > 0 && (
            <div className="drill-down-section">
              <h4>Models used</h4>
              <div className="drill-down-list">
                {modelBreakdown.map((entry) => (
                  <div key={entry.modelId} className="drill-down-list-item">
                    <span className="drill-down-list-name">
                      {entry.displayName}
                    </span>
                    <span className="drill-down-list-stats">
                      {entry.messages} msgs · {formatRecordedCost(entry)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="drill-down-section">
            <h4>Agent details</h4>
            <div className="drill-down-details">
              <div>
                <strong>Agent ID:</strong> {id}
              </div>
              <div>
                <strong>Display name:</strong> {agentName}
              </div>
              {agent?.model && (
                <div>
                  <strong>Default Model:</strong>{' '}
                  {getUsageModelDisplayName(models, agent.model)}
                </div>
              )}
              {agent?.description && (
                <div>
                  <strong>Description:</strong> {agent.description}
                </div>
              )}
            </div>
          </div>
        </div>
      </ResponsiveDialogSurface>
    );
  }

  return null;
}
