import {
  BUILTIN_REVIEW_LAYOUT,
  projectReviewLayoutHref,
} from '@kontourai/station-contracts/layout';
import type { RegistryCatalogTab } from '@kontourai/station-sdk';
import type { DeveloperTab, NavigationView } from '../types';
import {
  COMPUTERS_PATH,
  CONNECTION_SECTIONS,
  canonicalConnectionPath,
} from '../views/connections-hub/connection-sections';
import {
  parseStationPath,
  stationSectionPath,
} from '../views/station/station-sections';
import { boardPath, parseBoardPath } from './board-route';
import { APP_DESTINATION_REGISTRY } from './destination-registry';

export const DEVELOPER_TABS = [
  'logs',
  'system',
  'telemetry',
  'memory',
  'archive',
] as const satisfies readonly DeveloperTab[];
type DeveloperTabsExhaustive =
  DeveloperTab extends (typeof DEVELOPER_TABS)[number]
    ? true
    : [
        'DEVELOPER_TABS is missing a DeveloperTab member:',
        Exclude<DeveloperTab, (typeof DEVELOPER_TABS)[number]>,
      ];
true satisfies DeveloperTabsExhaustive;
function isDeveloperTab(value: string): value is DeveloperTab {
  return (DEVELOPER_TABS as readonly string[]).includes(value);
}

/**
 * The spellings that used to mount Activity's standalone placement. Retired
 * as a route (#928), permanent as a URL.
 */
const RETIRED_ACTIVITY_PATHS = new Set([
  '/activity',
  '/activity/',
  '/sessions',
  '/sessions/',
]);

/**
 * The spellings that used to mount the global Review queue. Retired as a
 * route (#2065), permanent as a URL — both spellings, like the retired
 * Activity paths above, because an exact-lookup table 404s the copy-mangled
 * one otherwise.
 */
const RETIRED_REVIEW_QUEUE_PATHS = new Set(['/review-queue', '/review-queue/']);

