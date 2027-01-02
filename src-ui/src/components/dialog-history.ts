import {
  markStationHistoryPage,
  pushStationHistoryEntry,
} from '../contexts/station-history-bridge';
import { hasChatMessageHash } from '../lib/chat-message-link';

export const DIALOG_HISTORY_KEY = '__stationDialog';
/** A navigation entry that shares a layer's marker and has its own index. */
export const DIALOG_INDEXED_KEY = '__stationDialogIndexed';
export const MOBILE_READER_HISTORY_PREFIX = 'station-mobile-reader:';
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
/**
 * Written on a layer's own entry once its layer has closed and a traversal has
 * landed on it (#5965), in place of the layer's marker: the entry then says for
 * itself that it is dead, on every later visit, and a layer opened later under
 * the same id cannot take it for its own. Only written where the browser
 * reports where entries sit (see `skipClosedEntry`).
 */
const DIALOG_CLOSED_KEY = '__stationDialogClosed';

/**
 * A history state without this module's entry stamps. A new route's entry is
 * made from the state of the entry it leaves; it must not inherit the stamp
 * that identifies an indexed layer continuation, an entry beneath a layer,
 * a fragment, or a closed layer.
 */
export function withoutDialogStamps(
  state: Record<string, unknown>,
): Record<string, unknown> {
  const {
    [DIALOG_INDEXED_KEY]: _i,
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
  /**
   * The browser's key for this layer's own entry, where it gives one (the
   * Navigation API). A key stays with its entry; the position it stands for is
   * looked up when it is needed and never kept, because a browser at its entry
   * limit drops the oldest entry on a push and every position falls by one.
   */
  entryKey?: string;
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
 * The store derives state for a collapsed layer or a linked reader fragment.
 * Its commit runs after the history write succeeds, so a rejected write
 * leaves the store's index in place.
 */
type EntryAdopter = (state: Record<string, unknown>) => () => void;

let adoptCollapsedEntry: EntryAdopter | null = null;

/**
 * The store installs the collapse adopter at startup to avoid an import cycle.
 * Passing null clears it. For fragments the store calls the layer directly
 * and passes the adopter with the call.
 */
export function setCollapsedDialogEntryAdopter(adopter: EntryAdopter | null) {
  adoptCollapsedEntry = adopter;
}

const entries: DialogHistoryEntry[] = [];
// A Back can cross several unmounted layers. Retain their registration
// stamps without keeping their hosts or close callbacks alive.
type ClosedLayer = Pick<DialogHistoryEntry, 'token' | 'pushedUrl'>;
const orphanedMarkers = new Map<string, ClosedLayer>();
const MAX_ORPHANED_MARKERS = 64;
let listening = false;
let cleanupBack:
  | {
      token: string;
      url: string;
      key: string | undefined;
      page?: { state: Record<string, unknown>; url: string };
    }
  | undefined;

// Every hop starts on a different entry and lands on the stamp made by
// that layer. A page chosen during this hop belongs to this Back alone.
function requestCleanupBack({ token, pushedUrl }: ClosedLayer) {
  const pending = { token, url: pushedUrl, key: currentEntryKey() };
  cleanupBack = pending;
  if (!window.navigation?.back) {
    window.history.back();
    return;
  }
  const { committed, finished } = window.navigation.back({ info: token });
  // A rejected traversal has no popstate to release the next layer.
  void Promise.all([committed, finished]).catch(() => {
    if (cleanupBack !== pending) return;
    cleanupBack = undefined;
    flushPendingEntries();
  });
}

/** While our Back is in flight, use the closing layer as the new page.
 * The page is live even if the browser declines the traversal. A second
 * choice replaces the first in that same slot. */
export function closingDialogPage() {
  const pending = cleanupBack;
  if (!pending || pending.key !== currentEntryKey()) return;
  return {
    replacing: !!pending.page,
    commit(state: Record<string, unknown>, url: string) {
      pending.page = { state, url };
    },
  };
}

/** Called before the store reads a traversal. Only the stamped entry we
 * opened over can be the target of our Back. Push there to discard the
 * temporary entry ahead of it, leaving exactly one Back to the old page. */
export function restoreClosingDialogPage(event: PopStateEvent) {
  if (!event.isTrusted || !cleanupBack?.page) return false;
  const { token, url, page } = cleanupBack;
  if (
    window.location.href !== url ||
    stampOf(window.history.state, DIALOG_BENEATH_KEY) !== token
  )
    return false;
  pushStationHistoryEntry(page.state, page.url);
  return true;
}

/** The entry a traversal is leaving, by the browser's key (see `entryKey`). */
let departedKey: string | undefined;
/**
 * The layer a removed host left live, still the current entry and still at the
 * URL the entry beneath carries — see the cleanup's removed-host branch. Only
 * ever read through `adoptStrandedLayer`, which re-checks both facts, so a
 * stale value is inert.
 */
let strandedLayer: { id: string; url: string } | null = null;

/**
 * Readers a live layer covers: unmounted, but their entries beneath it still
 * lead back to them. One leaves the set when its reader re-attaches, or for
 * good through `releaseCoveredReaders`.
 */
const coveredReaders = new Map<string, ClosedLayer>();

/**
 * The covered reader's chat was closed or replaced, so nothing will re-attach
 * to its entry: Back passes it like any closed layer's.
 */
export function releaseCoveredReaders() {
  for (const [id, layer] of coveredReaders) markOrphaned(id, layer);
  coveredReaders.clear();
}

/**
 * Readers whose chat was closed from its own menu: the registration, the
 * browser's key for its entry (its id where there is no key), and every id the
 * chat's address may carry.
 */
const closedReaders: {
  token: string;
  entry: string;
  chats: readonly string[];
}[] = [];

/**
 * Call before closing the chat a reader shows. The reader's entry and the page
 * entry beneath it still name the chat, and Back to either would open it again.
 */
export function closeReaderChat(id: string, chats: readonly string[]) {
  const reader = entries.find((entry) => entry.id === id);
  if (!reader) return;
  closedReaders.push({
    token: reader.token,
    entry: reader.entryKey ?? id,
    chats,
  });
  if (closedReaders.length > MAX_ORPHANED_MARKERS) closedReaders.shift();
}

/**
 * The store calls this before it reads the entry a traversal landed on: an
 * entry that leads back to a closed chat loses the chat's address. The page
 * beneath a reader never shows a chat of its own (an ordinary Back clears it
 * too); the reader's entry may have moved on to another chat. When that leaves
 * the page the person is already on (`from`), and there is an entry beneath,
 * it is passed like any closed layer's instead of costing a press that shows
 * nothing.
 */
export function dropClosedReaderChat(from: string) {
  const state = plainState(window.history.state);
  const url = new URL(window.location.href);
  const chat = url.searchParams.get('chat');
  const key = currentEntryKey();
  if (
    !state ||
    !chat ||
    !closedReaders.some(
      (reader) =>
        reader.token === state[DIALOG_BENEATH_KEY] ||
        (reader.entry === (key ?? state[DIALOG_HISTORY_KEY]) &&
          reader.chats.includes(chat)),
    )
  )
    return;
  url.searchParams.delete('chat');
  if (hasChatMessageHash(url.hash)) url.hash = '';
  const kept = withoutLayerMarker(state);
  if (url.href === from && (positionOfEntry(key) ?? 0) > 0)
    kept[DIALOG_CLOSED_KEY] = true;
  try {
    window.history.replaceState(kept, '', url.href);
  } catch {
    // The entry then opens the chat, as it did before it was closed.
  }
}

function markOrphaned(id: string, { token, pushedUrl }: ClosedLayer) {
  orphanedMarkers.set(id, { token, pushedUrl });
  while (orphanedMarkers.size > MAX_ORPHANED_MARKERS) {
    const oldest = orphanedMarkers.keys().next().value;
    if (typeof oldest !== 'string') break;
    orphanedMarkers.delete(oldest);
  }
}

/** An entry's state when it is one this app could have written. */
function plainState(state: unknown): Record<string, unknown> | null {
  return state && typeof state === 'object' && !Array.isArray(state)
    ? (state as Record<string, unknown>)
    : null;
}

function stampOf(state: unknown, key: string): string | null {
  const stamp = plainState(state)?.[key];
  return typeof stamp === 'string' ? stamp : null;
}

function markerFromState(state: unknown): string | null {
  return stampOf(state, DIALOG_HISTORY_KEY);
}

function currentEntryKey(): string | undefined {
  const key = window.navigation?.currentEntry?.key;
  return typeof key === 'string' && key ? key : undefined;
}

/** Where the entry with this key sits now, when the browser can say. */
function positionOfEntry(key: string | undefined): number | undefined {
  if (key === undefined) return undefined;
  const index = window.navigation
    ?.entries?.()
    .findIndex((entry) => entry.key === key);
  return index !== undefined && index >= 0 ? index : undefined;
}

/** Whether the entry beneath got its stamp. */
function pushDialogEntry(id: string, token: string): boolean {
  let stamped = false;
  try {
    // A browser-made fragment entry has no state, and an entry the app made
    // before this layer might not either. Stamping the entry beneath gives it
    // some, so a state-less entry the browser makes later cannot be mistaken
    // for it, whatever address it sits at.
    // An entry a layer opens over is a live page again, whatever it was.
    const { [DIALOG_CLOSED_KEY]: _closed, ...beneath } =
      plainState(window.history.state) ?? {};
    window.history.replaceState(
      { ...beneath, [DIALOG_BENEATH_KEY]: token },
      '',
      window.location.href,
    );
    stamped = true;
  } catch {
    // The layer is then told apart by address, as before.
  }
  const state = withoutLayerMarker(window.history.state);
  delete state[DIALOG_CLOSED_KEY];
  pushStationHistoryEntry(
    { ...state, [DIALOG_HISTORY_KEY]: id },
    window.location.href,
    'layer',
  );
  return stamped;
}

/** The state of an entry without the marker that makes it a layer's own. */
function withoutLayerMarker(state: unknown): Record<string, unknown> {
  const {
    [DIALOG_HISTORY_KEY]: _marker,
    [DIALOG_INDEXED_KEY]: _indexed,
    ...kept
  } = plainState(state) ?? {};
  return kept;
}

function replaceAdoptedEntry(
  state: Record<string, unknown>,
  adopt?: EntryAdopter | null,
) {
  const commit = adopt?.(state);
  window.history.replaceState(state, '', window.location.href);
  commit?.();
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
 * store assigns the index a `pushState` of its own would have. A linked
 * reader entry already has its own index and keeps it on close.
 */
function collapseDialogLayer(indexed: boolean) {
  // `markerFromState` matched, so the live state is an object carrying this
  // layer's id; that is all it derives, and all this needs.
  const kept = withoutLayerMarker(window.history.state);
  delete kept[DIALOG_BENEATH_KEY];
  replaceAdoptedEntry(kept, indexed ? null : adoptCollapsedEntry);
  markStationHistoryPage();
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
  entry.entryKey = currentEntryKey();
  departedKey = entry.entryKey;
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

/**
 * Leaves an entry whose layer has closed, and says whether it did (#5965).
 *
 * A layer that closes while its own entry is not the live one (a page chosen
 * from it, or its own control after a fragment change) leaves that entry
 * behind, at the address of the page beneath. Nothing is shown for it, so a
 * traversal that lands on it is carried on.
 *
 * Where the browser reports where entries sit, the first landing writes the
 * closed state on the entry itself, and every landing carries on in the
 * direction of travel: forward when the traversal came from below and an entry
 * follows, back otherwise. Back and Forward then both pass it, every time.
 *
 * Where it does not, the direction of a traversal cannot be known, and an
 * entry that sent every visit back would leave Forward unable to pass it. So
 * the entry is skipped back once, by the orphaned marker alone, and is an
 * ordinary entry afterwards: Forward stops on it once, at the address of the
 * page beneath.
 */
function skipClosedEntry(
  departed: number | undefined,
  landed: number | undefined,
) {
  const state = window.history.state;
  const marker = markerFromState(state);
  const layer = marker && orphanedMarkers.get(marker);
  if (plainState(state)?.[DIALOG_CLOSED_KEY] !== true) {
    if (!marker || !layer) return false;
    if (landed === undefined) {
      orphanedMarkers.delete(marker);
    } else {
      try {
        window.history.replaceState(
          { ...withoutLayerMarker(state), [DIALOG_CLOSED_KEY]: true },
          '',
        );
        orphanedMarkers.delete(marker);
      } catch {
        // Keep the orphan eligible for a retry if the history write is rejected.
      }
    }
  }
  if (
    departed !== undefined &&
    landed !== undefined &&
    departed < landed &&
    window.navigation?.canGoForward
  ) {
    window.history.forward();
  } else if (cleanupBack && layer) {
    requestCleanupBack(layer);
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
 * Back from the fragment undoes the change and keeps the layer. A linked
 * reader fragment returns to the linked chat's entry first. Back past the
 * layer's own entry closes it.
 */
function landedOnFragmentEntry(layer: DialogHistoryEntry, sourceUrl?: URL) {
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
  const page = sourceUrl ?? new URL(layer.pushedUrl, window.location.href);
  return (
    window.location.origin === page.origin &&
    window.location.pathname === page.pathname
  );
}

/**
 * The layers a trusted traversal has left behind, lowest first (#5965): those
 * whose own entry sits above the entry it landed on, and every layer stacked
 * on them. Known only where the browser reports where entries sit; a layer
 * whose entry it can no longer place (dropped at the entry limit) is judged by
 * what the landed entry carries, as everywhere else.
 */
function layersLeftBehind(landed: number | undefined): DialogHistoryEntry[] {
  if (landed === undefined) return [];
  const lowest = entries.findIndex((entry) => {
    const own = positionOfEntry(entry.entryKey);
    return own !== undefined && landed < own;
  });
  return lowest < 0 ? [] : entries.slice(lowest);
}

function stampFragmentEntry(layer: DialogHistoryEntry, adopt?: EntryAdopter) {
  const state: Record<string, unknown> = {
    [DIALOG_FRAGMENT_KEY]: layer.token,
  };
  if (adopt) {
    state[DIALOG_HISTORY_KEY] = layer.id;
    state[DIALOG_INDEXED_KEY] = true;
  }
  try {
    replaceAdoptedEntry(state, adopt);
  } catch {
    // A rejected write leaves the entry recognizable by its lack of state.
  }
}

/** Lets the store adopt a fragment before any of its subscribers read it. */
export function adoptDialogFragmentEntry(
  event: PopStateEvent,
  source: unknown,
  sourceUrl: URL,
  adopt: EntryAdopter,
) {
  const top = entries.at(-1);
  if (
    !event.isTrusted ||
    cleanupBack ||
    !top?.published ||
    !top.id.startsWith(MOBILE_READER_HISTORY_PREFIX) ||
    window.history.state != null ||
    window.location.search !== sourceUrl.search ||
    markerFromState(source) !== top.id
  )
    return;

  const departed = positionOfEntry(departedKey);
  const landed = positionOfEntry(currentEntryKey());
  if (
    (departed !== undefined &&
      landed !== undefined &&
      landed !== departed + 1) ||
    layersLeftBehind(landed).length > 0 ||
    !landedOnFragmentEntry(top, sourceUrl)
  )
    return;

  stampFragmentEntry(top, adopt);
}

function handlePopState(event: PopStateEvent) {
  const departed = positionOfEntry(departedKey);
  departedKey = currentEntryKey();
  const landed = positionOfEntry(departedKey);

  if (cleanupBack) {
    // NavigationStore also emits popstate after a push. Only the browser's
    // traversal can settle the cleanup Back and its complete orphan chain.
    if (!event.isTrusted) {
      cancelInvalidPendingEntries();
      return;
    }
    if (skipClosedEntry(departed, landed)) return;
    cleanupBack = undefined;
    flushPendingEntries();
    return;
  }

  if (skipClosedEntry(departed, landed)) return;

  const top = entries.at(-1);
  // The layer's own entry, or another that carries its marker (a transcript
  // link keeps the phone reader's): the layer stays, wherever that entry sits.
  if (!top || markerFromState(window.history.state) === top.id) return;
  const left = event.isTrusted ? layersLeftBehind(landed) : [];
  if (left.length === 0 && event.isTrusted && landedOnFragmentEntry(top)) {
    // Remember it: the app may give it state later (a query rewrite), and
    // Back or Forward onto it must still read as a fragment entry.
    if (window.history.state == null) stampFragmentEntry(top);
    return;
  }
  const closing = !event.isTrusted
    ? [...entries].reverse()
    : left.length > 0
      ? left.reverse()
      : [top];
  for (const entry of closing) {
    const index = entries.indexOf(entry);
    if (index < 0) continue;
    entries.splice(index, 1);
    markOrphaned(entry.id, entry);
    entry.close(event.isTrusted ? 'back' : 'navigation');
  }
}

function ensureListener() {
  if (listening) return;
  // A push can move the live entry without a popstate. Where the browser
  // announces a traversal before it happens, read the entry it leaves then.
  window.navigation?.addEventListener?.('navigate', (event) => {
    if (event.navigationType !== 'traverse') return;
    departedKey = currentEntryKey();
    // WebKit can report our Back as user-initiated and the browser's own
    // Back as scripted. Only our traversal carries the registration token.
    if (cleanupBack?.page && event.info !== cleanupBack.token)
      cleanupBack = undefined;
  });
  // The store listens from module initialization. It must see the empty
  // linked fragment entry before this listener gives ordinary fragments state.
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
  coveredReaders.delete(id);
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
    // Without a browser key, the id now names this registration's entry.
    for (const reader of closedReaders)
      if (reader.entry === id) reader.entry = '';
    // A push before the asynchronous cleanup Back lands can be traversed
    // away by that Back. Activate the dialog now and publish only after all
    // cleanup-owned traversals finish, preserving registration order.
    if (cleanupBack?.page) cleanupBack = undefined;
    if (!cleanupBack) publishDialogEntry(entry);
  }

  return () => {
    const cleanupToken = {};
    entry.cleanupToken = cleanupToken;
    queueMicrotask(() => {
      if (entry.cleanupToken !== cleanupToken) return;
      const index = entries.indexOf(entry);
      if (index < 0) return;
      // A layer that re-attaches to its own entry (the phone reader) unmounts
      // when a pane opens over it. It is covered, not closed: Back from that
      // pane, or the walk past a sheet closing under it, must stop here.
      const covered =
        entry.adoptLiveEntry &&
        entries.slice(index + 1).some((above) => !above.cleanupToken);
      entries.splice(index, 1);
      if (!entry.published) return;

      if (markerFromState(window.history.state) !== id) {
        if (covered)
          coveredReaders.set(id, {
            token: entry.token,
            pushedUrl: entry.pushedUrl,
          });
        else markOrphaned(id, entry);
        return;
      }

      const indexed =
        plainState(window.history.state)?.[DIALOG_INDEXED_KEY] === true;
      if (!indexed && window.location.href === entry.pushedUrl) {
        markOrphaned(id, entry);
        if (entry.host?.removed) {
          strandedLayer = { id, url: entry.pushedUrl };
          return;
        }
        requestCleanupBack(entry);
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
      collapseDialogLayer(indexed);
    });
  };
}
