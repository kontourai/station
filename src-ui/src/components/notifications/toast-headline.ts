/**
 * A notification's first sentence and what follows it. The first sentence is
 * its headline when there is more to read; joined, the two are the message as
 * it was sent.
 */
export function splitHeadline(message: string): [string, string] {
  // A sentence ends where the next one visibly starts, so "v1.2 is ready",
  // "St. mary" and a path keep together.
  const end = /[.!?…](?=\s+[\p{Lu}\p{N}“"'‘(])/u.exec(message);
  if (!end) return [message, ''];
  const at = end.index + 1;
  return [message.slice(0, at), message.slice(at)];
}