export function getLegacyPathRedirect(path: string): string | null {
  const queryIndex = path.indexOf('?');
  const pathname = queryIndex >= 0 ? path.slice(0, queryIndex) : path;
  const search = queryIndex >= 0 ? path.slice(queryIndex + 1) : '';
  const preserveSearch = (canonicalPath: string) =>
    `${canonicalPath}${search ? `?${search}` : ''}`;
  const settings = pathname.match(
    /^\/projects\/([^/]+)\/(?:settings|edit)\/?$/,
  );
  if (settings) {
    const params = new URLSearchParams(search);
    const section = params.get('section');
    if (section === 'resources' || section === 'knowledge') {
      const slug = decodeUrlSelection(settings[1]);
      if (!slug || slug === '.' || slug === '..') return '/projects/';
      params.delete('section');
      const rest = params.toString();
      return `/projects/${encodeURIComponent(slug)}/files${rest ? `?${rest}` : ''}`;
    }
  }
  const legacyProject = pathname.match(
    /^\/projects\/([^/]+)(?:\/(edit|layouts\/(?:coding|review))(?:\/[^/]+)?)?\/?$/,
  );
  if (legacyProject) {
    const [, encodedSlug, destination] = legacyProject;
    const slug = decodeUrlSelection(encodedSlug);
    const project =
      slug && slug !== '.' && slug !== '..' ? encodeURIComponent(slug) : '';
    const base = `/projects/${project}`;
    if (destination === 'layouts/coding')
      return project ? `/chats?project=${project}` : base;

    const params = new URLSearchParams(search);
    const section = params.get('section');
    let target: string | undefined;
    if (destination === 'edit') {
      target = `${base}/settings`;
    } else if (destination === `layouts/${BUILTIN_REVIEW_LAYOUT.slug}`) {
      if (!['change', 'review', 'receipt'].some((key) => params.get(key))) {
        target = `${base}/layouts/tasks`;
        params.set('lane', 'in-review');
      }
    } else if (
      section === 'overview' ||
      section === 'sources' ||
      section === 'resources' ||
      section === 'knowledge' ||
      section === 'tasks'
    ) {
      params.delete('section');
      if (section === 'overview') target = base;
      if (
        section === 'sources' ||
        section === 'resources' ||
        section === 'knowledge'
      )
        target = `${base}/files`;
      if (section === 'tasks') {
        target = `${base}/layouts/tasks`;
        if (params.get('tasksView') === 'list') params.set('view', 'list');
        params.delete('tasksView');
      }
    }
    if (target) {
      if (!project) return base;
      const rest = params.toString();
      return rest ? `${target}?${rest}` : target;
    }
  }
  const canonicalConnection = canonicalConnectionPath(pathname);
  if (canonicalConnection && canonicalConnection !== pathname) {
    return preserveSearch(canonicalConnection);
  }

  // Connections is no longer a destination: its parts are Customize items.
  // The bare address lands on Customize, and the older `?section=` spelling
  // the Agent editor once linked lands on the matching item. Any other query
  // state the caller supplied is kept.
  if (pathname === '/connections' || pathname === '/connections/') {
    const params = new URLSearchParams(search);
    const sectionId = params.get('section');
    const section = CONNECTION_SECTIONS.find(
      (candidate) =>
        candidate.id === sectionId ||
        (sectionId === 'models' && candidate.id === 'providers'),
    );
    params.delete('section');
    const canonicalSearch = params.toString();
    const target =
      sectionId === 'computers'
        ? COMPUTERS_PATH
        : (section?.path ?? '/customize');
    return `${target}${canonicalSearch ? `?${canonicalSearch}` : ''}`;
  }

  const redirectPrefix = (
    legacyPrefix: string,
    canonicalPrefix: string,
    canonicalSearch?: string,
  ) => {
    if (pathname !== legacyPrefix && !pathname.startsWith(`${legacyPrefix}/`)) {
      return null;
    }
    // A bare trailing slash is dropped here, so the canonical address needs
    // no second redirect.
    const rawSuffix = pathname.slice(legacyPrefix.length);
    const suffix = rawSuffix === '/' ? '' : rawSuffix;
    const params = new URLSearchParams(canonicalSearch);
    for (const [key, value] of new URLSearchParams(search)) {
      params.append(key, value);
    }
    const mergedSearch = params.toString();
    return `${canonicalPrefix}${suffix}${mergedSearch ? `?${mergedSearch}` : ''}`;
  };

  // Registry is not a place. Each catalogue page that remains (skills, tool
  // servers, layouts, kits) keeps its address; the agent catalogue is gone,
  // so its address lands on Agents; the root, the Plugins tab and anything
  // else under /registry are Apps › Discover. Each lands in one step.
  if (pathname === '/registry' || pathname.startsWith('/registry/')) {
    const segment = pathname.split('/')[2] ?? '';
    if (!isCataloguePageTab(segment))
      return preserveSearch(
        segment === 'agents' ? '/agents' : '/apps/discover',
      );
  }
  if (
    pathname === '/apps/' ||
    pathname === '/apps/discover/' ||
    pathname === '/apps/library/' ||
    pathname === '/customize/'
  ) {
    return preserveSearch(pathname.slice(0, -1));
  }
  if (pathname === '/developer/config') {
    // #2182 dissolved the `station-config` section this used to name, and a
    // redirect cannot choose one of the six sections its rows went to. It
    // lands on Settings' overview, which shows every section — the same
    // place a bare stale `?view=` lands. Any other query state is preserved,
    // as it was before; only the `view` this route used to assert is gone.
    const params = new URLSearchParams(search);
    params.delete('view');
    const remaining = params.toString();
    return remaining ? `/settings?${remaining}` : '/settings';
  }
  // archive#3313 (Settings IA, option A): Feature Previews is a Settings
  // section now; the standalone route redirects into it, same pattern as
  // /developer/config above.
  if (pathname === '/feature-previews') {
    const params = new URLSearchParams(search);
    params.delete('view');
    const canonicalParams = new URLSearchParams({ view: 'feature-previews' });
    for (const [key, value] of params) canonicalParams.append(key, value);
    return `/settings?${canonicalParams.toString()}`;
  }
  if (pathname === '/developer/storage') {
    return preserveSearch('/customize/knowledge');
  }
  if (pathname === '/developer/mcp') {
    return preserveSearch('/customize/tools');
  }
  if (pathname.startsWith('/developer/mcp/')) {
    return preserveSearch(
      `/customize/tools/${pathname.slice('/developer/mcp/'.length)}`,
    );
  }
  const legacyAgentPath = pathname.match(
    /^\/agents\/([^/]+)\/(?:tools|workflows)$/,
  );
  if (legacyAgentPath) {
    return preserveSearch(`/agents/${legacyAgentPath[1]}`);
  }

  const prefixRedirects = [
    // Playbooks are Skills. The retired paths land on the surface that
    // absorbed them rather than on a tab that no longer exists.
    ['/prompts', '/guidance', 'tab=skills'],
    ['/playbooks', '/guidance', 'tab=skills'],
    ['/skills', '/guidance', 'tab=skills'],
    ['/integrations', '/customize/tools'],
    ['/manage/agents', '/agents'],
    ['/manage/prompts', '/guidance', 'tab=skills'],
    ['/manage/plugins', '/apps/library'],
    // Plugins and the Registry's Plugins catalogue are Apps' Library and
    // Discover; an installed plugin's link keeps its name.
    ['/plugins', '/apps/library'],
    ['/manage/integrations', '/customize/tools'],
    ['/manage/providers', '/customize/providers'],
  ] as const;
  for (const [
    legacyPrefix,
    canonicalPrefix,
    canonicalSearch,
  ] of prefixRedirects) {
    const redirect = redirectPrefix(
      legacyPrefix,
      canonicalPrefix,
      canonicalSearch,
    );
    if (redirect) return redirect;
  }

  // Preserve notification/read and dock state when translating old links.
  const legacyParams = new URLSearchParams(search);
  if (
    legacyParams.get('surface') === 'activity' ||
    RETIRED_ACTIVITY_PATHS.has(pathname)
  ) {
    const session = legacyParams.get('session')?.trim() || null;
    const translated: [string, string][] = session
      ? [
          ['surface', 'chat'],
          ['session', session],
        ]
      : [];
    if (session && legacyParams.get('focus') === 'evidence')
      translated.push(['focus', 'evidence']);
    // Message anchors keep a copied link's exact-message jump.
    const kept = session
      ? ['messageSession', 'messageDirection', 'messageRequest']
      : [];
    for (const key of [...kept, 'openedNotification', 'dock', 'chat']) {
      const value = legacyParams.get(key);
      if (value !== null) translated.push([key, value]);
    }
    const targetPath = !session
      ? '/notifications'
      : RETIRED_ACTIVITY_PATHS.has(pathname)
        ? '/'
        : pathname;
    const query = translated
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join('&');
    return `${targetPath}${query ? `?${query}` : ''}`;
  }

  // #2065: the global `/review-queue` is retired — Review is a layout kind a
  // Project places, and a review item belongs to exactly one Project. A stored
  // link that names its project resolves into that Project's Review layout
  // with its item selector intact; one that cannot (the pre-#2065 inbox minted
  // `?change=`/`?review=` with no project, and those links live in stored
  // notification history) goes to the attention inbox, which lists the same
  // work across Projects and can route on from there. It deliberately does not
  // guess a Project: opening someone else's review item is worse than landing
  // one step away from the right one.
  if (RETIRED_REVIEW_QUEUE_PATHS.has(pathname)) {
    const params = new URLSearchParams(search);
    const projectSlug = params.get('project')?.trim();
    if (!projectSlug) return '/notifications';
    params.delete('project');
    const selector = ['receipt', 'change', 'review'].find((key) =>
      params.get(key)?.trim(),
    );
    return projectReviewLayoutHref(
      projectSlug,
      selector ? { [selector]: params.get(selector) as string } : undefined,
    );
  }

  const exactRedirects: Readonly<Record<string, string>> = {
    '/monitoring': '/developer/telemetry',
    '/sys/monitoring': '/developer/telemetry',
    '/sys/schedule': '/automations',
    // Scheduled jobs became Automations: an old link (stored notifications
    // carry `/schedule?job=`) lands on the same page with its selection.
    '/schedule': '/automations',
    '/manage': '/agents',
    '/tools': '/customize/tools',
    // #765 D2: there is no task-collection view — a Task is only ever opened
    // by id (`/tasks/:id`), and task lists live inside their project surfaces
    // and on Home. Redirecting the bare path (both spellings, like the
    // retired Activity paths above) sends a hand-typed or truncated URL to the surface
    // that does list tasks instead of a "No view matches /tasks" 404. Task
    // deep links are exact-lookup-safe: `/tasks/<id>` never matches here.
    '/tasks': '/',
    '/tasks/': '/',
    // #2065 retired the global Review queue: Review is a layout kind a
    // Project places, so there is no collection view left to send these to.
    // The attention inbox is the surface that still lists review work across
    // Projects, so the bare spellings land there rather than 404ing. Handled
    // here rather than in `RETIRED_REVIEW_QUEUE_PATHS` below because these two
    // never carried an item selector.
    '/review': '/notifications',
    '/review/': '/notifications',
  };
  // Each automation has its own page. A stored link to the list that names
  // an automation (`?job=`) lands on that page in one step. A link that
  // names only a run is placed by the list, which knows whether the
  // automation it belongs to still exists.
  if (
    pathname === '/automations' ||
    pathname === '/schedule' ||
    pathname === '/sys/schedule'
  ) {
    const params = new URLSearchParams(search);
    const job = params.get('job')?.trim();
    if (job) {
      params.delete('job');
      const rest = params.toString();
      return `/automations/${encodeURIComponent(job)}${rest ? `?${rest}` : ''}`;
    }
  }
  const exactRedirect = exactRedirects[pathname];
  if (exactRedirect) return preserveSearch(exactRedirect);
  return null;
}

