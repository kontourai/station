/**
 * Canonical fetchers for `/api/me/layouts` — the authenticated caller's own
 * Boards (#2061 for the routes, #2062 for the UI that reads them).
 *
 * A **Board** is a Layout owned by a principal rather than a project
 * (`docs/design/shell-ownership-and-boards.md`, decision D1). The whole
 * authorization model is that there is no owner in any of these URLs: the
 * server resolves the owner from the request's own authentication, so a
 * client cannot address another person's Boards because there is nowhere to
 * write another person into. That is why none of these functions takes a
 * principal, an owner, or a user id — and why a future one must not either.
 *
 * Shaped after `client/projects.ts`'s layout fetchers, which these mirror
 * one-for-one across a different ownership scope.
 */
import type {
  LayoutConfig,
  LayoutMetadata,
  LayoutReadView,
  LayoutSubject,
} from '@kontourai/station-contracts/layout';
import { envelopeError } from './api-error-message';
import type { ClientRequestOptions } from './http';
import { getJson, mutateJson, readJsonBody } from './http';
import { unwrapProjectResponse as unwrapOrThrow } from './project-response';

/** The fields a caller may supply when creating a Board. */
export interface PersonalLayoutCreateInput {
  subject?: LayoutSubject;
  slug: string;
  name: string;
  type?: string;
  icon?: string;
  description?: string;
  config?: Record<string, unknown>;
}

/**
 * The subset a caller may change. The slug is the address, not a field — the
 * server refuses a body that names one, so renaming a Board changes its
 * DISPLAY name and leaves its identity alone.
 */
export type PersonalLayoutUpdateInput = Partial<
  Omit<PersonalLayoutCreateInput, 'slug'>
>;

/** `GET /api/me/layouts` — list the caller's own Boards. */
export async function listPersonalLayouts(
  apiBase: string,
  opts?: ClientRequestOptions,
): Promise<LayoutMetadata[]> {
  const response = await getJson(`${apiBase}/api/me/layouts`, opts);
  return (await unwrapOrThrow(response)) as LayoutMetadata[];
}

/**
 * `GET /api/me/layouts/:layoutSlug` — read one of the caller's own Boards.
 *
 * `LayoutReadView`, not `LayoutConfig`: the read may attach `paneReferences`
 * (#2090), and typing it as the stored record made a rename on either side
 * typecheck clean while the host silently stopped seeing the verdict.
 */
export async function getPersonalLayout(
  apiBase: string,
  layoutSlug: string,
  opts?: ClientRequestOptions,
): Promise<LayoutReadView> {
  const response = await getJson(
    `${apiBase}/api/me/layouts/${encodeURIComponent(layoutSlug)}`,
    opts,
  );
  return (await unwrapOrThrow(response)) as LayoutReadView;
}

/** `POST /api/me/layouts` — create a Board. A repeated slug answers 409. */
export async function createPersonalLayout(
  apiBase: string,
  body: PersonalLayoutCreateInput,
  opts?: ClientRequestOptions,
): Promise<LayoutConfig> {
  const response = await mutateJson(
    `${apiBase}/api/me/layouts`,
    'POST',
    opts,
    body,
  );
  return (await unwrapOrThrow(response)) as LayoutConfig;
}

/** Which installed plugin pane to add as the caller's own app. */
export interface PluginPaneAppInput {
  plugin: string;
  paneId: string;
}

/**
 * `POST /api/me/layouts/from-plugin-pane` (#6000) — add an installed
 * plugin's pane that needs no project as the caller's own app. Answers the
 * Board that renders it; adding the same pane again answers the one it
 * already made. Gate the call on the `pluginPaneApps` capability.
 */
export async function addPluginPaneApp(
  apiBase: string,
  body: PluginPaneAppInput,
  opts?: ClientRequestOptions,
): Promise<LayoutConfig> {
  const response = await mutateJson(
    `${apiBase}/api/me/layouts/from-plugin-pane`,
    'POST',
    opts,
    body,
  );
  return (await unwrapOrThrow(response)) as LayoutConfig;
}

/** Which installed plugin layout to add as the caller's own app. */
export interface PluginLayoutAppInput {
  plugin: string;
  /** Needed only when the plugin declares more than one layout. */
  layoutSlug?: string;
}

/**
 * `POST /api/me/layouts/from-plugin-layout` (#5462) — add an installed
 * plugin's layout that needs no project as the caller's own app. Answers the
 * Board that renders it; adding the same layout again answers the one it
 * already made. Gate the call on the `pluginLayoutApps` capability.
 */
