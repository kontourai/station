/**
 * #5869: a turn that may run only in the conversation's current Session, as
 * that Session. A stepped automation's later turns ask for this
 * (`sameSessionOnly`): the run's mandate, budget and approval posture belong
 * to the Session it started in, so a step is never continued in a successor.
 *
 * The continuation resolver throws this where it would otherwise start a
 * Session (a reserved child, or a successor it would reserve), before it
 * reserves, retires or launches anything. Nothing was sent.
 */
export const CONVERSATION_SAME_SESSION_REQUIRED_CODE =
  'conversation_same_session_required';

export class ConversationSameSessionRequiredError extends Error {
  readonly code = CONVERSATION_SAME_SESSION_REQUIRED_CODE;

  constructor() {
    super(
      'This turn may run only in the Session it belongs to, and that Session can no longer take a turn. Nothing was sent.',
    );
    this.name = 'ConversationSameSessionRequiredError';
  }
}

/** Whether `error` is that refusal, by its code (it may cross a module seam). */
export function isConversationSameSessionRequired(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code ===
      CONVERSATION_SAME_SESSION_REQUIRED_CODE
  );
}
