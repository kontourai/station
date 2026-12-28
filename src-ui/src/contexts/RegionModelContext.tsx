import type {
  DeviceSettings,
  RegionArrangementRecord,
} from '@kontourai/station-contracts/device-settings';
import type { SessionMessageAnchor } from '@kontourai/station-contracts/surface-deep-link';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { subscribeChatTabRequests } from '../app-shell/chat-placement';
import {
  DIALOG_HISTORY_KEY,
  registerDialogHistory,
} from '../components/dialog-history';
import { promoteClosedDevicePane } from '../float-over-chat/floatStore';
import {
  availablePlacements,
  dockFoldsToOneRegion,
  useDockSlotDevice,
  useIsMobile,
} from '../hooks/useIsMobile';
import {
  isDefaultRegionArrangementRecord,
  parseRegionArrangementRecord,
  regionArrangementRecordsEqual,
  toRegionArrangementRecord,
} from '../regions/region-arrangement-record';
import {
  chatRegion,
  DOCK_REGION_IDS,
  type DockRegionId,
  dockMirrorDiff,
  endPhonePaneLayerInPlace,
  isDockRegion,
  moveRegionPanes as moveRegionPanesInArrangement,
  occupiedRegion,
  openPhonePaneLayer,
  type PhonePaneLayer,
  placeSurface as placeSurfaceInArrangement,
  REGION_SURFACE_REGISTRY,
  type RegionArrangement,
  type RegionId,
  type RegionState,
  removeRegionPane,
  replaceRegionPane,
  resolveRegionSurface,
  restorePhonePaneLayer,
  restoreSuspendedPanes,
  revealSurface,
  seedRegionArrangementFromDock,
  selectRegionPane,
  showSurfaceAlone,
  surfaceMayOccupy,
  syncRegionArrangementFromDock,
  toggleSurface as toggleSurfaceInArrangement,
  updateRegion,
  withSuspendedSurfaces,
} from '../regions/region-model';
import { normalizeDockMode } from '../types';
import { purgeRetiredActivityStorage } from '../utils/retired-activity-storage';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from './DeviceSettingsContext';
import { mainPageOf, stampMainPage } from './main-page-history';
import { useNavigation } from './NavigationContext';
import {
  isTranscriptChatLinkEntry,
  navigationEntryIndex,
  navigationStore,
} from './navigation-store';
import {
  clearSurfaceDeepLinkParams,
  parseSurfaceDeepLink,
} from './surface-deep-link';

export interface SurfaceIntent {
  session?: string;
  focus?: 'evidence';
  messageAnchor?: SessionMessageAnchor;
  childId?: string;
  childSessionId?: string;
  childTitle?: string;
}

export interface SurfaceIntentRecord extends SurfaceIntent {
  token: number;
}

type SurfaceIntents = Partial<Record<string, SurfaceIntentRecord>>;

/**
 * What a caller may ask of `openInRegion` (#2048). `region` names a target;
 * absent, the surface's own rule applies (its default region, the first free
 * dock region when that one is taken — `revealSurface`). `placement` is the
 * host-open vocabulary (`WorkspacePaneHostOpenPlacement`); a region holds one
 * tab group in this batch, so only `add` opens and `split` is refused rather
 * than silently added. `focusExisting` (default true) reveals a pane already
 * in some region WHERE IT IS — but it never overrides an explicit `region`:
 * naming a different one MOVES the pane there (the reveal branch requires
 * `region` to be absent or the region the pane is already in). So pressing a
 * region's "+" for a singleton surface held elsewhere takes it from the
 * other region. `focusExisting: false` changes one case only: a held pane
 * targeting the region it is already in is re-placed rather than revealed.
 * With no target it is the surface's own rule either way.
 */
export interface OpenInRegionOptions {
  region?: RegionId;
  placement?: 'add' | 'split';
  focusExisting?: boolean;
}

/**
 * Why `openInRegion` did not place (#2048), each derived from the branch that
 * produced it: `no-surface` — the instance is no region surface's canonical
 * pane, or the id is neither a registered surface nor one an instance prefix
 * describes (#2049); `unsupported-placement` —
 * `split` asked of a tab-group region; `region-unavailable` — a dock region
 * this device's fold does not offer (a side region on a bottom-only device);
 * `refused` — the surface does not declare the region (`surfaceMayOccupy`).
 * A refusal changes no state and navigates nowhere.
 */
export type OpenInRegionRefusal =
  | 'no-surface'
  | 'unsupported-placement'
  | 'region-unavailable'
  | 'refused';

/** What `replacePane` would commit: one decision for the run and its preview. */
function planReplacePane(
  current: RegionArrangement,
  previous: string,
  next: string,
  canRender: boolean,
):
  | { ok: true; arrangement: RegionArrangement; region: DockRegionId }
  | {
      ok: false;
      reason: Extract<OpenInRegionOutcome, { ok: false }>['reason'];
    } {
  if (!resolveRegionSurface(next)) return { ok: false, reason: 'no-surface' };
  const held = occupiedRegion(current, previous);
  if (held === undefined || !isDockRegion(held))
    return { ok: false, reason: 'refused' };
  const replaced = replaceRegionPane(current, held, previous, next);
  if (replaced === current) return { ok: false, reason: 'refused' };
  if (!canRender) return { ok: false, reason: 'region-unavailable' };
  return { ok: true, arrangement: replaced, region: held };
}

// An ambient dock accepts any pane, a page with its own Chat excludes Chat,
// and a folded Chats page has room only for the temporary layer above it.
type RegionHost = 'ambient' | 'panels' | 'layer';

/** What an open would commit (`planOpenSurfaceInRegion`). */
type OpenSurfacePlan =
  | {
      kind: 'refused';
      reason: Extract<OpenInRegionOutcome, { ok: false }>['reason'];
    }
  | {
      kind: 'layer';
      arrangement: RegionArrangement;
      layer: PhonePaneLayer;
      existing: boolean;
    }
  | {
      kind: 'commit';
      arrangement: RegionArrangement;
      region: RegionId;
      existing: boolean;
      /** The `main` origin to remember for the surface, forget, or keep. */
      mainOrigin: DockRegionId | 'forget' | 'keep';
    };

/**
 * `previewOpenSurfaceInRegion`: the arrangement and phone layer an open would
 * commit, or the refusal it would answer. Nothing is committed.
 */
export type OpenSurfacePreview =
  | {
      ok: true;
      arrangement: RegionArrangement;
      layer: { region: DockRegionId; surfaceId: string } | null;
    }
  | {
      ok: false;
      reason: Extract<OpenInRegionOutcome, { ok: false }>['reason'];
    };

export type OpenInRegionOutcome =
  | {
      readonly ok: true;
      readonly region: RegionId;
      readonly surfaceId: string;
      /** The pane was already in `region` and was revealed there. */
      readonly existing: boolean;
    }
  | { readonly ok: false; readonly reason: OpenInRegionRefusal };

function withoutSurfaceIntent(
  current: SurfaceIntents,
  surfaceId: string,
): SurfaceIntents {
  if (!current[surfaceId]) return current;
  return Object.fromEntries(
    Object.entries(current).filter(([id]) => id !== surfaceId),
  );
}