export async function addPluginLayoutApp(
  apiBase: string,
  body: PluginLayoutAppInput,
  opts?: ClientRequestOptions,
): Promise<LayoutConfig> {
  const response = await mutateJson(
    `${apiBase}/api/me/layouts/from-plugin-layout`,
    'POST',
    opts,
    body,
  );
  return (await unwrapOrThrow(response)) as LayoutConfig;
}

/**
 * `POST /api/me/layouts/reorder` (#5463): stores the order of the caller's
 * apps and answers every slug in its new order. Gate the call on the
 * `personalAppOrder` capability.
 */
export async function reorderPersonalLayouts(
  apiBase: string,
  slugs: readonly string[],
  opts?: ClientRequestOptions,
): Promise<string[]> {
  const response = await mutateJson(
    `${apiBase}/api/me/layouts/reorder`,
    'POST',
    opts,
    { slugs },
  );
  return (await unwrapOrThrow(response)) as string[];
}

/** One of the caller's apps named in the question before removing a plugin. */
export interface PluginPaneAppBoard {
  slug: string;
  name: string;
}

/**
 * The caller's apps made from a plugin's panes (#6086): `remove` lists the
 * unchanged ones removing the plugin also takes away, `keep` the ones the
 * person renamed or gave more tabs, which stay.
 */
export interface PluginPaneAppBoards {
  plugin: string;
  remove: PluginPaneAppBoard[];
  keep: PluginPaneAppBoard[];
}

/** What `removePluginPaneApps` took away and what it left. */
export interface PluginPaneAppRemoval {
  plugin: string;
  removed: string[];
  kept: string[];
}

/**
 * `GET /api/me/layouts/from-plugin-pane/boards?plugin=` (#6086). Gate the
 * call on the `pluginPaneAppRemoval` capability.
 */
export async function listPluginPaneAppBoards(
  apiBase: string,
  plugin: string,
  opts?: ClientRequestOptions,
): Promise<PluginPaneAppBoards> {
  const response = await getJson(
    `${apiBase}/api/me/layouts/from-plugin-pane/boards?plugin=${encodeURIComponent(plugin)}`,
    opts,
  );
  return (await unwrapOrThrow(response)) as PluginPaneAppBoards;
}

/**
 * `POST /api/me/layouts/from-plugin-pane/remove` (#6086): remove the named
 * apps made from a plugin's panes that are still unchanged. Gate the call on
 * the `pluginPaneAppRemoval` capability.
 */
export async function removePluginPaneApps(
  apiBase: string,
  body: { plugin: string; slugs: string[] },
  opts?: ClientRequestOptions,
): Promise<PluginPaneAppRemoval> {
  const response = await mutateJson(
    `${apiBase}/api/me/layouts/from-plugin-pane/remove`,
    'POST',
    opts,
    body,
  );
  return (await unwrapOrThrow(response)) as PluginPaneAppRemoval;
}

/** `PUT /api/me/layouts/:layoutSlug` — patch a Board; omitted fields stay. */
export async function updatePersonalLayout(
  apiBase: string,
  layoutSlug: string,
  body: PersonalLayoutUpdateInput,
  opts?: ClientRequestOptions,
): Promise<LayoutConfig> {
  const response = await mutateJson(
    `${apiBase}/api/me/layouts/${encodeURIComponent(layoutSlug)}`,
    'PUT',
    opts,
    body,
  );
  return (await unwrapOrThrow(response)) as LayoutConfig;
}

/**
 * `POST /api/me/layouts/:layoutSlug/promote` — MOVE a Board into a project,
 * where it becomes that project's Layout (#2062).
 *
 * The caller's own copy is gone when this resolves, and the returned record
 * carries the Board's original `id`. A caller that keeps showing the Board in
 * a personal list after this has a stale cache, not a copy.
 */
export async function promotePersonalLayout(
  apiBase: string,
  layoutSlug: string,
  projectSlug: string,
  opts?: ClientRequestOptions,
): Promise<LayoutConfig> {
  const response = await mutateJson(
    `${apiBase}/api/me/layouts/${encodeURIComponent(layoutSlug)}/promote`,
    'POST',
    opts,
    { projectSlug },
  );
  return (await unwrapOrThrow(response)) as LayoutConfig;
}

/** `DELETE /api/me/layouts/:layoutSlug` — delete one of the caller's Boards. */
export async function deletePersonalLayout(
  apiBase: string,
  layoutSlug: string,
  opts?: ClientRequestOptions,
): Promise<void> {
  const response = await mutateJson(
    `${apiBase}/api/me/layouts/${encodeURIComponent(layoutSlug)}`,
    'DELETE',
    opts,
  );
  const result = (await readJsonBody(response)) as
    | { success?: boolean }
    | undefined;
  // A 2xx `success:false` is a refusal too, and keeps its observed status.
  if (!response.ok || !result?.success) {
    throw envelopeError(response, result, 'Failed to delete Board');
  }
}
