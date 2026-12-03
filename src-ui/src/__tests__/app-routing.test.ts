import { activityDeepLink } from '@kontourai/station-contracts/surface-deep-link';
import { describe, expect, test } from 'vitest';
import {
  getLegacyPathRedirect,
  getParentView,
  getPathForView,
  resolveViewFromPath,
} from '../app-shell/routing';
import type { NavigationView } from '../types';

const LEGACY_PATH_CASES = [
  // #928: Activity's standalone placement is gone, so both retired spellings
  // land on the surface's canonical deep link. `extra`/`anything` are dropped
  // rather than pasted onto `/`: only the meaningful session, focus,
  // notification-read and dock/chat state survives the legacy redirect.
  ['/sessions', '/notifications'],
  ['/sessions/', '/notifications'],
  ['/sessions/?session=x&extra=y', '/?surface=chat&session=x'],
  ['/sessions?session=x&anything=y', '/?surface=chat&session=x'],
  ['/activity', '/notifications'],
  ['/activity/', '/notifications'],
  // #2182: the `station-config` section this named was dissolved into six
  // others, and a redirect cannot pick one of them. It lands on Settings'
  // overview, which shows all of them.
  ['/developer/config', '/settings'],
  // archive#3313: Feature Previews retired into a Settings section.
  ['/feature-previews', '/settings?view=feature-previews'],
  ['/developer/storage', '/customize/knowledge'],
  ['/developer/mcp', '/customize/tools'],
  ['/developer/mcp/example', '/customize/tools/example'],
  ['/agents/planner/tools', '/agents/planner'],
  ['/agents/planner/workflows', '/agents/planner'],
  // Playbooks are Skills: the retired paths land on the surface that absorbed
  // them, not on a tab that no longer exists.
  ['/prompts', '/guidance?tab=skills'],
  ['/prompts/release-review', '/guidance/release-review?tab=skills'],
  ['/playbooks', '/guidance?tab=skills'],
  ['/playbooks/release-review', '/guidance/release-review?tab=skills'],
  ['/skills', '/guidance?tab=skills'],
  ['/skills/code-review', '/guidance/code-review?tab=skills'],
  ['/integrations', '/customize/tools'],
  ['/integrations/example', '/customize/tools/example'],
  ['/monitoring', '/developer/telemetry'],
  ['/sys/monitoring', '/developer/telemetry'],
  ['/sys/schedule', '/automations'],
  // Schedule became Automations; an old link keeps its job selection.
  ['/schedule', '/automations'],
  ['/schedule?job=nightly', '/automations/nightly'],
  [
    '/automations?job=daily%20digest&run=schedule%3Ax',
    '/automations/daily%20digest?run=schedule%3Ax',
  ],
  ['/manage', '/agents'],
  // #765 D2: bare /tasks has no collection view; tasks surface on Home.
  ['/tasks', '/'],
  ['/tasks/', '/'],
  // #2065: Review is a layout kind a Project places, so the bare spellings —
  // and the retired queue's own two — land on the attention inbox, the one
  // surface that still lists review work across Projects.
  ['/review', '/notifications'],
  ['/review/', '/notifications'],
  ['/review-queue', '/notifications'],
  ['/review-queue/', '/notifications'],
  // A stored link that names its Project keeps its item selector and resolves
  // into that Project's Review layout.
  ['/review-queue?project=alpha', '/projects/alpha/layouts/review'],
  [
    '/review-queue?receipt=r-1&project=alpha',
    '/projects/alpha/layouts/review?receipt=r-1',
  ],
  [
    '/review-queue?change=change-1&project=alpha',
    '/projects/alpha/layouts/review?change=change-1',
  ],
  [
    '/review-queue?review=review-session-1&project=alpha',
    '/projects/alpha/layouts/review?review=review-session-1',
  ],
  // No Project, no guess: the pre-#2065 inbox minted these with no project,
  // and opening a different Project's item would be worse than landing one
  // step away.
  ['/review-queue?change=change-1', '/notifications'],
  ['/manage/agents', '/agents'],
  ['/manage/agents/planner', '/agents/planner'],
  ['/manage/prompts', '/guidance?tab=skills'],
  ['/manage/prompts/release-review', '/guidance/release-review?tab=skills'],
  ['/manage/plugins', '/apps/library'],
  ['/manage/plugins/example', '/apps/library/example'],
  // Plugins is Apps › Library and the Registry's Plugins catalogue is Apps ›
  // Discover; an installed plugin keeps its name and a proposal link its id.
  ['/plugins', '/apps/library'],
  ['/plugins/enterprise-layout', '/apps/library/enterprise-layout'],
  ['/plugins?proposal=p-1', '/apps/library?proposal=p-1'],
  ['/registry', '/apps/discover'],
  ['/registry/', '/apps/discover'],
  ['/registry/plugins', '/apps/discover'],
  ['/registry/plugins/', '/apps/discover'],
  ['/registry/plugins/demo-layout', '/apps/discover'],
  ['/registry/agents', '/agents'],
  ['/plugins/', '/apps/library'],
  ['/manage/plugins/', '/apps/library'],
  ['/apps/', '/apps'],
  ['/apps/discover/', '/apps/discover'],
  ['/customize/', '/customize'],
  ['/customize/?dock=open', '/customize?dock=open'],
  ['/manage/integrations', '/customize/tools'],
  ['/manage/integrations/example', '/customize/tools/example'],
  ['/manage/providers', '/customize/providers'],
  ['/manage/providers/example', '/customize/providers/example'],
  ['/tools', '/customize/tools'],
  ['/connections/providers', '/customize/providers'],
  ['/connections/providers/example', '/customize/providers/example'],
  ['/connections/agent-apps', '/customize/engines'],
  ['/connections/agent-apps/example', '/customize/engines/example'],
  ['/connections/agents', '/customize/engines'],
  ['/connections/agents/example', '/customize/engines/example'],
  ['/connections/acp', '/customize/engines'],
  ['/connections/environments', '/connections/computers'],
  // Connections is no longer a destination: its old addresses land on the
  // matching Customize item, and the bare address on Customize itself.
  ['/connections', '/customize'],
  ['/connections/', '/customize'],
  ['/connections?environment=x', '/customize?environment=x'],
  ['/connections?section=models', '/customize/providers'],
  ['/connections?section=engines&dock=open', '/customize/engines?dock=open'],
  ['/connections?section=knowledge', '/customize/knowledge'],
  ['/connections?section=computers', '/connections/computers'],
  ['/connections/models', '/customize/providers'],
  ['/connections/models/example', '/customize/providers/example'],
  ['/connections/engines', '/customize/engines'],
  ['/connections/engines/claude/usage', '/customize/engines/claude/usage'],
  ['/connections/engines/new/opencode', '/customize/engines/new/opencode'],
  ['/connections/tools', '/customize/tools'],
  ['/connections/tools/example', '/customize/tools/example'],
  ['/connections/knowledge', '/customize/knowledge'],
  ['/connections/acp/new/opencode', '/customize/engines/new/opencode'],
] as const;

