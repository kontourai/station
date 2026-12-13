/** Only explicit actions against a verified host are eligible for replay. */
export type PendingSnoozes = Record<
  string,
  {
    snoozeUntil: number | null;
    expectedRevision: number;
    snapshot: number;
  }
>;

function storageKey(namespace: string) {
  return JSON.stringify(['station.pending-chat-snoozes', namespace]);
}

export function loadPendingSnoozes(namespace: string | null): PendingSnoozes {
  if (!namespace) return {};
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(storageKey(namespace)) ?? '{}',
    );
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([id, change]) =>
          id &&
          id.length <= 512 &&
          change &&
          Number.isSafeInteger(change.snapshot) &&
          Number.isSafeInteger(change.expectedRevision) &&
          change.expectedRevision >= 0 &&
          (change.snoozeUntil === null ||
            Number.isSafeInteger(change.snoozeUntil)),
      ),
    );
  } catch {
    return {};
  }
}

export function savePendingSnoozes(namespace: string, pending: PendingSnoozes) {
  try {
    if (Object.keys(pending).length)
      localStorage.setItem(storageKey(namespace), JSON.stringify(pending));
    else localStorage.removeItem(storageKey(namespace));
  } catch {
    // The live controller retains these choices for this page session.
  }
}
