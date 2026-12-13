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
export class ConversationSameSessionRequiredError extends Error {
  constructor() {
    super(
      'This turn may run only in the Session it belongs to, and that Session can no longer take a turn. Nothing was sent.',
    );
    this.name = 'ConversationSameSessionRequiredError';
  }
}

/** Whether `error` is that refusal. */
export function isConversationSameSessionRequired(error: unknown): boolean {
  return error instanceof ConversationSameSessionRequiredError;
}