const CANONICAL_VIEWS = [
  { type: 'home' },
  { type: 'agents' },
  { type: 'agent-new' },
  { type: 'agent-edit', slug: 'planner' },
  { type: 'guidance', tab: 'skills', selectedId: 'code review' },
  { type: 'customize' },
  { type: 'connections-models' },
  { type: 'connections-model-edit', id: 'provider' },
  // An engine's id holding `/` is encoded, so it round-trips.
  { type: 'connections-subscription', id: 'claude' },
  { type: 'connections-subscription', id: 'team/engine' },
  { type: 'connections-engine-new', providerId: 'custom' },
  { type: 'connections-engines' },
  { type: 'connections-engine-edit', id: 'engine' },
  { type: 'connections-engine-edit', id: 'engine', tab: 'usage' },
  // An id holding `/` is encoded, so it round-trips.
  { type: 'connections-engine-edit', id: 'team/engine', tab: 'settings' },
  { type: 'connections-tools' },
  { type: 'connections-tool-edit', id: 'tool' },
  { type: 'connections-knowledge' },
  { type: 'connections-computers' },
  { type: 'apps', tab: 'discover' },
  { type: 'apps', tab: 'library' },
  { type: 'registry', tab: 'skills' },
  { type: 'developer', tab: 'telemetry' },
  { type: 'schedule' },
  { type: 'automation', name: 'daily digest/one' },
  { type: 'settings' },
  { type: 'appearance' },
  { type: 'profile' },
  { type: 'notifications' },
  { type: 'task', taskId: 'task/one' },
  { type: 'board', reference: { kind: 'session', id: 'session/one' } },
  {
    type: 'board',
    reference: { kind: 'task', projectId: 'project/one', id: 'task/two' },
  },
  { type: 'project', slug: 'project' },
  { type: 'project-session-board', slug: 'project' },
  { type: 'project-flow-console', slug: 'project', runId: 'run/one' },
  {
    type: 'workspace-pane',
    projectSlug: 'project',
    layoutSlug: 'coding',
    descriptorId: 'pane:terminal',
    instanceId: 'terminal/one',
  },
  { type: 'project-new' },
  { type: 'project-edit', slug: 'project' },
  { type: 'layout', projectSlug: 'project', layoutSlug: 'coding' },
  // #2062. The slug carries a character `encodeURIComponent` escapes, so the
  // round-trip below proves the builder and the matcher agree on ENCODING and
  // not merely on the two literal segments.
  { type: 'personal-board', boardSlug: 'daily brief' },
] as const satisfies readonly NavigationView[];
type EnumeratedViewType =
  | (typeof CANONICAL_VIEWS)[number]['type']
  | 'not-found';
true satisfies NavigationView['type'] extends EnumeratedViewType ? true : false;

