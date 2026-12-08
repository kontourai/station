export const DIALOG_HISTORY_KEY = '__stationDialog';
/**
 * Stamped on the entry a layer is pushed over (#5876): the entry's own state
 * says it is one of ours, so a browser-made fragment entry, which has no state
 * at all, can be told from it by what the entry carries and not by its address.
 * The value is the registration's own token, never the layer's id: a layer that
 * is closed and opened again under the same id is a new registration, and the
 * entry it sits over may still carry the stamps of the earlier one.
 */
const DIALOG_BENEATH_KEY = '__stationDialogBeneath';
/**
 * Stamped on a fragment entry the browser made while a layer was open
 * (#5876): the entry keeps its identity through any `replaceState` that
 * spreads the state it finds (the navigation store's query rewrite), so Back
 * or Forward onto it later is still "the same page, a fragment", and not the
 * person leaving the layer. The value is the registration's token.
 */
const DIALOG_FRAGMENT_KEY = '__stationDialogFragment';
const DIALOG_CLOSED_KEY = '__stationDialogClosed';

/**
 * A history state without this module's entry stamps. A new route's entry is
 * made from the state of the entry it leaves; it must not inherit the stamp
 * that identifies the entry beneath a layer, a fragment, or a closed layer.
 */
export function withoutDialogStamps(
  state: Record<string, unknown>,
): Record<string, unknown> {
  const {
    [DIALOG_BENEATH_KEY]: _b,
    [DIALOG_FRAGMENT_KEY]: _f,
    [DIALOG_CLOSED_KEY]: _c,
    ...rest
  } = state;
  return rest;
}

/**
 * The view a dialog was opened in, as far as its history layer cares: whether
 * that view has been taken down. `DialogHistoryHostBoundary` provides one per
 * routed view and flips `removed` in its own unmount.
 *
 * It is the only fact that tells a dialog its owner CLOSED it apart from its
 * surroundings being REMOVED. Both reach the layer as the same effect cleanup,
 * because a consumer closes a dialog by no longer rendering it; what differs is
 * whether the view that rendered it is still there afterwards.
 */
export interface DialogHistoryHost {
  readonly removed: boolean;
}

interface DialogHistoryEntry {
  id: string;
  close: (reason: 'back' | 'navigation') => void;
  host: DialogHistoryHost | null;
  cleanupToken?: object;
  published: boolean;
  adoptLiveEntry: boolean;
  position?: number;
  /**
   * The URL this dialog's layer was pushed at, which is also the URL the entry
   * underneath still carries. Ordinary cleanup may only fold the layer away by
   * travelling back while the two still agree. Captured when the entry is
   * constructed, so it is never absent to fall open into the collapse path.
   */
  pushedUrl: string;
  /**
   * The entry beneath carries this layer's identity stamp (see
   * `DIALOG_BENEATH_KEY`). False for a layer re-attached after a reload, or
   * when the stamp could not be written: it is then told apart by address.
   */
  stamped: boolean;
  /**
   * This registration's own identity (`id` is reused when a layer is opened
   * again). The stamps carry it, so an entry stamped by an earlier registration
   * of the same layer is not mistaken for this one's.
   */
  token: string;
}

let registrations = 0;

/**
 * Stamps the entry a collapsed dialog layer leaves behind as a navigable entry
 * of the navigation store's own — see `collapseDialogLayer` below for why the
 * residue needs an identity rather than the one it inherited.
 *
 * A hook rather than a direct call because the navigation store imports THIS
 * module for `DIALOG_HISTORY_KEY`; importing it back would close a cycle. The
 * store installs this at module init, so the unregistered fallback describes a
 * build — or an isolated test — that has not loaded the store.
 *
 * Adoption is two-phase on purpose. The adopter only DERIVES the residue's
 * state; the `commit` it hands back is what moves the store's own bookkeeping,
 * and the caller runs it strictly after the history write returns. A store that
 * advanced while producing the state would be left permanently one ahead of
 * history if that write threw — WebKit rate-limits history mutations with a
 * SecurityError — and every later traversal delta would be wrong.
 */
