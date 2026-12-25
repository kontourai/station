/**
 * Answers a question about a message's text once per message. The transcript
 * asks for every row whenever an answer grows, and a message is replaced when
 * it changes, so the text of earlier messages need not be read again.
 */
export function oncePerMessage<Message extends object, Answer>(
  read: (message: Message) => Answer,
): (message: Message) => Answer {
  const known = new WeakMap<Message, { answer: Answer }>();
  return (message) => {
    let entry = known.get(message);
    if (!entry) {
      entry = { answer: read(message) };
      known.set(message, entry);
    }
    return entry.answer;
  };
}
