import type { PageFrameSpec } from '../components/page-frame';
import type { NavigationView } from '../types';
import { CUSTOMIZE_EYEBROW } from './CustomizeShell';
import { APP_DESTINATION_REGISTRY } from './destination-registry';

/**
 * Which frame each route renders inside.
 *
 * This table is the reason the app has one page header instead of eight. It
 * is a `Record` over `NavigationView['type']`, so a route added to the union
 * without a decision here is a TYPE ERROR, not a silently bespoke page — the
 * gap SHELL-17 found in the six-file conformance ratchet, closed at the point
 * where routes are actually declared.
 *
 * `null` is a decision too, and every one is justified below. It means the
 * surface owns its whole viewport and a page header would be wrong, not that
 * nobody got to it.
 *
 * Where a spec omits `title`, the view publishes it with `usePageHeader`
 * because only the view can know it (a project's name, a tab remembered in
 * `sessionStorage`, the signed-in user). The frame still owns where that
 * title sits and how big it is — and `resolvePageFrame` still gives the route
 * a FALLBACK title for the window in which the view has not run yet (a cold
 * lazy chunk), so the header is never a blank line.
 */
/** Split-pane routes: header above, panes below, panes flush to the edges. */
const SPLIT_PANE: PageFrameSpec = { width: 'full', body: 'fill', flush: true };

const FRAMES: Record<NavigationView['type'], PageFrameSpec | null> = {
  // Home is the one intentional hero. Its is a prompt ("What do you want
  // to work on?"), not a page name, and a page header above it would title a
  // question. Documented exception, not an omission.
  home: null,

  agents: {
    width: 'full',
    body: 'flow',
    className: 'page-frame--mobile-inline-actions',
  },
  'agent-new': { width: 'full', body: 'flow' },
  'agent-edit': { width: 'full', body: 'flow' },
  'standing-agents': SPLIT_PANE,

  // archive#4463: a top-level nav page gets
  // NO eyebrow — the prior pattern of an eyebrow restating the title in caps
  // (`GUIDANCE` over **Guidance**, and every top-level entry below before
  // this change) is retired as one of the audit's findings. The word is
  // already the page's own `<h1>`; repeating it one line above named nothing
  // an ancestor and duplicated the title instead.
  guidance: SPLIT_PANE,

  customize: {
    title: 'Customize',
    subtitle: 'The agents you run, what they run on, and what they can reach.',
  },
  // The Providers list and each provider's page are pages of their own.
  'connections-models': { width: 'full', body: 'flow' },
  'connections-model-edit': { width: 'full', body: 'flow' },
  'connections-subscription': { width: 'full', body: 'flow' },
  // Engines is a page of its own, grouped by what can run now; an engine's
  // page sits under it with a way back. Neither keeps a list beside it.
  'connections-engines': { width: 'full', body: 'flow' },
  'connections-engine-edit': { width: 'full', body: 'flow' },
  'connections-engine-new': {
    width: 'narrow',
    body: 'flow',
    title: 'Add engine',
  },
  'connections-tools': { width: 'full', body: 'flow' },
  'connections-tool-edit': { width: 'full', body: 'flow' },
  'connections-knowledge': {
    title: 'Knowledge',
    subtitle: 'What agents can look up',
    width: 'narrow',
  },
  // Hidden for the first release: no door leads here, and the address keeps
  // working for relay invites. Devices and Stations are on the Station page.
  'connections-computers': {
    width: 'full',
    body: 'flow',
    flush: true,
  },
  // The Station page: its own left list beside the section, so the frame
  // takes the page's full width and each section lays itself out.
  station: {
    width: 'full',
    body: 'flow',
  },

  apps: SPLIT_PANE,
  // Each remaining catalogue (skills, tool servers, layouts, kits) is a
  // page of its own, entered from where its kind is used; the view
  // publishes its title ("Browse skills"). This is only the loading word.
  registry: {
    title: 'Browse',
    width: 'full',
    body: 'fill',
  },

  // 'Developer' is not self-referential here — the title is the active tab
  // ('Logs'/'System'/'Telemetry'/'Memory'/'Archive'), so the eyebrow is a
  // real parent, not a restated title. `DeveloperView` republishes it as a
  // link back to `/developer` once it mounts.
  developer: { eyebrow: 'Developer', width: 'full', body: 'fill' },
  schedule: {
    title: 'Automations',
    subtitle: 'Work an agent does on a schedule',
  },
  // One automation's page. The view publishes the name (with its status),
  // the way back and the creation line; the actions travel to the frame's
  // action cell.
  automation: { width: 'full', title: 'Automation' },
  settings: {
    title: 'Settings',
    // #2144: says what the page holds, not which storage tiers it spans —
    // "Station configuration" is a banned noun on this page (the epic's
    // naming rule), and the tiers are each box's own caption to state.
    width: 'narrow',
  },
  appearance: {
    title: 'Appearance',
    width: 'narrow',
  },
  profile: {
    title: 'Profile',
    subtitle: 'Your account, usage, and achievements on this Station',
    width: 'narrow',
  },
  notifications: {
    title: 'Notifications',
    // states the page's model in its own subtitle, and the two regions
    // below are named for exactly these two halves.
    subtitle: 'Things that need you, and what happened',
    width: 'narrow',
  },

  'project-session-board': { width: 'full', body: 'fill' },
  'project-flow-console': { width: 'full', body: 'fill' },

  // archive#4079: the board face is a workspace-like surface (its
  // own grid IS the content), not a management page — same shape as
  // `project`/`layout`/`workspace-pane` below.
  board: null,

  // An editor, not a management page: its header carries the unsaved badge
  // and the Save/Back pair that only exist while you are editing, and a page
  // header above that would be a second title over a surface that already
  // names its subject. It stays on `DetailHeader` deliberately; see
  // docs/design/shell-skeletons.md §2.2.
  'project-edit': null,

  // Tasks use the shared compact workspace header above their room.
  task: { ...SPLIT_PANE, className: 'page-frame--workspace' },

  // The project surfaces below are workspaces, not management pages. Each
  // one's own identity header IS its content (a project's avatar/name/path
  // row, a layout or pane rendering a plugin's
  // viewport edge-to-edge). Framing them would put a second title above a
  // surface that already answers "where am I" — and for panes and layouts,
  // steal viewport from a renderer that was handed the whole area.
  project: null,
  layout: null,
  chats: null,
  // #2062: a Board renders through the SAME layout renderer as a project
  // Layout, so it takes the same answer for the same reason — the renderer is
  // handed the whole area. A different answer here would mean the identical
  // record is framed or unframed depending on who owns it.
  'personal-board': null,
  'workspace-pane': null,

  // Not a page: a route-level overlay that renders its own dialog chrome.
  'project-new': null,

  // The error surface is the whole page here; `ErrorState` already carries a
  // title, a description and the recovery action.
  'not-found': null,
};