interface CollapsedEntryAdoption {
  state: Record<string, unknown>;
  commit: () => void;
}

type CollapsedEntryAdopter = (
  state: Record<string, unknown>,
) => CollapsedEntryAdoption;

let adoptCollapsedEntry: CollapsedEntryAdopter | null = null;

/**
 * Last registration wins and there is no unregister: the adopter is a single
 * slot, not a subscriber list. Passing `null` clears it back to the fallback.
 */
export function setCollapsedDialogEntryAdopter(
  adopter: CollapsedEntryAdopter | null,
) {
  adoptCollapsedEntry = adopter;
}

const entries: DialogHistoryEntry[] = [];
const orphanedMarkers = new Set<string>();
const MAX_ORPHANED_MARKERS = 64;
let listening = false;
let suppressNextPop = false;
let lastHistoryPosition: number | undefined;
/**
 * The layer a removed host left live, still the current entry and still at the
 * URL the entry beneath carries — see the cleanup's removed-host branch. Only
 * ever read through `adoptStrandedLayer`, which re-checks both facts, so a
 * stale value is inert.
 */
let strandedLayer: { id: string; url: string } | null = null;

function markOrphaned(id: string) {
  orphanedMarkers.add(id);
  while (orphanedMarkers.size > MAX_ORPHANED_MARKERS) {
    const oldest = orphanedMarkers.values().next().value;
    if (typeof oldest !== 'string') break;
    orphanedMarkers.delete(oldest);
  }
}

function stampOf(state: unknown, key: string): string | null {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
  const stamp = (state as Record<string, unknown>)[key];
  return typeof stamp === 'string' ? stamp : null;
}

function markerFromState(state: unknown): string | null {
  return stampOf(state, DIALOG_HISTORY_KEY);
}

function historyPosition(): number | undefined {
  const index = window.navigation?.currentEntry?.index;
  return typeof index === 'number' && index >= 0 ? index : undefined;
}

/** Whether the entry beneath got its stamp. */
function pushDialogEntry(id: string, token: string): boolean {
  let stamped = false;
  try {
    // A browser-made fragment entry has no state, and an entry the app made
    // before this layer might not either. Stamping the entry beneath gives it
    // some, so a state-less entry the browser makes later cannot be mistaken
    // for it, whatever address it sits at.
    const beneath = window.history.state;
    window.history.replaceState(
      {
        ...(beneath && typeof beneath === 'object' && !Array.isArray(beneath)
          ? beneath
          : {}),
        [DIALOG_BENEATH_KEY]: token,
      },
      '',
      window.location.href,
    );
    stamped = true;
  } catch {
    // The layer is then told apart by address, as before.
  }
  const current = window.history.state;
  const state: Record<string, unknown> =
    current && typeof current === 'object' && !Array.isArray(current)
      ? { ...current, [DIALOG_HISTORY_KEY]: id }
      : { [DIALOG_HISTORY_KEY]: id };
  delete state[DIALOG_CLOSED_KEY];
  window.history.pushState(state, '', window.location.href);
  return stamped;
}

/**
 * Drops this layer's marker from the live entry, keeping the URL and the rest
 * of the state, and hands the residue to the navigation store to stamp.
 *
 * The residue is a genuinely navigable entry: it holds a URL the entry beneath
 * does not. It inherits that entry's navigation index, though — the marker
 * push copies the state it lands on, and a `replaceState` writer rewrites the
 * index it already found — so leaving it untouched makes the store read a
 * delta of 0 on the next Back and skip `runNavigationGuards` entirely, which
 * would let a Back off this entry abandon a dirty editor without asking. The
 * store assigns the index a `pushState` of its own would have.
 */
function collapseDialogLayer() {
  // `markerFromState` matched, so the live state is an object carrying this
  // layer's id; that is all it derives, and all this needs.
  const kept = { ...(window.history.state as Record<string, unknown>) };
  delete kept[DIALOG_HISTORY_KEY];
  delete kept[DIALOG_BENEATH_KEY];
  const adoption = adoptCollapsedEntry?.(kept);
  window.history.replaceState(
    adoption?.state ?? kept,
    '',
    window.location.href,
  );
  // Only once the entry really carries the index: a throwing `replaceState`
  // must leave the store's bookkeeping where it was, not one ahead of history.
  adoption?.commit();
}