describe('app-shell routing', () => {
  test.each(LEGACY_PATH_CASES)(
    'redirects every legacy path %s to canonical %s',
    (legacy, canonical) =>
      expect(getLegacyPathRedirect(legacy)).toBe(canonical),
  );

  test.each(CANONICAL_VIEWS)(
    'round-trips canonical view $type through its canonical path',
    (view) => {
      const path = getPathForView(view);
      expect(path).not.toBeNull();
      expect(resolveViewFromPath(path!)).toEqual(view);
    },
  );

  test('enumerates the non-navigable not-found view type', () => {
    expect(getPathForView({ type: 'not-found', path: '/missing' })).toBeNull();
  });

  test('retains the accepted trailing-slash Agents root spelling', () => {
    expect(resolveViewFromPath('/agents/')).toEqual({ type: 'agents' });
  });

  test('resolves read-only developer tabs and redirects monitoring deep links', () => {
    expect(resolveViewFromPath('/developer')).toEqual({ type: 'developer' });
    expect(resolveViewFromPath('/developer/system')).toEqual({
      type: 'developer',
      tab: 'system',
    });
    expect(resolveViewFromPath('/developer/telemetry')).toEqual({
      type: 'developer',
      tab: 'telemetry',
    });
    for (const path of [
      '/developer/logs/anything',
      '/developer/system/garbage',
    ]) {
      expect(resolveViewFromPath(path)).toEqual({ type: 'not-found', path });
    }
    expect(resolveViewFromPath('/developer/garbage')).toEqual({
      type: 'not-found',
      path: '/developer/garbage',
    });
    expect(getPathForView({ type: 'developer', tab: 'logs' })).toBe(
      '/developer/logs',
    );
    expect(getPathForView({ type: 'developer' })).toBe('/developer');
  });

  test('gives each automation its own page and keeps the list at its root', () => {
    expect(resolveViewFromPath('/automations/nightly')).toEqual({
      type: 'automation',
      name: 'nightly',
    });
    expect(resolveViewFromPath('/automations/daily%20digest?run=r1')).toEqual({
      type: 'automation',
      name: 'daily digest',
    });
    expect(resolveViewFromPath('/automations/')).toEqual({ type: 'schedule' });
    for (const path of ['/automations/a/b', '/automations/%E0%A4%A']) {
      expect(resolveViewFromPath(path)).toEqual({ type: 'not-found', path });
    }
    expect(getParentView({ type: 'automation', name: 'nightly' })).toEqual({
      type: 'schedule',
    });
  });

  test.each([
    ['/developer/config', '/settings'],
    ['/developer/storage', '/customize/knowledge'],
    ['/developer/mcp', '/customize/tools'],
    ['/developer/mcp/new', '/customize/tools/new'],
    ['/developer/mcp/example%20server', '/customize/tools/example%20server'],
  ])('redirects retired developer path %s to %s', (legacy, canonical) => {
    expect(getLegacyPathRedirect(legacy)).toBe(canonical);
  });

  test.each([
    [
      '/developer/mcp/example?source=notification',
      '/customize/tools/example?source=notification',
    ],
    ['/developer/config?foo=bar', '/settings?foo=bar'],
    [
      // A caller-supplied `view` is still dropped: the redirect never
      // honoured one, and #2182 removed the view it substituted rather than
      // starting to honour theirs.
      '/developer/config?view=caller-choice&foo=bar&view=duplicate',
      '/settings?foo=bar',
    ],
    [
      '/agents/planner/tools?source=notification',
      '/agents/planner?source=notification',
    ],
    ['/agents/planner/workflows?tab=history', '/agents/planner?tab=history'],
    [
      '/prompts/release-review?source=notification',
      '/guidance/release-review?tab=skills&source=notification',
    ],
    [
      '/connections/agents/claude?source=notification',
      '/customize/engines/claude?source=notification',
    ],
  ])(
    'preserves search while redirecting legacy path %s',
    (legacy, canonical) => {
      expect(getLegacyPathRedirect(legacy)).toBe(canonical);
    },
  );

  test('redirects retired agent subviews before resolving the editor route', () => {
    for (const legacy of [
      '/agents/planner/tools',
      '/agents/planner/workflows',
    ]) {
      const redirect = getLegacyPathRedirect(legacy);
      expect(redirect).toBe('/agents/planner');
      expect(resolveViewFromPath(redirect!)).toEqual({
        type: 'agent-edit',
        slug: 'planner',
      });
    }
  });
  test('getParentView returns semantic Station parents instead of browser history', () => {
    expect(getParentView({ type: 'home' })).toBeNull();
    expect(
      getParentView({ type: 'connections-model-edit', id: 'ollama' }),
    ).toEqual({ type: 'connections-models' });
    expect(
      getParentView({
        type: 'layout',
        projectSlug: 'station',
        layoutSlug: 'coding',
      }),
    ).toEqual({ type: 'project', slug: 'station' });
    expect(getParentView({ type: 'settings' })).toEqual({ type: 'home' });
  });
  // #1582 H3: the fallback used to hand every unlisted view `{type:'home'}`,
  // which armed `app.escapeUp` on pages that are not below anything — Escape
  // on Schedule navigated to Home. A parent is declared, not assumed, so the
  // whole top-level class reports none. Enumerated rather than spot-checked:
  // fixing only the view the audit named would leave the same bug in its
  // siblings.
  test.each([
    ['agents'],
    ['customize'],
    ['guidance'],
    ['apps'],
    ['developer'],
    ['schedule'],
    ['notifications'],
    ['profile'],
  ])('getParentView reports no parent for the top-level view %s', (type) => {
    expect(
      getParentView({ type } as unknown as Parameters<typeof getParentView>[0]),
    ).toBeNull();
  });
  // #1582 H3 review (L3): three views moved off the old blanket-Home fallback
  // onto a declared parent, and a tabless Registry onto none. They were part of
  // the same change and unpinned; the connections pair now matches the siblings
  // it belongs with rather than jumping to Home from two levels down.
  test('getParentView declares the parents the Home fallback used to supply', () => {
    // Computers is not a Customize item, and the Station page that will be
    // its parent does not exist yet.
    expect(getParentView({ type: 'connections-computers' })).toBeNull();
    // A Customize item's parent is Customize.
    expect(getParentView({ type: 'connections-knowledge' })).toEqual({
      type: 'customize',
    });
    expect(
      getParentView({ type: 'connections-engine-new', providerId: 'ollama' }),
    ).toEqual({ type: 'connections-engines' });
    // Its sibling, for contrast: an edit view already resolved this way.
    expect(getParentView({ type: 'connections-engine-edit', id: 'a' })).toEqual(
      {
        type: 'connections-engines',
      },
    );
    // Each catalogue page goes up to the place it is opened from.
    expect(getParentView({ type: 'registry', tab: 'skills' })).toEqual({
      type: 'guidance',
      tab: 'skills',
    });
    expect(getParentView({ type: 'registry', tab: 'integrations' })).toEqual({
      type: 'connections-tools',
    });
    expect(getParentView({ type: 'registry', tab: 'layouts' })).toEqual({
      type: 'apps',
      tab: 'discover',
    });
    expect(getParentView({ type: 'registry', tab: 'kits' })).toEqual({
      type: 'apps',
      tab: 'discover',
    });
  });
  test('resolveViewFromPath maps agent, connection, and project routes', () => {
    expect(resolveViewFromPath('/agents/new')).toEqual({ type: 'agent-new' });
    expect(resolveViewFromPath('/customize/providers/demo')).toEqual({
      type: 'connections-model-edit',
      id: 'demo',
    });
    expect(resolveViewFromPath('/customize/engines')).toEqual({
      type: 'connections-engines',
    });
    // #592 slice 2: `connections-acp` (the plain, id-less route) retired —
    // `/connections/acp` only ever resolves here (a genuine 404) when a
    // caller skips `getLegacyPathRedirect`, which every real navigation runs
    // first (see the LEGACY_PATH_CASES row above canonicalising it to
    // `/customize/engines`).
    expect(resolveViewFromPath('/connections/acp')).toEqual({
      type: 'not-found',
      path: '/connections/acp',
    });
    expect(resolveViewFromPath('/projects/demo/layouts/coding')).toEqual({
      type: 'layout',
      projectSlug: 'demo',
      layoutSlug: 'coding',
    });
    expect(
      resolveViewFromPath(
        '/projects/demo/panes/builtin%3Aflow-run-console/console-1',
      ),
    ).toEqual({
      type: 'workspace-pane',
      projectSlug: 'demo',
      descriptorId: 'builtin:flow-run-console',
      instanceId: 'console-1',
    });
    expect(
      resolveViewFromPath(
        '/projects/demo/layouts/coding/panes/pane%3Abuiltin%3Acoding%3Afile-browser/files-1',
      ),
    ).toEqual({
      type: 'workspace-pane',
      projectSlug: 'demo',
      layoutSlug: 'coding',
      descriptorId: 'pane:builtin:coding:file-browser',
      instanceId: 'files-1',
    });
    expect(
      resolveViewFromPath(
        '/projects/demo/layouts/coding/panes/pane%3Abuiltin%3Acoding/coding-1',
      ),
    ).toEqual({
      type: 'workspace-pane',
      projectSlug: 'demo',
      layoutSlug: 'coding',
      descriptorId: 'pane:builtin:coding',
      instanceId: 'coding-1',
    });
    expect(resolveViewFromPath('/projects/demo/session-board')).toEqual({
      type: 'project-session-board',
      slug: 'demo',
    });
    // #2062 review LOW-9 — `parseBoardPath`'s two documented refusals, neither
    // of which had ever executed. Both answer `not-found` rather than throwing
    // or matching a truncated slug.
    expect(resolveViewFromPath('/boards/daily')).toEqual({
      type: 'personal-board',
      boardSlug: 'daily',
    });
    // Trailing slash is the SAME Board — the matcher's one tolerated variant.
    expect(resolveViewFromPath('/boards/daily/')).toEqual({
      type: 'personal-board',
      boardSlug: 'daily',
    });
    // EXACT: a deeper path must not resolve to `daily` with the rest
    // discarded, which is the failure mode the project matcher was fixed for.
    expect(resolveViewFromPath('/boards/daily/extra')).toEqual({
      type: 'not-found',
      path: '/boards/daily/extra',
    });
    expect(resolveViewFromPath('/boards')).toEqual({
      type: 'not-found',
      path: '/boards',
    });
    expect(resolveViewFromPath('/boards/')).toEqual({
      type: 'not-found',
      path: '/boards/',
    });
    // A malformed escape: `decodeURIComponent` throws on this, and the catch
    // is what keeps the throw out of a route parse. Without it this call
    // raises `URIError` instead of returning a view.
    expect(resolveViewFromPath('/boards/%E0%A4%A')).toEqual({
      type: 'not-found',
      path: '/boards/%E0%A4%A',
    });
    // `%20` decodes to a SPACE, not to nothing — an earlier comment here said
    // "decodes to the empty string", which this assertion plainly contradicts
    // (review F4). A decode cannot produce an empty string for a segment the
    // regex matched, so there is no such case to cover; what this pins is that
    // an escaped character round-trips into the slug rather than being
    // truncated or rejected.
    expect(resolveViewFromPath('/boards/%20')).toEqual({
      type: 'personal-board',
      boardSlug: ' ',
    });
    expect(resolveViewFromPath('/tasks/task%2Falpha')).toEqual({
      type: 'task',
      taskId: 'task/alpha',
    });
    expect(resolveViewFromPath('/projects/demo/flow-console')).toEqual({
      type: 'project-flow-console',
      slug: 'demo',
    });
    expect(
      resolveViewFromPath('/projects/demo/flow-console?run=run-1'),
    ).toEqual({
      type: 'project-flow-console',
      slug: 'demo',
      runId: 'run-1',
    });
  });

  test('resolveViewFromPath resolves /registry/:tab deep links', () => {
    // Only a catalogue page resolves to a registry view; any other address
    // resolves to where its redirect lands.
    expect(resolveViewFromPath('/registry')).toEqual({
      type: 'apps',
      tab: 'discover',
    });
    expect(resolveViewFromPath('/registry/plugins')).toEqual({
      type: 'apps',
      tab: 'discover',
    });
    expect(resolveViewFromPath('/registry/integrations')).toEqual({
      type: 'registry',
      tab: 'integrations',
    });
    expect(resolveViewFromPath('/registry/agents')).toEqual({ type: 'agents' });
    expect(resolveViewFromPath('/registry/not-a-real-tab')).toEqual({
      type: 'apps',
      tab: 'discover',
    });
  });

  // Skills, tool servers, layouts and kits keep their catalogue pages until
  // their own screens take them over.
  test.each([
    '/registry/skills',
    '/registry/integrations',
    '/registry/layouts',
    '/registry/kits',
  ])('keeps the catalogue page %s where it is', (path) => {
    expect(getLegacyPathRedirect(path)).toBeNull();
  });

  test('resolveViewFromPath maps the Apps tabs and a Library selection', () => {
    expect(resolveViewFromPath('/apps')).toEqual({
      type: 'apps',
      tab: 'discover',
    });
    expect(resolveViewFromPath('/apps/discover')).toEqual({
      type: 'apps',
      tab: 'discover',
    });
    expect(resolveViewFromPath('/apps/library/')).toEqual({
      type: 'apps',
      tab: 'library',
    });
    expect(resolveViewFromPath('/apps/library/enterprise-layout')).toEqual({
      type: 'apps',
      tab: 'library',
    });
  });

  test('resolveViewFromPath keeps root as the task-first home regardless of persisted project state', () => {
    expect(
      resolveViewFromPath('/', {
        lastProject: 'alpha',
        lastProjectLayout: 'coding',
      }),
    ).toEqual({ type: 'home' });
    expect(
      resolveViewFromPath('/', {
        lastProject: 'alpha',
      }),
    ).toEqual({ type: 'home' });
  });

  test('resolveViewFromPath keeps root restore and playbook compatibility aliases distinct', () => {
    expect(resolveViewFromPath('/')).toEqual({ type: 'home' });
    expect(
      resolveViewFromPath('/', {
        lastProject: 'alpha',
        lastProjectLayout: 'coding',
      }),
    ).toEqual({ type: 'home' });
    expect(resolveViewFromPath('/guidance?tab=skills')).toEqual({
      type: 'guidance',
      tab: 'skills',
    });
    expect(resolveViewFromPath('/guidance?tab=commands')).toEqual({
      type: 'guidance',
      tab: 'commands',
    });
    expect(resolveViewFromPath('/guidance/skill%20one?tab=skills')).toEqual({
      type: 'guidance',
      tab: 'skills',
      selectedId: 'skill one',
    });
    // A tab the UI no longer has is not a tab: it is dropped rather than
    // carried into a view that cannot render it.
    expect(resolveViewFromPath('/guidance?tab=playbooks')).toEqual({
      type: 'guidance',
    });
    // `?filter=commands` narrows the Skills list, so it has to survive a URL
    // round trip.
    expect(resolveViewFromPath('/guidance?tab=skills&filter=commands')).toEqual(
      {
        type: 'guidance',
        tab: 'skills',
        filter: 'commands',
      },
    );
    expect(
      getPathForView({ type: 'guidance', tab: 'skills', filter: 'commands' }),
    ).toBe('/guidance?tab=skills&filter=commands');
    // A filter nothing defines is dropped rather than carried into the view.
    expect(resolveViewFromPath('/guidance?tab=skills&filter=nonsense')).toEqual(
      { type: 'guidance', tab: 'skills' },
    );
  });

  test('resolveViewFromPath returns not-found for unmatched non-root paths', () => {
    expect(resolveViewFromPath('/this-route-does-not-exist')).toEqual({
      type: 'not-found',
      path: '/this-route-does-not-exist',
    });
    // archive#settings-revamp: the dead `/providers` alias
    // (never emitted by getPathForView, only defensively consumed) is
    // removed — the bare path is a genuine 404 now, same as any other
    // unmatched route. The canonical `/connections/providers` and
    // `/connections/providers` routes are unaffected (see the alias
    // table above).
    expect(resolveViewFromPath('/providers')).toEqual({
      type: 'not-found',
      path: '/providers',
    });
    expect(resolveViewFromPath('/providers/demo')).toEqual({
      type: 'not-found',
      path: '/providers/demo',
    });
    // Even with a last project, an unmatched non-root path is a 404 — it must
    // not silently redirect to the last project (that hid broken deep links).
    expect(
      resolveViewFromPath('/nonsense-xyz', {
        lastProject: 'alpha',
        lastProjectLayout: 'coding',
      }),
    ).toEqual({ type: 'not-found', path: '/nonsense-xyz' });
    // Root still restores.
    expect(
      resolveViewFromPath('/', {
        lastProject: 'alpha',
        lastProjectLayout: 'coding',
      }),
    ).toEqual({ type: 'home' });
  });

  test('resolveViewFromPath rejects missing or malformed Task ids as 404s', () => {
    // #765 D2: the redirect layer canonicalises bare /tasks to Home before
    // this resolver ever runs (LEGACY_PATH_CASES above), so direct navigation
    // no longer dead-ends on "No view matches /tasks". At THIS layer the bare
    // path stays a 404 rather than inventing a task-collection view — and a
    // real task deep link must never be redirected away from its id.
    expect(getLegacyPathRedirect('/tasks')).toBe('/');
    expect(getLegacyPathRedirect('/tasks/')).toBe('/');
    expect(getLegacyPathRedirect('/tasks/alpha')).toBeNull();
    expect(resolveViewFromPath('/tasks')).toEqual({
      type: 'not-found',
      path: '/tasks',
    });
    expect(resolveViewFromPath('/tasks/')).toEqual({
      type: 'not-found',
      path: '/tasks/',
    });
    expect(resolveViewFromPath('/tasks/%E0%A4%A')).toEqual({
      type: 'not-found',
      path: '/tasks/%E0%A4%A',
    });
  });

  /**
   * 4-HOME-012. `/projects/<slug>/<anything>` used to render the project
   * dashboard, so a mistyped or stale deep link was indistinguishable from a
   * working one — and it contradicted `routing.ts`'s own comment that a
   * non-root path matching no route is a genuine 404.
   */
  test('a project subroute that matches no project route is a 404, not the project page', () => {
    expect(
      resolveViewFromPath('/projects/audit-alpha/zzz-does-not-exist'),
    ).toEqual({
      type: 'not-found',
      path: '/projects/audit-alpha/zzz-does-not-exist',
    });
    expect(resolveViewFromPath('/projects/audit-alpha/coding')).toEqual({
      type: 'not-found',
      path: '/projects/audit-alpha/coding',
    });
    expect(
      resolveViewFromPath('/projects/audit-alpha/layouts/coding/extra/more'),
    ).toEqual({
      type: 'not-found',
      path: '/projects/audit-alpha/layouts/coding/extra/more',
    });
  });

  /**
   * The third segment under a layout is its TAB — `setLayoutTab` navigates to
   * exactly this shape and `NavigationStore`'s pathname parse reads it back as
   * `activeTab`. It used to 404, which made every tab of every layout,
   * including every plugin-provided one, land on "Page not found" (seen in
   * `tests/meeting-notes.spec.ts` on `.../layouts/meeting-notes/library` and in
   * `tests/mcp-ui-layout.spec.ts` on `.../layouts/mixed/tool-ui`).
   *
   * 4-HOME-012's rule is preserved by NAMING the segment rather than
   * discarding it: a stale tab id stays visible on the view and in the URL,
   * and `LayoutView` falls back to the layout's first tab — the behaviour it
   * already had for a remembered-but-since-deleted tab.
   */
  test('a layout tab segment resolves to its layout and names the tab', () => {
    expect(
      resolveViewFromPath(
        '/projects/audit-alpha/layouts/meeting-notes/library',
      ),
    ).toEqual({
      type: 'layout',
      projectSlug: 'audit-alpha',
      layoutSlug: 'meeting-notes',
      tab: 'library',
    });
    expect(
      resolveViewFromPath('/projects/audit-alpha/layouts/coding/extra'),
    ).toEqual({
      type: 'layout',
      projectSlug: 'audit-alpha',
      layoutSlug: 'coding',
      tab: 'extra',
    });
    // No tab segment means no `tab` on the view, not an empty one.
    expect(
      resolveViewFromPath('/projects/audit-alpha/layouts/coding'),
    ).not.toHaveProperty('tab');
    // …and the path the view produces round-trips the tab.
    expect(
      getPathForView({
        type: 'layout',
        projectSlug: 'audit-alpha',
        layoutSlug: 'meeting-notes',
        tab: 'library',
      }),
    ).toBe('/projects/audit-alpha/layouts/meeting-notes/library');
    expect(
      getPathForView({
        type: 'layout',
        projectSlug: 'audit-alpha',
        layoutSlug: 'meeting-notes',
      }),
    ).toBe('/projects/audit-alpha/layouts/meeting-notes');
  });

  test('the exact project route, and its trailing-slash spelling, still resolve', () => {
    expect(resolveViewFromPath('/projects/audit-alpha')).toEqual({
      type: 'project',
      slug: 'audit-alpha',
    });
    expect(resolveViewFromPath('/projects/audit-alpha/')).toEqual({
      type: 'project',
      slug: 'audit-alpha',
    });
    expect(resolveViewFromPath('/projects/audit-alpha?chat=thread-1')).toEqual({
      type: 'project',
      slug: 'audit-alpha',
    });
    expect(
      resolveViewFromPath('/projects/audit-alpha/layouts/coding/'),
    ).toEqual({
      type: 'layout',
      projectSlug: 'audit-alpha',
      layoutSlug: 'coding',
    });
  });

  test('fails closed for malformed Workspace Pane direct routes', () => {
    expect(resolveViewFromPath('/projects/demo/panes')).toEqual({
      type: 'not-found',
      path: '/projects/demo/panes',
    });
    expect(resolveViewFromPath('/projects/demo/panes/%E0%A4%A')).toEqual({
      type: 'not-found',
      path: '/projects/demo/panes/%E0%A4%A',
    });
  });

  test('getPathForView serializes navigable views', () => {
    expect(getPathForView({ type: 'home' })).toBe('/');
    expect(getPathForView({ type: 'agents' })).toBe('/agents');
    expect(
      getPathForView({
        type: 'layout',
        projectSlug: 'alpha',
        layoutSlug: 'coding',
      }),
    ).toBe('/projects/alpha/layouts/coding');
    expect(
      getPathForView({
        type: 'workspace-pane',
        projectSlug: 'alpha project',
        descriptorId: 'builtin:flow/run',
        instanceId: 'instance / one',
      }),
    ).toBe(
      '/projects/alpha%20project/panes/builtin%3Aflow%2Frun/instance%20%2F%20one',
    );
    expect(
      getPathForView({
        type: 'workspace-pane',
        projectSlug: 'alpha project',
        layoutSlug: 'coding layout',
        descriptorId: 'pane:builtin:coding:file-browser',
        instanceId: 'files / one',
      }),
    ).toBe(
      '/projects/alpha%20project/layouts/coding%20layout/panes/pane%3Abuiltin%3Acoding%3Afile-browser/files%20%2F%20one',
    );
    expect(
      getParentView({
        type: 'workspace-pane',
        projectSlug: 'alpha',
        layoutSlug: 'coding',
        descriptorId: 'pane:builtin:coding:terminal',
        instanceId: 'terminal',
      }),
    ).toEqual({ type: 'layout', projectSlug: 'alpha', layoutSlug: 'coding' });
    expect(
      getPathForView({ type: 'project-session-board', slug: 'alpha' }),
    ).toBe('/projects/alpha/session-board');
    expect(
      getPathForView({ type: 'project-flow-console', slug: 'alpha' }),
    ).toBe('/projects/alpha/flow-console');
    expect(
      getPathForView({
        type: 'project-flow-console',
        slug: 'alpha',
        runId: 'run-1',
      }),
    ).toBe('/projects/alpha/flow-console?run=run-1');
    expect(
      getParentView({ type: 'project-flow-console', slug: 'alpha' }),
    ).toEqual({ type: 'project', slug: 'alpha' });
    expect(getPathForView({ type: 'task', taskId: 'task/alpha' })).toBe(
      '/tasks/task%2Falpha',
    );
  });

  test('getPathForView emits the canonical route for Models and Agent apps', () => {
    expect(getPathForView({ type: 'connections-models' })).toBe(
      '/customize/providers',
    );
    expect(getPathForView({ type: 'connections-model-edit', id: 'demo' })).toBe(
      '/customize/providers/demo',
    );
    expect(getPathForView({ type: 'connections-engines' })).toBe(
      '/customize/engines',
    );
    expect(
      getPathForView({ type: 'connections-engine-edit', id: 'demo' }),
    ).toBe('/customize/engines/demo');
  });

  test('an engine detail takes an allow-listed tab segment; any other is not found', () => {
    expect(resolveViewFromPath('/customize/engines/claude/accounts')).toEqual({
      type: 'connections-engine-edit',
      id: 'claude',
      tab: 'accounts',
    });
    expect(
      getPathForView({
        type: 'connections-engine-edit',
        id: 'claude',
        tab: 'accounts',
      }),
    ).toBe('/customize/engines/claude/accounts');
    // The 4th segment used to be dropped silently.
    for (const path of [
      '/customize/engines/claude/bogus',
      '/customize/engines/claude/usage/extra',
    ])
      expect(resolveViewFromPath(path)).toEqual({ type: 'not-found', path });
    // No tab, or a trailing slash, is the detail itself.
    for (const path of [
      '/customize/engines/claude',
      '/customize/engines/claude/',
    ])
      expect(resolveViewFromPath(path)).toEqual({
        type: 'connections-engine-edit',
        id: 'claude',
      });
    // A trailing slash is the same route, with a tab too.
    expect(resolveViewFromPath('/customize/engines/claude/usage/')).toEqual({
      type: 'connections-engine-edit',
      id: 'claude',
      tab: 'usage',
    });
    expect(
      getPathForView({ type: 'connections-engine-edit', id: 'team/engine' }),
    ).toBe('/customize/engines/team%2Fengine');
    // The add flow's deep link is not an engine id with a tab.
    expect(resolveViewFromPath('/customize/engines/new/opencode')).toEqual({
      type: 'connections-engine-new',
      providerId: 'opencode',
    });
    expect(resolveViewFromPath('/customize/engines/new')).toEqual({
      type: 'connections-engine-edit',
      id: 'new',
    });
  });

  test('getPathForView emits /registry/:tab when a tab is set', () => {
    expect(getPathForView({ type: 'registry' })).toBe('/registry');
    expect(getPathForView({ type: 'registry', tab: 'plugins' })).toBe(
      '/registry/plugins',
    );
    expect(getPathForView({ type: 'registry', tab: 'integrations' })).toBe(
      '/registry/integrations',
    );
  });
});