export interface RegionModelValue {
  regions: RegionArrangement;
  /**
   * The arrangement as the model last committed it, read now. `regions` is
   * the rendered value, which lags a write made earlier in the same event; a
   * caller that predicts what a reveal will take off screen — to ask those
   * panes first, and again once they answer — reads this, which is what the
   * reveal itself starts from.
   */
  readRegions(): RegionArrangement;
  lastShownRegion: RegionId | null;
  surfaces: typeof REGION_SURFACE_REGISTRY;
  setRegion(id: RegionId, patch: Partial<RegionState>): void;
  /**
   * Place a surface (`placeSurface` in region-model.ts, #2046 2a): into a
   * dock region it joins the panes there, selected; into `main` it replaces;
   * into a region already holding it, it is selected and the region shown.
   */
  placeSurface(surfaceId: string, regionId: RegionId): void;
  /**
   * Reveal a surface where it is — its region shown and its tab selected —
   * or place it where it belongs (`revealSurface`/`showSurfaceAlone`): the
   * surface-keyed form of `openInRegion` with no options, plus the intent
   * outbox. Since #2048 it is `openSurfaceInRegion` underneath.
   *
   * `options.region` names the region instead of the surface's rule. Its one
   * caller is `useShowSurfacePage`, which asks for `main`: a place row (the
   * palette's Home entry) goes
   * to the surface's page rather than revealing it where it last was. The
   * outbox is handled the same either way, so a page open with no intent
   * clears an undelivered record exactly as a plain reveal does.
   */
  showSurface(
    surfaceId: string,
    intent?: SurfaceIntent,
    options?: Pick<OpenInRegionOptions, 'region'>,
  ): void;
  /**
   * Open a surface in a dock region (#2048): the model half of
   * `openInRegion` (`useOpenInRegion.ts`), which is the one producer callers
   * use for a cross-region open so that no caller reaches a region host's
   * own open action and reproduces the model's placement rules. Resolves the
   * target region (explicit, else the surface's rule), reveals it and places
   * or selects through the model — the host derives its document from the
   * arrangement, so a placement IS the open. Never a history entry: a dock
   * region's selection is the record's, and `main` is reached by the same
   * outlet navigation `placeSurface` makes. Returns a typed outcome; a
   * refusal leaves the arrangement as it was.
   *
   * Surface-keyed here, instance-keyed in `useOpenInRegion`: the instance →
   * surface fold (`regionSurfaceOfPane`) needs the pane contracts, which are
   * not in this provider's entry chunk — importing them here measured
   * +1,820 B gzip against a 527 B headroom — and `showSurface` needs the
   * surface form anyway (a projectless coding surface has no instance).
   */
  openSurfaceInRegion(
    surfaceId: string,
    options?: OpenInRegionOptions,
  ): OpenInRegionOutcome;
  /**
   * What `openSurfaceInRegion` would commit for the same request, now:
   * the same decision, with nothing committed — so a caller that asks the
   * guards of the panes an open takes off screen asks about where it will
   * really land (a phone's fold included), not where it asked it to.
   */
  previewOpenSurfaceInRegion(
    surfaceId: string,
    options?: OpenInRegionOptions,
  ): OpenSurfacePreview;
  /**
   * Replace a placed dock pane with an unplaced one IN ITS TAB SLOT, selected
   * and shown (`replaceRegionPane`): a transient preview's reuse
   * (docs/design/pane-relationships.md). Refused — the arrangement unchanged —
   * when `previous` is in no dock region, `next` is already placed, or `next`
   * may not occupy that region. Never a history entry.
   */
  replacePane(previous: string, next: string): OpenInRegionOutcome;
  /** What `replacePane` would commit for the same request, now (see `previewOpenSurfaceInRegion`). */
  previewReplacePane(previous: string, next: string): OpenSurfacePreview;
  /**
   * Make the pane a phone layer put over Chat an ORDINARY tab of Chat's
   * region: Back, the "‹ Chat" control and a later replacement then leave it
   * placed (and persisted) instead of removing the tab the layer minted. A
   * kept related pane on a phone (docs/design/pane-relationships.md). A pane
   * the layer is not showing, or did not mint, is left as it is.
   */
  retainLayerPane(surfaceId: string): void;
  /**
   * Select a pane the region holds (#2046 2a): it becomes the region's
   * `occupant`, the pane `RegionPaneHost` shows. Places nothing and changes
   * no visibility; a surface the region does not hold is ignored.
   */
  selectPane(regionId: RegionId, surfaceId: string): void;
  /**
   * Close a pane's tab (#2046 2b, `removeRegionPane`): the surface leaves the
   * region and is placed nowhere; the region keeps its other panes. A
   * surface the region does not hold is ignored. True only when the region
   * held it NOW and it left, so a caller that asked first (an unsaved-changes
   * guard) can tell a close from a pane that moved meanwhile.
   */
  removePane(regionId: RegionId, surfaceId: string): boolean;
  /**
   * Move a dock region's whole pane set — tab order and selection — into
   * another dock region (#2046 2b, `moveRegionPanes`): the region bar's
   * placement control. The destination is shown and becomes the last shown
   * region.
   */
  moveRegionPanes(from: DockRegionId, to: DockRegionId): void;
  /**
   * The surface's toggle — its chord, its row in the folded Regions menu, its
   * dock control's show/hide half. Decided once here, by the pure
   * `toggleSurface` in region-model.ts (#1523): a dock occupant's region is
   * hidden or revealed (the coarse fold rule included); a `main` occupant
   * returns to its default dock region, leaving Home in `main`; an unplaced
   * surface is shown. No caller carries its own copy of these rules (#1420).
   */
  toggleSurface(surfaceId: string): void;
  /**
   * Undelivered one-shot instructions, keyed by surface — an OUTBOX, not a
   * store of "what this surface is showing". A mounted placement takes its
   * record with `consumeSurfaceIntent` and holds its own copy from then on;
   * anything still here has not been delivered to anyone (#928).
   */
  surfaceIntents: Readonly<SurfaceIntents>;
  /**
   * Called by the placement that has taken delivery of `surfaceIntents[id]`.
   * The record is dropped, so the consumer's own unmount can no longer make
   * the same instruction look new: the consumption record now outlives the
   * consumer. The token guard keeps a take from swallowing a NEWER intent
   * minted between the render that read the record and this call.
   */
  consumeSurfaceIntent(surfaceId: string, token: number): void;
  /**
   * Put an intent in the outbox WITHOUT placing or revealing anything: for a
   * placement the region model does not own — Chat in the Coding layout's
   * centre (`resolveLayoutChatPlacement`) — which consumes `surfaceIntents`
   * the same way a region-hosted placement does. `showSurface` is the reveal
   * plus this; calling it there would open Chat's (suspended) dock region.
   */
  deliverSurfaceIntent(surfaceId: string, intent: SurfaceIntent): void;
  /**
   * Whether a region surface host is mounted, i.e. whether `showSurface` can
   * produce anything the reader will see. Not a predicate re-derived from the
   * route: the app mounts `RegionShells` only while `showAmbientChatDock`
   * holds (`App.tsx`), and a Chat workspace layout owns the whole view
   * instead — so a commanded reveal during one mutates state nothing renders.
   * This is that host's own registration, so it cannot drift from whatever
   * gates the host. `useShowSurface` navigates to the surface's deep link
   * instead when it is false.
   */
  canRenderRegionSurfaces: boolean;
  /** Called by a mounted region surface host; returns its unregister. */
  registerRegionSurfaceHost(mode?: RegionHost): () => void;
  /**
   * The pane open OVER Chat on a bottom-only device, if any (the phone
   * layer, `openPhonePaneLayer`): which region and which pane, for the
   * region chrome's "‹ Chat" control. Transient; never persisted.
   */
  phoneLayer: { region: DockRegionId; surfaceId: string } | null;
  /**
   * The phone layer as the model last committed it, read now — the
   * `readRegions` of `phoneLayer`, for the same callers.
   */
  readPhoneLayer(): { region: DockRegionId; surfaceId: string } | null;
  /**
   * Leave the phone layer — the "‹ Chat" control. Asks the unsaved-changes
   * guards first (`navigationStore.runNavigationGuards`), exactly as Back
   * does, then runs the same restore (`restorePhonePaneLayer`); the layer's history entry
   * is then consumed by its registration's cleanup, which travels back over
   * it because the `?maximize` mirror has already returned the URL to the
   * one the entry was pushed at (see the registration effect).
   *
   * `then` runs after the layer has closed — never on Cancel — so a caller
   * that leaves the layer to go somewhere (a related pane's Up) asks its
   * guard once, through this, rather than changing anything first. With no
   * layer nothing is asked and `then` runs at once. A replacement layer, a
   * new guard for its owner or a false `canClose` supersedes a pending close:
   * neither restoration nor `then` runs.
   */
  closePhoneLayer(
    then?: () => void,
    canClose?: () => boolean,
    options?: {
      skipGuard?: { identity: symbol; owner: string };
      beforeRestore?: () => boolean;
    },
  ): Promise<boolean>;
}

/**
 * Gap G1: what Chat's dock looked like before a phone layer, kept for the
 * life of the layer in this tab's session storage. The layer's maximize (and
 * the dock open it may add) ride Chat's `?dock`/`?maximize` URL params, so a
 * reload with a layer open would otherwise come back with Chat maximized and
 * no layer to undo it. The record names the layer's LIVE history entry id
 * (rewritten whenever the layer pushes a new entry) and the pane the layer
 * shows (rewritten when another pane replaces it); every ending of a layer
 * removes it, and so does the provider unmounting with a layer open. A
 * record found at mount whose entry is exactly the entry being loaded
 * therefore means a reload with that layer open: the load seeds the
 * pre-layer dock state and then reopens THAT pane over Chat on the same
 * entry (docs/design/pane-relationships.md: reload restores the exact
 * validated child), so Back still returns to the pre-layer state. A pane
 * that no longer resolves, or a record an older build wrote without one,
 * leaves the pre-layer state as before.
 */
const PHONE_LAYER_PRE_STATE_KEY = 'station.phoneLayer.preLayerDock.v1';

interface PhoneLayerPreState {
  visible: boolean;
  maximized: boolean;
  dockMemory: boolean;
}

interface StoredPhoneLayerPreState extends PhoneLayerPreState {
  /** The `registerDialogHistory` id of the layer's live entry. */
  entry: string;
  /** The pane the layer shows, for the reload's exact restore. */
  surfaceId?: string;
}

function takePhoneLayerPreState(): StoredPhoneLayerPreState | null {
  try {
    const raw = window.sessionStorage.getItem(PHONE_LAYER_PRE_STATE_KEY);
    if (raw === null) return null;
    window.sessionStorage.removeItem(PHONE_LAYER_PRE_STATE_KEY);
    // Keyed to the layer's live history entry, exactly: only a load ON that
    // entry (a reload with the layer open) is the layer's. Any other load
    // finds a stale record — a tab that unloaded mid-layer and navigated
    // since — and the URL it was given stands.
    const state: unknown = window.history.state;
    const marker =
      state !== null && typeof state === 'object'
        ? (state as Record<string, unknown>)[DIALOG_HISTORY_KEY]
        : undefined;
    const value = JSON.parse(raw) as Partial<StoredPhoneLayerPreState>;
    if (typeof marker !== 'string' || marker !== value.entry) return null;
    return typeof value.visible === 'boolean' &&
      typeof value.maximized === 'boolean' &&
      typeof value.dockMemory === 'boolean'
      ? {
          visible: value.visible,
          maximized: value.maximized,
          dockMemory: value.dockMemory,
          entry: marker,
          ...(typeof value.surfaceId === 'string' && value.surfaceId.length > 0
            ? { surfaceId: value.surfaceId }
            : {}),
        }
      : null;
  } catch {
    return null;
  }
}

function writePhoneLayerPreState(state: StoredPhoneLayerPreState | null) {
  try {
    if (state)
      window.sessionStorage.setItem(
        PHONE_LAYER_PRE_STATE_KEY,
        JSON.stringify(state),
      );
    else window.sessionStorage.removeItem(PHONE_LAYER_PRE_STATE_KEY);
  } catch {
    // Storage unavailable: a reload with a layer open keeps the URL's state,
    // the behaviour before G1.
  }
}

/**
 * The prefix of the layer's `registerDialogHistory` ids
 * (`<prefix>:<load>-<n>`). `<load>` is a per-page-load nonce: a reload keeps
 * the entries (and their markers) an earlier load pushed while its counter
 * starts again, so without it the first layer after a reload could get the
 * very id of the entry it opens on — and `dialog-history` would read Back as
 * "still on my entry" and not close it.
 */
const PHONE_LAYER_HISTORY_ID = 'phone-pane-layer';
const PHONE_LAYER_LOAD_NONCE = Math.random().toString(36).slice(2, 10);

const RegionModelContext = createContext<RegionModelValue | null>(null);

/**
 * `main` is the route outlet at `/` and nowhere else (`App.tsx`): a surface
 * placed there is only on screen at `/`. The model is the one place that
 * knows a placement landed in `main`, so it is the model that navigates —
 * after the state write, through the same store call `useShowSurface` makes.
 * On any other route the routed view renders and `main`'s occupant is kept,
 * not cleared, so coming back to `/` shows what was placed (#928 C2a).
 */
function navigateToMainOutlet() {
  if (window.location.pathname !== '/') navigationStore.navigate('/');
}

/** `main`'s occupant by name; an empty `main` is Home's. */
function mainPage(arrangement: RegionArrangement): string {
  return arrangement.main.occupant ?? 'home';
}

/**
 * A page landed in `main`. From another route that is a navigation to `/`,
 * one entry as before. AT `/` a different page gets an entry of its own, so
 * Back returns to the page it replaced (#2986): the entry being left keeps
 * the stamp of what it showed, and the store pushes a same-URL entry — a real
 * navigation entry with its own index, so a guarded traversal across it
 * restores to the right place — which is then stamped with the new page.
 */
