export const TASK_SHAPING_INSTRUCTION = `Shape a Task. Follow the person's lead. Ask focused questions when needed. Do not start work or create Tasks. Only the person can accept via Create Task.
When ready, put the proposal in one code block. The opening line must be exactly \`\`\`station-task-proposal and the closing line must be exactly \`\`\`. Use JSON inside that block, under 5000 characters, with exactly four fields: title (under 240 characters), goal, doneWhen (nonempty checklist array), firstStep. Use strings for all text.`;

export interface TaskShapingRequest {
  /** A draft only. The person reviews it before sending. */
  initialPrompt?: string;
  projectSlug?: string;
  source?: {
    sessionId: string;
    turnId?: string;
    eventId?: string;
    excerpt?: string;
    conversationId?: string;
    agentSlug?: string;
    agentName?: string;
  };
}

export const TASK_SHAPING_EVENT = 'station:shape-task';
export function requestTaskShaping(request: TaskShapingRequest = {}) {
  window.dispatchEvent(
    new CustomEvent<TaskShapingRequest>(TASK_SHAPING_EVENT, {
      detail: request,
    }),
  );
}
