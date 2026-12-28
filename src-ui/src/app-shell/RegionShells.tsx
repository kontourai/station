import type { WorkspacePaneInstance } from '@kontourai/station-contracts/workspace-pane';
import {
  type ComponentType,
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import { ambientChatPaneFailureContext } from '../components/chat-dock/chatPaneFailureContext';
import { LazyBoundary } from '../components/LazyBoundary';
import { SkeletonBlock } from '../components/Skeleton';
import { useRegionModelOptional } from '../contexts/RegionModelContext';
import type { DockShellChrome } from '../hooks/useDockShellChrome';
import { availablePlacements, useDockSlotDevice } from '../hooks/useIsMobile';
import {
  DOCK_REGION_IDS,
  type DockRegionId,
  foldedDockRegion,
  resolveRegionSurface,
} from '../regions/region-model';
import { loadBuiltinChat } from './builtinViewLoaders';
import { usePageOwnsChat } from './chat-placement';
import { ShellSurfaceSuspension } from './ShellSurfaceSuspension';

interface AmbientChatPaneProps {
  instance: WorkspacePaneInstance;
  onRequestAuth: (() => Promise<boolean> | undefined) | undefined;
  shellChrome: DockShellChrome;
}

const loadAmbientChatPane = () =>
  loadBuiltinChat().then(({ renderAmbientChatPane }) => ({
    default: ({ instance, onRequestAuth, shellChrome }: AmbientChatPaneProps) =>
      renderAmbientChatPane(instance, onRequestAuth, shellChrome),
  }));

const loadLegacyChatDock = () =>
  loadBuiltinChat().then(({ ChatDock }) => ({
    default: ChatDock,
  }));

function renderAmbientChatPane(
  instance: WorkspacePaneInstance,
  onRequestAuth: (() => Promise<boolean> | undefined) | undefined,
  shellChrome: DockShellChrome,
) {
  return (
    <AmbientChatPane
      instance={instance}
      onRequestAuth={onRequestAuth}
      shellChrome={shellChrome}
    />
  );
}

/**
 * Chat's loading placeholder, sized as the settled pane is (#5771): the
 * skeleton sits in the dock body's own shell element, which a collapsed dock
 * hides as it hides the settled chat's body, and while it is mounted the
 * region bar holds the height Chat's header gives it (`.chat-pane-loading`
 * in index.css). Either way a scrolled page does not move when Chat arrives.
 */
function ChatPaneLoading() {
  return (
    <div className="dock-slot__body chat-pane-loading">
      <SkeletonBlock count={1} label="Loading Chat" />
    </div>
  );
}

function AmbientChatPane(props: AmbientChatPaneProps) {
  const ChatPane = useMemo(() => lazy(loadAmbientChatPane), []);
  // The pane owner's boundary retains named-conversation recovery for both
  // renderer failures and rejected imports.
  return (
    <Suspense fallback={<ChatPaneLoading />}>
      <ChatPane {...props} />
    </Suspense>
  );
}

/**
 * What `App.tsx` renders at `/` for Home. Home's only placement is `main`,
 * and `main` at `/` is App's route outlet: the pending skeleton, the
 * host-unavailable and error states and the resolved `HomeView` all read
 * App-owned state (the resolved home surface, the retry, the connection
 * names), so App supplies the render and this shell is where the outlet
 * calls it from. It is `null` outside `MainRegionSurface`: nothing else may
 * mount Home.
 */
const HomeShellContext = createContext<(() => ReactNode) | null>(null);

function HomeSurfaceShell(_props: { regionId: 'main' }) {
  const renderHome = useContext(HomeShellContext);
  return renderHome ? renderHome() : null;
}

/**
 * The `main` region's renderers, one per surface that declares `main`
 * (`region-surface-boundary.test.ts` pins the keys to exactly those). Dock
 * regions are not rendered from here since #2045: a dock region renders its
 * occupant as a pane of the region's host (`RegionPaneHost`), and which
 * surfaces have such a pane is `REGION_SURFACE_PANES`. Chat declares no
 * `main` placement, so it has no entry.
 */
export const REGION_SURFACE_SHELLS: ReadonlyMap<
  string,
  ComponentType<{ regionId: 'main' }>
> = new Map<string, ComponentType<{ regionId: 'main' }>>([
  ['home', HomeSurfaceShell],
]);

/**
 * The `main` region's occupant, rendered by the route outlet at `/` (#928
 * C2a). A null occupant is Home: the default arrangement names Home, and a
 * surface leaving `main` for a dock region leaves nothing behind, which the
 * outlet must not render as an empty page. An occupant with no shell (a
 * stale id) also falls back to Home rather than to a blank outlet.
 *
 * `RegionShells` below iterates the dock regions only, so a `main` occupant
 * never gets a `DockShell`; this is its one renderer.
 */
export function MainRegionSurface({
  occupant,
  renderHome,
}: {
  occupant: string | null;
  renderHome: () => ReactNode;
}) {
  const Shell =
    REGION_SURFACE_SHELLS.get(occupant ?? 'home') ?? HomeSurfaceShell;
  return (
    <HomeShellContext.Provider value={renderHome}>
      <Shell regionId="main" />
    </HomeShellContext.Provider>
  );
}

/**
 * Every call returns a NEW promise; the module registry makes the repeat
 * `import()` free. Memoizing it froze the tab on the dock's second mount
 * (kontourai/station#1301: React's `lazy` livelocks on a promise it has
 * already settled), and App.tsx's `showAmbientChatDock` remounts the host on
 * ordinary navigation. The eager region shell warms the host independently
 * of the chat implementation so its chrome can mount first.
 */
const loadRegionPaneHost = () =>
  import('../workspace-panes/RegionPaneHost').then((module) => ({
    default: module.RegionPaneHost,
  }));

void loadRegionPaneHost().catch(() => {
  // The mounted boundary owns import failures and retry.
});

/**
 * One region's host (#2045): `RegionPaneHost` in its own chunk, given Chat's
 * renderer (from `ChatDock.tsx`, where the chat stack lives) and Activity's.
 * `pending={null}`: the dock is a persistent shell affordance and the chunk
 * is pre-warmed, so the boundary resolves without blinking a placeholder in
 * and out.
 */
function DockRegionHost({ regionId }: { regionId: DockRegionId }) {
  return (
    <LazyBoundary
      load={loadRegionPaneHost}
      componentProps={{
        regionId,
        renderChatPane: renderAmbientChatPane,
        chatPaneFailureContext: ambientChatPaneFailureContext,
      }}
      pending={null}
    />
  );
}

/**
 * One `RegionPaneHost` — a `DockShell` around the region's pane-host
 * document — per dock region that has something to show: one holding a pane,
 * or (since #2153) a VISIBLE empty one, which renders its bar over a
 * placeholder and no host document at all (#928, #2045). The host is keyed by
 * its REGION: the document is the region's (`ambient:<region>`), so a
 * surface moving between regions leaves one host and joins another rather
 * than carrying a host with it. A surface occupies at most one region
 * (`placeSurface`, region-model.ts), which is what keeps `#chat-dock` unique
 * and `dock.maximize` singly registered. A source scan in
 * `main-provider-order.test.ts` pins the provider's tag order, and the
 * no-provider branch keeps App-level tests on the legacy mount.
 */
export function RegionShells({
  requestedOnly = false,
}: {
  requestedOnly?: boolean;
} = {}) {
  // The Coding layout's centre renders Chat itself; the region shells then
  // render every OTHER pane where the user put it, and Chat nowhere. App
  // derives the placement at render time from the layout it renders, so the
  // same frame that mounts the centre's Chat drops the dock's. Previews a
  // source change hid are suspended by the same owner
  // (`ShellSurfaceSuspension`).
  const centerOwnsChat = usePageOwnsChat();
  return (
    <ShellSurfaceSuspension>
      <RegionShellHosts
        centerOwnsChat={centerOwnsChat}
        requestedOnly={requestedOnly}
      />
    </ShellSurfaceSuspension>
  );
}

function RegionShellHosts({
  centerOwnsChat,
  requestedOnly,
}: {
  centerOwnsChat: boolean;
  requestedOnly: boolean;
}) {
  const model = useRegionModelOptional();
  const bottomOnly = availablePlacements(useDockSlotDevice()).length === 1;
  // A full-page chat with no ambient panels must not inherit another
  // page's tabs. On a phone its history layer names the requested pane.
  // On a computer remember just the request made while this host is here.
  const [requested, setRequested] = useState<string | null>(null);
  const register = model?.registerRegionSurfaceHost;
  const mode = requestedOnly
    ? bottomOnly
      ? 'layer'
      : setRequested
    : centerOwnsChat
      ? 'panels'
      : 'ambient';
  useLayoutEffect(() => register?.(mode), [register, mode]);
  const only = bottomOnly ? model?.phoneLayer?.surfaceId : requested;
  const showing =
    requestedOnly &&
    only &&
    model &&
    DOCK_REGION_IDS.find(
      (id) => model.regions[id].visible && model.regions[id].occupant === only,
    );
  useLayoutEffect(() => {
    if (requested && (!showing || bottomOnly)) setRequested(null);
  }, [requested, showing, bottomOnly]);
  if (requestedOnly && !showing) return null;
  // The model-less mount IS Chat's dock, so it has nothing to show while the
  // centre owns Chat.
  if (!model)
    return centerOwnsChat ? null : (
      <LazyBoundary
        load={loadLegacyChatDock}
        componentProps={{}}
        pending={null}
      />
    );
  return (
    <>
      {DOCK_REGION_IDS.filter((id) => {
        if (requestedOnly) return id === showing;
        if (!bottomOnly) return true;
        return id === foldedDockRegion(model.regions, model.lastShownRegion);
      }).map((id) => {
        const { occupant, visible } = model.regions[id];
        // An EMPTY region gets a host while it is VISIBLE (#2153): the
        // region's chrome bar over a placeholder that names it ("Nothing in
        // the Right region yet"), so a region the user opened — or emptied
        // by closing its last tab — is somewhere they can see rather than a
        // thing that exists only while something occupies it. A hidden empty
        // region is nothing at all and mounts nothing.
        //
        // Visibility gates ONLY the empty case. A region that holds a pane
        // mounts its host whether or not it is visible, because hidden IS
        // the collapsed bar for an occupied region (D1: `is-collapsed`,
        // `useDockShellChrome`'s `isDockOpen` reads this region's `visible`)
        // — unmounting there would take the bar the chevron collapses to off
        // screen with it.
        //
        // A resolvable occupant gets a host; an id neither the registry nor
        // an instance FAMILY'S SHAPE knows (a fixture, a surface a later
        // slice places at runtime, an id a rolled-back build minted) mounts
        // nothing — the rule the per-occupant shell table applied before
        // #2045. Decided from `resolveRegionSurface` rather than the pane
        // inventory, so the pane contracts stay in the host's chunk;
        // `region-surface-panes.test.ts` pins that every registered surface
        // declaring a dock region HAS a pane, and
        // `region-instance-panes.test.ts` pins that the resolver and the
        // occurrence minter admit exactly the same instance ids, which is
        // what makes "resolvable" sufficient here.
        return (
          occupant === null
            ? visible
            : Boolean(resolveRegionSurface(occupant))
        ) ? (
          <DockRegionHost key={id} regionId={id} />
        ) : null;
      })}
    </>
  );
}
