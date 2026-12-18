import { useState } from 'react';
import { readPendingHandoffIntent } from '../../hooks/pendingHandoffIntent';
import { useConversationHandoffRun } from '../../hooks/useConversationHandoffRun';
import { Button } from '../Button';

type RunInput = Parameters<typeof useConversationHandoffRun>[0];
export type AgentModelHandoffInput = Omit<RunInput, 'restoredIntent'>;

export function HandoffConfirm({
  run,
  onCancel,
  onDetails,
}: {
  run: AgentModelHandoffInput;
  onCancel: () => void;
  onDetails: () => void;
}) {
  const [restoredIntent] = useState(() =>
    readPendingHandoffIntent(run.apiBase, run.conversationId),
  );
  // Details owns recovery if the intent on disk belongs to a previous picker.
  const recovery = Boolean(restoredIntent);
  const state = useConversationHandoffRun({ ...run, restoredIntent: null });
  if (recovery)
    return (
      <>
        <p role="status">The last switch hasn't finished.</p>
        <Button variant="secondary" onClick={onDetails}>
          Details
        </Button>
      </>
    );
  const description = run.executionPreset
    ? `Run ${run.targetName} on ${run.engineLabel ?? 'its default engine'}?`
    : `Switch this chat to ${run.targetName}${run.engineLabel ? ` on ${run.engineLabel}` : ''}?`;
  return (
    <>
      <p>
        {description}{' '}
        {run.onStage
          ? 'It switches when you send.'
          : state.composerHasDraft
            ? 'Your draft is sent now. The transcript carries over.'
            : 'A catch-up request is sent now. The transcript carries over.'}
      </p>
      {!run.onStage &&
        run.targetModels.some(
          (model) => model.id === run.modelId && model.capabilities,
        ) && (
          <p>
            Set model options in <strong>Details</strong>.
          </p>
        )}
      {(state.feedback || state.preconditionReason) && (
        <p role="status">{state.feedback ?? state.preconditionReason}</p>
      )}
      <p>
        <Button
          variant="ghost"
          disabled={state.closeLocked}
          onClick={onDetails}
        >
          Details
        </Button>
      </p>
      <div className="action-row">
        <Button variant="ghost" disabled={state.closeLocked} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={state.primaryDisabled}
          onClick={() => void state.runHandoff()}
        >
          {state.state === 'pending'
            ? 'Switching…'
            : state.state === 'indeterminate'
              ? 'Retry safely'
              : run.onStage
                ? 'Use on send'
                : 'Switch'}
        </Button>
      </div>
    </>
  );
}
