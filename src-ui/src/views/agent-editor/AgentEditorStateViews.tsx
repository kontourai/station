import { Button } from '../../components/Button';
import { AgentGlyph } from '../../components/icons/Glyph';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';

export function AgentEditorLoadingState() {
  return <SkeletonBlock count={3} label="Loading agent" />;
}

export function AgentEditorNotFoundState({
  selectedSlug,
  onDeselect,
}: {
  selectedSlug: string | null;
  onDeselect: () => void;
}) {
  return (
    <Empty
      variant="prominent"
      icon={
        <span className="agent-editor__state-icon" aria-hidden="true">
          <AgentGlyph />
        </span>
      }
      label="Agent not found"
      description={`The agent "${selectedSlug}" doesn't exist or was deleted.`}
      action={
        <Button variant="primary" onClick={onDeselect}>
          Back to agents
        </Button>
      }
    />
  );
}

export function AgentEditorLoadFailureState({
  selectedSlug,
  error,
  onRetry,
  onDeselect,
}: {
  selectedSlug: string | null;
  error: string;
  onRetry: () => void;
  onDeselect: () => void;
}) {
  return (
    <ErrorState
      title="Couldn't load agent"
      description={
        <>
          Couldn't load “{selectedSlug}”. {error}
        </>
      }
      action={
        <div className="agent-editor__state-actions">
          <Button variant="primary" onClick={onRetry}>
            Retry
          </Button>
          <Button variant="secondary" onClick={onDeselect}>
            Back to agents
          </Button>
        </div>
      }
    />
  );
}

/**
 * A detected engine that has no Agent file yet. The list row says the
 * same two words with the same reason — both read `agentRunnability`.
 *
 * This is deliberately NOT a disabled editor. The previous shape rendered all
 * six tabs greyed out with a Save button styled as an active primary that
 * could never save; a state the user cannot act on must not be dressed as one
 * they can. There is exactly one action here, and it is the one that works.
 */
export function AgentEditorNotSetUpState({
  name,
  reason,
  actionLabel,
  onAction,
  actionPending,
  error,
  onDeselect,
}: {
  name: string;
  reason: string;
  /** Absent when nothing this pane can do would fix it. */
  actionLabel?: string;
  onAction?: () => void;
  actionPending?: boolean;
  error?: string | null;
  onDeselect: () => void;
}) {
  return (
    <Empty
      variant="prominent"
      icon={
        <span className="agent-editor__state-icon" aria-hidden="true">
          <AgentGlyph />
        </span>
      }
      label={`${name} is not set up`}
      description={
        <>
          {reason}
          {error ? (
            <>
              {' '}
              <span role="alert">{error}</span>
            </>
          ) : null}
        </>
      }
      action={
        <div className="agent-editor__state-actions">
          {actionLabel && onAction && (
            <Button
              variant="primary"
              onClick={onAction}
              pending={actionPending}
              pendingLabel="Setting up…"
            >
              {actionLabel}
            </Button>
          )}
          <Button variant="secondary" onClick={onDeselect}>
            Back to agents
          </Button>
        </div>
      }
    />
  );
}
