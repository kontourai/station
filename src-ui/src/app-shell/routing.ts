import {
  BUILTIN_REVIEW_LAYOUT,
  projectReviewLayoutHref,
} from '@kontourai/station-contracts/layout';
import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';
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
import { agentPagePath, isAgentPageTab } from './agent-routes';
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

const RETIRED_INBOX_PATHS = new Set(['/notifications', '/notifications/']);

export function legacyCodingChatPath(chatId: string | null): string {
  return chatId && chatId !== '.' && chatId !== '..'
    ? `/chats/${encodeURIComponent(chatId)}`
    : '/chats';
}

export function getLegacyPathRedirect(path: string): string | null {
  const queryIndex = path.indexOf('?');
  const pathname = queryIndex >= 0 ? path.slice(0, queryIndex) : path;
  const search = queryIndex >= 0 ? path.slice(queryIndex + 1) : '';
  const preserveSearch = (canonicalPath: string) =>
    `${canonicalPath}${search ? `?${search}` : ''}`;
  // Resolve explicit project review links first. An activity selector owns
  // navigation on other legacy paths and is consumed in this rewrite.
  const legacyParams = new URLSearchParams(search);
  const reviewQueue = RETIRED_REVIEW_QUEUE_PATHS.has(pathname);
  const projectSlug = reviewQueue ? legacyParams.get('project')?.trim() : null;
  const alertKeys = legacyParams.has('openedNotification')
    ? ['openedNotification', 'station']
    : [];
  const keepParams = (keys: readonly string[]) =>
    keys.flatMap((key) => {
      const value = legacyParams.get(key);
      return value === null ? [] : [[key, value] as const];
    });
  const withParams = (
    target: string,
    params: readonly (readonly [string, string])[],
  ) => {
    if (!params.length) return target;
    const query = params
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join('&');
    return `${target}${target.includes('?') ? '&' : '?'}${query}`;
  };
  if (projectSlug) {
    if (projectSlug === '.' || projectSlug === '..') return '/projects/';
    const selector = ['receipt', 'change', 'review'].find((key) =>
      legacyParams.get(key)?.trim(),
    );
    const reviewPath = withParams(
      projectReviewLayoutHref(
        projectSlug,
        selector
          ? { [selector]: legacyParams.get(selector) as string }
          : undefined,
      ),
      keepParams(alertKeys),
    );
    return getLegacyPathRedirect(reviewPath) ?? reviewPath;
  }

  const retiredInbox = RETIRED_INBOX_PATHS.has(pathname);
  const retiredReview =
    reviewQueue || pathname === '/review' || pathname === '/review/';
  const retiredActivity = RETIRED_ACTIVITY_PATHS.has(pathname);
  if (retiredActivity || legacyParams.get('surface') === 'activity') {
    const session = legacyParams.get('session')?.trim();
    if (session) {
      const target =
        retiredActivity ||
        retiredInbox ||
        retiredReview ||
        !pathname.startsWith('/') ||
        pathname.startsWith('//') ||
        pathname.includes('\\')
          ? '/'
          : pathname;
      const chat = withParams(target, [
        ['surface', 'chat'],
        ['session', session],
        ...(legacyParams.get('focus') === 'evidence'
          ? [['focus', 'evidence'] as const]
          : []),
        ...keepParams([
          'messageSession',
          'messageDirection',
          'messageRequest',
          ...alertKeys,
          'dock',
          'chat',
        ]),
      ]);
      return getLegacyPathRedirect(chat) ?? chat;
    }
    if (!retiredInbox)
      return withParams(INBOX_PATH, keepParams([...alertKeys, 'dock', 'chat']));
  }

  if (retiredInbox) {
    for (const key of ['category', 'from', 'to', 'view'])
      legacyParams.delete(key);
    if (legacyParams.get('surface') === 'activity') {
      legacyParams.delete('surface');
      legacyParams.delete('session');
      legacyParams.delete('focus');
    }
    const query = legacyParams.toString();
    return query ? `${INBOX_PATH}?${query}` : INBOX_PATH;
  }
  if (retiredReview) {
    return withParams(INBOX_PATH, keepParams(alertKeys));
  }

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
      return project
        ? `${legacyCodingChatPath(legacyParams.get('chat'))}?project=${project}`
        : base;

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

  if (
    pathname === '/registry/integrations' ||
    pathname.startsWith('/registry/integrations/')
  )
    return '/customize/tools/new?from=list';
  if (
    pathname === '/registry/skills' ||
    pathname.startsWith('/registry/skills/')
  )
    return '/skills?tab=browse';
  const legacySkills = pathname.match(
    /^\/(guidance|prompts|playbooks|manage\/prompts|commands)(?:\/(.*))?$/,
  );
  if (legacySkills) {
    const params = new URLSearchParams(search);
    if (
      legacySkills[1] === 'commands' ||
      params.get('tab') === 'commands' ||
      params.get('filter') === 'commands'
    )
      params.set('filter', 'command');
    if (params.get('tab') !== 'browse') params.delete('tab');
    const selection = legacySkills[2] ? `/${legacySkills[2]}` : '';
    return `/skills${selection}${params.size ? `?${params}` : ''}`;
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

  const redirectPrefix = (legacyPrefix: string, canonicalPrefix: string) => {
    if (pathname !== legacyPrefix && !pathname.startsWith(`${legacyPrefix}/`)) {
      return null;
    }
    // A bare trailing slash is dropped here, so the canonical address needs
    // no second redirect.
    const rawSuffix = pathname.slice(legacyPrefix.length);
    const suffix = rawSuffix === '/' ? '' : rawSuffix;
    return preserveSearch(`${canonicalPrefix}${suffix}`);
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
  const legacyAgentPath = pathname.match(/^\/agents\/([^/]+)\/workflows$/);
  if (legacyAgentPath) {
    return preserveSearch(`/agents/${legacyAgentPath[1]}`);
  }

  const prefixRedirects = [
    // Playbooks are Skills. The retired paths land on the surface that
    // absorbed them rather than on a tab that no longer exists.
    ['/integrations', '/customize/tools'],
    ['/manage/agents', '/agents'],
    ['/manage/plugins', '/apps/library'],
    // Plugins and the Registry's Plugins catalogue are Apps' Library and
    // Discover; an installed plugin's link keeps its name.
    ['/plugins', '/apps/library'],
    ['/manage/integrations', '/customize/tools'],
    ['/manage/providers', '/customize/providers'],
  ] as const;
  for (const [legacyPrefix, canonicalPrefix] of prefixRedirects) {
    const redirect = redirectPrefix(legacyPrefix, canonicalPrefix);
    if (redirect) return redirect;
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
  const legacyUsage = pathname.match(/^\/stats(?:\/([^/]+))?\/?$/);
  if (legacyUsage)
    return preserveSearch(
      legacyUsage[1] ? `/usage/${legacyUsage[1]}` : '/usage',
    );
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
  const orbitId = decodeUrlSelection(
    path.match(/^\/standing-agents\/([^/]+)\/?$/)?.[1],
  );
  if (orbitId) return { type: 'standing-agents', orbitId };
  const chats = path.match(/^\/chats(?:\/([^/]+))?\/?$/);
  if (chats) {
    const chatId = decodeUrlSelection(chats[1]);
    if (chatId) return { type: 'chats', chatId };
    if (!chats[1]) return { type: 'chats' };
  }

  const usage = path.match(/^\/usage(?:\/([^/]+))?\/?$/);
  if (usage) {
    const chatId = usage[1]
      ? decodeUrlSelection(usage[1])
      : new URLSearchParams(search).get('chat');
    if (!usage[1] || chatId)
      return { type: 'chats', usage: true, ...(chatId ? { chatId } : {}) };
  }

  if (path.startsWith('/agents/')) {
    if (path === '/agents/') return { type: 'agents' };
    const [encodedSlug, segment, ...extra] = path
      .slice('/agents/'.length)
      .replace(/\/$/, '')
      .split('/');
    const slug = decodeUrlSelection(encodedSlug);
    if (!slug || extra.length > 0) return { type: 'not-found', path };
    if (slug === 'new')
      return segment ? { type: 'not-found', path } : { type: 'agent-new' };
    if (!segment || segment === 'edit') return { type: 'agent-edit', slug };
    return isAgentPageTab(segment)
      ? { type: 'agent-edit', slug, tab: segment }
      : { type: 'not-found', path };
  }

  if (path === '/skills' || path.startsWith('/skills/')) {
    const params = new URLSearchParams(search);
    const tab = params.get('tab');
    const filter = params.get('filter');
    const selectedId = decodeUrlSelection(path.split('/')[2]);
    return {
      type: 'guidance',
      tab: tab === 'browse' ? 'browse' : 'skills',
      ...(filter === 'command' ||
      filter === 'written' ||
      filter === 'added' ||
      filter === 'apps'
        ? { filter }
        : {}),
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
    case 'chats': {
      const base = view.usage ? '/usage' : '/chats';
      return view.chatId ? `${base}/${encodeURIComponent(view.chatId)}` : base;
    }
    case 'agents':
      return '/agents';
    case 'guidance': {
      const query = new URLSearchParams();
      if (view.tab === 'browse') query.set('tab', 'browse');
      if (view.filter) query.set('filter', view.filter);
      return `/skills${view.selectedId ? `/${encodeURIComponent(view.selectedId)}` : ''}${query.size ? `?${query}` : ''}`;
    }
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
      return INBOX_PATH;
    case 'settings':
      return '/settings';
    case 'appearance':
      return '/appearance';
    case 'developer':
      return view.tab ? `/developer/${view.tab}` : '/developer';
    case 'standing-agents':
      return view.orbitId
        ? `/standing-agents/${encodeURIComponent(view.orbitId)}`
        : '/standing-agents';
    case 'schedule':
      return '/automations';
    case 'automation':
      return `/automations/${encodeURIComponent(view.name)}`;
    case 'agent-new':
      return '/agents/new';
    case 'agent-edit':
      return agentPagePath(view.slug, view.tab);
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
    case 'apps':
    case 'developer':
    case 'schedule':
    case 'notifications':
    case 'profile':
    case 'appearance':
      return null;
    case 'guidance':
      return view.selectedId
        ? { type: 'guidance', filter: view.filter }
        : { type: 'customize' };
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
      return { type: 'apps', tab: 'discover' };
    default:
      return null;
  }
}
