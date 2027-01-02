/** Pins chosen here that the Station has not confirmed yet. */
export type PendingPins = Record<string, { pinned: boolean; at: number }>;

const storageKey = (namespace: string) =>
  JSON.stringify(['station.pending-chat-pins', namespace]);

export function loadPendingPins(namespace: string | null): PendingPins {
  if (!namespace) return {};
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(storageKey(namespace)) ?? '{}',
    );
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([id, choice]) =>
          id &&
          id.length <= 512 &&
          choice &&
          typeof choice.pinned === 'boolean' &&
          Number.isSafeInteger(choice.at),
      ),
    );
  } catch {
    return {};
  }
}

export function savePendingPins(namespace: string, pending: PendingPins) {
  try {
    if (Object.keys(pending).length)
      localStorage.setItem(storageKey(namespace), JSON.stringify(pending));
    else localStorage.removeItem(storageKey(namespace));
  } catch {
    // The live controller retains these choices for this page session.
  }
}
