import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { NavigationView } from '../../types';
import { APP_DESTINATION_REGISTRY } from '../destination-registry';
import { resolvePageFrame } from '../page-frame-registry';

/**
 * Every route in the app, once. `resolvePageFrame` is typed as a `Record` over
 * `NavigationView['type']`, so a route added to the union without a decision
 * is a compile error; this list is the runtime half — it makes the DECISION
 * visible, so changing one shows up as a test change rather than a silent
 * difference in what a page looks like.
 */
const ROUTES: NavigationView[] = [
  { type: 'personal-board', boardSlug: 'daily' },
  { type: 'home' },
  { type: 'agents' },
  { type: 'standing-agents' },
  { type: 'agent-new' },
  { type: 'agent-edit', slug: 'a' },
  { type: 'guidance' },
  { type: 'customize' },
  { type: 'connections-models' },
  { type: 'connections-model-edit', id: 'p' },
  { type: 'connections-engines' },
  { type: 'connections-engine-edit', id: 'r' },
  { type: 'connections-engine-new', providerId: 'p' },
  { type: 'connections-tools' },
  { type: 'connections-tool-edit', id: 't' },
  { type: 'connections-knowledge' },
  { type: 'apps', tab: 'discover' },
  { type: 'registry' },
  { type: 'developer' },
  { type: 'schedule' },
  { type: 'settings' },
  { type: 'profile' },
  { type: 'notifications' },
  { type: 'all-work' },
  { type: 'task', taskId: 't' },
  { type: 'project', slug: 's' },
  { type: 'project-session-board', slug: 's' },
  { type: 'project-flow-console', slug: 's' },
  { type: 'project-files', slug: 's' },
  {
    type: 'workspace-pane',
    projectSlug: 's',
    descriptorId: 'd',
    instanceId: 'i',
  },
  { type: 'project-new' },
  { type: 'project-edit', slug: 's' },
  { type: 'layout', projectSlug: 's', layoutSlug: 'l' },
  { type: 'not-found', path: '/x' },
];

/**
 * The surfaces that deliberately render without a page header, and why. A
 * route reaching this list is a design decision; the ratchet in
 * `scripts/shell-conformance-ratchet.mjs` holds the other half (a view may
 * not write a header of its own instead).
 */
const UNFRAMED = new Set([
  'home', // hero prompt, not a page name
  'project', // project identity header is the content
  'project-files', // the Project bar is the header
  'project-flow-console', // the Project bar is the header
  'layout', // a layout renders edge to edge
  'personal-board', // a Board is a layout, rendered by the same renderer
  'workspace-pane', // a pane renderer is handed the whole area
  'project-new', // a route-level dialog
  'project-edit', // editor chrome: unsaved badge + Save/Back
  'not-found', // ErrorState is the whole page
]);

