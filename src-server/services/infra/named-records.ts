/**
 * Whether a stored key is about one of these Sessions or chats: the id itself,
 * or the id behind one word for its kind (`agent-conversation:<id>`,
 * `session-failed:<id>`). An id has colons of its own, so only the first word
 * is taken off.
 */
function keyNames(key: string, ids: ReadonlySet<string>): boolean {
  return ids.has(key) || ids.has(key.slice(key.indexOf(':') + 1));
}

/**
 * Everybody's records without the ones about `ids`; undefined when there were
 * none, so that nothing has to be written.
 */
export function withoutNamed<T>(
  people: Record<string, Record<string, T>>,
  ids: readonly string[],
): Record<string, Record<string, T>> | undefined {
  const named = new Set(ids);
  let changed = false;
  const kept = Object.fromEntries(
    Object.entries(people).map(([person, records]) => [
      person,
      Object.fromEntries(
        Object.entries(records).filter(([key]) => {
          const going = keyNames(key, named);
          changed ||= going;
          return !going;
        }),
      ),
    ]),
  );
  return changed ? kept : undefined;
}
