import {
  SURFACE_DEEP_LINK_QUERY_KEYS,
  type SurfaceDeepLinkIntent,
} from '@kontourai/station-contracts/surface-deep-link';
import { MAX_WORKSPACE_PANE_IDENTITY_SEGMENT_LENGTH } from '@kontourai/station-contracts/workspace-pane-layout-adapter';
import { commitRouteChange } from '../app-shell/route-view-transition';
import {
  getLegacyPathRedirect,
  resolveViewFromPath,
} from '../app-shell/routing';
import {
  adoptDialogFragmentEntry,
  closeReaderChat,
  closingDialogPage,
  DIALOG_HISTORY_KEY,
  DIALOG_INDEXED_KEY,
  dropClosedReaderChat,
  MOBILE_READER_HISTORY_PREFIX,
  releaseCoveredReaders,
  restoreClosingDialogPage,
  setCollapsedDialogEntryAdopter,
  withoutDialogStamps,
} from '../components/dialog-history';
import { hasChatMessageHash } from '../lib/chat-message-link';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { localManagementDestination } from '../lib/local-management-destination';
import { noteLocationCommitted, pagePresses } from '../lib/page-presses';
import {
  type DockMode,
  type NavigationView,
  normalizeDockMode,
} from '../types';
import {
  type OpenFilePreviewIntent,
  parseOpenFilePreviewIntent,
  serializeOpenFilePreviewIntent,
} from '../workspace-panes/openFilePreviewIntent';
import {
  MAIN_PAGE_HISTORY_KEY,
  mainPageOf,
  stampMainPage,
} from './main-page-history';
import {
  bindStationHistory,
  markStationHistoryPage,
  observeStationHistoryPop,
  pushStationHistoryEntry,
} from './station-history-bridge';
import {
  clearSurfaceDeepLinkParams,
  parseSurfaceDeepLink,
} from './surface-deep-link';

/** An exact temporary return location, owned and restored by this navigator. */
export type NavigationLocation = Readonly<{ pathname: string; search: string }>;

export type ActiveChatHistory = 'visit' | 'replace' | 'replace-empty';

function canonicalSearch(search: string): string {
  const params = new URLSearchParams(search);
  // A closed dock is never maximized (archive#795, station#1613). Every param
  // WRITE normalizes that away (`closedDockNeverMaximized`), but a URL loaded
  // directly or restored by `popstate` can still carry `maximize=true` with no
  // `dock=open`. When the return trip also closes the dock — `restoreLocation`
  // emits `dock: null` for any `dock` key the origin lacks, so a detour that
  // opened the dock produces one — the destination goes back through a writer
  // and comes home WITHOUT the param, and an origin captured in that state
  // would not compare equal to where the user now is. Dropping it here, where
  // both sides of the comparison pass, is what keeps that round trip exact;
  // canonicalizing only the captured record would instead make
  // `isCurrentLocation` false for a location nobody navigated away from.
  if (params.get('dock') !== 'open') params.delete('maximize');
  params.sort();
  return params.toString();
}

export type NavigationState = {
  pathname: string;
  selectedAgent: string | null;
  selectedLayout: string | null;
  selectedProject: string | null;
  selectedProjectLayout: string | null;
  activeConversation: string | null;
  activeChat: string | null;
  activeTab: string | null;
  /** Active responsive Workspace Pane, owned by URL/history alongside every other selection. */
  activeWorkspacePane: string | null;
  activeWorkspacePaneScope: string | null;
  /** One exact, route-owned File Preview request. Consumers clear it after host admission. */
  openFilePreviewIntent: OpenFilePreviewIntent | null;
  /**
   * Who wrote the current preview intent: `pane` when the Files pane wrote
   * it for its own row (it opens its own preview, so no position should
   * open another), `link` for everything else — a transcript link, a
   * session panel's file, a shared or reloaded URL (#3040 round 4).
   */
  openFilePreviewIntentFrom: 'pane' | 'link';
  /** One exact shell-owned surface reveal request. The region model clears it after adoption. */
  surfaceIntent: SurfaceDeepLinkIntent | null;
  isDockOpen: boolean;
  isDockMaximized: boolean;
  dockMode: DockMode;
  fontSize: number | null;
};

const LAST_PROJECT_KEY = 'lastProject';
export const LAST_PROJECT_LAYOUT_KEY = 'lastProjectLayout';
const LAYOUT_TAB_MEMORY_KEY = 'station-layout-tabs';
const NAVIGATION_INDEX_KEY = '__stationNavigationIndex';
const TRANSCRIPT_CHAT_LINK_KEY = '__stationTranscriptChatLink';
export const TRANSCRIPT_CHAT_FRAGMENT_SOURCE_INDEX_KEY =
  '__stationTranscriptChatFragmentSourceIndex';

export function isTranscriptChatLinkEntry(): boolean {
  return (
    window.history.state?.[TRANSCRIPT_CHAT_LINK_KEY] === true &&
    new URLSearchParams(window.location.search).get('surface') === 'chat'
  );
}
/**
 * How many history entries' locations the store remembers (`entryLocations`).
 * Enough for any Back/Forward control to answer "is the adjacent entry one of
 * mine?"; bounded so a long session does not grow it without limit.
 */
const MAX_REMEMBERED_ENTRY_LOCATIONS = 64;

/**
 * The navigation entry a history state belongs to. A same-URL layer pushed by
 * copying the state it lands on (a dialog's Back marker) carries the index of
 * the entry beneath it, so two states with one index are one entry.
 */
export function navigationEntryIndex(value: unknown): number | undefined {
  return historyIndex(value);
}

/** A fragment has its own Back step but still shows the source reader. */
export function readerNavigationEntryIndex(value: unknown): number | undefined {
  return (
    historyIndex(value, TRANSCRIPT_CHAT_FRAGMENT_SOURCE_INDEX_KEY) ??
    historyIndex(value)
  );
}

function historyIndex(
  value: unknown,
  key = NAVIGATION_INDEX_KEY,
): number | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && Number.isSafeInteger(descriptor.value)
    ? (descriptor.value as number)
    : undefined;
}