function enterMainOutlet(previous: string, next: string) {
  // A surface deep link being adopted (`/?surface=…`) is its own entry: the
  // adoption clears the command from the LIVE entry afterwards, so a pushed
  // entry would leave the command on the one beneath, and Back onto that
  // would run it again.
  const adoptingLink =
    parseSurfaceDeepLink(new URLSearchParams(window.location.search)) !== null;
  if (window.location.pathname === '/' && previous !== next && !adoptingLink) {
    stampMainPage(previous);
    navigationStore.navigate('/');
    stampMainPage(next);
    return;
  }
  navigateToMainOutlet();
}

/**
 * A page opened in `main` has to be SEEN, on every device: a maximized dock
 * hides the route outlet — the whole viewport on a phone
 * (`isMobileDockFullscreenState`), and on a desktop a maximized side region
 * hides `.main-content` while a maximized bottom region takes its row
 * (index.css). The dock is restored, not closed — it stays where the reader
 * left it, beside or below the page.
 */
function restoreMaximizedDocks(arrangement: RegionArrangement): {
  arrangement: RegionArrangement;
  restored: boolean;
} {
  let next = arrangement;
  for (const id of DOCK_REGION_IDS)
    if (next[id].maximized) next = updateRegion(next, id, { maximized: false });
  return { arrangement: next, restored: next !== arrangement };
}

/**
 * Trailing-edge coalescing window for the `regionArrangement` write (#928 D).
 * A drag resolves to one `setRegion` today, but a toggle-and-place burst is
 * several writes in one frame; one record lands per burst, holding the
 * latest state at the moment the timer fires. A `pagehide` flush covers the
 * tab closing inside the window.
 */
const REGION_ARRANGEMENT_PERSIST_DELAY_MS = 150;

/**
 * Where the arrangement starts (#928 D). Precedence, highest first:
 *
 * 1. A URL deep link, for Chat only: `dockSlotPlacement` PLACES Chat there
 *    (`placeSurface`: joining the panes the region holds, selected, since
 *    #2046 2a — nothing is displaced from a dock region any more), and
 *    `dock=open` shows it. Both are Chat's links, so when either CHANGES
 *    the record — places or shows Chat — Chat's tab is selected in the
 *    region it acts on (2a review); a param that merely remembers what the
 *    record holds, the reload case, leaves the record's selection alone.
 *    Read from the URL itself, not from navigation's blended `dockMode`,
 *    which falls back to the device setting.
 * 2. The `regionArrangement` record: every surface's placement, every size,
 *    every visibility — Chat's included when the URL says nothing. A record
 *    equal to the registry default is one this device has never written and
 *    reads as absent, which is what carries a pre-record device's dock
 *    position through the upgrade (its only state is the legacy keys).
 * 3. The legacy dock seed (`chatDockHeight`/`chatDockWidth`, the
 *    `dockSlotPlacement` device setting, navigation's `dock`), which is all
 *    an older device has. Only this path reads the legacy size keys; a record
 *    keeps its own sizes.
 *
 * Maximize follows the same order (#928 slice iii): the URL's `maximize=true`
 * is a Chat deep-link fact and maximizes Chat's region whichever path placed
 * it — with Chat's tab selected there when the maximize is the URL's doing,
 * since a maximized region showing another pane is not what the link named;
 * otherwise nothing is maximized at mount. The record carries no maximize: a
 * maximize belongs to the page where it was made, and a fresh load is another
 * page, so the writer stores none and the parser reads none, including the
 * `true` an earlier build stored (`toRegionArrangementRecord`); the legacy
 * seed carries none of its own (navigation's flag IS the URL param).
 *
 * A mount is not a write: nothing here reaches navigation or device settings.
 * A record and legacy keys that disagree are reconciled by the mirror on the
 * next user change (see `mirroredRegionsRef` and `seenNavigationRef`).
 */
function initialRegionArrangement(
  settings: DeviceSettings,
  dockMode: DockRegionId,
  isDockOpen: boolean,
  isDockMaximized: boolean,
): RegionArrangement {
  // Neither the record nor the legacy seed carries a maximize (the record's
  // parser never reads one), so every region starts at its normal size and
  // only this page's own `maximize=true` maximizes.
  const arrangement = initialRegionPlacement(settings, dockMode, isDockOpen);
  if (!isDockMaximized) return arrangement;
  const chatAt = chatRegion(arrangement);
  if (!chatAt) return arrangement;
  // `updateRegion` holds the invariants: a hidden Chat stays restored even
  // if a hand-typed URL says `maximize=true` without `dock=open`. The
  // maximize is Chat's link, so Chat's tab is what it maximizes (see
  // `initialRegionPlacement`).
  const maximized = updateRegion(arrangement, chatAt, { maximized: true });
  return maximized === arrangement
    ? arrangement
    : selectRegionPane(maximized, chatAt, 'chat');
}

function initialRegionPlacement(
  settings: DeviceSettings,
  dockMode: DockRegionId,
  isDockOpen: boolean,
): RegionArrangement {
  const stored = parseRegionArrangementRecord(settings.regionArrangement);
  if (
    !stored ||
    isDefaultRegionArrangementRecord(toRegionArrangementRecord(stored))
  ) {
    return seedRegionArrangementFromDock(settings, dockMode, isDockOpen);
  }
  const linkedPlacement = normalizeDockMode(
    new URLSearchParams(window.location.search).get('dockSlotPlacement'),
  );
  const chatAt = chatRegion(stored);
  // `isDockOpen` is a URL fact (`dock=open`; navigation-store.ts), so an
  // absent param defers to the record's own visibility for Chat.
  const chatVisible = isDockOpen || (chatAt ? stored[chatAt].visible : false);
  // The URL's Chat params persist across reloads (`setDockMode` and
  // `setDockState` write them), so at load they are usually the URL
  // REMEMBERING what the record already holds. Only a param that changes
  // Chat's placement or visibility is acting as a link — and a link names
  // Chat, so Chat's tab is what it shows (#2046 2b, 2a review); a param that
  // changes nothing leaves the record's selection, which is the user's last
  // tab choice, alone. A placement naming the region Chat is already in is
  // therefore not re-placed (`placeSurface` would select it), only shown.
  let next = stored;
  if (linkedPlacement && chatAt !== linkedPlacement) {
    next = placeSurfaceInArrangement(
      stored,
      'chat',
      linkedPlacement,
      chatVisible,
    );
  } else if (isDockOpen) {
    next = chatAt
      ? updateRegion(stored, chatAt, { visible: true })
      : placeSurfaceInArrangement(stored, 'chat', dockMode, true);
  }
  if (next === stored) return stored;
  const placed = chatRegion(next);
  return placed ? selectRegionPane(next, placed, 'chat') : next;
}

function recordOf(value: unknown): RegionArrangementRecord | null {
  const parsed = parseRegionArrangementRecord(value);
  return parsed ? toRegionArrangementRecord(parsed) : null;
}