/** Decode a one-segment selection without allowing malformed URL escapes to escape rendering. */
export function decodeUrlSelection(
  selection: string | undefined,
): string | null {
  if (!selection) return null;
  try {
    return decodeURIComponent(selection) || null;
  } catch {
    return null;
  }
}

/**
 * The catalogues that are still pages of their own. Agents and Plugins are
 * not: their addresses redirect, and a registry view naming neither these
 * nor any tab renders no catalogue.
 */
const CATALOGUE_PAGE_TABS = [
  'skills',
  'integrations',
  'layouts',
  'kits',
] as const satisfies readonly RegistryCatalogTab[];

export function isCataloguePageTab(
  value: string | undefined,
): value is (typeof CATALOGUE_PAGE_TABS)[number] {
  return (CATALOGUE_PAGE_TABS as readonly string[]).includes(value ?? '');
}

export function resolveViewFromPath(
  path: string,
  _options?: {
    lastProject?: string | null;
    lastProjectLayout?: string | null;
  },
): NavigationView {
  const queryIndex = path.indexOf('?');
  const search = queryIndex >= 0 ? path.slice(queryIndex + 1) : '';
  path = queryIndex >= 0 ? path.slice(0, queryIndex) : path;
  const exactDestination = APP_DESTINATION_REGISTRY.resolveExactRoute(path);
  if (exactDestination) return exactDestination;
  const chats = path.match(/^\/chats(?:\/([^/]+))?\/?$/);
  if (chats) {
    const chatId = decodeUrlSelection(chats[1]);
    if (chatId) return { type: 'chats', chatId };
    if (!chats[1]) return { type: 'chats' };
  }

  if (path.startsWith('/agents/')) {
    // Preserve the historically accepted trailing-slash spelling while the
    // registry owns the canonical exact route.
    if (path === '/agents/') return { type: 'agents' };
    if (path === '/agents/new') {
      return { type: 'agent-new' };
    }
    if (path.endsWith('/edit')) {
      const slug = path.split('/')[2];
      return { type: 'agent-edit', slug };
    }
    if (path !== '/agents') {
      const slug = path.split('/')[2];
      if (slug) {
        return { type: 'agent-edit', slug };
      }
    }
    return { type: 'not-found', path };
  }

  if (path === '/guidance' || path.startsWith('/guidance/')) {
    const params = new URLSearchParams(search);
    const tab = params.get('tab');
    const filter = params.get('filter');
    const selectedId = decodeUrlSelection(path.split('/')[2]);
    return {
      type: 'guidance',
      ...(tab === 'skills' || tab === 'commands' ? { tab } : {}),
      ...(filter === 'commands' ? { filter } : {}),
      ...(selectedId ? { selectedId } : {}),
    };
  }
  if (path === '/registry' || path.startsWith('/registry/')) {
    // Only a catalogue page resolves to one; any other address resolves to
    // where its redirect lands, so no registry view without a page exists.
    const tabSegment = path.split('/')[2];
    if (isCataloguePageTab(tabSegment))
      return { type: 'registry', tab: tabSegment };
    return tabSegment === 'agents'
      ? { type: 'agents' }
      : { type: 'apps', tab: 'discover' };
  }
  if (path === '/apps/discover') return { type: 'apps', tab: 'discover' };
  if (path === '/apps/library' || path.startsWith('/apps/library/')) {
    return { type: 'apps', tab: 'library' };
  }
  if (path === '/customize') {
    return { type: 'customize' };
  }
  if (path === '/customize/providers') {
    return { type: 'connections-models' };
  }
  if (path.startsWith('/customize/providers/signed-in/')) {
    const id = decodeUrlSelection(path.split('/')[4]);
    if (id) return { type: 'connections-subscription', id };
  }
  if (path.startsWith('/customize/providers/')) {
    const id = path.split('/')[3];
    if (id) {
      return { type: 'connections-model-edit', id };
    }
  }
  // `new/<providerId>` is the command-backed provider setup, not an engine
  // id: it must be matched before the generic `/customize/engines/:id`
  // rule below, which would otherwise read the literal `new` as the id and
  // drop the provider. Legacy `/connections/acp/new/<id>` canonicalises here
  // (CONNECTION_SECTIONS drives that redirect), so this is where it lands.
  if (path.startsWith('/customize/engines/new/')) {
    const providerId = decodeURIComponent(
      path.slice('/customize/engines/new/'.length),
    );
    if (providerId) return { type: 'connections-engine-new', providerId };
  }
  if (path.startsWith('/customize/engines/')) {
    // One segment after the list is an engine's page. A further segment is
    // not a page: the engine page has no tabs, and the addresses that named
    // them used to fall back to it silently.
    const [rawId, ...extra] = path
      .slice('/customize/engines/'.length)
      .replace(/\/$/, '')
      .split('/');
    if (rawId) {
      if (extra.length > 0) return { type: 'not-found', path };
      try {
        return {
          type: 'connections-engine-edit',
          id: decodeURIComponent(rawId),
        };
      } catch {
        return { type: 'not-found', path };
      }
    }
  }
  if (path === '/customize/engines') {
    return { type: 'connections-engines' };
  }
  if (path === '/customize/tools') {
    return { type: 'connections-tools' };
  }
  if (path.startsWith('/customize/tools/')) {
    const id = path.split('/')[3];
    if (id) {
      return { type: 'connections-tool-edit', id };
    }
  }
  if (path === '/customize/knowledge') {
    return { type: 'connections-knowledge' };
  }
  if (path === COMPUTERS_PATH) {
    return { type: 'connections-computers' };
  }
  const stationSection = parseStationPath(path);
  if (stationSection) return { type: 'station', section: stationSection };
  if (path.startsWith('/developer/')) {
    const segments = path.slice('/developer/'.length).split('/');
    const [tab] = segments;
    if (!tab || !isDeveloperTab(tab)) return { type: 'not-found', path };
    if (segments.length === 1) return { type: 'developer', tab };
    return { type: 'not-found', path };
  }
  if (path === '/projects/new') {
    return { type: 'project-new' };
  }
  // archive#4079: /board/session/:id and /board/task/:projectId/:id
  // URL-reachable only, with no sidebar item (page-frame-registry.ts).
  if (path.startsWith('/board/session/')) {
    const encodedId = path.slice('/board/session/'.length);
    if (!encodedId || encodedId.includes('/')) {
      return { type: 'not-found', path };
    }
    try {
      const id = decodeURIComponent(encodedId).trim();
      return id
        ? { type: 'board', reference: { kind: 'session', id } }
        : { type: 'not-found', path };
    } catch {
      return { type: 'not-found', path };
    }
  }
  if (path.startsWith('/board/task/')) {
    const segments = path.slice('/board/task/'.length).split('/');
    if (segments.length !== 2 || !segments[0] || !segments[1]) {
      return { type: 'not-found', path };
    }
    try {
      const projectId = decodeURIComponent(segments[0]).trim();
      const id = decodeURIComponent(segments[1]).trim();
      return projectId && id
        ? { type: 'board', reference: { kind: 'task', projectId, id } }
        : { type: 'not-found', path };
    } catch {
      return { type: 'not-found', path };
    }
  }
  if (path.startsWith('/automations/')) {
    const encodedName = path.slice('/automations/'.length);
    // `/automations/` is the list; a name has no further segments.
    if (!encodedName) return { type: 'schedule' };
    if (encodedName.includes('/')) return { type: 'not-found', path };
    try {
      const name = decodeURIComponent(encodedName).trim();
      return name ? { type: 'automation', name } : { type: 'not-found', path };
    } catch {
      return { type: 'not-found', path };
    }
  }
  if (path === '/tasks' || path.startsWith('/tasks/')) {
    const encodedTaskId = path.slice('/tasks/'.length);
    if (!encodedTaskId || encodedTaskId.includes('/')) {
      return { type: 'not-found', path };
    }
    try {
      const taskId = decodeURIComponent(encodedTaskId).trim();
      return taskId ? { type: 'task', taskId } : { type: 'not-found', path };
    } catch {
      // A malformed percent escape is not a Task id. Keep the raw path so the
      // normal not-found surface can explain the failed deep link.
      return { type: 'not-found', path };
    }
  }
  const projectPage = path.match(
    /^\/projects\/([^/]+)\/(edit|settings|files)\/?$/,
  );
  if (projectPage) {
    const slug = decodeUrlSelection(projectPage[1]);
    return slug
      ? {
          type: projectPage[2] === 'files' ? 'project-files' : 'project-edit',
          slug,
        }
      : { type: 'not-found', path };
  }
  if (path.match(/^\/projects\/[^/]+\/session-board/)) {
    const slug = path.split('/')[2];
    return { type: 'project-session-board', slug };
  }
  if (path.match(/^\/projects\/[^/]+\/flow-console/)) {
    const slug = path.split('/')[2];
    const runId = new URLSearchParams(search).get('run')?.trim();
    return runId
      ? { type: 'project-flow-console', slug, runId }
      : { type: 'project-flow-console', slug };
  }
  const layoutPaneRoute = path.match(
    /^\/projects\/([^/]+)\/layouts\/([^/]+)\/panes\/([^/]+)\/([^/]+)$/,
  );
  if (path.match(/^\/projects\/[^/]+\/layouts\/[^/]+\/panes(?:\/|$)/)) {
    if (!layoutPaneRoute) return { type: 'not-found', path };
    try {
      const projectSlug = decodeURIComponent(layoutPaneRoute[1]).trim();
      const layoutSlug = decodeURIComponent(layoutPaneRoute[2]).trim();
      const descriptorId = decodeURIComponent(layoutPaneRoute[3]).trim();
      const instanceId = decodeURIComponent(layoutPaneRoute[4]).trim();
      return projectSlug && layoutSlug && descriptorId && instanceId
        ? {
            type: 'workspace-pane',
            projectSlug,
            layoutSlug,
            descriptorId,
            instanceId,
          }
        : { type: 'not-found', path };
    } catch {
      return { type: 'not-found', path };
    }
  }
  const paneRoute = path.match(
    /^\/projects\/([^/]+)\/panes\/([^/]+)\/([^/]+)$/,
  );
  if (path.match(/^\/projects\/[^/]+\/panes(?:\/|$)/)) {
    if (!paneRoute) return { type: 'not-found', path };
    try {
      const projectSlug = decodeURIComponent(paneRoute[1]).trim();
      const descriptorId = decodeURIComponent(paneRoute[2]).trim();
      const instanceId = decodeURIComponent(paneRoute[3]).trim();
      return projectSlug && descriptorId && instanceId
        ? { type: 'workspace-pane', projectSlug, descriptorId, instanceId }
        : { type: 'not-found', path };
    } catch {
      return { type: 'not-found', path };
    }
  }
  // A layout TAB is a path segment: `NavigationStore.setLayoutTab` navigates to
  // `/projects/<p>/layouts/<l>/<tabId>`, and the store's own pathname parse
  // reads that third segment back as `activeTab`. 4-HOME-012's rule is that
  // nothing may be silently DISCARDED — not that a third segment cannot exist —
  // so the tab is NAMED on the view here rather than dropped. Matching it
  // exactly (no fourth segment) keeps a genuinely malformed deep link a 404;
  // `panes` is matched above this point and never reaches here. A tab id this
  // layout no longer declares stays visible in the URL and `LayoutView` falls
  // back to the layout's first tab, which is the behaviour it already has for a
  // remembered-but-deleted tab.
  //
  // Without this, every tab in every layout — including every plugin-provided
  // one — navigated to "Page not found".
  const layoutRoute = path.match(
    /^\/projects\/([^/]+)\/layouts\/([^/]+)(?:\/([^/]+))?\/?$/,
  );
  if (layoutRoute) {
    const tab = layoutRoute[3];
    return {
      type: 'layout',
      projectSlug: layoutRoute[1],
      layoutSlug: layoutRoute[2],
      ...(tab ? { tab } : {}),
    };
  }

  // #2062: a Board is addressed by slug alone — it has no project segment,
  // which is the whole point of the personal scope. The matcher is exact for
  // the same reason the project matcher is.
  //
  // Placed AFTER the layout-tab match rather than before it: the long comment
  // above belongs to that regex, and inserting this between the two made the
  // rationale read as documentation for the Board matcher (#2062). The two patterns are disjoint — `/boards/...` can never match a
  // `/projects/...` path — so the order is a readability choice, not a
  // precedence one.
  const boardSlug = parseBoardPath(path);
  if (boardSlug) return { type: 'personal-board', boardSlug };
  // 4-HOME-012: EXACT, so `/projects/<slug>/<anything-else>` falls through to
  // the not-found below instead of silently rendering the project dashboard.
  // The old `startsWith('/projects/')` catch-all took the second segment and
  // discarded the rest, which directly contradicted the comment three lines
  // down — a stale or mistyped deep link looked like a working one. Every
  // real `/projects/...` route (new, edit, session-board, flow-console,
  // panes, layouts) is matched above this point; a trailing slash stays the
  // same route.
  const projectRoute = path.match(/^\/projects\/([^/]+)\/?$/);
  if (projectRoute?.[1]) {
    return { type: 'project', slug: projectRoute[1] };
  }

  // Empty path is the one root spelling outside the registry's canonical '/'.
  if (path === '') return { type: 'home' };

  // A non-root path that matched no route is a genuine 404. Previously these
  // silently redirected to the last project, hiding broken/stale deep links.
  return { type: 'not-found', path };
}