/**
 * Lets a dialog opening on top of a stranded layer take that entry over
 * instead of pushing a second same-URL layer on it.
 *
 * The usual shape is the same view coming back — a host that was replaced for
 * a moment re-renders and re-opens the dialog it was showing — but any dialog
 * qualifies: the live entry is a layer nobody owns, at the URL of the entry
 * beneath, which is exactly the entry a fresh push would have created.
 */
function adoptStrandedLayer(id: string) {
  const stranded = strandedLayer;
  strandedLayer = null;
  if (
    !stranded ||
    markerFromState(window.history.state) !== stranded.id ||
    window.location.href !== stranded.url
  ) {
    return false;
  }
  window.history.replaceState(
    {
      ...(window.history.state as Record<string, unknown>),
      [DIALOG_HISTORY_KEY]: id,
    },
    '',
    window.location.href,
  );
  orphanedMarkers.delete(stranded.id);
  return true;
}

function publishDialogEntry(entry: DialogHistoryEntry) {
  const onLiveEntry =
    entry.adoptLiveEntry && markerFromState(window.history.state) === entry.id;
  if (!onLiveEntry && !adoptStrandedLayer(entry.id))
    entry.stamped = pushDialogEntry(entry.id, entry.token);
  entry.position = historyPosition();
  lastHistoryPosition = entry.position;
  entry.published = true;
  orphanedMarkers.delete(entry.id);
}

function cancelInvalidPendingEntries() {
  for (const entry of [...entries]) {
    if (entry.published || entry.cleanupToken) continue;
    if (entry.host?.removed || window.location.href !== entry.pushedUrl) {
      entries.splice(entries.indexOf(entry), 1);
      entry.close('navigation');
    }
  }
}

function flushPendingEntries() {
  cancelInvalidPendingEntries();
  for (const entry of entries) {
    if (entry.published || entry.cleanupToken) continue;
    try {
      publishDialogEntry(entry);
    } catch (error) {
      for (const pending of [...entries]) {
        if (pending.published) continue;
        entries.splice(entries.indexOf(pending), 1);
        if (!pending.cleanupToken) pending.close('navigation');
      }
      throw error;
    }
  }
}

function skipClosedEntry(from: number | undefined, to: number | undefined) {
  const state = window.history.state;
  if (state?.[DIALOG_CLOSED_KEY] !== true) {
    const marker = markerFromState(state);
    if (!marker || !orphanedMarkers.has(marker)) return false;
    const { [DIALOG_HISTORY_KEY]: _, ...kept } = state as Record<
      string,
      unknown
    >;
    try {
      window.history.replaceState({ ...kept, [DIALOG_CLOSED_KEY]: true }, '');
      orphanedMarkers.delete(marker);
    } catch {
      // Keep the orphan eligible for a retry if the history write is rejected.
    }
  }
  if (
    from !== undefined &&
    to !== undefined &&
    from < to &&
    window.navigation?.canGoForward
  ) {
    window.history.forward();
  } else {
    window.history.back();
  }
  return true;
}

/**
 * Whether the entry a `popstate` landed on is one the browser made for a
 * fragment change on the page `layer` is open over (#5876).
 *
 * Following a same-page link, or a link pasted into the open tab, pushes a
 * new entry and fires a trusted `popstate`, exactly as Back does. It is not
 * the person leaving the layer, so the layer must stay open. Entries are told
 * apart by what they carry, never by where they point:
 *
 * - the entry has no state. Every entry this app writes carries some (the
 *   navigation store's index, a layer's marker, and the stamp a layer leaves
 *   on the entry beneath it, `DIALOG_BENEATH_KEY`); only a browser-made
 *   fragment entry has none. So the entry a Back off the layer lands on, even
 *   one that began with no state, is never taken for one, and neither is an
 *   entry the browser made at the very address the layer was opened on;
 * - it is on the same page (origin and path). The query is not compared: the
 *   store rewrites it in place while a layer is open (the dock's size).
 *
 * A layer whose beneath entry could not be stamped (re-attached after a
 * reload, or a rejected `replaceState`) falls back to the address it was
 * pushed at: an entry there is the one beneath it.
 *
 * A Back from the fragment entry then returns to the layer's own entry, which
 * undoes the fragment change and keeps the layer; the next Back closes it.
 */