export function RegionModelProvider({ children }: { children: ReactNode }) {
  const settings = useDeviceSettings();
  useEffect(purgeRetiredActivityStorage, []);
  const {
    isDockOpen,
    isDockMaximized,
    dockMode,
    pathname,
    surfaceIntent,
    setDockMode,
    setDockState,
    updateParams,
  } = useNavigation();
  const available = availablePlacements(useDockSlotDevice());
  const bottomOnly = dockFoldsToOneRegion(available);
  // Phone-sized, not merely folded: a phone layer maximizes its region so the
  // pane reads full screen; a wide coarse device keeps the region's size.
  const isMobile = useIsMobile();
  const { setDeviceSetting } = useDeviceSettingsActions();
  // A reload that happened with a phone layer open (gap G1): the URL's
  // Chat params are the layer's, so the load starts from the pre-layer ones
  // and the mount effect below writes them back to navigation.
  const [reloadedOverLayer] = useState(takePhoneLayerPreState);
  const [regions, setRegions] = useState<RegionArrangement>(() => {
    const arrangement = initialRegionArrangement(
      settings,
      dockMode,
      reloadedOverLayer ? reloadedOverLayer.visible : isDockOpen,
      reloadedOverLayer ? reloadedOverLayer.maximized : isDockMaximized,
    );
    // Keep the Devices tab available without starting its tool on a plain
    // Home launch. An explicit navigation intent still opens its surface.
    return pathname === '/' &&
      !isDockOpen &&
      !surfaceIntent &&
      arrangement.right.occupant === 'device'
      ? updateRegion(arrangement, 'right', { visible: false })
      : arrangement;
  });
  const [lastShownRegion, setLastShownRegion] = useState<RegionId | null>(
    () => chatRegion(regions) ?? null,
  );
  const lastShownRegionRef = useRef(lastShownRegion);
  lastShownRegionRef.current = lastShownRegion;
  const [surfaceIntents, setSurfaceIntents] = useState<SurfaceIntents>({});
  const [canRenderRegionSurfaces, setCanRenderRegionSurfaces] = useState(false);
  // A command can outlive the route that issued it (a dirty pane's guard).
  // Read the live registrations even when the caller retained an old model.
  const hosts = useRef(new Set<{ mode: RegionHost }>());
  const canOpen = useCallback((surfaceId: string, layer: boolean) => {
    for (const host of hosts.current) {
      if (host.mode === 'ambient') return true;
      if (surfaceId !== 'chat' && (layer || host.mode === 'panels'))
        return true;
    }
    return false;
  }, []);
  const surfaceIntentTokenRef = useRef(0);
  const adoptedIntentKeyRef = useRef<string | null>(null);
  // The phone layer (`openPhonePaneLayer`). A ref beside the state for the
  // same reason `regionsRef` is: opens and restores read the latest value
  // inside one event, before React re-renders.
  const [phoneLayer, setPhoneLayerState] = useState<PhonePaneLayer | null>(
    null,
  );
  const phoneLayerRef = useRef<PhonePaneLayer | null>(null);
  const layerDockMemoryRef = useRef(false);
  // Set by a layer's restore, applied at the end of the mirror effect.
  const pendingDockMemoryRef = useRef<boolean | null>(null);
  // Whether the open layer maximized its region, so a Back the user cancels
  // can put the layer back exactly as it was.
  const layerMaximizedRef = useRef(false);
  // Bumped per layer and per re-pushed entry: each history entry gets its own
  // id, so the marker `dialog-history` orphans on a Back can never match a
  // LATER layer's live entry and skip it.
  const layerEntryRef = useRef(0);
  // The live entry's unregister. A layer's first entry is registered by the
  // effect below; a Back's reinstatement registers the next one
  // SYNCHRONOUSLY, inside the popstate that asked (gap G3), so a second Back
  // queued in the same tick lands on it rather than on the page before.
  const layerHistoryRef = useRef<(() => void) | null>(null);
  const leavePhoneLayerByBackRef = useRef<() => void>(() => {});
  // The open layer's pre-layer dock state (gap G1), stored against each
  // entry the layer registers.
  const layerPreStateRef = useRef<PhoneLayerPreState | null>(null);
  // The live entry's id, so a replaced pane can be re-recorded against it.
  const layerEntryIdRef = useRef<string | null>(null);
  // A reload with a layer open is still ON that layer's entry: the restored
  // layer adopts it rather than pushing a second one.
  const reloadLayerEntryRef = useRef<string | null>(
    reloadedOverLayer?.surfaceId ? reloadedOverLayer.entry : null,
  );
  const registerLayerEntry = useCallback(() => {
    const adopted = reloadLayerEntryRef.current;
    reloadLayerEntryRef.current = null;
    const entry =
      adopted ??
      `${PHONE_LAYER_HISTORY_ID}:${PHONE_LAYER_LOAD_NONCE}-${layerEntryRef.current}`;
    layerEntryIdRef.current = entry;
    layerHistoryRef.current = registerDialogHistory(
      entry,
      () => leavePhoneLayerByBackRef.current(),
      null,
      { adoptLiveEntry: adopted !== null },
    );
    if (layerPreStateRef.current)
      writePhoneLayerPreState({
        ...layerPreStateRef.current,
        entry,
        ...(phoneLayerRef.current
          ? { surfaceId: phoneLayerRef.current.surfaceId }
          : {}),
      });
  }, []);
  // `toggleSurface` is declared above the layer's exits; it reaches the
  // current one through this.
  const closePhoneLayerRef = useRef<() => void>(() => {});
  // The layer's restore, for `openSurfaceInRegion`'s page open of the pane
  // the layer shows (declared above the restore, like the ref above).
  const restorePhoneLayerRef = useRef<() => void>(() => {});
  // The dock region a surface was taken from when it was opened as the
  // `main` page, keyed by surface. Transient like the phone layer's origin:
  // it is not part of the persisted arrangement record, so a reload returns
  // the chord to the surface's `defaultRegion`.
  const mainOriginRef = useRef(new Map<string, DockRegionId>());
  // The Back an unsaved-changes guard is deciding, if any
  // (`leavePhoneLayerByBack`). While set, the layer is reinstated and neither
  // navigation's inbound sync nor the dismissal effect may act on it.
  const layerBackDecisionRef = useRef<object | null>(null);
  const setPhoneLayer = useCallback((layer: PhonePaneLayer | null) => {
    phoneLayerRef.current = layer;
    // Whatever ends a layer ends any Back decision about it. A guard that
    // never answers (its component unmounted with the prompt up) would
    // otherwise leave the decision set for the session, and navigation's
    // inbound sync and the dismissal effect both stand down while it is.
    if (!layer) {
      layerBackDecisionRef.current = null;
      layerPreStateRef.current = null;
      layerEntryIdRef.current = null;
      writePhoneLayerPreState(null);
    } else if (layerPreStateRef.current && layerEntryIdRef.current) {
      // Another pane replaced the layer's: a reload must restore that one.
      writePhoneLayerPreState({
        ...layerPreStateRef.current,
        entry: layerEntryIdRef.current,
        surfaceId: layer.surfaceId,
      });
    }
    setPhoneLayerState(layer);
  }, []);
  const regionsRef = useRef(regions);
  const mirroredRegionsRef = useRef(regions);
  regionsRef.current = regions;
  // The record this provider last wrote or adopted. Seeded from the mount
  // state rather than from storage, so a mount is never itself a write: what
  // the URL did to Chat at load stays a navigation fact, and a device whose
  // record equals the default keeps holding the default until the user
  // changes something.
  const persistedRecordRef = useRef<RegionArrangementRecord | null>(null);
  if (persistedRecordRef.current === null)
    persistedRecordRef.current = toRegionArrangementRecord(regions);
  // The stored record as last seen, canonicalized (null when unparseable).
  // Compared by CONTENT, not identity: the store re-materializes every value
  // from JSON on any setting's write, so an unrelated write hands this
  // provider an equal record under a new reference.
  const seenStoredRecordRef = useRef<
    RegionArrangementRecord | null | undefined
  >(undefined);
  if (seenStoredRecordRef.current === undefined)
    seenStoredRecordRef.current = recordOf(settings.regionArrangement);
  // Navigation as last acted on. The legacy-sync effect below runs on the
  // dependency change React reports, and a MOUNT is one of those; only a
  // change since this snapshot is an inbound navigation event. Without it, a
  // record whose Chat placement disagrees with the legacy keys would be
  // "corrected" at mount — and `setDockMode` would write the device setting
  // before the user touched anything.
  const seenNavigationRef = useRef({ dockMode, isDockOpen, isDockMaximized });

  const readRegions = useCallback(() => regionsRef.current, []);

  const setRegion = useCallback((id: RegionId, patch: Partial<RegionState>) => {
    const next = updateRegion(regionsRef.current, id, patch);
    if (next === regionsRef.current) return;
    if (
      patch.visible === false &&
      regionsRef.current[id].visible &&
      regionsRef.current[id].occupant === 'device' &&
      !next[id].visible
    )
      promoteClosedDevicePane();
    regionsRef.current = next;
    if (patch.visible === true) setLastShownRegion(id);
    setRegions(next);
  }, []);

  /**
   * Apply an arrangement a reveal or open produced: the fold's last shown
   * region follows it, and a landing in `main` navigates to the outlet.
   */
  const commit = useCallback(
    (arrangement: RegionArrangement, region: RegionId) => {
      const previousPage = mainPage(regionsRef.current);
      // Without the restore the Activity or Home row would change `main`
      // behind a maximized dock and nothing on screen would move.
      const { arrangement: next, restored } =
        region === 'main'
          ? restoreMaximizedDocks(arrangement)
          : { arrangement, restored: false };
      // That restore is the system's, not the reader's: navigation's
      // maximize MEMORY (`lastDockMaximized`, what `focusSession` reopens
      // Chat with) is put back after the mirror writes the restore, the same
      // way a phone layer's exit does. A layer restore that already queued
      // its own memory keeps it.
      if (restored && pendingDockMemoryRef.current === null)
        pendingDockMemoryRef.current = navigationStore.lastDockMaximized;
      regionsRef.current = next;
      setLastShownRegion(region);
      setRegions(next);
      if (region === 'main') enterMainOutlet(previousPage, mainPage(next));
    },
    [],
  );

  const placeSurface = useCallback((surfaceId: string, regionId: RegionId) => {
    // A refused placement (the surface does not declare this region) must not
    // navigate either: nothing was placed, so there is nothing to go and see.
    if (!surfaceMayOccupy(surfaceId, regionId)) return;
    // An explicit placement is the user's own: any dock region remembered
    // for a `main` page return is superseded by it.
    mainOriginRef.current.delete(surfaceId);
    const previousPage = mainPage(regionsRef.current);
    let next = placeSurfaceInArrangement(
      regionsRef.current,
      surfaceId,
      regionId,
    );
    // A tab's Move to Main and the Layout picker land here, not in `commit`:
    // the moved pane is as hidden behind a maximized dock as an opened page
    // would be (#2988), and the reader's maximize memory is kept the same way.
    if (regionId === 'main') {
      const shown = restoreMaximizedDocks(next);
      next = shown.arrangement;
      if (shown.restored && pendingDockMemoryRef.current === null)
        pendingDockMemoryRef.current = navigationStore.lastDockMaximized;
    }
    if (next !== regionsRef.current) {
      regionsRef.current = next;
      setLastShownRegion(regionId);
      setRegions(next);
    }
    if (regionId === 'main') enterMainOutlet(previousPage, mainPage(next));
  }, []);

  // Back and Forward over `/` entries (#2986): a traversal onto an entry
  // stamped with the page `main` showed puts that page back. No entry is
  // written here: the traversal already chose one.
  //
  // Three traversals are not that. The store's own notifications dispatch a
  // bare `popstate` (no state). A guarded traversal lands first on an entry
  // the reader has not been admitted to and is travelled straight back
  // (`traversalAwaitsGuard`). And a same-URL layer — a dialog's Back marker —
  // copies the state it was pushed on, stamp included, so closing it lands on
  // the entry beneath: the same navigation entry, whose stamp may be older
  // than a change made while the layer was open. That one is brought up to
  // date instead of obeyed. (The store's listener is registered at module
  // load, so it has run by the time this one reads from it.)
  useEffect(() => {
    const restoreMainPage = (event: PopStateEvent) => {
      if (event.state === null || navigationStore.traversalAwaitsGuard) return;
      const page = mainPageOf(event.state);
      if (!page || window.location.pathname !== '/') return;
      const current = regionsRef.current;
      if (
        navigationEntryIndex(event.state) ===
        navigationStore.traversalDepartedIndex
      ) {
        stampMainPage(mainPage(current));
        return;
      }
      if (mainPage(current) === page || !surfaceMayOccupy(page, 'main')) return;
      const next = placeSurfaceInArrangement(current, page, 'main');
      if (next === current) return;
      regionsRef.current = next;
      setLastShownRegion('main');
      setRegions(next);
    };
    window.addEventListener('popstate', restoreMainPage);
    return () => window.removeEventListener('popstate', restoreMainPage);
  }, []);

  // Keep the live `/` entry's stamp true. A change of occupant that is not a
  // page open (the chord returning Activity to its dock, a tab moved out of
  // `main`) rewrites it — which includes the mount: after a reload the
  // arrangement is what is on screen, and the entry says so. Arriving at `/`
  // on an entry that has no stamp — the first load, a link — gives it one;
  // an arrival on a stamped entry is the traversal's above, which may not
  // have applied it yet.
  const currentMainPage = mainPage(regions);
  const atMainOutlet = pathname === '/';
  // biome-ignore lint/correctness/useExhaustiveDependencies: arriving at `/` stamps only an entry that has no stamp; the occupant effect below owns changes.
  useEffect(() => {
    if (atMainOutlet && mainPageOf(window.history.state) === undefined)
      stampMainPage(currentMainPage);
  }, [atMainOutlet]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of occupant restamps; arriving at `/` is the effect above.
  useEffect(() => {
    if (atMainOutlet) stampMainPage(currentMainPage);
  }, [currentMainPage]);

  const selectPane = useCallback((regionId: RegionId, surfaceId: string) => {
    const next = selectRegionPane(regionsRef.current, regionId, surfaceId);
    if (next === regionsRef.current) return;
    regionsRef.current = next;
    setRegions(next);
  }, []);

  const removePane = useCallback(
    (regionId: RegionId, surfaceId: string): boolean => {
      const next = removeRegionPane(regionsRef.current, regionId, surfaceId);
      if (next === regionsRef.current) return false;
      regionsRef.current = next;
      setRegions(next);
      return true;
    },
    [],
  );

  const moveRegionPanes = useCallback(
    (from: DockRegionId, to: DockRegionId) => {
      const next = moveRegionPanesInArrangement(regionsRef.current, from, to);
      if (next === regionsRef.current) return;
      regionsRef.current = next;
      setLastShownRegion(to);
      setRegions(next);
    },
    [],
  );

  // Where an open lands, decided once: `openSurfaceInRegion` runs
  // the plan, and `previewOpenSurfaceInRegion` returns it without committing,
  // so a caller that asks the guards of what an open will take off screen
  // asks about the arrangement the open will actually commit — the phone
  // layer's fold included — rather than a landing it guessed. Reads the
  // model's refs; writes none of them.
  const planPlacement = useCallback(
    (
      current: RegionArrangement,
      surfaceId: string,
      options: OpenInRegionOptions,
    ): OpenSurfacePlan => {
      const surface = resolveRegionSurface(surfaceId);
      if (!surface) return { kind: 'refused', reason: 'no-surface' };
      if (options.placement === 'split')
        return { kind: 'refused', reason: 'unsupported-placement' };
      const target = options.region;
      const held = occupiedRegion(current, surfaceId);
      // The phone layer: on a bottom-only device, a pane opened with no
      // explicit region — or with a side region the fold does not offer,
      // which used to be refused `region-unavailable` — opens OVER Chat, as
      // a selected tab of Chat's region, with a history entry so Back
      // returns to the conversation. `main` keeps its own rule (a Home
      // reveal, a pane the user put in the primary area), and so does an
      // explicit `bottom`: that is the user placing a pane (#2158), not
      // looking at one.
      const overChat =
        bottomOnly &&
        held !== 'main' &&
        (target === undefined
          ? surface.defaultRegion !== 'main' || held !== undefined
          : isDockRegion(target) &&
            !(available as readonly RegionId[]).includes(target));
      if (overChat) {
        const opened = openPhonePaneLayer(current, surfaceId, {
          lastShownRegion: lastShownRegionRef.current,
          maximize: isMobile,
          layer: phoneLayerRef.current,
        });
        if (opened)
          return {
            kind: 'layer',
            arrangement: opened.arrangement,
            layer: opened.layer,
            existing: held !== undefined,
          };
      }
      // Already open somewhere, and not asked to go elsewhere: reveal it
      // there (region shown, tab selected) rather than opening a second time.
      if (
        held !== undefined &&
        options.focusExisting !== false &&
        (target === undefined || target === held)
      ) {
        const shown = bottomOnly
          ? showSurfaceAlone(current, surfaceId, held)
          : revealSurface(current, surfaceId, held);
        return {
          kind: 'commit',
          arrangement: shown.arrangement,
          region: shown.region,
          existing: true,
          mainOrigin: 'keep',
        };
      }
      if (target !== undefined) {
        if (!surfaceMayOccupy(surfaceId, target))
          return { kind: 'refused', reason: 'refused' };
        if (
          isDockRegion(target) &&
          !(available as readonly RegionId[]).includes(target)
        )
          return { kind: 'refused', reason: 'region-unavailable' };
        let next = placeSurfaceInArrangement(current, surfaceId, target);
        if (bottomOnly && isDockRegion(target))
          for (const id of DOCK_REGION_IDS)
            if (id !== target)
              next = updateRegion(next, id, { visible: false });
        return {
          kind: 'commit',
          arrangement: next,
          region: target,
          existing: false,
          // A page taken from a dock region remembers that region, so the
          // chord's return (`toggleSurface`'s `main` case) goes back to where
          // the user had docked it rather than to `defaultRegion`.
          mainOrigin:
            target === 'main' && held && isDockRegion(held) ? held : 'forget',
        };
      }
      // No target: the surface's own rule — its region if it has one, else
      // its default (the first free dock region when that is taken); on a
      // bottom-only device the revealed region becomes the only visible one.
      // An UNPLACED surface that was last taken from a dock region into the
      // `main` page (and then displaced by Home) goes back to that region
      // when this device offers it — the chord's show and a later reveal
      // honour the user's placement like the chord's direct return does.
      const remembered =
        held === undefined ? mainOriginRef.current.get(surfaceId) : undefined;
      const preferred =
        remembered && (available as readonly RegionId[]).includes(remembered)
          ? remembered
          : surface.defaultRegion;
      const shown = bottomOnly
        ? showSurfaceAlone(current, surfaceId, preferred)
        : revealSurface(current, surfaceId, preferred);
      return {
        kind: 'commit',
        arrangement: shown.arrangement,
        region: shown.region,
        existing: held !== undefined,
        mainOrigin: 'forget',
      };
    },
    [available, bottomOnly, isMobile],
  );

  const planOpenSurfaceInRegion = useCallback(
    (
      current: RegionArrangement,
      surfaceId: string,
      options: OpenInRegionOptions,
    ): OpenSurfacePlan => {
      const plan = planPlacement(current, surfaceId, options);
      // main has its own route outlet. A dock open needs a mounted host
      // that will actually render this kind of placement.
      if (
        plan.kind === 'refused' ||
        (plan.kind === 'commit' && plan.region === 'main')
      )
        return plan;
      return canOpen(surfaceId, plan.kind === 'layer')
        ? plan
        : { kind: 'refused', reason: 'region-unavailable' };
    },
    [canOpen, planPlacement],
  );

  const openSurfaceInRegion = useCallback(
    (
      surfaceId: string,
      options: OpenInRegionOptions = {},
    ): OpenInRegionOutcome => {
      // Opening as the page a pane the phone layer is showing over Chat ends
      // that layer first, through its own restore (the pane goes back to
      // where the layer found it, Chat's region to its pre-layer state), so
      // the page placement below starts from the arrangement the reader had
      // before the layer — and the layer's history entry goes with it.
      //
      // It does not ask the layer pane's unsaved-changes guards (Back and
      // "‹ Chat" do): it runs only when the pane being opened as the page IS
      // the layer's pane, and a pane that can be both a phone layer and a
      // `main` page (Activity) registers no guard — the move remounts it
      // either way. A guarded surface that declares `main` would need to
      // route this through `closePhoneLayer` instead.
      if (
        resolveRegionSurface(surfaceId) &&
        options.placement !== 'split' &&
        options.region === 'main' &&
        phoneLayerRef.current?.surfaceId === surfaceId
      )
        restorePhoneLayerRef.current();
      const current = regionsRef.current;
      const plan = planOpenSurfaceInRegion(current, surfaceId, options);
      if (plan.kind === 'refused') return { ok: false, reason: plan.reason };
      if (plan.kind === 'layer') {
        // The maximize memory as the layer found it: the layer's own
        // maximize is mirrored into it, and a close from a hidden Chat
        // would otherwise forward that as the memory (see the restore).
        if (!phoneLayerRef.current) {
          layerDockMemoryRef.current = navigationStore.lastDockMaximized;
          layerEntryRef.current += 1;
          const chatAt = chatRegion(current);
          layerPreStateRef.current = {
            visible: chatAt ? current[chatAt].visible : false,
            maximized: chatAt ? current[chatAt].maximized : false,
            dockMemory: navigationStore.lastDockMaximized,
          };
        }
        layerMaximizedRef.current =
          plan.arrangement[plan.layer.region].maximized;
        commit(plan.arrangement, plan.layer.region);
        setPhoneLayer(plan.layer);
        return {
          ok: true,
          region: plan.layer.region,
          surfaceId,
          existing: plan.existing,
        };
      }
      if (plan.mainOrigin === 'forget') mainOriginRef.current.delete(surfaceId);
      else if (plan.mainOrigin !== 'keep')
        mainOriginRef.current.set(surfaceId, plan.mainOrigin);
      commit(plan.arrangement, plan.region);
      return {
        ok: true,
        region: plan.region,
        surfaceId,
        existing: plan.existing,
      };
    },
    [commit, planOpenSurfaceInRegion, setPhoneLayer],
  );

  const previewOpenSurfaceInRegion = useCallback(
    (
      surfaceId: string,
      options: OpenInRegionOptions = {},
    ): OpenSurfacePreview => {
      // Opening the layer's own pane as the page restores the layer first,
      // an effect a dry run cannot take; no caller that previews opens one.
      if (
        options.region === 'main' &&
        phoneLayerRef.current?.surfaceId === surfaceId
      )
        return { ok: false, reason: 'refused' };
      const plan = planOpenSurfaceInRegion(
        regionsRef.current,
        surfaceId,
        options,
      );
      if (plan.kind === 'refused') return { ok: false, reason: plan.reason };
      return plan.kind === 'layer'
        ? { ok: true, arrangement: plan.arrangement, layer: plan.layer }
        : {
            ok: true,
            arrangement: plan.arrangement,
            layer: phoneLayerRef.current
              ? {
                  region: phoneLayerRef.current.region,
                  surfaceId: phoneLayerRef.current.surfaceId,
                }
              : null,
          };
    },
    [planOpenSurfaceInRegion],
  );

  const replacePane = useCallback(
    (previous: string, next: string): OpenInRegionOutcome => {
      const plan = planReplacePane(
        regionsRef.current,
        previous,
        next,
        canOpen(next, false),
      );
      if (!plan.ok) return plan;
      commit(plan.arrangement, plan.region);
      return {
        ok: true,
        region: plan.region,
        surfaceId: next,
        existing: false,
      };
    },
    [canOpen, commit],
  );

  const previewReplacePane = useCallback(
    (previous: string, next: string): OpenSurfacePreview => {
      const plan = planReplacePane(
        regionsRef.current,
        previous,
        next,
        canOpen(next, false),
      );
      if (!plan.ok) return plan;
      const layer = phoneLayerRef.current;
      return {
        ok: true,
        arrangement: plan.arrangement,
        layer: layer
          ? { region: layer.region, surfaceId: layer.surfaceId }
          : null,
      };
    },
    [canOpen],
  );

  const retainLayerPane = useCallback(
    (surfaceId: string) => {
      const layer = phoneLayerRef.current;
      if (!layer || layer.surfaceId !== surfaceId || !layer.mintedTab) return;
      setPhoneLayer({ ...layer, mintedTab: false, origin: null });
    },
    [setPhoneLayer],
  );

  const showSurface = useCallback(
    (
      surfaceId: string,
      intent?: SurfaceIntent,
      options?: Pick<OpenInRegionOptions, 'region'>,
    ) => {
      const opened = openSurfaceInRegion(
        surfaceId,
        options?.region ? { region: options.region } : undefined,
      );
      // An unregistered id was never a reveal; the intent outbox is left
      // alone for it, as before #2048.
      if (!opened.ok) return;
      if (intent) {
        const token = ++surfaceIntentTokenRef.current;
        // The record is exactly what this caller asked for. It used to
        // inherit `session` from whatever record still stood, which made a
        // focus-only intent re-deliver an older session — the same
        // stale-delivery this fix exists to remove, and no caller mints that
        // shape (`App.tsx` passes no intent at all for a sessionless reveal).
        setSurfaceIntents((current) => ({
          ...current,
          [surfaceId]: { ...intent, token },
        }));
        return;
      }
      // A reveal carrying no session is "show me this surface", never "show
      // me what the last link named". Leaving a standing record here would
      // leave it DELIVERABLE: an intent minted while no placement was
      // mounted survives to the next mount, which this reveal is about to
      // cause. Anything still in the outbox by definition reached nobody, so
      // dropping it cannot undo a delivery already made (#928).
      setSurfaceIntents((current) => withoutSurfaceIntent(current, surfaceId));
    },
    [openSurfaceInRegion],
  );

  useEffect(
    () =>
      subscribeChatTabRequests(() => {
        const chatAt = chatRegion(regionsRef.current);
        if (
          chatAt &&
          regionsRef.current[chatAt].visible &&
          regionsRef.current[chatAt].occupant !== 'chat'
        )
          showSurface('chat');
      }),
    [showSurface],
  );

  const toggleSurface = useCallback(
    (surfaceId: string) => {
      // Resolved, not registry-read: the folded Regions menu renders a
      // Hide/Show row for every pane a region HOLDS, instance-keyed ones
      // included, and a row whose toggle is a no-op would be a control that
      // says it does something it does not.
      const surface = resolveRegionSurface(surfaceId);
      if (!surface) return;
      // "Hide <pane>" for the pane a phone layer is showing is the way back
      // to Chat, not a hide of Chat's region: the toggle rule would hide the
      // whole folded region, Chat with it.
      const layer = phoneLayerRef.current;
      const layerRegion = layer ? regionsRef.current[layer.region] : null;
      if (
        layer?.surfaceId === surfaceId &&
        layerRegion?.visible &&
        layerRegion.occupant === surfaceId
      ) {
        if (surfaceId === 'device') promoteClosedDevicePane();
        closePhoneLayerRef.current();
        return;
      }
      // A `main` page returns to the dock region it was taken from, when
      // this device still offers it; otherwise to its default.
      const remembered = mainOriginRef.current.get(surfaceId);
      const returnRegion =
        remembered &&
        occupiedRegion(regionsRef.current, surfaceId) === 'main' &&
        (available as readonly RegionId[]).includes(remembered)
          ? remembered
          : surface.defaultRegion;
      const toggled = toggleSurfaceInArrangement(
        regionsRef.current,
        surfaceId,
        returnRegion,
        { lastShownRegion, bottomOnly },
      );
      if (toggled.kind === 'arrangement')
        mainOriginRef.current.delete(surfaceId);
      if (toggled.kind === 'none') return;
      if (toggled.kind === 'show') {
        // Showing is `showSurface`'s: it owns the unplaced landing, the
        // coarse show-alone fold and the `main` navigation.
        showSurface(surfaceId);
        return;
      }
      const deviceRegion =
        surfaceId === 'device'
          ? occupiedRegion(regionsRef.current, surfaceId)
          : undefined;
      if (
        deviceRegion &&
        regionsRef.current[deviceRegion].visible &&
        !toggled.arrangement[deviceRegion].visible
      )
        promoteClosedDevicePane();
      regionsRef.current = toggled.arrangement;
      if (toggled.shownRegion) setLastShownRegion(toggled.shownRegion);
      setRegions(toggled.arrangement);
    },
    [available, bottomOnly, lastShownRegion, showSurface],
  );

  const registerRegionSurfaceHost = useCallback(
    (mode: RegionHost = 'ambient') => {
      const host = { mode };
      const registrations = hosts.current;
      const update = () =>
        setCanRenderRegionSurfaces(
          [...registrations].some(({ mode }) => mode !== 'layer'),
        );
      registrations.add(host);
      update();
      return () => {
        registrations.delete(host);
        update();
      };
    },
    [],
  );

  const deliverSurfaceIntent = useCallback(
    (surfaceId: string, intent: SurfaceIntent) => {
      const token = ++surfaceIntentTokenRef.current;
      setSurfaceIntents((current) => ({
        ...current,
        [surfaceId]: { ...intent, token },
      }));
    },
    [],
  );

  const consumeSurfaceIntent = useCallback(
    (surfaceId: string, token: number) => {
      setSurfaceIntents((current) => {
        if (current[surfaceId]?.token !== token) return current;
        return withoutSurfaceIntent(current, surfaceId);
      });
    },
    [],
  );

  // The way back from a phone layer (`restorePhonePaneLayer`): Back's
  // `close`, the "‹ Chat" control (`closePhoneLayer`), and the dismissal
  // effect below.
  const restorePhoneLayer = useCallback(() => {
    const layer = phoneLayerRef.current;
    if (!layer) return;
    setPhoneLayer(null);
    const current = regionsRef.current;
    const next = restorePhonePaneLayer(current, layer);
    // The layer's maximize was mirrored into `lastDockMaximized`, and the
    // way back writes it again whichever exit ran: "‹ Chat" through the
    // mirror's restore write, a hidden Chat through the archive#945 close
    // rule (the maximize a region closes FROM — the layer's own), Back not at
    // all. None of those is the user's. The memory the layer found is put
    // back AFTER the mirror has written (see the end of the mirror effect),
    // so every exit leaves it the same.
    if (next === current) {
      navigationStore.lastDockMaximized = layerDockMemoryRef.current;
      return;
    }
    pendingDockMemoryRef.current = layerDockMemoryRef.current;
    regionsRef.current = next;
    setRegions(next);
  }, [setPhoneLayer]);
  restorePhoneLayerRef.current = restorePhoneLayer;

  // Anything else that takes the layer's pane off screen — "Show Chat" in the
  // folded menu, the tab closed, the region hidden, another tab adopting a
  // record — dismisses the layer: the tab it minted goes, and its history
  // entry is consumed by the registration's cleanup below.
  useEffect(() => {
    const layer = phoneLayerRef.current;
    if (!layer || layer !== phoneLayer || layerBackDecisionRef.current) return;
    const state = regions[layer.region];
    if (state.visible && state.occupant === layer.surfaceId) return;
    restorePhoneLayer();
  }, [phoneLayer, regions, restorePhoneLayer]);

  // The layer is a bottom-only device's (#2549): when the fold opens (a
  // narrow window widened, split view resized) the layer ENDS where it
  // stands (`endPhonePaneLayerInPlace`). A pane the layer moved out of
  // another region goes back there — shown and selected if the reader was
  // looking at it — unless its own unsaved-changes guard is registered
  // (dirty): the move remounts the pane, so a dirty one stays where it is,
  // an ordinary tab of Chat's region (gap G4). The maximize the layer added
  // is undone, and the arrangement that results is the one saved. The
  // history entry goes with the registration.
  useEffect(() => {
    if (bottomOnly) return;
    const layer = phoneLayerRef.current;
    if (!layer) return;
    setPhoneLayer(null);
    const next = endPhonePaneLayerInPlace(regionsRef.current, layer, {
      returnToOrigin: !navigationStore.hasNavigationGuard(layer.surfaceId),
    });
    if (next === regionsRef.current) {
      navigationStore.lastDockMaximized = layerDockMemoryRef.current;
      return;
    }
    pendingDockMemoryRef.current = layerDockMemoryRef.current;
    regionsRef.current = next;
    setRegions(next);
  }, [bottomOnly, setPhoneLayer]);

  // One history entry per layer, not per pane: a replacement keeps the entry
  // (the effect is keyed on whether a layer is open), so one Back returns to
  // Chat however many panes were opened over it. DECLARED BEFORE the mirror
  // effect below on purpose: effects run in declaration order within a
  // commit, so the marker is pushed at the pre-layer URL and the mirror's
  // `?maximize=true` then lands on the marker entry by `replaceState`. Back
  // therefore travels to the entry without it; and on an in-app close the
  // mirror's clearing write lands before `dialog-history`'s deferred cleanup
  // compares URLs, so the entry is travelled back over, not collapsed.
  //
  // Every deliberate exit — Back, "‹ Chat" (`closePhoneLayer`), the folded
  // menu's hide of the layer's pane, a chat-focus intent — asks the
  // unsaved-changes guards first (a pull request review draft is component
  // state; the restore unmounts it). Only the layer pane's own guards are
  // asked (`owner`: the region host scopes each pane's `useUnsavedGuard` to
  // its surface through `UnsavedGuardOwnerContext`), so an unrelated dirty
  // form elsewhere neither prompts nor decides whether the layer closes. Back has already left the entry when it
  // asks; `leavePhoneLayerByBack` keeps the layer as it was while the guard
  // decides.
  const phoneLayerOpen = phoneLayer !== null;
  const leavePhoneLayerByBack = useCallback(() => {
    const layer = phoneLayerRef.current;
    if (!layer) return;
    // One decision at a time: a second Back while the prompt is up starts a
    // new one, and the guard cancels the first (`useUnsavedGuard`), whose
    // answer must then change nothing.
    const decision = {};
    layerBackDecisionRef.current = decision;
    const current = () => layerBackDecisionRef.current === decision;
    let reinstated = false;
    // Back has already left the layer's entry and dropped `?maximize` from
    // the URL. While the guard decides, the layer stays exactly as it was —
    // shown, selected, maximized — under a fresh entry, so the prompt sits
    // over the pane the user sees and a second Back lands on that entry
    // rather than on the page before the layer. The mirror is handed the
    // popped state so it writes the layer's view back onto the new entry;
    // navigation's inbound sync is held off meanwhile (see that effect).
    const reinstate = () => {
      reinstated = true;
      const nav = navigationStore.getSnapshot();
      mirroredRegionsRef.current = updateRegion(
        regionsRef.current,
        layer.region,
        { visible: nav.isDockOpen, maximized: false },
      );
      const next = updateRegion(regionsRef.current, layer.region, {
        visible: true,
        occupant: layer.surfaceId,
        maximized: layerMaximizedRef.current,
      });
      regionsRef.current = next;
      setRegions(next);
      layerHistoryRef.current?.();
      layerEntryRef.current += 1;
      registerLayerEntry();
    };
    navigationStore.runNavigationGuards(
      () => {
        if (!current()) return;
        layerBackDecisionRef.current = null;
        // Discard: the in-app restore; the registration's cleanup travels
        // back over the reinstated entry, if there is one.
        restorePhoneLayer();
      },
      () => {
        if (!current()) return;
        layerBackDecisionRef.current = null;
        if (!reinstated) reinstate();
      },
      // The layer's pane's guards only — not every dirty form in the app.
      { owner: layer.surfaceId },
    );
    if (current() && !reinstated) reinstate();
  }, [registerLayerEntry, restorePhoneLayer]);
  leavePhoneLayerByBackRef.current = leavePhoneLayerByBack;
  const closePhoneLayer = useCallback(
    (
      then?: () => void,
      canClose: () => boolean = () => true,
      options?: {
        skipGuard?: { identity: symbol; owner: string };
        beforeRestore?: () => boolean;
      },
    ) => {
      return new Promise<boolean>((resolve, reject) => {
        // No layer, nothing to leave — and no guard to ask. Chat-focus intents
        // call this on every device (`useDismissPhoneLayer`), so asking with no
        // layer would put a "Discard?" in front of an unrelated dirty form
        // whose answer changes nothing.
        if (!phoneLayerRef.current) {
          let allowed = false;
          try {
            allowed =
              canClose() && (options?.beforeRestore?.() ?? true) && canClose();
          } catch {
            resolve(false);
            return;
          }
          if (!allowed) {
            resolve(false);
            return;
          }
          try {
            then?.();
            resolve(true);
          } catch (error) {
            reject(error);
          }
          return;
        }
        const layer = phoneLayerRef.current;
        let superseded = false;
        const stop = navigationStore.subscribeNavigationGuardOwners((owner) => {
          if (owner === layer.surfaceId) superseded = true;
        });
        navigationStore.runNavigationGuards(
          () => {
            const stillCurrent = () =>
              phoneLayerRef.current === layer && !superseded && canClose();
            try {
              if (
                !stillCurrent() ||
                !(options?.beforeRestore?.() ?? true) ||
                !stillCurrent()
              ) {
                stop();
                resolve(false);
                return;
              }
            } catch {
              stop();
              resolve(false);
              return;
            }
            stop();
            try {
              restorePhoneLayer();
              then?.();
              resolve(true);
            } catch (error) {
              reject(error);
            }
          },
          () => {
            stop();
            resolve(false);
          },
          { owner: layer.surfaceId, skipGuard: options?.skipGuard },
        );
      });
    },
    [restorePhoneLayer],
  );
  closePhoneLayerRef.current = closePhoneLayer;
  useEffect(() => {
    if (!phoneLayerOpen) return;
    registerLayerEntry();
    return () => {
      layerHistoryRef.current?.();
      layerHistoryRef.current = null;
    };
  }, [phoneLayerOpen, registerLayerEntry]);

  const persistRegionArrangement = useCallback(() => {
    // A phone layer is transient: the record is written as if it were not
    // open, so a reload never finds a pane over Chat with no layer (and no
    // tab strip) to take it away again.
    const layer = phoneLayerRef.current;
    const latest = toRegionArrangementRecord(
      layer
        ? restorePhonePaneLayer(regionsRef.current, layer)
        : regionsRef.current,
    );
    if (
      persistedRecordRef.current &&
      regionArrangementRecordsEqual(latest, persistedRecordRef.current)
    )
      return;
    persistedRecordRef.current = latest;
    setDeviceSetting('regionArrangement', latest);
  }, [setDeviceSetting]);

  // Every arrangement write — `setRegion`, `placeSurface`, `showSurface`, the
  // in-place legacy sync below — lands here through `regions`, and one record
  // is written per burst on the trailing edge (#928 D).
  useEffect(() => {
    if (
      persistedRecordRef.current &&
      regionArrangementRecordsEqual(
        toRegionArrangementRecord(regions),
        persistedRecordRef.current,
      )
    )
      return;
    const timer = window.setTimeout(
      persistRegionArrangement,
      REGION_ARRANGEMENT_PERSIST_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [regions, persistRegionArrangement]);

  useEffect(() => {
    window.addEventListener('pagehide', persistRegionArrangement);
    return () =>
      window.removeEventListener('pagehide', persistRegionArrangement);
  }, [persistRegionArrangement]);

  // Cross-tab adoption (#928 D): another tab's write reaches this one through
  // the store's `storage` listener as a new `settings.regionArrangement`.
  // Adoption is a READ. What this path writes: nothing to the record —
  // `persistedRecordRef` is set to the adopted record first, so the persist
  // effect above sees an already-persisted state and stays silent. The Chat
  // mirror effect below MAY fire (`setDockMode`/`setDockState`/the legacy
  // size keys), which is correct: the other tab's Chat placement is now this
  // tab's too, and navigation must say so.
  useEffect(() => {
    const incoming = recordOf(settings.regionArrangement);
    const seen = seenStoredRecordRef.current;
    if (incoming === null) {
      seenStoredRecordRef.current = null;
      return;
    }
    if (seen && regionArrangementRecordsEqual(incoming, seen)) return;
    seenStoredRecordRef.current = incoming;
    // This tab's own write coming back: the store echoes every `set` to its
    // listeners in the same document, and a `storage` event from another tab
    // can carry a record we wrote a moment ago.
    if (
      regionArrangementRecordsEqual(
        incoming,
        toRegionArrangementRecord(regionsRef.current),
      )
    )
      return;
    if (
      persistedRecordRef.current &&
      regionArrangementRecordsEqual(incoming, persistedRecordRef.current)
    )
      return;
    const parsed = parseRegionArrangementRecord(settings.regionArrangement);
    if (!parsed) return;
    // The record carries no maximize, so this tab keeps its own: another
    // tab's maximize or restore is that page's, never this one's. It is kept
    // only while its region still shows something (`updateRegion` drops it
    // for a region the other tab hid or emptied).
    const adopted = DOCK_REGION_IDS.reduce(
      (next, id) =>
        regionsRef.current[id].maximized
          ? updateRegion(next, id, { maximized: true })
          : next,
      parsed,
    );
    persistedRecordRef.current = incoming;
    regionsRef.current = adopted;
    // The other tab may have hidden or emptied the region this tab last
    // showed; the fold then points at the first dock region still showing
    // something, so the next fold/unfold acts on a region that exists.
    setLastShownRegion((previous) => {
      const stillShown =
        previous !== null &&
        adopted[previous].visible &&
        (previous === 'main' || adopted[previous].occupant !== null);
      if (stillShown) return previous;
      return (
        DOCK_REGION_IDS.find(
          (id) => adopted[id].visible && adopted[id].occupant !== null,
        ) ?? previous
      );
    });
    setRegions(adopted);
  }, [settings.regionArrangement]);

  useEffect(() => {
    const previous = mirroredRegionsRef.current;
    const diff = dockMirrorDiff(previous, regions);
    const placement = diff.placement;
    if (placement) setDockMode(placement);
    // Chat's maximize is the region's (#928 slice iii); navigation's
    // `maximize` param and `lastDockMaximized` are its mirror, written here
    // through the one setter that owns both. A close forwards the maximize
    // the region is closing FROM, so a close from Full keeps the memory
    // (archive#945). A show forwards only a maximize the diff carries (a show
    // that is also a maximize): a hidden region's `maximized` is always false
    // (`updateRegion` clears it with the hide), so forwarding it would set
    // `lastDockMaximized` to false on the very next show and `focusSession`'s
    // `setDockState(true, lastDockMaximized)` would reopen docked (#1563).
    // `setDockState(true, undefined)` leaves the memory alone and does not
    // touch the URL's `maximize` param: every param write that closes the dock
    // clears it (archive#795, station#1613), and a param that arrives without
    // passing a writer (a `?maximize=true` link without `dock=open`) is
    // re-seeded into the region by the inbound effect below, so that Chat
    // opens at Full rather than diverging from the shell. A maximize change
    // navigation already shows — the collapse-on-navigate seam clears the URL
    // param first (`useDockShellChrome.restoreDockToDocked`) precisely so
    // `lastDockMaximized` is left alone (archive#1298) — is not re-written,
    // because `setDockState(open, false)` would overwrite that memory.
    if (diff.visible !== undefined) {
      const previousChat = chatRegion(previous);
      setDockState(
        diff.visible,
        diff.visible
          ? diff.maximized
          : previousChat
            ? previous[previousChat].maximized
            : false,
      );
    } else if (
      diff.maximized !== undefined &&
      diff.maximized !== isDockMaximized
    ) {
      setDockState(true, diff.maximized);
    }
    if (diff.size !== undefined)
      for (const id of DOCK_REGION_IDS) {
        const size = diff.size[id];
        if (size !== undefined)
          setDeviceSetting(
            id === 'bottom' ? 'chatDockHeight' : 'chatDockWidth',
            size,
          );
      }
    mirroredRegionsRef.current = regions;
    if (pendingDockMemoryRef.current !== null) {
      navigationStore.lastDockMaximized = pendingDockMemoryRef.current;
      pendingDockMemoryRef.current = null;
    }
  }, [isDockMaximized, regions, setDeviceSetting, setDockMode, setDockState]);

  // A reload with a layer open (gap G1, `reloadedOverLayer`): the arrangement
  // was seeded from the pre-layer dock state. When the layer's pane still
  // resolves on this bottom-only device, that exact pane is reopened over Chat
  // on the entry the reload landed on (`reloadLayerEntryRef`), so the reader
  // comes back to the child they were reading with Back one press from the
  // pre-layer state; navigation already carries the layer's own dock params,
  // which the mirror keeps. Otherwise navigation is put back in line with the
  // pre-layer state, once — a mount is otherwise not a write.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once for the state taken at mount.
  useEffect(() => {
    if (!reloadedOverLayer) return;
    navigationStore.lastDockMaximized = reloadedOverLayer.dockMemory;
    const surfaceId = reloadedOverLayer.surfaceId;
    if (surfaceId && bottomOnly && resolveRegionSurface(surfaceId))
      openSurfaceInRegion(surfaceId);
    if (phoneLayerRef.current) return;
    reloadLayerEntryRef.current = null;
    setDockState(reloadedOverLayer.visible, reloadedOverLayer.maximized);
    navigationStore.lastDockMaximized = reloadedOverLayer.dockMemory;
  }, []);
  // The provider going away with a layer open (not a reload — a reload runs
  // no cleanup) takes the layer with it, so its pre-layer record goes too.
  useEffect(
    () => () => {
      if (phoneLayerRef.current) writePhoneLayerPreState(null);
    },
    [],
  );

  // Navigation remains an inbound source for deep links and browser history.
  // biome-ignore lint/correctness/useExhaustiveDependencies: device-setting notifications are mirror traffic, not inbound navigation.
  useEffect(() => {
    const seen = seenNavigationRef.current;
    if (
      seen.dockMode === dockMode &&
      seen.isDockOpen === isDockOpen &&
      seen.isDockMaximized === isDockMaximized
    )
      return;
    seenNavigationRef.current = { dockMode, isDockOpen, isDockMaximized };
    // A phone layer's Back is waiting on an unsaved-changes guard: the URL
    // travelled back, but the layer is reinstated until the user answers, so
    // this navigation is not Chat's to act on (`leavePhoneLayerByBack`).
    if (layerBackDecisionRef.current) return;
    const current = regionsRef.current;
    const placement = chatRegion(current);
    let next = current;
    if (
      !(placement === dockMode && current[placement].visible === isDockOpen)
    ) {
      next = syncRegionArrangementFromDock(
        current,
        settings,
        isDockOpen,
        dockMode,
      );
    }
    // Navigation's `maximize` is also inbound (#928 slice iii): a
    // `?maximize=true` link, `focusSession`'s `setDockState(true,
    // lastDockMaximized)` restore and the coding pane's mount all still speak
    // it, and Chat's region is what the shell renders.
    const chatAfterSync = chatRegion(next);
    if (chatAfterSync && next[chatAfterSync].maximized !== isDockMaximized) {
      // A maximize is Chat's: its tab comes to the front of the region it
      // maximizes. A restore leaves the selection alone.
      next = updateRegion(
        next,
        chatAfterSync,
        isDockMaximized
          ? { maximized: true, occupant: 'chat' }
          : { maximized: false },
      );
    }
    if (next === current) return;
    regionsRef.current = next;
    const nextChatRegion = chatRegion(next);
    if (isDockOpen && nextChatRegion) setLastShownRegion(nextChatRegion);
    if (nextChatRegion && nextChatRegion !== dockMode) {
      setDockMode(nextChatRegion);
    }
    // A seed is inbound; marking it mirrored keeps the outbound effect from
    // replaying it as a user write. A conflicting requested region is the
    // exception above: Chat cannot occupy it, so navigation is corrected to
    // the region Chat actually retained (#928).
    mirroredRegionsRef.current = next;
    setRegions(next);
  }, [dockMode, isDockOpen, isDockMaximized]);

  const intentKey = surfaceIntent
    ? JSON.stringify([
        surfaceIntent.surfaceId,
        surfaceIntent.sessionId,
        surfaceIntent.focus,
        surfaceIntent.childId,
        surfaceIntent.childSessionId,
        surfaceIntent.childTitle,
        surfaceIntent.messageAnchor?.direction,
        surfaceIntent.messageAnchor?.requestKey,
      ])
    : null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: the stable string key prevents replaceState reparses from adopting the same intent twice.
  useEffect(() => {
    if (!intentKey || !surfaceIntent) {
      adoptedIntentKeyRef.current = null;
      return;
    }
    if (adoptedIntentKeyRef.current === intentKey) return;
    adoptedIntentKeyRef.current = intentKey;
    if (REGION_SURFACE_REGISTRY.has(surfaceIntent.surfaceId)) {
      // A sessionless link (`activityDeepLink()` with no session mints a bare
      // `/?surface=activity`) must reveal the surface WITHOUT an intent: an
      // intent object mints a token, which the next mounted placement reads as
      // a fresh instruction. Passing none is what makes `showSurface` clear an
      // undelivered record instead. Same shape as App.tsx's `navigateToView`.
      showSurface(
        surfaceIntent.surfaceId,
        surfaceIntent.sessionId
          ? {
              session: surfaceIntent.sessionId,
              focus: surfaceIntent.focus,
              messageAnchor: surfaceIntent.messageAnchor,
              childId: surfaceIntent.childId,
              childSessionId: surfaceIntent.childSessionId,
              childTitle: surfaceIntent.childTitle,
            }
          : undefined,
      );
    }
    if (!isTranscriptChatLinkEntry())
      updateParams(clearSurfaceDeepLinkParams());
  }, [intentKey]);

  // Never offered off a fold, even for the render before the effect above
  // ends the layer: "‹ Chat" is a bottom-only device's control.
  const phoneLayerView = useMemo(
    () =>
      phoneLayer && bottomOnly
        ? { region: phoneLayer.region, surfaceId: phoneLayer.surfaceId }
        : null,
    [bottomOnly, phoneLayer],
  );
  const bottomOnlyRef = useRef(bottomOnly);
  bottomOnlyRef.current = bottomOnly;
  const readPhoneLayer = useCallback(() => {
    const layer = phoneLayerRef.current;
    return layer && bottomOnlyRef.current
      ? { region: layer.region, surfaceId: layer.surfaceId }
      : null;
  }, []);
  const value = useMemo(
    () => ({
      regions,
      readRegions,
      lastShownRegion,
      surfaces: REGION_SURFACE_REGISTRY,
      setRegion,
      placeSurface,
      showSurface,
      openSurfaceInRegion,
      previewOpenSurfaceInRegion,
      replacePane,
      previewReplacePane,
      retainLayerPane,
      selectPane,
      removePane,
      moveRegionPanes,
      toggleSurface,
      surfaceIntents,
      consumeSurfaceIntent,
      deliverSurfaceIntent,
      canRenderRegionSurfaces,
      registerRegionSurfaceHost,
      phoneLayer: phoneLayerView,
      readPhoneLayer,
      closePhoneLayer,
    }),
    [
      regions,
      readRegions,
      lastShownRegion,
      setRegion,
      placeSurface,
      showSurface,
      openSurfaceInRegion,
      previewOpenSurfaceInRegion,
      replacePane,
      previewReplacePane,
      retainLayerPane,
      selectPane,
      removePane,
      moveRegionPanes,
      toggleSurface,
      surfaceIntents,
      consumeSurfaceIntent,
      deliverSurfaceIntent,
      canRenderRegionSurfaces,
      registerRegionSurfaceHost,
      phoneLayerView,
      readPhoneLayer,
      closePhoneLayer,
    ],
  );
  return (
    <RegionModelContext.Provider value={value}>
      {children}
    </RegionModelContext.Provider>
  );
}

const NO_SUSPENDED_SURFACES: readonly string[] = [];

/**
 * The surfaces suspended for the subtree below (`SuspendRegionSurfaces`):
 * rendered by an owner outside the region model, so the shells in that
 * subtree must neither render them nor act as their host.
 */
const SuspendedRegionSurfacesContext = createContext<readonly string[]>(
  NO_SUSPENDED_SURFACES,
);

/**
 * Suspends `surfaces` for every region-model reader below it (#928 coding
 * stack): `RegionShells` wraps its hosts in this while the Coding layout's
 * centre owns Chat, so `RegionPaneHost`, `DockShell`, `useDockShellChrome`
 * and the toolbar all read the arrangement WITHOUT Chat — a region holding
 * only Chat mounts nothing, one holding Chat and Terminal shows Terminal —
 * and nothing there claims Chat's `#chat-dock` or its chords. The provider's
 * own state and the persisted record are untouched; see
 * `withSuspendedSurfaces`.
 */
export function SuspendRegionSurfaces({
  surfaces,
  children,
}: {
  surfaces: readonly string[];
  children: ReactNode;
}) {
  // Nested suspensions add up: the Coding centre's Chat and a source-hidden
  // preview are suspended together, and an inner owner must not un-suspend
  // what an outer one took. The union keeps the outer list's identity when
  // the inner adds nothing, so readers' memo inputs stay stable.
  const outer = useContext(SuspendedRegionSurfacesContext);
  const combined = useMemo(() => {
    const added = surfaces.filter((surface) => !outer.includes(surface));
    if (added.length === 0) return outer;
    return outer.length === 0 ? surfaces : [...outer, ...added];
  }, [outer, surfaces]);
  return (
    <SuspendedRegionSurfacesContext.Provider value={combined}>
      {children}
    </SuspendedRegionSurfacesContext.Provider>
  );
}

/**
 * A region model as seen through the enclosing suspension: `regions` is the
 * suspended read view, and a tab-order write computed from that view puts the
 * suspended panes back where they were (`restoreSuspendedPanes`), so no write
 * made through it can drop a suspended pane from the record. Every other
 * command is the model's own — they are keyed by surface, never derived from
 * the suspended `regions`.
 *
 * Exported for tests that supply their own model to App (the source of the
 * model is replaced; the suspension a reader sees is still this one).
 */
// Also called by AppHomeRoute.test.tsx through a `vi.mock` importOriginal that fallow cannot trace.
// fallow-ignore-next-line unused-export
export function useSuspendedRegionModel<T extends RegionModelValue>(
  model: T | null,
): T | null {
  const suspended = useContext(SuspendedRegionSurfacesContext);
  return useMemo(() => {
    if (!model || suspended.length === 0) return model;
    const setRegion = model.setRegion;
    return {
      ...model,
      regions: withSuspendedSurfaces(model.regions, suspended),
      setRegion: (id: RegionId, patch: Partial<RegionState>) =>
        setRegion(
          id,
          patch.panes === undefined
            ? patch
            : {
                ...patch,
                panes: restoreSuspendedPanes(
                  model.regions[id].panes,
                  patch.panes,
                  suspended,
                ),
              },
        ),
    };
  }, [model, suspended]);
}

export function useRegionModelOptional(): RegionModelValue | null {
  return useSuspendedRegionModel(useContext(RegionModelContext));
}

export function useRegionModel(): RegionModelValue {
  const value = useRegionModelOptional();
  if (!value)
    throw new Error('useRegionModel must be used within RegionModelProvider');
  return value;
}
