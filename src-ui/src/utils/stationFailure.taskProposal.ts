import { StationHttpError } from '@kontourai/station-sdk/client';

export const CREATE_TASK_LABEL = 'Create Task';

export function describeTaskProposalFailure(error: unknown): string {
  if (error instanceof StationHttpError) {
    if (error.code === 'task_proposal_brief_unsaved')
      return `The Task wasn't saved completely. Press ${CREATE_TASK_LABEL} again and it won't be created twice.`;
    if (error.status === 409)
      return "This proposal no longer matches the agent's answer. Ask the agent for a fresh proposal.";
    // Only these capacity refusals carry a server-written explanation with
    // the document limit or the outcome of saving the brief (#4007).
    if (
      error.code === 'task-document-full' ||
      error.code === 'revision-history-full'
    )
      return error.message;
  }
  return 'Couldn’t confirm whether the Task was created. Try again.';
}
