/**
 * Whether a saved model connection has what it needs to be used, in the one
 * place every surface that asks can import it.
 *
 * "Enabled and has the capability" is a different question: it says what the
 * connection is for, not whether it can do it now. A record saved before a
 * required setting was enforced still reads enabled with its capabilities, so
 * a lookup that stops at those two picks it (an OpenAI-compatible connection
 * with no server URL could become the Knowledge search model). The save
 * refusal, the runtime capability lookup, the Knowledge search model and the
 * pickers that offer a connection all ask this instead of each re-deriving
 * which settings are required.
 *
 * Only what a record itself shows is judged here: a required setting that is
 * missing. Whether an address is well formed, or answers, is a check's
 * business and is recorded as a check's result.
 */

/**
 * What a check, a listing and a lookup say about an OpenAI-compatible
 * connection saved with no address. Plain words, with the way out: add the
 * address, or stop using the connection.
 */
export const CONNECTION_NO_ADDRESS_MESSAGE =
  'This connection has no server URL. Add one, turn the connection off, or delete it.';

/** The minimum a connection has to expose to be judged. */
export interface ConnectionUsabilityRef {
  type: string;
  /** Absent on a record that never had settings; judged as having none. */
  config?: Record<string, unknown> | null;
}

/**
 * The reason a connection cannot be used as it is saved, or `null` when
 * nothing about the record itself rules it out. A fixed sentence, never text a
 * transport or a provider returned.
 */
export function connectionUnusableReason(
  connection: ConnectionUsabilityRef,
): string | null {
  if (connection.type === 'openai-compat') {
    const baseUrl = connection.config?.baseUrl;
    if (typeof baseUrl !== 'string' || baseUrl.trim().length === 0) {
      return CONNECTION_NO_ADDRESS_MESSAGE;
    }
  }
  return null;
}

export function isConnectionUsable(
  connection: ConnectionUsabilityRef,
): boolean {
  return connectionUnusableReason(connection) === null;
}
