import { useSyncExternalStore } from 'react';
import { ToastActionError, toastStore } from '../../contexts/ToastContext';

let pendingUndoNotices: string[] = [];

/** Records a notice whose Undo is still available, newest last. */
export function trackPendingUndo(toastId: string) {
  pendingUndoNotices = [...pendingUndoNotices, toastId];
}

/** Forgets a notice once its action was undone, committed or dropped. */
export function untrackPendingUndo(toastId: string) {
  pendingUndoNotices = pendingUndoNotices.filter((id) => id !== toastId);
}

/** Test seam: forgets every tracked notice. */
export function resetPendingUndoForTest() {
  pendingUndoNotices = [];
}

/**
 * Undoes the most recent pending action through its notice, so a refusal is
 * shown in the same place as a click's. False when nothing is pending.
 */
export function undoLatestAction(): boolean {
  const latest = pendingUndoNotices.at(-1);
  if (!latest) return false;
  toastStore.runAction(latest, 0);
  return true;
}

/**
 * General Undo (#4688): one way to take back a reversible action.
 *
 * An action is offered as a toast with an Undo button, and Mod+Z
 * (`UndoableActionShortcut`, always mounted) undoes the most recent one. The destructive write is DEFERRED: `commit` runs only when
 * the toast leaves the screen without Undo (it expired, was closed, or every
 * notification was dismissed). Undo therefore never restores a snapshot; it
 * cancels a write that has not happened, so anything changed elsewhere in the
 * meantime survives it.
 *
 * Nothing has happened yet while the toast offers Undo, so it says what is
 * about to ("Deleting Daily brief…"). `message` follows once Station confirms.
 *
 * The toast store pauses expiry while the toast is hovered, focused or the
 * tab is hidden, so the window cannot close under a reader. Leaving the page
 * finishes pending work; hiding it, as switching apps does, does not. A Station
 * change cancels the pending action because `commit` was captured for the
 * previous Station.
 */
export type UndoableAction = {
  /** Stable identity of the affected record, e.g. `board:<slug>`. */
  key: string;
  relatedKeys?: readonly string[];
  /** What is about to happen, e.g. `Deleting Daily brief…`. */
  pendingMessage: string;
  /** What happened, said once Station confirmed it, e.g. `Deleted Daily brief`. */
  message: string;
  /** Announced after Undo, e.g. `Kept Daily brief`. */
  restoredMessage: string;
  /**
   * The deferred write. A rejection is shown with `failureMessage` and Try
   * again. Send its requests with `keepalive`, so closing the page while one is
   * under way does not lose it. `leaving` means the page is closing now: send
   * everything at once, because nothing after an answer will run. A request that
   * first waits for a timer or for storage is lost with the page.
   */
  commit: (context: { leaving: boolean }) => Promise<unknown>;
  /** Shown, with the error's own words when it has some, if `commit` fails. */
  failureMessage: string;
  /** Local follow-up after Undo, such as returning to the restored page. */
  onUndo?: () => void;
  /**
   * Why Undo can no longer restore this, or null while it can. The reason is
   * shown on the toast rather than silently doing nothing.
   */
  undoUnavailableReason?: () => string | null;
  /** Whether the authority the write was captured for is still current. */
  isCurrent?: () => boolean;
};

type Entry = UndoableAction & {
  state: 'pending' | 'committing' | 'undone' | 'dropped';
  toastId: string;
  offeredAt: number;
};

/** Long enough to reach for, short enough that a delete still feels done. */
export const UNDO_WINDOW_MS = 12000;

let entries: Entry[] = [];
let version = 0;
let sequence = 0;
const listeners = new Set<() => void>();

function publish() {
  version += 1;
  for (const listener of listeners) listener();
}

function remove(entry: Entry) {
  untrackPendingUndo(entry.toastId);
  entries = entries.filter((candidate) => candidate !== entry);
  publish();
}

function errorText(error: unknown) {
  return error instanceof Error && error.message.trim()
    ? error.message.trim()
    : undefined;
}

function settle(entry: Entry, reason: 'closed' | 'scope') {
  if (entry.state !== 'pending') return;
  if (reason === 'scope' || (entry.isCurrent && !entry.isCurrent())) {
    entry.state = 'dropped';
    remove(entry);
    return;
  }
  write(entry, false);
}

/** From here Undo has lost: exactly one of the two ever runs. */
function write(entry: Entry, leaving: boolean) {
  untrackPendingUndo(entry.toastId);
  entry.state = 'committing';
  publish();
  let pending: Promise<unknown>;
  try {
    pending = entry.commit({ leaving });
  } catch (error) {
    pending = Promise.reject(error);
  }
  void Promise.resolve(pending).then(
    () => {
      remove(entry);
      if (entry.isCurrent && !entry.isCurrent()) return;
      toastStore.upsert({
        message: entry.message,
        tone: 'success',
        duration: 4000,
      });
    },
    (error: unknown) => {
      remove(entry);
      if (entry.isCurrent && !entry.isCurrent()) return;
      toastStore.upsert({
        message: entry.failureMessage,
        detail: errorText(error),
        tone: 'error',
        duration: 0,
        actions: [
          {
            label: 'Try again',
            onClick: () => {
              if (entry.isCurrent && !entry.isCurrent())
                throw new ToastActionError(
                  'You switched Station. Go back to it, then try again.',
                );
              entries = [...entries, entry];
              write(entry, false);
            },
          },
        ],
      });
    },
  );
}