/**
 * Fallback titles for the two framed routes the sidebar has no surface for.
 *
 * Every other framed route resolves its fallback from `destination-registry.ts`
 * the SAME `label` the sidebar row and the command palette render, so the
 * word in the header while a chunk loads is by construction the word the user
 * just clicked. These two are reached from inside a project, not from the
 * sidebar, so there is no surface to derive from and the name is recorded
 * here. Both match what the view itself publishes once it mounts.
 */
const UNSURFACED_FALLBACK_TITLES: Partial<
  Record<NavigationView['type'], string>
> = {
  task: 'Task',
  'project-session-board': 'Board',
  'project-flow-console': 'Flow console',
};

/**
 * `FRAMES` with every framed route's fallback title filled in, resolved once
 * at module load.
 *
 * Resolving here rather than per call keeps `resolvePageFrame` returning the
 * same object for the same route — it is called on every render of the shell,
 * and a fresh object each time would defeat every identity comparison
 * downstream of it.
 */
const RESOLVED_FRAMES = ((): Record<
  NavigationView['type'],
  PageFrameSpec | null
> => {
  const resolved = {} as Record<NavigationView['type'], PageFrameSpec | null>;
  for (const [type, spec] of Object.entries(FRAMES) as Array<
    [NavigationView['type'], PageFrameSpec | null]
  >) {
    if (!spec) {
      resolved[type] = spec;
      continue;
    }
    // `getDestinationForView` reads `view.type` and nothing else (it is a lookup
    // in the registry's `managementViewTypes` index), so the type alone is
    // the whole input a fallback title can depend on.
    const destination = APP_DESTINATION_REGISTRY.getDestinationForView({
      type,
    } as NavigationView);
    const title =
      spec.title ?? destination?.label() ?? UNSURFACED_FALLBACK_TITLES[type];
    // A page a Customize item hosts names Customize above its title: on a
    // phone, where the list is hidden, that eyebrow is the way back.
    const eyebrow = destination?.customizeNav
      ? CUSTOMIZE_EYEBROW
      : spec.eyebrow;
    resolved[type] =
      title === spec.title && eyebrow === spec.eyebrow
        ? spec
        : { ...spec, title, eyebrow };
  }
  return resolved;
})();

// Only Devices contributes a Station header action. Keep the ordinary
// single-column header for the overview, including its identity controls.
const STATION_DEVICES_FRAME: PageFrameSpec = {
  ...RESOLVED_FRAMES.station,
  className: 'page-frame--mobile-inline-actions',
};

export function resolvePageFrame(view: NavigationView): PageFrameSpec | null {
  if (view.type === 'station' && view.section === 'devices')
    return STATION_DEVICES_FRAME;
  if (view.type === 'connections-engine-edit' && view.id === 'new')
    return RESOLVED_FRAMES['connections-engine-new'];
  return RESOLVED_FRAMES[view.type];
}
