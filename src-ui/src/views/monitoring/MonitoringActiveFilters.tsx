import { Button } from '../../components/Button';
import { getAgentColor } from '../monitoring-utils';
import { monitoringConversationCaption } from './conversationCaption';

function ActiveFilter({
  label,
  color,
  onRemove,
}: {
  label: string;
  color: string;
  onRemove: () => void;
}) {
  return (
    <Button
      size="sm"
      className="filter-badge-inline"
      aria-label={`Remove ${label} filter`}
      onClick={onRemove}
      style={{
        borderLeft: `3px solid ${color}`,
        background: `color-mix(in srgb, ${color} 15%, var(--bg-tertiary))`,
      }}
    >
      <span>{label}</span>
      <span aria-hidden="true">×</span>
    </Button>
  );
}

export function MonitoringActiveFilters({
  selectedAgents,
  selectedConversation,
  selectedToolCallId,
  selectedTraceId,
  onRemoveAgent,
  onClearConversation,
  onClearToolCall,
  onClearTrace,
}: {
  selectedAgents: string[];
  selectedConversation: string | null;
  selectedToolCallId: string | null;
  selectedTraceId: string | null;
  onRemoveAgent: (agentSlug: string) => void;
  onClearConversation: () => void;
  onClearToolCall: () => void;
  onClearTrace: () => void;
}) {
  if (
    selectedAgents.length === 0 &&
    !selectedConversation &&
    !selectedToolCallId &&
    !selectedTraceId
  ) {
    return null;
  }

  return (
    <div className="active-filters-inline">
      {selectedAgents.map((agent) => (
        <ActiveFilter
          key={agent}
          label={`agent:${agent}`}
          color={getAgentColor(agent)}
          onRemove={() => onRemoveAgent(agent)}
        />
      ))}
      {selectedConversation && (
        <ActiveFilter
          label={`conversation:${monitoringConversationCaption(selectedConversation)}`}
          color="var(--event-agent-start)"
          onRemove={onClearConversation}
        />
      )}
      {selectedToolCallId && (
        <ActiveFilter
          label={`tool:${selectedToolCallId}`}
          color="var(--event-tool-call)"
          onRemove={onClearToolCall}
        />
      )}
      {selectedTraceId && (
        <ActiveFilter
          label={`trace:...${selectedTraceId.slice(-8)}`}
          color="var(--color-primary)"
          onRemove={onClearTrace}
        />
      )}
    </div>
  );
}