/**
 * #928: Activity survives only as a region surface, so `/activity` mounts
 * nothing. What it must never do is 404 or drop the session it was carrying:
 * notification `metadata.link` rows, already-delivered OS notifications,
 * bookmarks, restored tabs and Discord messages already sent all still spell
 * the old path, and `docs/design/pane-or-shell.md` makes "a deep link never
 * breaks" a standing invariant of pane-ization.
 *
 * Every expectation here is a LITERAL URL, because a literal is what those
 * stored links have to be answered with. Deleting the redirect (or restoring
 * `'/sessions': '/activity'` in `exactRedirects`, which would forward one hop
 * into the dead route) reds every case below.
 */
describe('retired Activity route (#928)', () => {
  test.each([
    ['/activity', '/notifications'],
    ['/activity/', '/notifications'],
    ['/sessions', '/notifications'],
    ['/sessions/', '/notifications'],
    ['/activity?session=thread-1', '/?surface=chat&session=thread-1'],
    ['/sessions?session=thread-1', '/?surface=chat&session=thread-1'],
    [
      '/activity?session=thread-1&focus=evidence',
      '/?surface=chat&session=thread-1&focus=evidence',
    ],
    [
      '/sessions?session=thread-1&focus=evidence',
      '/?surface=chat&session=thread-1&focus=evidence',
    ],
    // Ids that need encoding: the stored links are minted by
    // `activityDeepLink` from raw thread ids, so a redirect that pasted the
    // id through unescaped would produce a different session — or a second
    // query parameter.
    [
      '/activity?session=thread%2Falpha',
      '/?surface=chat&session=thread%2Falpha',
    ],
    [
      '/projects/my-project?surface=activity&session=a%20b&focus=evidence&openedNotification=n%201&dock=max&chat=c%201&extra=y',
      '/projects/my-project?surface=chat&session=a%20b&focus=evidence&openedNotification=n%201&dock=max&chat=c%201',
    ],
    [
      '/activity?openedNotification=n%201&dock=open&chat=c%201&focus=bogus&extra=y',
      '/notifications?openedNotification=n%201&dock=open&chat=c%201',
    ],
    ['/activity?session=a%20b', '/?surface=chat&session=a%20b'],
    [
      '/?surface=activity&session=t1&messageSession=t1&messageDirection=sent&messageRequest=r1&extra=y',
      '/?surface=chat&session=t1&messageSession=t1&messageDirection=sent&messageRequest=r1',
    ],
    ['/activity?session=%20%20&messageRequest=r1', '/notifications'],
    ['/activity?session=x%26y%3Dz', '/?surface=chat&session=x%26y%3Dz'],
    [
      '/sessions?session=thread%2Falpha&focus=evidence',
      '/?surface=chat&session=thread%2Falpha&focus=evidence',
    ],
    // `focus` without a session names nothing, on both sides of the redirect.
    ['/activity?focus=evidence', '/notifications'],
    // Any other value of `focus` is ignored rather than carried, exactly as
    // the retired route's own parser ignored it.
    [
      '/activity?session=thread-1&focus=bogus',
      '/?surface=chat&session=thread-1',
    ],
  ])('redirects %s to %s', (legacy, canonical) => {
    expect(getLegacyPathRedirect(legacy)).toBe(canonical);
  });

  test('mints the target through the one builder every producer uses', () => {
    // The server stamps notification links, the web-push click target and
    // Discord's completion line with `activityDeepLink`. If this redirect
    // composed its own string, the two would drift and only one of them
    // would be caught by `surface-deep-link.test.ts`.
    expect(getLegacyPathRedirect('/activity')).toBe(activityDeepLink());
    expect(getLegacyPathRedirect('/sessions?session=thread%2Falpha')).toBe(
      activityDeepLink({ sessionId: 'thread/alpha' }),
    );
    expect(
      getLegacyPathRedirect('/activity?session=thread%2Falpha&focus=evidence'),
    ).toBe(activityDeepLink({ sessionId: 'thread/alpha', focus: 'evidence' }));
  });

  test('the redirect target resolves to a real view', () => {
    // A redirect that lands on a 404 is the failure this slice exists to
    // avoid, one hop later. The deep link is a `/` URL whose surface params
    // the shell adopts (`RegionModelContext`), so the route it resolves to is
    // Home.
    for (const legacy of [
      '/activity',
      '/activity?session=thread-1',
      '/activity?session=thread-1&focus=evidence',
      '/sessions?session=thread-1',
    ]) {
      const redirect = getLegacyPathRedirect(legacy);
      expect(redirect).not.toBeNull();
      expect(resolveViewFromPath(redirect!)).toEqual({
        type: legacy === '/activity' ? 'notifications' : 'home',
      });
    }
  });

  test('the redirect is a fixed point — the target is never itself retired', () => {
    // `navigationStore.parseUrl` and `App`'s `resolveCurrentLocation` each
    // apply this table ONCE and `replaceState` the result, so a target that
    // is itself a retired spelling would leave a URL the next reader has to
    // rewrite again. `/` carries the surface in its query, which is exactly
    // why it must not be matched here.
    for (const legacy of ['/activity', '/sessions?session=thread-1']) {
      const redirect = getLegacyPathRedirect(legacy);
      expect(redirect).not.toBeNull();
      expect(getLegacyPathRedirect(redirect!)).toBeNull();
    }
  });

  test('the standalone placement is gone from the resolver, not merely unlinked', () => {
    // Reached only when a caller skips `getLegacyPathRedirect`, which every
    // real navigation runs first — the same stance as `/connections/acp`.
    // Pinned so the placement cannot come back without this redirect being
    // reconsidered alongside it.
    expect(resolveViewFromPath('/activity')).toEqual({
      type: 'not-found',
      path: '/activity',
    });
    expect(resolveViewFromPath('/activity?session=thread-1')).toEqual({
      type: 'not-found',
      path: '/activity',
    });
  });
});
