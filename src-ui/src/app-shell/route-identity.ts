import type { NavigationView } from '../types';

/**
 * One normalized rule for "is this a different route?", used to key the route
 * entrance and the pending publisher.
 *
 * The rule is: **view type + the primary record it is about + the query-backed
 * tabs that are themselves navigations.** Nothing else. Concretely:
 *
 * - INCLUDED — the record: `agent-edit.slug`, `task.taskId`, `project.slug`,
 *   the three `connections-*-edit` ids, `connections-engine-new.providerId`,
 *   `layout`'s project+layout, `workspace-pane`'s full pane identity,
 *   `project-flow-console`'s run, `not-found.path`.
 *   Going from `/agents/a` to `/agents/b` is a navigation to a different
 *   thing and the entrance replays.
 *
 * - INCLUDED — tabs that ARE routes: `guidance.tab`, `registry.tab`,
 *   `developer.tab`. Each has its own path (`/registry/skills`,
 *   `/developer/telemetry`), its own palette entry, and swaps the whole
 *   surface. Reaching one is a navigation.
 *
 * - EXCLUDED — everything incidental: `agent-edit.initialTab` (the seed for a
 *   tab the editor owns from then on; re-keying on it would remount an editor
 *   mid-edit), `connections-engine-edit.tab` (a route tab inside one engine's
 *   detail; the record and its unsaved settings stay mounted across it),
 *   `guidance.selectedId` (choosing a row in a split pane's list,
 *   not leaving the surface), `guidance.redirectFromAlias` (provenance of how
 *   the URL was reached). A same-route rerender must never replay the
 *   entrance, so anything that changes without the user having navigated
 *   stays out.
 *
 * Previously this was `currentView.type` with two hand-written exceptions, so
 * every record-scoped route above changed without the entrance replaying,
 * while `guidance`'s tab did replay — inconsistent in both directions.
 */
export function routeIdentity(view: NavigationView): string {
  switch (view.type) {
    case 'agent-edit':
      return `agent-edit:${view.slug}`;
    case 'guidance':
      return `guidance:${view.tab ?? 'remembered'}`;
    case 'registry':
      return `registry:${view.tab ?? 'default'}`;
    case 'apps':
      return `apps:${view.tab}`;
    case 'developer':
      return `developer:${view.tab ?? 'default'}`;
    case 'task':
      return `task:${view.taskId}`;
    case 'automation':
      return `automation:${view.name}`;
    case 'board':
      return view.reference.kind === 'task'
        ? `board:task:${view.reference.projectId}:${view.reference.id}`
        : `board:session:${view.reference.id}`;
    case 'connections-model-edit':
      return `connections-model-edit:${view.id}`;
    case 'connections-subscription':
      return `connections-subscription:${view.id}`;
    case 'connections-engine-edit':
      return `connections-engine-edit:${view.id}`;
    case 'connections-tool-edit':
      return `connections-tool-edit:${view.id}`;
    case 'connections-engine-new':
      return `connections-engine-new:${view.providerId}`;
    case 'project':
      return `project:${view.slug}`;
    case 'project-edit':
      return `project-edit:${view.slug}`;
    case 'project-session-board':
      return `project-session-board:${view.slug}`;
    case 'project-flow-console':
      return `project-flow-console:${view.slug}:${view.runId ?? 'all'}`;
    case 'personal-board':
      return `personal-board:${view.boardSlug}`;
    case 'layout':
      return `layout:${view.projectSlug}:${view.layoutSlug}`;
    case 'workspace-pane':
      return `workspace-pane:${view.projectSlug}:${view.layoutSlug ?? 'none'}:${view.descriptorId}:${view.instanceId}`;
    case 'not-found':
      return `not-found:${view.path}`;
    default:
      return view.type;
  }
}

/**
 * The longer-lived visual surface identity. Route boundaries still need the
 * exact `routeIdentity` above for pending/error/entrance correctness; a
 * split pane whose list stays on screen while its detail changes route — a
 * Connections section, Agents — keeps its frame and portal root across those
 * routes. Remounting it there replays the entrance on every row and drops
 * keyboard focus out of the list the reader is arrowing through (#2992).
 */
export function routeSurfaceIdentity(view: NavigationView): string {
  switch (view.type) {
    case 'connections-models':
    case 'connections-model-edit':
    case 'connections-subscription':
      return 'connections-models';
    case 'connections-engines':
    case 'connections-engine-edit':
    case 'connections-engine-new':
      return 'connections-engines';
    case 'connections-tools':
    case 'connections-tool-edit':
      return 'connections-tools';
    case 'agents':
    case 'agent-new':
    case 'agent-edit':
      return 'agents';
    default:
      return routeIdentity(view);
  }
}