export function getPathForView(view: NavigationView): string | null {
  switch (view.type) {
    case 'home':
      return '/';
    case 'chats':
      return view.chatId
        ? `/chats/${encodeURIComponent(view.chatId)}`
        : '/chats';
    case 'agents':
      return '/agents';
    case 'guidance':
      return `/guidance${view.selectedId ? `/${encodeURIComponent(view.selectedId)}` : ''}${view.tab ? `?tab=${view.tab}${view.filter ? `&filter=${view.filter}` : ''}` : ''}`;
    case 'apps':
      return `/apps/${view.tab}`;
    case 'registry':
      return view.tab ? `/registry/${view.tab}` : '/registry';
    case 'customize':
      return '/customize';
    case 'connections-models':
      return '/customize/providers';
    case 'connections-model-edit':
      return `/customize/providers/${view.id}`;
    case 'connections-subscription':
      return `/customize/providers/signed-in/${encodeURIComponent(view.id)}`;
    case 'connections-engines':
      return '/customize/engines';
    case 'connections-engine-edit':
      return `/customize/engines/${encodeURIComponent(view.id)}`;
    case 'connections-engine-new':
      return `/customize/engines/new/${encodeURIComponent(view.providerId)}`;
    case 'connections-tools':
      return '/customize/tools';
    case 'connections-tool-edit':
      return `/customize/tools/${view.id}`;
    case 'connections-knowledge':
      return '/customize/knowledge';
    case 'connections-computers':
      return COMPUTERS_PATH;
    case 'station':
      return stationSectionPath(view.section);
    case 'profile':
      return '/profile';
    case 'notifications':
      return '/notifications';
    case 'settings':
      return '/settings';
    case 'appearance':
      return '/appearance';
    case 'developer':
      return view.tab ? `/developer/${view.tab}` : '/developer';
    case 'standing-agents':
      return '/standing-agents';
    case 'schedule':
      return '/automations';
    case 'automation':
      return `/automations/${encodeURIComponent(view.name)}`;
    case 'agent-new':
      return '/agents/new';
    case 'agent-edit':
      return `/agents/${view.slug}`;
    case 'project-new':
      return '/projects/new';
    case 'task':
      return `/tasks/${encodeURIComponent(view.taskId)}`;
    case 'board':
      return view.reference.kind === 'task'
        ? `/board/task/${encodeURIComponent(view.reference.projectId)}/${encodeURIComponent(view.reference.id)}`
        : `/board/session/${encodeURIComponent(view.reference.id)}`;
    case 'project-edit':
      return `/projects/${encodeURIComponent(view.slug)}/settings`;
    case 'project-files':
      return `/projects/${encodeURIComponent(view.slug)}/files`;
    case 'project':
      return `/projects/${view.slug}`;
    case 'project-session-board':
      return `/projects/${view.slug}/session-board`;
    case 'project-flow-console':
      return view.runId
        ? `/projects/${view.slug}/flow-console?run=${encodeURIComponent(view.runId)}`
        : `/projects/${view.slug}/flow-console`;
    case 'workspace-pane':
      return view.layoutSlug
        ? `/projects/${encodeURIComponent(view.projectSlug)}/layouts/${encodeURIComponent(view.layoutSlug)}/panes/${encodeURIComponent(view.descriptorId)}/${encodeURIComponent(view.instanceId)}`
        : `/projects/${encodeURIComponent(view.projectSlug)}/panes/${encodeURIComponent(view.descriptorId)}/${encodeURIComponent(view.instanceId)}`;
    case 'personal-board':
      return boardPath(view.boardSlug);
    case 'layout':
      return `/projects/${view.projectSlug}/layouts/${view.layoutSlug}${
        view.tab ? `/${view.tab}` : ''
      }`;
    default:
      return null;
  }
}