function landedOnFragmentEntry(layer: DialogHistoryEntry) {
  // The entry this layer sits over carries its beneath stamp. It is the entry
  // a Back off the layer lands on, whatever else it carries: a fragment stamp
  // an earlier registration of the same layer left on it does not make it a
  // fragment entry for this one.
  if (stampOf(window.history.state, DIALOG_BENEATH_KEY) === layer.token)
    return false;
  // An entry that carries this registration's fragment stamp is one already
  // seen: it is a fragment entry whatever has been written to its state since.
  if (stampOf(window.history.state, DIALOG_FRAGMENT_KEY) === layer.token)
    return true;
  if (window.history.state != null) return false;
  if (!layer.stamped && window.location.href === layer.pushedUrl) return false;
  const pushed = new URL(layer.pushedUrl, window.location.href);
  return (
    window.location.origin === pushed.origin &&
    window.location.pathname === pushed.pathname
  );
}

function handlePopState(event: PopStateEvent) {
  const position = historyPosition();
  if (event.isTrusted) {
    const departed = lastHistoryPosition;
    lastHistoryPosition = position;
    if (skipClosedEntry(departed, position)) return;
  }

  if (suppressNextPop) {
    // NavigationStore also emits popstate after a push. Only the browser's
    // traversal can settle the cleanup Back and its complete orphan chain.
    if (!event.isTrusted) {
      cancelInvalidPendingEntries();
      return;
    }
    suppressNextPop = false;
    flushPendingEntries();
    return;
  }

  const top = entries.at(-1);
  if (!top) return;
  const beforeLayer =
    event.isTrusted &&
    position !== undefined &&
    top.position !== undefined &&
    position < top.position;
  if (!beforeLayer && markerFromState(window.history.state) === top.id) return;
  if (event.isTrusted && !beforeLayer && landedOnFragmentEntry(top)) {
    // Remember it: the app may give it state later (a query rewrite), and
    // Back or Forward onto it must still read as a fragment entry.
    if (window.history.state == null) {
      try {
        window.history.replaceState(
          { [DIALOG_FRAGMENT_KEY]: top.token },
          '',
          window.location.href,
        );
      } catch {
        // Without the stamp it is told apart by having no state, as before.
      }
    }
    return;
  }
  const closing = event.isTrusted ? [top] : [...entries].reverse();
  for (const entry of closing) {
    const index = entries.indexOf(entry);
    if (index < 0) continue;
    entries.splice(index, 1);
    markOrphaned(entry.id);
    entry.close(event.isTrusted ? 'back' : 'navigation');
  }
}

function ensureListener() {
  if (listening) return;
  // Pushes can move the live entry without popstate. Read the departure
  // position before the browser changes the current entry for a traversal.
  window.navigation?.addEventListener?.('navigate', (event) => {
    if (event.navigationType === 'traverse')
      lastHistoryPosition = historyPosition();
  });
  window.addEventListener('popstate', handlePopState);
  listening = true;
}

