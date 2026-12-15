export const TASK_SHAPING_INSTRUCTION = `Shape a Task. Ask focused questions as needed. Do not start work or create Tasks. The user accepts via Create Task.
When ready, use one JSON block under 5000 characters:
\`\`\`station-task-proposal
{"title":"Under 240 characters","goal":"Outcome","doneWhen":["Testable condition"],"firstStep":"First action"}
\`\`\``;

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
