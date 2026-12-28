/** What a chat that goes on in a new one leaves behind, by name. */
export function filesStayText(names: readonly string[]): string {
  if (names.length === 1)
    return `${names[0]} stays in this chat. Attach it again in the new one.`;
  const listed =
    names.length > 3
      ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`
      : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `${listed} stay in this chat. Attach them again in the new one.`;
}