/**
 * Adds a same-URL history layer for one mounted dialog.
 *
 * Browser Back removes that layer and closes only the newest dialog. Ordinary
 * close paths still update React state synchronously; their deferred cleanup
 * removes the matching history entry without navigating the page underneath.
 * Cleanup is deferred by one microtask so React StrictMode's effect replay
 * reclaims the same entry instead of creating a second history layer.
 *
 * Ordinary cleanup folds the layer by travelling back only while the live URL
 * still matches the one the layer was pushed at; a URL the dialog changed
 * before closing must survive the close.
 *
 * Cleanup never travels when `host` reports the dialog's view was removed
 * (#2414). A traversal is asynchronous, and it cancels whatever navigation is
 * in flight when it lands — a route swap that takes a dialog down with it
 * happens on data arrival, not on a user action, so nothing bounds what the
 * user started in that window. The layer stays the live entry, marked
 * orphaned: a Back from anything pushed later skips it, and the next dialog to
 * open adopts it rather than stacking another. The residue is a Back pressed
 * while that entry is still current, which lands on the identical URL beneath —
 * one wasted press, traded for never cancelling a navigation.
 *
 * That leaves a deliberate asymmetry in the back stack, and it is the contract
 * rather than a side effect: a param change made THROUGH a dialog leaves one
 * entry behind, so Back undoes the switch and returns the user where they
 * were, while the same change made outside a dialog leaves none. The dialog
 * case is the one reached by a thumb on a phone's Back gesture, and returning
 * to the previous selection is what that gesture is asking for.
 */
export function registerDialogHistory(
  id: string,
  close: (reason: 'back' | 'navigation') => void,
  host: DialogHistoryHost | null = null,
  options: {
    /**
     * Re-attach to the LIVE entry when it already carries `id` instead of
     * pushing another: a layer a reload restores (the phone layer) is still
     * on the entry its previous page load pushed, and a second push would
     * make Back cost two presses.
     */
    adoptLiveEntry?: boolean;
  } = {},
) {
  ensureListener();
  const existing = entries.find((entry) => entry.id === id);
  const entry = existing ?? {
    id,
    close,
    host,
    pushedUrl: window.location.href,
    published: false,
    stamped: false,
    token: `${id}#${++registrations}`,
    adoptLiveEntry: options.adoptLiveEntry === true,
  };
  entry.close = close;
  entry.host = host;
  entry.cleanupToken = undefined;

  if (!existing) {
    entries.push(entry);
    // A push before the asynchronous cleanup Back lands can be traversed
    // away by that Back. Activate the dialog now and publish only after all
    // cleanup-owned traversals finish, preserving registration order.
    if (!suppressNextPop) publishDialogEntry(entry);
  }

  return () => {
    const cleanupToken = {};
    entry.cleanupToken = cleanupToken;
    queueMicrotask(() => {
      if (entry.cleanupToken !== cleanupToken) return;
      const index = entries.indexOf(entry);
      if (index < 0) return;
      entries.splice(index, 1);
      if (!entry.published) return;

      if (markerFromState(window.history.state) !== id) {
        markOrphaned(id);
        return;
      }

      if (window.location.href === entry.pushedUrl) {
        markOrphaned(id);
        if (entry.host?.removed) {
          strandedLayer = { id, url: entry.pushedUrl };
          return;
        }
        suppressNextPop = true;
        window.history.back();
        return;
      }

      // A same-entry URL mutation must survive an ordinary close. `replaceState`
      // callers (the navigation store's `updateParams`) rewrite the URL of
      // whichever entry is live — the dialog's own — and carry this marker
      // forward with it, so some live entry still carries this id while the
      // entry underneath holds the pre-dialog URL. Travelling back would
      // discard the caller's navigation; collapse the layer where it stands
      // instead, keeping the new URL (archive#549).
      //
      // The match is by id, not by entry: a `pushState` that copies the state
      // it found (`useSectionNavigation`'s lightweight branch) can leave the
      // same id on more than one entry, which is why the id is not orphaned
      // here — an orphan armed for a reused id ('mobile-task-switcher' is a
      // constant) would make a later reopen skip its own entry. In the
      // ordinary case that costs nothing, because this path leaves no entry
      // carrying the id. Where a state-copying push HAS duplicated it, the
      // stranded marked entry costs one wasted Back press — the other tail of
      // the same identity-by-id limitation as #758.
      //
      // Known limitation (#758): if this layer is the INNER of two stacked
      // dialogs and the URL moved, collapsing in place leaves the outer's
      // own-entry check reading an entry it does not own, so the next Back
      // reverts the URL; with no navigation guard registered it then takes a
      // second press to close the outer dialog, while a registered guard's
      // restore/replay bounce closes it on the first. Unreachable today — no
      // nested dialog writes the URL.
      collapseDialogLayer();
    });
  };
}
