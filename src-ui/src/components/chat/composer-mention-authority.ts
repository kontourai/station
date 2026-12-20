/**
 * The authority a file mention is bound to: the Station, connection and
 * credential generation it was chosen under. Kept apart from
 * `composer-mentions` so the dock, which needs only this at Home's first
 * paint, does not load the composer's token parsing with it.
 */
export function durableMentionAuthority(input: {
  apiBase: string;
  connectionId: string;
  authorityGeneration: number;
  credentialState: string;
}): string {
  return JSON.stringify(input);
}