function readLayoutTabMemory(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(LAYOUT_TAB_MEMORY_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** #6116: the place last left on each saved Station connection. */
const STATION_LOCATIONS_KEY = 'station-locations-v1';
/** Enough for every Station someone switches between; the oldest go first. */
const STATION_LOCATIONS_LIMIT = 20;

type StationLocation = {
  pathname: string;
  search: string;
  lastProject: string | null;
  lastProjectLayout: string | null;
  /** The dock's Project binding (`chatDockProjectSlug`) on that Station. */
  dockProject: string | null;
  savedAt: number;
};

function readStationLocations(): Record<string, StationLocation> {
  try {
    const raw = localStorage.getItem(STATION_LOCATIONS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return {};
    const locations: Record<string, StationLocation> = {};
    for (const [id, value] of Object.entries(parsed)) {
      const entry = value as Partial<StationLocation> | null;
      if (
        typeof entry?.pathname !== 'string' ||
        !entry.pathname.startsWith('/') ||
        typeof entry.search !== 'string'
      )
        continue;
      locations[id] = {
        pathname: entry.pathname,
        search: entry.search,
        lastProject:
          typeof entry.lastProject === 'string' ? entry.lastProject : null,
        lastProjectLayout:
          typeof entry.lastProjectLayout === 'string'
            ? entry.lastProjectLayout
            : null,
        dockProject:
          typeof entry.dockProject === 'string' ? entry.dockProject : null,
        savedAt: typeof entry.savedAt === 'number' ? entry.savedAt : 0,
      };
    }
    return locations;
  } catch {
    return {};
  }
}

function writeStationLocations(locations: Record<string, StationLocation>) {
  const kept = Object.entries(locations)
    .sort(([, a], [, b]) => b.savedAt - a.savedAt)
    .slice(0, STATION_LOCATIONS_LIMIT);
  try {
    localStorage.setItem(
      STATION_LOCATIONS_KEY,
      JSON.stringify(Object.fromEntries(kept)),
    );
  } catch {}
}

function getDefaultNavigationState(): NavigationState {
  return {
    pathname: '/',
    selectedAgent: null,
    selectedLayout: null,
    selectedProject: null,
    selectedProjectLayout: null,
    activeConversation: null,
    activeChat: null,
    activeTab: null,
    activeWorkspacePane: null,
    activeWorkspacePaneScope: null,
    openFilePreviewIntent: null,
    openFilePreviewIntentFrom: 'link',
    surfaceIntent: null,
    isDockOpen: false,
    isDockMaximized: false,
    dockMode: 'bottom',
    fontSize: null,
  };
}

export function parseProjectSelectionFromPath(pathname: string): {
  selectedProject: string | null;
  selectedProjectLayout: string | null;
} {
  if (pathname === '/projects/new') {
    return { selectedProject: null, selectedProjectLayout: null };
  }

  const match = pathname.match(
    /^\/projects\/([^/]+)(?:\/layouts\/([^/]+)(?:\/.*)?)?/,
  );
  return {
    selectedProject: match?.[1] ?? null,
    selectedProjectLayout: match?.[2] ?? null,
  };
}

/**
 * Query params that belong to the shell rather than to a route, and so survive
 * a route change: the chat dock's open/maximized/mode/font-size state and the
 * conversation it is showing are persistent chrome that does not change
 * because the page behind it did.
 */
const SHELL_SCOPED_QUERY_PARAMS = new Set([
  'chat',
  'conversation',
  'dock',
  'dockSlotPlacement',
  'fontSize',
  'maximize',
  'surface',
]);

/**
 * Splits an internal navigation target before it is assigned to URL.pathname.
 *
 * `URL.pathname` escapes `?` because it is a path setter; passing a route such
 * as `/connections?section=engines` straight to it therefore creates the
 * literal (and unrouteable) `/connections%3Fsection=engines` path in Tauri
 * and in browsers. Keep this parsing at the navigation seam so every caller
 * that supplies an internal query route gets the same treatment.
 */
export function parseNavigationTarget(target: string, base: string): URL {
  return new URL(target, base);
}

/**
 * A closed dock is never maximized (archive#795): a param write that sets
 * `dock` to `null` also deletes `maximize`, whatever the caller passed for it.
 * `is-collapsed` and `is-maximized` are independent CSS classes and the
 * maximized rule wins on height with `!important`, so the pair renders as a
 * full-height dock with an emptied body — a blank shell covering the app.
 *
 * `setDockState` used to carry this alone, and a second writer
 * (`useChatDockActiveChatSync`'s `clearDeadChatPointer`, which closes the dock
 * with a direct `updateParams({ chat: null, dock: null })`) skipped it —
 * station#1613. Both URL-writing entry points now apply it: `updateParams` and
 * `navigate`, the latter because `dock` and `maximize` are both
 * `SHELL_SCOPED_QUERY_PARAMS`, so a route change carries them across together
 * and a navigation that closes the dock would otherwise leave `maximize`
 * behind exactly as the direct write did.
 *
 * `lastDockMaximized` is not touched here: `commitState` only ever moves it to
 * `true`, and `setDockState` is the only path that moves it to `false`, so a
 * close routed through this normalization keeps whatever memory the earlier
 * maximized commit set (archive#945).
 *
 * What this does NOT cover: a URL loaded or restored by `popstate` carrying
 * `maximize=true` without `dock=open` reaches `parseUrl` without passing a
 * writer, and `parseUrl` reads the two params independently. Only writes are
 * normalized. A `dock` value other than `null` is left alone too — no caller
 * writes a non-`open` dock value, and `parseUrl` treats any such value as
 * closed.
 */
function closedDockNeverMaximized(
  params: Record<string, string | null>,
): Record<string, string | null> {
  return params.dock === null ? { ...params, maximize: null } : params;
}

function sameOpenFilePreviewIntent(
  a: OpenFilePreviewIntent | null,
  b: OpenFilePreviewIntent | null,
): boolean {
  if (!a || !b) return a === b;
  return (
    a.projectSlug === b.projectSlug &&
    a.path === b.path &&
    a.lineRange?.start === b.lineRange?.start &&
    a.lineRange?.end === b.lineRange?.end
  );
}

class NavigationStore {
  private state!: NavigationState;
  private listeners = new Set<() => void>();
  private isNavigating = false;
  private navigationGuardBypass = false;
  private historyIndex = 0;
  private navigationGeneration = {};
  // A fresh visit can reuse both the URL and the index. Only the push
  // that left the page may offer it focus on a direct Back.
  private backFocus?: {
    target: string;
    href: string;
    index: number;
    key?: string;
    presses?: number;
  };

  /** Consume even when the destination ends up yielding to a dialog. */
  takeBackFocus(target: string): boolean {
    const back = this.backFocus;
    if (back?.presses === undefined) return false;
    this.backFocus = undefined;
    return (
      back.target === target &&
      back.presses === pagePresses() &&
      back.href === window.location.href &&
      back.index === this.historyIndex &&
      back.key === window.navigation?.currentEntry?.key
    );
  }

  private guardGeneration = {};
  private navigationHref = '';
  private transcriptChatLinkState: unknown;
  private restoringPop = false;
  private replayingPop = false;
  private pendingPop:
    | { delta: number; destination: NavigationView }
    | undefined;
  /**
   * True from the moment a guarded traversal is being travelled back
   * (`history.go(-delta)`) until that bounce lands. The entry the browser is
   * on meanwhile is one the user has not been admitted to: a `popstate`
   * listener that acts on an entry's state must not act on this one.
   */
  get traversalAwaitsGuard(): boolean {
    return this.restoringPop;
  }
  private departedHistoryIndex = 0;
  /**
   * The navigation index of the entry the traversal being handled LEFT. The
   * store's index is the live entry's at every moment — `navigate`, a
   * collapsed dialog layer's adoption and each traversal all move it — so
   * this is read at the top of the handler, before the landing moves it. A
   * listener registered after the store's compares it with the landed
   * entry's index to tell a move between entries from a move within one (a
   * dialog layer shares the index of the entry beneath it).
   */
  get traversalDepartedIndex(): number {
    return this.departedHistoryIndex;
  }
  /**
   * The location of each history entry this page load has observed, keyed by
   * the store's own entry index. The browser exposes only the CURRENT entry's
   * URL, so an in-app Back/Forward control that must know whether the
   * adjacent entry belongs to its own view (`adjacentLocation`) can only ask
   * the store that wrote the entries. Bounded (`MAX_REMEMBERED_ENTRY_LOCATIONS`,
   * farthest from the current entry evicted first) and in memory only: after
   * a reload the neighbours are unknown, which callers treat as "not mine".
   */
  private readonly entryLocations = new Map<number, NavigationLocation>();
  private readonly navigationGuardKeeps = new Map<
    symbol,
    (destination?: NavigationView) => boolean
  >();
  private readonly navigationGuardOwners = new Map<symbol, string>();
  private readonly guardOwnerListeners = new Set<(owner: string) => void>();
  /** Whether any registered guard protects `owner`'s content (it is dirty). */
  hasNavigationGuard(owner: string): boolean {
    for (const value of this.navigationGuardOwners.values())
      if (value === owner) return true;
    return false;
  }
  /**
   * Told the owner each time a guard registers FOR an owner — the moment that
   * owner's content becomes dirty. The relations owner protects a related
   * preview on it (docs/design/pane-relationships.md: beginning an edit
   * protects the target). Returns the unsubscribe.
   */
  subscribeNavigationGuardOwners(
    listener: (owner: string) => void,
  ): () => void {
    this.guardOwnerListeners.add(listener);
    return () => {
      this.guardOwnerListeners.delete(listener);
    };
  }
  private readonly navigationGuards = new Map<
    symbol,
    (continueNavigation: () => void, cancelNavigation?: () => void) => void
  >();
  lastProject: string | null;
  lastProjectLayout: string | null;
  /**
   * The most recently observed `true` value of `isDockMaximized`, kept
   * independent of the URL's `maximize` param itself. A dock closed by a PARAM
   * WRITE has `maximize` cleared from the URL (`closedDockNeverMaximized`,
   * applied by both `updateParams` and `navigate` — the archive#795 invariant,
   * moved out of `setDockState` by station#1613). A `?maximize=true` URL loaded
   * directly, or restored by `popstate`, is NOT normalized: `parseUrl` reads
   * the param independently of `dock`, and
   * `RegionModelContext.reshowKeepsMaximizeMemory.test.tsx` pins what the shell
   * does with that state. A closed-and-still-maximized dock renders as a blank
   * full-height shell both in the desktop right-side-panel layout AND on
   * mobile (index.css's `@media (max-width: 768px)` `.chat-dock.is-maximized`
   * rule matches on `is-maximized` alone and forces `height` with
   * `!important`, beating the plain inline height guard regardless of
   * `is-collapsed` — archive#945 finding). So navigating away from a maximized
   * dock and back (e.g. revealing Activity for a delegated task, then
   * returning via the mobile task switcher) would otherwise lose the
   * maximize preference for good once that param is gone. `commitState`
   * refreshes this to `true` on every parsed navigation state that has it
   * set (covering a direct `?maximize=true` load, not just an explicit
   * `setDockState` call); `setDockState` is the only place that ever moves
   * it back to `false`, on a caller's explicit non-maximized open/close.
   * Restore paths that mean "reopen exactly as it was" (not "the user just
   * asked for a specific size") read this instead of the momentarily-cleared
   * `isDockMaximized` snapshot. A close written through `updateParams`
   * directly (not via `setDockState`) clears the URL flag but leaves this
   * field as it was, because nothing in `updateParams` or `commitState`
   * assigns it `false`.
   */
  lastDockMaximized = false;
  private layoutTabMemory: Record<string, string> = readLayoutTabMemory();

  constructor() {
    this.lastProject =
      typeof window !== 'undefined'
        ? localStorage.getItem(LAST_PROJECT_KEY)
        : null;
    this.lastProjectLayout =
      typeof window !== 'undefined'
        ? localStorage.getItem(LAST_PROJECT_LAYOUT_KEY)
        : null;
    const initial = this.parseUrl();
    this.commitState(initial);
    if (initial.selectedProject)
      deviceSettingsStore.set('chatDockProjectSlug', initial.selectedProject);

    if (typeof window !== 'undefined') {
      this.historyIndex = historyIndex(window.history.state) ?? 0;
      if (historyIndex(window.history.state) === undefined) {
        window.history.replaceState(
          {
            ...(window.history.state ?? {}),
            [NAVIGATION_INDEX_KEY]: this.historyIndex,
          },
          // No URL: stamping the index keeps the entry's own URL.
          '',
        );
      }
      // The first commit above ran before the index was known.
      this.entryLocations.clear();
      this.rememberEntryLocation();
      // Register before the first dialog mounts. This listener adopts a linked
      // fragment while it has no state, before the dialog listener stamps it.
      window.addEventListener('popstate', this.handlePopState);
      // This store owns navigation indices; `dialog-history` owns the dialog
      // layer. Installed rather than called because the dependency runs that
      // way — that module cannot import this one back without a cycle.
      setCollapsedDialogEntryAdopter((state) => this.adoptNextEntry(state));
      // archive#settings-revamp (deliberate choice,
      // documented per the reviewer's request — the alternative was "any
      // navigation heals it," rejected because dockMode also drives
      // immediately-visible layout: the `chat-dock--right`/`--bottom` class
      // and the shell-clearance CSS vars (`--region-<id>-size` and
      // `--dock-slot-size`) published by `regions/region-clearance.ts` —
      // the single-side width alias they used to include was retired in
      // #1374. Subscribing here gives it the same live-store
      // guarantee `useDeviceSettings` gives `useChatDockState`'s
      // reasoning/tool-details/font-size fix in this same,
      // instead of leaving dockMode stale until the next unrelated
      // navigation happens to re-run `parseUrl`.
      deviceSettingsStore.subscribe(this.handleDeviceSettingsChange);
    }
  }

  /** Applies a freshly parsed state and refreshes `lastDockMaximized`
   * alongside it (see the field doc above) — every code path that assigns
   * `this.state` from a `parseUrl` result routes through here so that
   * memory stays in sync regardless of how the URL got there (initial load,
   * `navigate`, `updateParams`, or a `popstate`). */
  private commitState(state: NavigationState, newEntry = false) {
    const href = typeof window === 'undefined' ? '' : window.location.href;
    if (newEntry) this.backFocus = undefined;
    if (newEntry || href !== this.navigationHref)
      this.navigationGeneration = {};
    this.navigationHref = href;
    this.transcriptChatLinkState =
      href && isTranscriptChatLinkEntry() ? window.history.state : undefined;
    this.state = state;
    if (state.isDockMaximized) this.lastDockMaximized = true;
    this.rememberEntryLocation();
  }

  private rememberEntryLocation() {
    if (typeof window === 'undefined') return;
    this.entryLocations.set(this.historyIndex, {
      pathname: window.location.pathname,
      search: window.location.search,
    });
    while (this.entryLocations.size > MAX_REMEMBERED_ENTRY_LOCATIONS) {
      let farthest: number | undefined;
      for (const index of this.entryLocations.keys()) {
        if (
          farthest === undefined ||
          Math.abs(index - this.historyIndex) >
            Math.abs(farthest - this.historyIndex)
        )
          farthest = index;
      }
      if (farthest === undefined) break;
      this.entryLocations.delete(farthest);
    }
  }

  /** A browser push discards all entries after the new one. */
  private pruneForwardLocations() {
    for (const index of this.entryLocations.keys())
      if (index > this.historyIndex) this.entryLocations.delete(index);
  }

  /** The store's index for the current history entry (monotonic per push). */
  getHistoryIndex(): number {
    return this.historyIndex;
  }

  /**
   * The location of the entry `delta` steps from the current one, when this
   * page load has observed it; null when it has not (a reload, an entry
   * another origin wrote, or nothing there). A push truncates the forward
   * entries, so a forward neighbour is only ever one this store still owns.
   */
  adjacentLocation(delta: -1 | 1): NavigationLocation | null {
    return this.entryLocations.get(this.historyIndex + delta) ?? null;
  }

  /**
   * Recomputes ONLY the `dockMode` fallback when the device-scope
   * `dockSlotPlacement` setting changes (import, `set`/`merge`, or a
   * cross-tab `storage` event — every device-store mutation path already
   * converges on its own `notify`). A no-op whenever an explicit URL param
   * governs `dockMode` — `parseUrl`'s precedence chain means the device-scope value isn't even
   * being displayed in that case. Every other `NavigationState` field is
   * derived from the URL alone, so a full `parseUrl`/`commitState` isn't
   * needed here (and would be wrong: it would also fight a URL-based
   * `fontSize` field that has nothing to do with this notification).
   */
  private handleDeviceSettingsChange = (): void => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (normalizeDockMode(params.get('dockSlotPlacement'))) {
      return;
    }
    const nextDockMode =
      deviceSettingsStore.get('dockSlotPlacement') || 'bottom';
    if (nextDockMode === this.state.dockMode) return;
    this.state = { ...this.state, dockMode: nextDockMode };
    this.notify();
  };

  private commitPoppedRoute(next: NavigationState, event: PopStateEvent) {
    // Only an admitted traversal can deliver focus. A guard's bounce never
    // gets here, and a push announces itself with a synthetic popstate.
    const back = this.backFocus;
    if (back && event.isTrusted) {
      if (
        back.presses === undefined &&
        this.departedHistoryIndex === back.index + 1 &&
        this.historyIndex === back.index &&
        window.location.href === back.href
      )
        back.presses = pagePresses();
      else this.backFocus = undefined;
    }
    const previousProject = this.state.selectedProject;
    this.commitState(next);
    if (next.selectedProject && next.selectedProject !== previousProject)
      deviceSettingsStore.set('chatDockProjectSlug', next.selectedProject);
  }

  private handlePopState = (event: PopStateEvent) => {
    if (restoreClosingDialogPage(event)) return;
    this.departedHistoryIndex = this.historyIndex;
    if (event.isTrusted) dropClosedReaderChat(this.navigationHref);
    const browserDelta = observeStationHistoryPop(event);
    const targetIndex = historyIndex(event.state);
    if (targetIndex !== undefined && targetIndex !== this.historyIndex)
      this.navigationGeneration = {};
    if (this.replayingPop) {
      this.replayingPop = false;
      const from = this.navigationHref;
      const direction = this.traversalDirection(targetIndex);
      if (targetIndex !== undefined) this.historyIndex = targetIndex;
      this.commitPoppedRoute(this.parseUrl(), event);
      commitRouteChange(this.notifyListeners, { from, direction });
      return;
    }
    if (this.restoringPop) {
      this.restoringPop = false;
      const pending = this.pendingPop;
      this.pendingPop = undefined;
      if (pending) {
        this.runNavigationGuards(
          () => {
            this.replayingPop = true;
            window.history.go(pending.delta);
          },
          undefined,
          { destination: pending.destination },
        );
      }
      return;
    }
    const linkedSource = this.transcriptChatLinkState;
    if (linkedSource && event.state == null) {
      adoptDialogFragmentEntry(
        event,
        linkedSource,
        new URL(this.navigationHref),
        (state) =>
          this.adoptNextEntry(
            state,
            readerNavigationEntryIndex(linkedSource) ?? this.historyIndex,
          ),
      );
    }
    const newState = this.parseUrl();

    const oldUrl = new URL(window.location.href);
    oldUrl.pathname = this.state.pathname;
    oldUrl.search = new URLSearchParams({
      ...(this.state.selectedAgent && { agent: this.state.selectedAgent }),
      ...(this.state.selectedLayout && {
        layout: this.state.selectedLayout,
      }),
      ...(this.state.activeConversation && {
        conversation: this.state.activeConversation,
      }),
      ...(this.state.activeChat && { chat: this.state.activeChat }),
      ...(this.state.activeTab && { tab: this.state.activeTab }),
      ...(this.state.activeWorkspacePane && {
        pane: this.state.activeWorkspacePane,
      }),
      ...(this.state.activeWorkspacePaneScope && {
        paneScope: this.state.activeWorkspacePaneScope,
      }),
      ...(this.state.openFilePreviewIntent
        ? serializeOpenFilePreviewIntent(this.state.openFilePreviewIntent)
        : {}),
      ...(this.state.surfaceIntent
        ? {
            surface: this.state.surfaceIntent.surfaceId,
            ...(this.state.surfaceIntent.sessionId && {
              session: this.state.surfaceIntent.sessionId,
            }),
            ...(this.state.surfaceIntent.messageAnchor &&
            this.state.surfaceIntent.sessionId
              ? {
                  messageSession: this.state.surfaceIntent.sessionId,
                  messageDirection:
                    this.state.surfaceIntent.messageAnchor.direction,
                  messageRequest:
                    this.state.surfaceIntent.messageAnchor.requestKey,
                }
              : {}),
            ...(this.state.surfaceIntent.focus && {
              focus: this.state.surfaceIntent.focus,
            }),
          }
        : {}),
      ...(this.state.isDockOpen && { dock: 'open' }),
      ...(this.state.isDockMaximized && { maximize: 'true' }),
      ...(this.state.fontSize && { fontSize: this.state.fontSize.toString() }),
    }).toString();

    const currentUrl = new URL(window.location.href);
    const isSameMountedSettingsTraversal =
      this.state.pathname === '/settings' && newState.pathname === '/settings';
    if (
      oldUrl.pathname !== currentUrl.pathname ||
      oldUrl.search !== currentUrl.search
    ) {
      if (
        !this.navigationGuardBypass &&
        (oldUrl.pathname === currentUrl.pathname
          ? this.navigationGuards.size > 0
          : this.hasBlockingGuardFor(
              resolveViewFromPath(currentUrl.pathname + currentUrl.search),
            )) &&
        targetIndex !== undefined &&
        !isSameMountedSettingsTraversal
      ) {
        const indexDelta = targetIndex - this.historyIndex;
        if (indexDelta !== 0) {
          const delta = browserDelta || indexDelta;
          this.pendingPop = {
            delta,
            destination: resolveViewFromPath(
              currentUrl.pathname + currentUrl.search,
            ),
          };
          this.restoringPop = true;
          window.history.go(-delta);
          return;
        }
      }
      const from = this.navigationHref;
      const direction = this.traversalDirection(targetIndex);
      if (targetIndex !== undefined) this.historyIndex = targetIndex;
      this.commitPoppedRoute(newState, event);
      commitRouteChange(this.notifyListeners, { from, direction });
      return;
    }

    // A same-URL traversal between two entries of this store's own (`main`'s
    // page entries, #2986) is still a move along the stack: without this the
    // index stays on the entry left, and the next guarded Back computes its
    // restore delta from the wrong place. A dialog layer shares the index of
    // the entry beneath it, so for that traversal this assigns what it had.
    if (targetIndex !== undefined) this.historyIndex = targetIndex;
    if (event.isTrusted) this.backFocus = undefined;
    this.commitState(newState);
  };

  private parseUrl(): NavigationState {
    if (typeof window === 'undefined') {
      return getDefaultNavigationState();
    }

    // Canonicalize legacy paths BEFORE deriving any state. This store is the
    // pathname authority `useUrlSelection` consumes, and its popstate listener
    // registers at module init — before App's — so a rewrite done only in
    // App.tsx leaves this store holding the legacy pathname on initial load
    // and Back/Forward ( 2 finding). Rewriting here means every
    // consumer sees only canonical paths; App's own rewrite remains as an
    // idempotent belt for render paths that read window.location directly.
    const legacyRedirect = getLegacyPathRedirect(
      `${window.location.pathname}${window.location.search}`,
    );
    if (legacyRedirect) {
      window.history.replaceState(
        window.history.state,
        '',
        legacyRedirect + window.location.hash,
      );
    }

    const params = new URLSearchParams(window.location.search);
    const pathname = window.location.pathname;

    let selectedAgent = params.get('agent');
    const agentMatch = pathname.match(/^\/agents?\/([^/]+)/);
    if (agentMatch) selectedAgent = agentMatch[1];

    let selectedLayout = params.get('layout');
    let activeTab = params.get('tab');

    const { selectedProject, selectedProjectLayout } =
      parseProjectSelectionFromPath(pathname);
    const projectMatch = pathname.match(
      /^\/projects\/([^/]+)(?:\/layouts\/([^/]+)(?:\/([^/]+))?)?/,
    );
    if (selectedProject && projectMatch) {
      if (selectedProjectLayout) {
        selectedLayout = selectedProjectLayout;
      }
      // A layout-qualified Pane route names its pane collection after the
      // layout. That collection is route structure, not a layout tab.
      if (projectMatch[3] && projectMatch[3] !== 'panes') {
        activeTab = projectMatch[3];
      }
    }

    const previewIntent = parseOpenFilePreviewIntent(selectedProject, params);
    return {
      pathname,
      selectedAgent,
      selectedLayout,
      selectedProject,
      selectedProjectLayout,
      activeConversation: params.get('conversation'),
      activeChat: params.get('chat'),
      activeTab,
      activeWorkspacePane: (() => {
        const pane = params.get('pane');
        return pane &&
          pane === pane.trim() &&
          pane.length <= MAX_WORKSPACE_PANE_IDENTITY_SEGMENT_LENGTH
          ? pane
          : null;
      })(),
      activeWorkspacePaneScope: (() => {
        const scope = params.get('paneScope');
        return scope && scope.length <= 512 && scope === scope.trim()
          ? scope
          : null;
      })(),
      openFilePreviewIntent: previewIntent,
      // A writer names itself for the parse its write causes, and the name
      // stays with that intent through later parses that keep it (a pane
      // selection written beside it); a new or re-read intent (a popstate,
      // a reload) is a link's.
      openFilePreviewIntentFrom:
        this.nextPreviewIntentFrom ??
        (this.state &&
        sameOpenFilePreviewIntent(
          this.state.openFilePreviewIntent,
          previewIntent,
        )
          ? this.state.openFilePreviewIntentFrom
          : 'link'),
      surfaceIntent: parseSurfaceDeepLink(params),
      isDockOpen: params.get('dock') === 'open',
      isDockMaximized: params.get('maximize') === 'true',
      // archive#settings-revamp (docs/design/settings-architecture.md §3, §6).
      // Precedence: URL param, then device setting, then the registry default.
      dockMode:
        normalizeDockMode(params.get('dockSlotPlacement')) ||
        deviceSettingsStore.get('dockSlotPlacement') ||
        'bottom',
      fontSize: params.get('fontSize')
        ? parseInt(params.get('fontSize')!, 10)
        : null,
    };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.state;

  /**
   * Adopts a linked reader fragment or the entry a collapsed dialog leaves.
   *
   * A fragment has no index and a collapsed dialog inherited the index below
   * it. Assigning the next index gives Back a delta of one for either entry.
   *
   * The caller supplies a fresh state object. The store advances its own index
   * only when the caller commits the successful history write.
   */
  private adoptNextEntry(
    state: Record<string, unknown>,
    readerIndex?: number,
  ): () => void {
    const nextIndex = this.historyIndex + 1;
    if (readerIndex !== undefined) {
      state[TRANSCRIPT_CHAT_LINK_KEY] = true;
      state[TRANSCRIPT_CHAT_FRAGMENT_SOURCE_INDEX_KEY] = readerIndex;
    }
    state[NAVIGATION_INDEX_KEY] = nextIndex;
    return () => {
      this.historyIndex = nextIndex;
      if (readerIndex !== undefined) this.pruneForwardLocations();
    };
  }

  /**
   * A synchronous read for a caller that must not open the async
   * confirm-and-continue flow `navigate()` runs when a guard is registered
   * for the SAME target (kontourai/station#1418, #1419: a plugin-command
   * navigation settles `aborted` with a notice instead of prompting, so the
   * local effect stays one synchronous step).
   *
   * Shares the exact predicate `navigate()` itself uses to decide whether to
   * consult guards at all, extracted here so the two cannot drift (#1418/
   * #1419 review, MEDIUM: a caller that asked "is any guard registered,
   * anywhere" over-aborted for a same-pathname target navigate() would have
   * let straight through, and for a `showSurface` destination navigate()
   * never even runs for).
   */
  wouldNavigationGuardBlock(pathname: string): boolean {
    if (this.navigationGuards.size === 0) return false;
    const target = parseNavigationTarget(pathname, window.location.href);
    if (target.pathname === window.location.pathname) return false;
    return this.hasBlockingGuardFor(
      resolveViewFromPath(target.pathname + target.search),
    );
  }

  private hasBlockingGuardFor(destination: NavigationView): boolean {
    return [...this.navigationGuards.keys()].some(
      (identity) => !this.navigationGuardKeeps.get(identity)?.(destination),
    );
  }

  /**
   * `owner` names the surface whose content the guard protects (a dock
   * pane's surface id, `UnsavedGuardOwnerContext`), so a surface-scoped exit
   * can ask only that surface's guards (`runNavigationGuards`'s `owner`).
   * Route navigation ignores it and asks every guard, as before.
   */
  registerNavigationGuard(
    identity: symbol,
    guard: (
      continueNavigation: () => void,
      cancelNavigation?: () => void,
    ) => void,
    owner?: string | null,
    /** `destination` is absent for a way out that names none. */
    keeps?: (destination?: NavigationView) => boolean,
  ): () => void {
    this.guardGeneration = {};
    this.navigationGuards.set(identity, guard);
    if (keeps) this.navigationGuardKeeps.set(identity, keeps);
    else this.navigationGuardKeeps.delete(identity);
    if (owner) {
      this.navigationGuardOwners.set(identity, owner);
      for (const listener of [...this.guardOwnerListeners]) listener(owner);
    } else this.navigationGuardOwners.delete(identity);
    return () => {
      if (this.navigationGuards.get(identity) !== guard) return;
      this.navigationGuards.delete(identity);
      this.navigationGuardKeeps.delete(identity);
      this.navigationGuardOwners.delete(identity);
      // An approved form may become clean while preparation awaits. Removal
      // only loosens the guard set; additions/replacements revoke admission.
    };
  }

  /**
   * Ask the registered unsaved-changes guards before leaving a surface:
   * `continuation` runs once all of them allow it, `cancelled` when one
   * refuses. With `owner`, only the guards registered for that surface are
   * asked — the phone layer (`RegionModelContext`), whose Back and "‹ Chat"
   * unmount one pane without a route change, asks that pane's guards and
   * no one else's. Without it, every guard, as route navigation does.
   */
  runNavigationGuards(
    continuation: () => void,
    cancelled?: () => void,
    options: {
      owner?: string;
      destination?: NavigationView;
      skipGuard?: { identity: symbol; owner: string };
    } = {},
  ): void {
    const { owner, destination, skipGuard } = options;
    const guards = [...this.navigationGuards.entries()]
      .filter(
        ([identity]) =>
          (owner === undefined ||
            this.navigationGuardOwners.get(identity) === owner) &&
          !this.navigationGuardKeeps.get(identity)?.(destination) &&
          !(
            skipGuard !== undefined &&
            identity === skipGuard.identity &&
            this.navigationGuardOwners.get(identity) === skipGuard.owner
          ),
      )
      .map(([, guard]) => guard);
    const continueAt = (index: number): void => {
      const guard = guards[index];
      if (guard) {
        guard(() => continueAt(index + 1), cancelled);
        return;
      }
      continuation();
    };
    continueAt(0);
  }

  private notifyListeners = () => {
    this.listeners.forEach((listener) => listener());
  };

  /**
   * Tells readers the state changed. While a page transition waits to capture
   * the outgoing page (`commitRouteChange`), the notification waits with it,
   * so nothing renders the arriving route's state into the departing page.
   */
  private notify = () => {
    commitRouteChange(this.notifyListeners);
  };

  /** A traversal onto an earlier entry is Back; anything else reads forward. */
  private traversalDirection(targetIndex: number | undefined) {
    return targetIndex !== undefined && targetIndex < this.historyIndex
      ? ('back' as const)
      : ('forward' as const);
  }

  /**
   * Records exactly where the user is. The closed-dock rule that lets a
   * restored location still compare equal to its origin lives in
   * `canonicalSearch`, which both sides of `isCurrentLocation` pass through —
   * canonicalizing the RECORD instead would make `isCurrentLocation` false for
   * a location nobody navigated away from (station#1613 review).
   */
  captureLocation(): NavigationLocation {
    return {
      pathname: window.location.pathname,
      search: window.location.search,
    };
  }

  /**
   * Compares through `canonicalSearch`, which ignores param order and a
   * `maximize` that a closed dock cannot mean (archive#795, station#1613) — so
   * two URLs differing only by that param, with the dock closed in both, are
   * the same place here.
   */
  isCurrentLocation(location: NavigationLocation): boolean {
    return (
      window.location.pathname === location.pathname &&
      canonicalSearch(window.location.search) ===
        canonicalSearch(location.search)
    );
  }

  restoreLocation(
    location: NavigationLocation,
    admission: Parameters<NavigationStore['navigateWithPrecommit']>[1],
  ): Promise<boolean> {
    const captured = new URLSearchParams(location.search);
    const clear: Record<string, null> = {};
    for (const key of new URLSearchParams(window.location.search).keys()) {
      if (!captured.has(key)) clear[key] = null;
    }
    // Keep exact Pane paths, tabs, and query selections through the same
    // guarded navigation path. A Project-only projection cannot restore them.
    return this.navigateWithPrecommit(
      `${location.pathname}${location.search}`,
      admission,
      clear,
    );
  }

  /** Fixed destination, fresh admission after any dirty-state delay. No alternate router. */
  navigateWithPrecommit(
    pathname: string,
    admission: {
      current: () => boolean;
      prepare: () => Promise<boolean>;
      signal: AbortSignal;
    },
    params?: Record<string, string | null>,
  ): Promise<boolean> {
    const captured = { ...admission };
    const capturedParams = params ? { ...params } : undefined;
    const navigation = this.navigationGeneration;
    return import('./navigation-precommit')
      .then(({ runNavigationPrecommit }) => {
        const guards = this.guardGeneration;
        return runNavigationPrecommit(
          {
            ...captured,
            current: () =>
              this.navigationGeneration === navigation &&
              this.guardGeneration === guards &&
              captured.current(),
          },
          (proceed, cancel) => {
            const target = parseNavigationTarget(
              pathname,
              window.location.href,
            );
            this.runNavigationGuards(proceed, cancel, {
              destination: resolveViewFromPath(target.pathname + target.search),
            });
          },
          () => {
            if (this.isNavigating) return false;
            const previousBypass = this.navigationGuardBypass;
            this.navigationGuardBypass = true;
            try {
              this.navigate(pathname, capturedParams);
            } finally {
              this.navigationGuardBypass = previousBypass;
            }
            return true;
          },
        );
      })
      .catch(() => false);
  }

  navigate(
    pathname: string,
    params?: Record<string, string | null>,
    options?: {
      preserveChatProjectDefault?: boolean;
      transcriptChatLink?: boolean;
      /** The source page can reclaim focus on a direct Back from this push. */
      focusOnBack?: string;
      /**
       * Replace the current history entry instead of adding one. For a
       * navigation that only resolves where the entry should have pointed (a
       * link's redirect to its canonical page): a push would leave the
       * intermediate URL behind, and Back would land on it and be redirected
       * forward again.
       */
      replace?: boolean;
    },
  ) {
    const target = parseNavigationTarget(pathname, window.location.href);
    if (
      !this.navigationGuardBypass &&
      this.wouldNavigationGuardBlock(pathname)
    ) {
      this.runNavigationGuards(
        () => {
          this.navigationGuardBypass = true;
          try {
            this.navigate(pathname, params, options);
          } finally {
            this.navigationGuardBypass = false;
          }
        },
        undefined,
        { destination: resolveViewFromPath(target.pathname + target.search) },
      );
      return;
    }
    if (this.isNavigating) return;
    this.isNavigating = true;

    const url = new URL(window.location.href);
    const messageChat = hasChatMessageHash(url.hash)
      ? url.searchParams.get('chat')
      : undefined;
    // The pathname being LEFT, read from the live URL rather than
    // `this.state.pathname`: the two agree except when something outside this
    // store has written history (a `replaceState` elsewhere, or a test), and
    // in exactly that case the stale field would report a route change that
    // did not happen and strip the current route's own params.
    const previousPathname = url.pathname;
    url.pathname = target.pathname;
    if (target.pathname !== previousPathname) {
      // 6-OPS-30: a route change used to carry the SOURCE route's query string
      // to the destination — `/settings?view=notifications` → "View the
      // notifications inbox" landed on `/notifications?view=notifications`,
      // and a shell surface opened from `/settings?view=developer-tools`
      // inherited `view=developer-tools`. Harmless only for as long as the
      // destination ignores the param it inherited; `/notifications` already
      // reads `?category=` from the URL, so the next query-backed surface
      // inherits a real bug. Only the shell-scoped params below outlive a
      // route change — everything else describes the route being left.
      // `session`/`focus` are fragments of a surface deep link
      // (`surfaceDeepLink`): they travel with *their* surface and fall away
      // with it — when the caller clears the surface on this navigation, and
      // equally when it swaps in a different one. Comparing the value rather
      // than mere presence is what separates those: `/projects?surface=activity
      // &session=x&focus=evidence` → `navigate('/?surface=chat')` would
      // otherwise re-attach one surface's session to another.
      const outgoingSurface = url.searchParams.get(
        SURFACE_DEEP_LINK_QUERY_KEYS.surface,
      );
      // Precedence mirrors the writes below: the structured `params` argument
      // is applied last and so wins, then the target pathname's own query,
      // then — when neither names a surface — the outgoing one stays put
      // (`surface` is shell-scoped, so the loop below never deletes it).
      const incomingSurface =
        params && SURFACE_DEEP_LINK_QUERY_KEYS.surface in params
          ? params[SURFACE_DEEP_LINK_QUERY_KEYS.surface]
          : (target.searchParams.get(SURFACE_DEEP_LINK_QUERY_KEYS.surface) ??
            outgoingSurface);
      const surfaceSurvives =
        outgoingSurface !== null && incomingSurface === outgoingSurface;
      for (const key of [...url.searchParams.keys()]) {
        if (SHELL_SCOPED_QUERY_PARAMS.has(key)) continue;
        if (
          surfaceSurvives &&
          Object.values(SURFACE_DEEP_LINK_QUERY_KEYS).some(
            (surfaceKey) => surfaceKey === key,
          )
        )
          continue;
        if (params && key in params) continue;
        url.searchParams.delete(key);
      }
    }

    if (isTranscriptChatLinkEntry()) {
      for (const key of Object.keys(clearSurfaceDeepLinkParams())) {
        url.searchParams.delete(key);
      }
    }

    // Destination query params describe the route being entered. Apply them
    // after clearing the previous route's params, then let the structured
    // `params` argument override them below when a caller explicitly needs
    // to do so.
    for (const key of new Set(target.searchParams.keys())) {
      url.searchParams.delete(key);
    }
    for (const [key, value] of target.searchParams) {
      url.searchParams.append(key, value);
    }

    if (params) {
      Object.entries(closedDockNeverMaximized(params)).forEach(
        ([key, value]) => {
          if (value === null) {
            url.searchParams.delete(key);
          } else {
            url.searchParams.set(key, value);
          }
        },
      );
    }

    if (
      messageChat !== undefined &&
      url.searchParams.get('chat') !== messageChat
    )
      url.hash = '';
    const cleanup = closingDialogPage();
    const nextIndex =
      options?.replace || cleanup?.replacing
        ? this.historyIndex
        : this.historyIndex + 1;
    const backFocus =
      options?.focusOnBack && !options.replace && !cleanup
        ? {
            target: options.focusOnBack,
            href: window.location.href,
            index: this.historyIndex,
            key: window.navigation?.currentEntry?.key,
          }
        : undefined;
    const currentHistoryState = window.history.state;
    const nextHistoryState = withoutDialogStamps(currentHistoryState ?? {});
    nextHistoryState[NAVIGATION_INDEX_KEY] = nextIndex;
    // A dialog's same-URL Back marker belongs only to the entry on which the
    // dialog opened. Carrying it into a new route makes ordinary dialog
    // cleanup treat the destination as its own marker and immediately Back
    // out of the navigation (observed from New Chat's Connect repair).
    // A transcript link and its source share the mobile reader's Inbox boundary.
    const marker = nextHistoryState[DIALOG_HISTORY_KEY];
    delete nextHistoryState[TRANSCRIPT_CHAT_FRAGMENT_SOURCE_INDEX_KEY];
    if (options?.transcriptChatLink) {
      nextHistoryState[TRANSCRIPT_CHAT_LINK_KEY] = true;
    } else {
      delete nextHistoryState[TRANSCRIPT_CHAT_LINK_KEY];
    }
    if (
      !options?.transcriptChatLink ||
      typeof marker !== 'string' ||
      !marker.startsWith(MOBILE_READER_HISTORY_PREFIX)
    ) {
      delete nextHistoryState[DIALOG_HISTORY_KEY];
    } else if (
      !options?.replace ||
      currentHistoryState?.[DIALOG_INDEXED_KEY] === true
    ) {
      nextHistoryState[DIALOG_INDEXED_KEY] = true;
    }
    // Likewise `main`'s page stamp: it says what the entry being LEFT showed.
    // The region model stamps the destination itself when it is `/`.
    delete nextHistoryState[MAIN_PAGE_HISTORY_KEY];
    if (options?.replace || cleanup) {
      window.history.replaceState(nextHistoryState, '', url.toString());
      cleanup?.commit(nextHistoryState, url.href);
      if (!nextHistoryState[DIALOG_HISTORY_KEY]) markStationHistoryPage();
    } else {
      pushStationHistoryEntry(nextHistoryState, url.toString());
    }
    // The moment a link's URL is committed, before any route renders it: a
    // press after this is the person using the arriving page.
    noteLocationCommitted();
    const from = this.navigationHref;
    this.historyIndex = nextIndex;
    if (!options?.replace) this.pruneForwardLocations();
    const next = this.parseUrl();
    const previousProject = this.state.selectedProject;
    this.commitState(next, true);
    this.backFocus = backFocus;
    if (
      !options?.preserveChatProjectDefault &&
      next.selectedProject &&
      (next.selectedProject !== previousProject ||
        (target.pathname === `/projects/${next.selectedProject}` &&
          !target.search &&
          !params))
    ) {
      deviceSettingsStore.set('chatDockProjectSlug', next.selectedProject);
    }
    commitRouteChange(
      this.announceNavigation,
      options?.replace ? undefined : { from, direction: 'forward' },
    );
    this.isNavigating = false;
  }

  /** Readers first, then the `popstate` App derives its view from. */
  private announceNavigation = () => {
    this.notifyListeners();
    window.dispatchEvent(new PopStateEvent('popstate'));
  };

  updateParams(params: Record<string, string | null>) {
    const url = new URL(window.location.href);
    const prev = url.search;
    const messageChat = hasChatMessageHash(url.hash)
      ? url.searchParams.get('chat')
      : undefined;

    Object.entries(closedDockNeverMaximized(params)).forEach(([key, value]) => {
      if (value === null) {
        url.searchParams.delete(key);
      } else {
        url.searchParams.set(key, value);
      }
    });

    if (url.search === prev) return;

    if (
      messageChat !== undefined &&
      url.searchParams.get('chat') !== messageChat
    )
      url.hash = '';
    // Query normalization is not a new entry, but it must retain the store's
    // opaque index so later Back/Forward can restore and guard the real entry.
    window.history.replaceState(
      {
        ...(window.history.state ?? {}),
        [NAVIGATION_INDEX_KEY]: this.historyIndex,
      },
      '',
      url.toString(),
    );
    const cleanup = closingDialogPage();
    if (cleanup?.replacing) cleanup.commit(window.history.state, url.href);
    noteLocationCommitted();
    this.commitState(this.parseUrl(), true);
    this.notify();
  }

  /** User pane selection is a history entry so browser Back/Forward restores it. */
  setActiveWorkspacePane(instanceId: string | null, scope: string | null) {
    if (
      instanceId !== null &&
      (instanceId !== instanceId.trim() ||
        instanceId.length === 0 ||
        instanceId.length > MAX_WORKSPACE_PANE_IDENTITY_SEGMENT_LENGTH)
    )
      return;
    this.navigate(this.state.pathname, { pane: instanceId, paneScope: scope });
  }

  setAgent(slug: string | null) {
    if (slug) {
      this.navigate(`/agents/${slug}`);
    } else {
      // Clearing the agent returns to `/` and whatever occupies `main` —
      // not Home by name, which is the region model's `showSurface('home')`
      // and out of a store's reach (#1523).
      this.navigate('/');
    }
  }

  setLayoutTab(layoutSlug: string, tabId: string | null) {
    const { selectedProject } = this.state;
    if (!selectedProject) {
      // No project to route into: fall back to `/`'s occupant, whatever it
      // is. Same meaning as `setAgent(null)` above (#1523).
      this.navigate('/');
      return;
    }
    this.rememberLayoutTab(layoutSlug, tabId);
    const base = `/projects/${selectedProject}/layouts/${layoutSlug}`;
    this.navigate(tabId ? `${base}/${tabId}` : base);
  }

  /** Persist the last tab a user opened within a layout so re-entering the
   *  layout restores it instead of snapping back to the first tab. */
  private rememberLayoutTab(layoutSlug: string, tabId: string | null) {
    if (tabId) {
      this.layoutTabMemory[layoutSlug] = tabId;
    } else {
      delete this.layoutTabMemory[layoutSlug];
    }
    try {
      localStorage.setItem(
        LAYOUT_TAB_MEMORY_KEY,
        JSON.stringify(this.layoutTabMemory),
      );
    } catch {}
  }

  setProject(slug: string, options?: { page?: 'files' }) {
    this.navigate(
      `/projects/${encodeURIComponent(slug)}${options?.page === 'files' ? '/files' : ''}`,
    );
  }

  /** #6116: the saved connection whose place the URL currently is. */
  private stationLocationOwner: string | null = null;

  /**
   * #6116: a Station switch keeps each Station's place. The location being
   * left (route, query, last Project and layout, the dock's Project) is
   * remembered under the connection being left, and the entering
   * connection's remembered place is restored, or Home on a first visit.
   * Without this the URL outlived the switch, and its `chat`/`dock` params
   * opened the previous Station's chat on the new one.
   *
   * Idempotent per connection (see `enterStationScope`). The first
   * connection a document enters is where it already is, not a switch.
   *
   * Replaces the current entry rather than pushing one, and skips navigation
   * guards: the switch has already happened. Earlier entries still hold the
   * previous Station's routes; Back onto one reads it on this Station.
   */
  enterStation(connectionId: string) {
    const leavingConnectionId = this.stationLocationOwner;
    if (leavingConnectionId === connectionId) return;
    this.stationLocationOwner = connectionId;
    if (typeof window === 'undefined') return;
    if (leavingConnectionId === null) {
      bindStationHistory(connectionId);
      return;
    }
    const enteringId = connectionId;
    const memory = readStationLocations();
    // A host launcher opened this tab directly on a local page. It never
    // showed that page on the previously selected Station.
    const management = localManagementDestination();
    if (!management) {
      memory[leavingConnectionId] = {
        pathname: window.location.pathname,
        search: window.location.search,
        lastProject: this.lastProject,
        lastProjectLayout: this.lastProjectLayout,
        dockProject: deviceSettingsStore.get('chatDockProjectSlug'),
        savedAt: Date.now(),
      };
      writeStationLocations(memory);
    }
    const entering = memory[enteringId];
    this.lastProject = entering?.lastProject ?? null;
    this.lastProjectLayout = entering?.lastProjectLayout ?? null;
    try {
      if (this.lastProject)
        localStorage.setItem(LAST_PROJECT_KEY, this.lastProject);
      else localStorage.removeItem(LAST_PROJECT_KEY);
      if (this.lastProjectLayout)
        localStorage.setItem(LAST_PROJECT_LAYOUT_KEY, this.lastProjectLayout);
      else localStorage.removeItem(LAST_PROJECT_LAYOUT_KEY);
    } catch {}
    // A Project named on the other Station may not exist on this one.
    if (entering?.dockProject)
      deviceSettingsStore.set('chatDockProjectSlug', entering.dockProject);
    else deviceSettingsStore.reset('chatDockProjectSlug');
    // A path, not an absolute URL: the place belongs to this document, so it
    // never carries an origin that could differ from the document's own.
    const place =
      management ?? `${entering?.pathname ?? '/'}${entering?.search ?? ''}`;
    const state = withoutDialogStamps(window.history.state ?? {});
    state[NAVIGATION_INDEX_KEY] = this.historyIndex;
    delete state[TRANSCRIPT_CHAT_LINK_KEY];
    delete state[TRANSCRIPT_CHAT_FRAGMENT_SOURCE_INDEX_KEY];
    delete state[MAIN_PAGE_HISTORY_KEY];
    delete state[DIALOG_HISTORY_KEY];
    window.history.replaceState(state, '', place);
    bindStationHistory(connectionId);
    noteLocationCommitted();
    this.commitState(this.parseUrl(), true);
    this.notify();
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  /** See `NavigationState.openFilePreviewIntentFrom`; null outside `setLayout`. */
  private nextPreviewIntentFrom: 'pane' | 'link' | null = null;

  setLayout(
    projectSlug: string,
    layoutSlug: string,
    options?: {
      newTask?: boolean;
      openFilePreviewIntent?: OpenFilePreviewIntent;
      /** The Files pane's own row write; absent for any other writer. */
      from?: 'pane';
      preserveChatProjectDefault?: boolean;
    },
  ) {
    this.lastProject = projectSlug;
    this.lastProjectLayout = layoutSlug;
    try {
      localStorage.setItem(LAST_PROJECT_KEY, projectSlug);
      localStorage.setItem(LAST_PROJECT_LAYOUT_KEY, layoutSlug);
    } catch {}
    const base = `/projects/${projectSlug}/layouts/${layoutSlug}`;
    const rememberedTab = this.layoutTabMemory[layoutSlug];
    const previewParams = options?.openFilePreviewIntent
      ? serializeOpenFilePreviewIntent(options.openFilePreviewIntent)
      : null;
    // A plain layout switch clears every File Preview query field. The routed
    // Project identity is authoritative, so a mismatched intent is not emitted.
    const pathname = rememberedTab ? `${base}/${rememberedTab}` : base;
    const previewFields = {
      previewPath:
        options?.openFilePreviewIntent?.projectSlug === projectSlug
          ? (previewParams?.previewPath ?? null)
          : null,
      previewLineStart:
        options?.openFilePreviewIntent?.projectSlug === projectSlug
          ? (previewParams?.previewLineStart ?? null)
          : null,
      previewLineEnd:
        options?.openFilePreviewIntent?.projectSlug === projectSlug
          ? (previewParams?.previewLineEnd ?? null)
          : null,
    };
    // Choosing a file in the layout already on screen is a row selection,
    // not a page: the fields are written in place. The page change, where
    // there is one, is the pane host's own selection write — a pushed
    // drill-in below the Coding layout's wide fold, a replaced side panel
    // past it (#3040) — and a selection that also pushed here made Back step
    // through the chosen file before the pane it opened.
    this.nextPreviewIntentFrom = options?.openFilePreviewIntent
      ? (options.from ?? 'link')
      : null;
    try {
      if (
        options?.openFilePreviewIntent &&
        pathname === window.location.pathname
      ) {
        this.updateParams(previewFields);
        // The same intent written again by another writer changes no URL
        // field, only whose intent it is.
        const from = options.from ?? 'link';
        if (
          this.state.openFilePreviewIntent &&
          this.state.openFilePreviewIntentFrom !== from
        ) {
          this.state = { ...this.state, openFilePreviewIntentFrom: from };
          this.notify();
        }
        return;
      }
      this.navigate(
        pathname,
        {
          ...previewFields,
          ...(options?.newTask &&
            layoutSlug === 'tasks' && { compose: 'task', starter: null }),
        },
        options,
      );
    } finally {
      this.nextPreviewIntentFrom = null;
    }
  }

  setConversation(id: string | null) {
    this.updateParams({ conversation: id });
  }

  dismissTranscriptChatLink() {
    if (isTranscriptChatLinkEntry())
      this.updateParams(clearSurfaceDeepLinkParams());
  }

  /** Before the phone reader `id` closes its chat from the chat's own menu. */
  closeReaderChat(id: string, chats: readonly string[]) {
    closeReaderChat(id, chats);
  }

  setActiveChat(id: string | null, intent?: ActiveChatHistory) {
    if (id !== this.state.activeChat) releaseCoveredReaders();
    const params = {
      ...(isTranscriptChatLinkEntry() && clearSurfaceDeepLinkParams()),
      chat: id,
    };
    if (intent === 'visit' && id !== this.state.activeChat) {
      const path = window.location.pathname;
      const mainPage =
        path === '/' ? mainPageOf(window.history.state) : undefined;
      this.navigate(path, params);
      if (mainPage) stampMainPage(mainPage);
    } else {
      this.updateParams(params);
    }
  }

  setActiveTab(tabId: string | null) {
    this.updateParams({ tab: tabId });
  }

  /**
   * A closed dock is never maximized (archive#795). `is-collapsed` and
   * `is-maximized` are independent CSS classes and the maximized rule wins on
   * height with `!important`, so the pair renders as a full-height dock with
   * an emptied body — a blank shell covering the app. Callers used to have to
   * remember this individually and one of them didn't, so the invariant was
   * moved here; a second caller then wrote `dock: null` through
   * `updateParams` directly and skipped it (station#1613), so it now lives in
   * `closedDockNeverMaximized`, which both URL writers — `updateParams` and
   * `navigate` — apply (`navigate` has its own push path and does not call
   * `updateParams`). This method still computes `params.maximize = null` for a
   * close so its own intent reads locally; the helper deletes `maximize` on
   * any `dock: null` write regardless. Reopening still restores the previous size: that is
   * carried by the persisted `station.chatDock.snap`, not by this flag.
   */
  setDockState(open: boolean, maximized?: boolean) {
    const params: Record<string, string | null> = {
      dock: open ? 'open' : null,
    };
    // Track the caller's stated intent, not the post-invariant effective
    // value below — a close call that forwards the dock's current maximize
    // state (the established pattern; see the Cmd+D toggle in
    // `useChatDockKeyboardShortcuts`) is exactly the signal worth
    // remembering for a later restore.
    if (maximized !== undefined) {
      this.lastDockMaximized = maximized;
    }
    const effectiveMaximized = open ? maximized : false;
    if (effectiveMaximized !== undefined) {
      params.maximize = effectiveMaximized ? 'true' : null;
    }
    this.updateParams(params);
  }

  /**
   * archive#1298: collapse a maximized dock to its docked size WITHOUT
   * closing it — `isDockOpen` is left exactly as it is — and WITHOUT
   * touching `lastDockMaximized`.
   *
   * `setDockState`'s `maximized` argument always overwrites
   * `lastDockMaximized` when defined (see that method's own doc): that is
   * correct for a caller stating an explicit new preference (an explicit
   * non-maximized open, or a close that forwards the live value per archive#945),
   * but it is the wrong tool for a dock-owned navigation seam (an inbox row
   * revealing Activity, the project-context badge, a delegation
   * toast) — the dock stays open the whole time, so there is no
   * close-then-reopen round trip for `lastDockMaximized` to survive; it
   * would just get clobbered to `false` on every such navigation. archive#1298's
   * rule is explicit that restore is manual (the user re-engages, e.g.
   * `focusSession`'s `setDockState(true, lastDockMaximized)`) — this method
   * is what keeps that later read meaningful.
   */
  collapseMaximizedDock() {
    this.updateParams({ maximize: null });
  }

  setDockMode(mode: DockMode) {
    // Explicit user choices always write the param — even the default mode —
    // so "explicit → URL" stays a single invariant now that the default is a
    // real mode rather than the absence of one (archive#1043).
    this.updateParams({ dockSlotPlacement: mode });
    // archive#settings-revamp: an explicit dock-mode choice (⌘⇧M or
    // the chat settings panel — both routes converge here) is also this
    // device's new fallback for every other session/layout with no more
    // specific override (see `parseUrl` above). A same-value write is a
    // no-op inside the store itself.
    deviceSettingsStore.set('dockSlotPlacement', mode);
  }
}

export const navigationStore = new NavigationStore();
