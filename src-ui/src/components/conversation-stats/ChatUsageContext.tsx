import type { ConversationStatsResponse } from '@kontourai/station-contracts/runtime';
import { formatMeasuredTokens } from '@kontourai/station-shared/usage-measurement';
import { useId, useState } from 'react';
import { useContextCompaction } from '../../hooks/useContextCompaction';
import { errorText } from '../../utils/errorText';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import { ConfirmModal } from '../modals/ConfirmModal';
import { ContextCompactionControl } from './ContextCompactionControl';
import { ContextUsedMeter } from './ContextUsedMeter';

function combine(first?: number, second?: number): number | undefined {
  if (first === undefined || second === undefined) return undefined;
  return first + second;
}

export function ChatContextMeter({
  percentage,
  contextTokens,
  contextWindow,
  engineName,
  stats,
  compaction,
}: {
  percentage: number;
  contextTokens?: number;
  contextWindow?: number;
  engineName?: string;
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
        <h4>Context</h4>
        <ContextUsedMeter percentage={percentage} />
        <span>
          {Math.round(percentage)}% full
          {contextTokens !== undefined && contextWindow !== undefined
            ? ` · ${contextTokens.toLocaleString()} of ${contextWindow.toLocaleString()} tokens`
            : ''}
        </span>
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
      {station && compaction && <ChatUsageCompaction {...compaction} />}
    </section>
  );
}

function ChatUsageCompaction({
  apiBase,
  conversationId,
}: {
  apiBase: string;
  conversationId: string;
}) {
  const { enabled, query, compact } = useContextCompaction(
    apiBase,
    conversationId,
  );
  const [confirm, setConfirm] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsId = useId();
  if (!enabled) return null;
  if (query.isError)
    return (
      <Button variant="secondary" onClick={() => void query.refetch()}>
        Retry loading compaction
      </Button>
    );
  if (!query.data) return null;
  const { threshold, autoEnabled, contextKind, state } = query.data;
  const task = contextKind === 'task-state';
  return (
    <div className="conversation-usage">
      <Button
        variant="secondary"
        onClick={() => {
          compact.reset();
          setConfirm(true);
        }}
        disabled={state !== 'ready'}
      >
        {task ? 'Refresh Task context…' : 'Compact now…'}
      </Button>
      <DisclosureToggle
        expanded={settingsOpen}
        onToggle={() => setSettingsOpen((open) => !open)}
        controls={settingsId}
      >
        {autoEnabled ? `Auto-compact at ${threshold}%` : 'Auto-compact off'} ·
        Settings
      </DisclosureToggle>
      {settingsOpen && (
        <div id={settingsId}>
          <ContextCompactionControl
            apiBase={apiBase}
            conversationId={conversationId}
            settingsOnly
          />
        </div>
      )}
      <ConfirmModal
        isOpen={confirm}
        title={task ? 'Refresh Task context?' : 'Compact context now?'}
        message={
          task
            ? 'The next cold start will use the current Task brief. No summary model is called.'
            : 'Station will retain a model-generated summary for the next cold start. Generating it can spend model credits.'
        }
        confirmLabel={task ? 'Refresh context' : 'Compact context'}
        pending={compact.isPending}
        error={compact.isError ? errorText(compact.error) : undefined}
        onCancel={() => setConfirm(false)}
        onConfirm={() =>
          compact.mutate(undefined, { onSuccess: () => setConfirm(false) })
        }
      />
    </div>
  );
}