describe('page-frame registry', () => {
  it('decides for every route type exactly once', () => {
    const types = ROUTES.map((route) => route.type);
    expect(new Set(types).size).toBe(types.length);
    for (const route of ROUTES) {
      // `undefined` would mean an unlisted route silently rendering unframed.
      expect(resolvePageFrame(route)).not.toBeUndefined();
    }
  });

  it('frames every route except the recorded exceptions', () => {
    const unframed = ROUTES.filter(
      (route) => resolvePageFrame(route) === null,
    ).map((route) => route.type);
    expect(new Set(unframed)).toEqual(UNFRAMED);
  });

  it('resolves a title for every framed route, so no header can paint empty', () => {
    // The frame renders above Suspense, so the window between a route being
    // requested and its chunk arriving is a window in which nothing has
    // published a title. A route reaching that window without one renders an
    // `<h1>` with nothing in it. This is the derivation that closes it: no
    // route type is exempt, so a new route cannot be added with a header and
    // no name for it.
    for (const route of ROUTES) {
      const spec = resolvePageFrame(route);
      if (!spec) continue;
      expect(spec.title, `${route.type} needs a title`).toBeTruthy();
    }
  });

  it('takes each fallback title from the surface the sidebar highlights', () => {
    // One source for the word: the header a route paints while it loads is
    // the label of the surface row the user just clicked, not a second copy
    // maintained in the frame table. A route whose title the VIEW publishes
    // (a remembered tab, the active Developer tab) still overrides it once
    // the view mounts — this is only what shows before that.
    for (const route of ROUTES) {
      const spec = resolvePageFrame(route);
      const destination = APP_DESTINATION_REGISTRY.getDestinationForView(route);
      if (!spec || !destination) continue;
      // Routes that state their own title in the table keep it (Connections'
      // hub is 'Connections').
      const stated = new Set([
        'connections',
        'connections-knowledge',
        'connections-engine-new',
        'registry',
        'schedule',
        'settings',
        'profile',
        'notifications',
      ]);
      if (stated.has(route.type)) continue;
      expect(spec.title, `${route.type} fallback title`).toBe(
        destination.label(),
      );
    }
  });

  it('names the framed Board route from inside a project', () => {
    // Reached from inside a project, not from a sidebar row, so there is no
    // surface label to derive from — and no view has run yet to publish one.
    expect(
      resolvePageFrame({ type: 'project-session-board', slug: 's' })?.title,
    ).toBe('Board');
  });

  it('lets the project bar lead Files and the Flow console', () => {
    expect(resolvePageFrame({ type: 'project-files', slug: 's' })).toBeNull();
    expect(
      resolvePageFrame({ type: 'project-flow-console', slug: 's' }),
    ).toBeNull();
  });

  it('gives every split-pane route the same frame shape', () => {
    for (const type of ['standing-agents', 'apps', 'guidance'] as const) {
      const spec = resolvePageFrame({ type } as NavigationView);
      expect({ type, ...spec }).toMatchObject({
        width: 'full',
        body: 'fill',
        flush: true,
      });
    }
  });

  it('gives Agents, Tools, Providers and Engines their own flow pages', () => {
    for (const view of [
      { type: 'agents' },
      { type: 'agent-new' },
      { type: 'agent-edit', slug: 'a' },
      { type: 'connections-tools' },
      { type: 'connections-tool-edit', id: 't' },
      { type: 'connections-models' },
      { type: 'connections-model-edit', id: 'p' },
      { type: 'connections-subscription', id: 'claude' },
      { type: 'connections-engines' },
      { type: 'connections-engine-edit', id: 'codex' },
    ] as NavigationView[]) {
      expect(resolvePageFrame(view), view.type).toMatchObject({
        width: 'full',
        body: 'flow',
      });
      expect(resolvePageFrame(view)?.flush, view.type).not.toBe(true);
    }
  });

  it('gives Add engine a focused flow rather than an unrelated configured-engine rail', () => {
    expect(
      resolvePageFrame({
        type: 'connections-engine-new',
        providerId: 'antigravity',
      }),
    ).toMatchObject({ width: 'narrow', body: 'flow', title: 'Add engine' });
    expect(
      resolvePageFrame({ type: 'connections-engine-edit', id: 'new' }),
    ).toMatchObject({ width: 'narrow', body: 'flow', title: 'Add engine' });
  });

  it('uses the same origin for narrow routes as full ones', () => {
    // `narrow` may only change the measure. Anything else here (a margin, a
    // centring rule) is how Notifications ended up at x=665 with a 400px
    // gutter beside every other page's x=264.
    for (const route of ROUTES) {
      const spec = resolvePageFrame(route);
      if (!spec) continue;
      expect(['full', 'narrow', undefined]).toContain(spec.width);
    }
  });

  // archive#4463: a top-level nav page gets
  // NO eyebrow. Every one of these routes IS the surface the sidebar links
  // to (not reached under a parent), so a static eyebrow here could only ever
  // restate the route's own title — the retired `GUIDANCE`-over-**Guidance**
  // pattern. Agents and Skills are Customize items now: their eyebrow is
  // the parent, Customize, asserted below.
  it('gives every top-level nav route no static eyebrow', () => {
    for (const type of [
      'customize',
      'registry',
      'apps',
      'activity',
      'schedule',
      'settings',
      'profile',
      'notifications',
    ] as const) {
      const spec = resolvePageFrame({ type } as NavigationView);
      expect(
        spec?.eyebrow,
        `${type} must not have a static eyebrow`,
      ).toBeUndefined();
    }
  });

  // Developer's eyebrow is a real parent (the title is the active tab's
  // name, never 'Developer' itself), so it is kept — but a subpage's static
  // eyebrow must be the parent ONLY, never the retired
  // 'Connections / <section>' breadcrumb-as-eyebrow that restated the title.
  it('gives every subpage with a static eyebrow just its parent, not a breadcrumb trail', () => {
    expect(resolvePageFrame({ type: 'developer' })?.eyebrow).toBe('Developer');
  });

  // On a phone the Customize list is hidden, so every page a Customize item
  // hosts carries a link back to the landing above its title, including
  // Agents and Skills, which publish no eyebrow of their own.
  it('gives every Customize item page a Customize link as its eyebrow, and nothing else one', () => {
    const eyebrowHtml = (view: NavigationView) => {
      const eyebrow = resolvePageFrame(view)?.eyebrow;
      return eyebrow === undefined
        ? null
        : renderToStaticMarkup(createElement(Fragment, null, eyebrow));
    };
    for (const view of [
      { type: 'agents' },
      { type: 'agent-edit', slug: 'a' },
      { type: 'guidance' },
      { type: 'connections-engines' },
      { type: 'connections-engine-new', providerId: 'p' },
      { type: 'connections-models' },
      { type: 'connections-tools' },
      { type: 'connections-knowledge' },
    ] as NavigationView[]) {
      expect(eyebrowHtml(view), view.type).toMatch(
        /^<a href="\/customize"[^>]*>Customize<\/a>$/,
      );
    }
    for (const view of [
      { type: 'customize' },
      { type: 'connections-computers' },
      { type: 'apps', tab: 'discover' },
      { type: 'apps', tab: 'library' },
      { type: 'settings' },
    ] as NavigationView[]) {
      expect(eyebrowHtml(view), view.type).toBeNull();
    }
  });
});
