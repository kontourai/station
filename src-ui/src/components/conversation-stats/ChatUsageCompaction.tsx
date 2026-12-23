import { useState } from 'react';
import { useContextCompaction } from '../../hooks/useContextCompaction';
import { errorText } from '../../utils/errorText';
import { Button } from '../Button';
import { ConfirmModal } from '../modals/ConfirmModal';
import { ContextCompactionControl } from './ContextCompactionControl';

export default function ChatUsageCompaction({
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
      <details>
        <summary>
          {autoEnabled ? `Auto-compact at ${threshold}%` : 'Auto-compact off'} ·
          Settings
        </summary>
        <ContextCompactionControl
          apiBase={apiBase}
          conversationId={conversationId}
          settingsOnly
        />
      </details>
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
