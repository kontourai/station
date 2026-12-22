export function promptSuggestionKey(
  apiBase: string,
  authority: string | undefined,
  threadId: string,
  turnId: string | undefined,
) {
  return ['prompt-suggestion', apiBase, authority, threadId, turnId] as const;
}