/**
 * Returns Station's semantic parent, independent of browser arrival history.
 *
 * A parent is DECLARED here, never assumed. The fallback used to be
 * `{ type: 'home' }`, which handed every unlisted view a parent it does not
 * have: a top-level sidebar destination is not below anything, so the single
 * consumer of this — `app.escapeUp` in App.tsx — was armed on those pages and
 * Escape navigated away from them. #1582 H3 measured it on Schedule (open Add
 * Job, Escape closes the dialog, Escape again lands on Home), but the dialog
 * was never involved: one Escape on the resting page did the same, and so did
 * Agents, Connections, Plugins, Guidance, Review, Notifications, Developer and
 * Profile. `null` means "no level up", which is what those pages are.
 */
export function getParentView(view: NavigationView): NavigationView | null {
  switch (view.type) {
    case 'home':
    case 'chats':
      return null;
    // Top-level destinations: nothing above them to go up to.
    case 'agents':
    case 'customize':
    case 'guidance':
    case 'apps':
    case 'developer':
    case 'schedule':
    case 'notifications':
    case 'profile':
    case 'appearance':
      return null;
    case 'agent-edit':
    case 'agent-new':
      return { type: 'agents' };
    case 'automation':
      return { type: 'schedule' };
    case 'connections-model-edit':
    case 'connections-subscription':
      return { type: 'connections-models' };
    case 'connections-engine-edit':
    case 'connections-engine-new':
      return { type: 'connections-engines' };
    // Computers is hidden: it has no door and no parent.
    case 'connections-computers':
      return null;
    case 'station':
      return view.section === 'overview'
        ? null
        : { type: 'station', section: 'overview' };
    case 'connections-tool-edit':
      return { type: 'connections-tools' };
    case 'connections-models':
    case 'connections-engines':
    case 'connections-tools':
    case 'connections-knowledge':
      return { type: 'customize' };
    case 'project-edit':
    case 'project-files':
    case 'project-session-board':
    case 'project-flow-console':
      return { type: 'project', slug: view.slug };
    case 'workspace-pane':
      return view.layoutSlug
        ? {
            type: 'layout',
            projectSlug: view.projectSlug,
            layoutSlug: view.layoutSlug,
          }
        : { type: 'project', slug: view.projectSlug };
    case 'layout':
      return { type: 'project', slug: view.projectSlug };
    // #2062: a Board is a top-level place of its own — the panel lists it
    // beside Activity, not under anything — so there is no level up. Declared
    // rather than left to the `default`, which is what this switch's own
    // docblock asks for.
    case 'personal-board':
    case 'task':
    // Settings behaves as a full-page overlay of Home rather than a sibling
    // destination, and its Escape has always closed back to Home.
    case 'settings':
    case 'project':
    case 'project-new':
    case 'board':
    case 'not-found':
      return { type: 'home' };
    // Each catalogue page goes up to the place it is opened from: Skills,
    // Customize › Tools, or Apps › Discover for layouts and kits, which have
    // no opener of their own on a direct load.
    case 'registry':
      return view.tab === 'skills'
        ? { type: 'guidance', tab: 'skills' }
        : view.tab === 'integrations'
          ? { type: 'connections-tools' }
          : { type: 'apps', tab: 'discover' };
    default:
      return null;
  }
}