/**
 * The page is really going away. `pagehide` does not fire when a phone switches
 * apps or a tab is merely hidden, so the chance to undo survives those. If the
 * browser brings this page back, its notices are gone and cannot offer an Undo
 * that no longer works.
 */
function finishPendingWork() {
  const leaving = entries.filter((entry) => entry.state === 'pending');
  for (const entry of leaving) {
    if (!entry.isCurrent || entry.isCurrent()) write(entry, true);
    toastStore.dismiss(entry.toastId);
  }
}

if (typeof window !== 'undefined')
  window.addEventListener('pagehide', finishPendingWork);

function undo(entry: Entry) {
  if (entry.state !== 'pending') {
    throw new ToastActionError('Too late to undo: Station already has it.');
  }
  const unavailable = entry.undoUnavailableReason?.();
  if (unavailable) throw new ToastActionError(unavailable);
  entry.state = 'undone';
  remove(entry);
  entry.onUndo?.();
  toastStore.upsert({
    message: entry.restoredMessage,
    tone: 'success',
    duration: 4000,
  });
}

/**
 * Offers `action` with Undo. Offering the same `key` again while it is
 * pending replaces the earlier offer and commits it first.
 */
export function offerUndoableAction(action: UndoableAction): void {
  const previous = entries.find(
    (entry) => entry.key === action.key && entry.state === 'pending',
  );
  if (previous) toastStore.dismiss(previous.toastId);
  sequence += 1;
  const entry: Entry = {
    ...action,
    state: 'pending',
    toastId: `undoable-${sequence}`,
    offeredAt: sequence,
  };
  entries = [...entries, entry];
  trackPendingUndo(entry.toastId);
  publish();
  toastStore.upsert({
    id: entry.toastId,
    message: action.pendingMessage,
    tone: 'info',
    duration: UNDO_WINDOW_MS,
    undo: true,
    actions: [{ label: 'Undo', onClick: () => undo(entry) }],
    onDismiss: (reason) => settle(entry, reason),
  });
}

/**
 * Undoes the pending offer for `key` from a second control (a row that shows
 * "Marking done…" in place). It is the entry the notice's own Undo runs: one
 * entry, one write, two buttons onto it. The notice is closed with it. Does
 * nothing once the write has started or the offer is gone.
 */
export function undoPendingAction(key: string): void {
  const entry = entries.find(
    (candidate) =>
      (candidate.key === key || candidate.relatedKeys?.includes(key)) &&
      candidate.state === 'pending',
  );
  if (!entry) return;
  try {
    undo(entry);
  } catch (error) {
    toastStore.upsert({
      message: errorText(error) ?? 'Could not undo this change.',
      tone: 'error',
      duration: 6000,
    });
    return;
  }
  toastStore.dismiss(entry.toastId);
}

/**
 * Stops the time of the pending offers for `keys` while somebody is at a second
 * control for them, as the notice does for itself. `by` names that control: two
 * rows may stand for one offer, and leaving one doesn't let go of the other.
 */
export function holdPendingActions(
  keys: readonly string[],
  by: string,
  held: boolean,
) {
  for (const { key, relatedKeys = [], state, toastId } of entries)
    if (
      state === 'pending' &&
      [key, ...relatedKeys].some((one) => keys.includes(one))
    )
      toastStore.pause(toastId, `row ${by}`, held);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Keys whose write is pending or in flight; their records read as gone. */
export function pendingUndoKeys(): ReadonlySet<string> {
  return new Set(pendingUndoPhases().keys());
}

function pendingUndoPhases(): ReadonlyMap<string, 'pending' | 'committing'> {
  const phases = new Map<string, 'pending' | 'committing'>();
  for (const entry of entries) {
    if (entry.isCurrent && !entry.isCurrent()) continue;
    if (entry.state === 'pending' || entry.state === 'committing') {
      phases.set(entry.key, entry.state);
      for (const key of entry.relatedKeys ?? []) phases.set(key, entry.state);
    }
  }
  return phases;
}

/**
 * Like `usePendingUndoKeys`, for a surface that keeps the record in place:
 * `pending` can still be undone, `committing` is being written.
 */
export function usePendingUndoPhases(): ReadonlyMap<
  string,
  'pending' | 'committing'
> {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  return pendingUndoPhases();
}

/** Subscribes to `pendingUndoKeys` for a surface that hides those records. */
export function usePendingUndoKeys(): ReadonlySet<string> {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  return pendingUndoKeys();
}

/** Test seam: forgets every offer without committing it. */
export function resetUndoableActionsForTest() {
  entries = [];
  resetPendingUndoForTest();
  publish();
}
