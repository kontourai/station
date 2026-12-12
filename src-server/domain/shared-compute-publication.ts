/** Only file owners may start a change, while holding their mutation lock.
 * Finish with the persisted JSON representation, or null after deletion. */
export interface SharedComputePublication {
  begin(
    kind: 'agent' | 'provider',
    id: string,
  ): (committed: object | null) => void;
}
