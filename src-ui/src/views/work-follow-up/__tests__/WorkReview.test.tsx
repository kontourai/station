// @vitest-environment jsdom

import type { LayoutConfig } from '@kontourai/station-contracts/layout';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import ReviewDraft from '../ReviewDraft';
import WorkReview from '../WorkReview';

const host = vi.hoisted(() => ({
  scope: {
    apiBase: 'https://station.test',
    authorityKey: 'owner',
    isCurrent: () => true,
  },
  navigate: vi.fn(),
  online: true,
  enabled: true,
  apps: true,
  supported: true,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => host.scope,
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: host.navigate }),
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () =>
    new Set(host.enabled ? ['work-follow-up', 'pane-apps'] : []),
}));
vi.mock('../../../hooks/useOnline', () => ({
  useStationAnswers: () => host.online,
  useOnline: () => host.online,
}));
vi.mock('../../../contexts/ProjectsContext', () => ({
  useScopedProjectsQuery: () => ({
    data: [
      { id: 'a', slug: 'web', name: 'Web' },
      { id: 'b', slug: 'research', name: 'Research' },
    ],
  }),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  usePluginPaneAppsCapability: () => ({ data: host.supported }),
  usePluginsQuery: () => ({
    data: [
      {
        name: 'charts',
        hasBundle: true,
        installationReadiness: { state: 'ready' },
      },
    ],
  }),
  usePersonalLayoutsQuery: () => ({
    data: host.apps
      ? [{ id: 'chart', slug: 'plot', name: 'Chart', plugin: 'charts' }]
      : [],
  }),
}));

const created = '2026-12-01T00:00:00Z';
const projects = [
  { id: 'a', slug: 'web' },
  { id: 'b', slug: 'research' },
];
const saved: LayoutConfig = {
  id: 'saved',
  slug: 'mine',
  name: 'My view',
  type: 'custom',
  createdAt: created,
  updatedAt: created,
  owner: {
    kind: 'principal',
    principal: humanPrincipal('oidc', 'alice', 'Alice'),
  },
  config: {
    workReview: {
      version: 1,
      projects,
      order: 'oldest-first',
      presentation: 'grouped',
      rankedOnly: false,
      evidence: true,
      app: { id: 'chart', slug: 'plot' },
    },
  },
};
function page(id: string) {
  const pull = {
    provider: id === 'a' ? 'github' : 'gitlab',
    host: 'forge.test',
    repository: { owner: 'team', name: id === 'a' ? 'web' : 'research' },
    ref: '9',
  };
  const observedAt = new Date().toISOString();
  const base = {
    taskCreatedAt: created,
    status: 'blocked',
    evidence: '/api/tasks/first',
  };
  return {
    audience: 'private',
    projectId: id,
    projectSlug: id === 'a' ? 'web' : 'research',
    revision: 'private-revision',
    coverage: 'complete',
    observedAt,
    claims: null,
    coordinatorSlots: null,
    taskDependencies: 'unknown',
    tasks: [
      {
        ...base,
        taskId: 'first',
        title: id === 'a' ? 'Private release' : 'Private paper',
        blocker: { kind: 'repair', reason: 'limit', at: created },
      },
      {
        ...base,
        taskId: 'next',
        title: 'Schema',
        evidence: '/api/tasks/next',
        blocker: {
          kind: 'pull-request-checks',
          pullRequest: pull,
          at: '2026-12-02T00:00:00Z',
        },
        pulls: [
          {
            ...pull,
            origin: 'task-declared',
            availability: 'observed',
            observedAt,
            state: 'OPEN',
            head: 'abc123',
            waits: [{ chat: 'secret' }],
          },
        ],
      },
      {
        ...base,
        taskId: 'unknown',
        title: 'Unverified',
        evidence: '/api/tasks/unknown',
      },
    ],
  };
}
const requests =
  vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const selection =
  vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const ok = (data: unknown) => Response.json({ success: true, data });
const denied = () =>
  Response.json({ success: false, error: 'Denied' }, { status: 403 });
function choose(name: string, option: string) {
  fireEvent.click(
    screen.getByRole('button', { name: new RegExp(`^${name},`) }),
  );
  fireEvent.click(screen.getByRole('menuitemradio', { name: option }));
}
const click = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));
beforeEach(() => {
  host.navigate.mockClear();
  host.online = host.enabled = host.apps = host.supported = true;
  setClientCredentialResolver(() => ({
    origin: host.scope.apiBase,
    requestAuthority: host.scope,
  }));
  requests
    .mockReset()
    .mockImplementation(async (url) =>
      ok(page(new URL(url).searchParams.get('projectId')!)),
    );
  selection.mockReset().mockImplementation(async () => ok(null));
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
    new URL(url).searchParams.get('projection') === 'review-selection'
      ? selection(url, init)
      : requests(url, init),
  );
});
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});
function mount(props: React.ComponentProps<typeof WorkReview>) {
  const client = new QueryClient();
  const element = () => (
    <QueryClientProvider client={client}>
      <WorkReview {...props} />
    </QueryClientProvider>
  );
  const result = render(element());
  return { ...result, update: () => result.rerender(element()) };
}

test('reorders and regroups the same evidence without dispatch, saves settings only, then rechecks the Task', async () => {
  mount({
    projectId: 'a',
    policy: { order: 'downstream-impact', packageDigest: 'source' },
  });
  expect(
    screen
      .getByRole('status', { name: 'Loading blocked Tasks' })
      .getAttribute('aria-busy'),
  ).toBe('true');
  expect(screen.queryByRole('button', { name: 'Save as my view' })).toBeNull();
  expect(await screen.findByText('Proposed · Schema')).toBeTruthy();
  expect(screen.getByText(/1 chat waiting on this change/)).toBeTruthy();
  choose('Presentation', 'Grouped by rank');
  expect(screen.getByText('Insufficient evidence')).toBeTruthy();
  expect(screen.getByText('Proposed · Schema')).toBeTruthy();
  choose('Ranking', 'Oldest wait first');
  expect(screen.getByText('Proposed · Private release')).toBeTruthy();
  expect(screen.getByText(/Wait time unknown/)).toBeTruthy();
  click('Expand evidence');
  choose('Show', 'Ranked only');
  expect(screen.queryByText('Unverified')).toBeNull();
  expect(requests).toHaveBeenCalledTimes(1);
  expect(selection).not.toHaveBeenCalled();
  requests.mockImplementationOnce(async () =>
    ok({ slug: 'review-copy', name: 'Blocked Tasks' }),
  );
  click('Save as my view');
  click('Save privately');
  await screen.findByRole('button', { name: 'Open saved view' });
  const [url, init] = requests.mock.calls[1];
  expect(url).toBe('https://station.test/api/me/layouts');
  expect(init?.method).toBe('POST');
  expect(JSON.parse(String(init?.body))).toEqual({
    slug: expect.stringMatching(/^review-/),
    name: 'Blocked Tasks',
    subject: { kind: 'project', projectSlug: 'web' },
    config: {
      workReview: {
        version: 1,
        projects: [projects[0]],
        order: 'oldest-first',
        presentation: 'grouped',
        rankedOnly: true,
        evidence: true,
      },
    },
  });
  requests.mockImplementationOnce(async () =>
    ok({ id: 'first', createdAt: created, projectId: 'a' }),
  );
  click('Open Task Private release');
  await waitFor(() =>
    expect(host.navigate).toHaveBeenCalledWith('/tasks/first', {
      taskView: 'conversation',
    }),
  );
  expect(requests.mock.calls[2][0]).toBe(
    'https://station.test/api/tasks/first',
  );
});

test('a saved cross-Project link withdraws the entire result on failed refresh, offline or changed access', async () => {
  const ui = mount({ saved });
  await screen.findByText('Proposed · Private paper');
  expect(screen.getByText('Proposed · Private release')).toBeTruthy();
  expect(screen.getByText(/Waiting on checks · team\/web#9/)).toBeTruthy();
  expect(screen.getByText(/Waiting on checks · team\/research!9/)).toBeTruthy();
  click('Swap Projects');
  expect(screen.getAllByRole('region')[0].getAttribute('aria-label')).toBe(
    'research',
  );
  expect(requests).toHaveBeenCalledTimes(2);
  expect(selection).not.toHaveBeenCalled();
  requests.mockImplementationOnce(async () => denied());
  click('Refresh');
  expect(screen.queryByText(/Private paper/)).toBeNull();
  await screen.findByText(/Access denied/);
  expect(screen.queryByText(/Private release/)).toBeNull();
  click('Refresh');
  await screen.findByText('Proposed · Private release');
  host.online = false;
  ui.update();
  expect(screen.getByText(/Offline/)).toBeTruthy();
  expect(screen.queryByText(/Private release/)).toBeNull();
  ui.unmount();
  host.online = true;
  requests.mockImplementation(async () => denied());
  mount({ saved });
  await screen.findByText(/Access denied/);
  expect(screen.queryByText(/Private paper/)).toBeNull();
});

test('a stale partial answer, an incompatible host, and a confirmed empty read are distinct', async () => {
  requests.mockImplementationOnce(async () =>
    ok({ ...page('a'), coverage: 'page', observedAt: created }),
  );
  mount({ projectSlug: 'web' });
  await screen.findByText(/First 3 Tasks only.*Stale/);
  expect(screen.queryByText(/Proposed ·/)).toBeNull();
  requests.mockImplementationOnce(async () => ok({ items: [] }));
  click('Refresh');
  await screen.findByText(/update Station/);
  expect(screen.queryByText(/Private release/)).toBeNull();
  requests.mockImplementationOnce(async () => ok({ ...page('a'), tasks: [] }));
  click('Refresh');
  await screen.findByText('No blocked Tasks');
});

test('missing, old and refused companion apps leave the reader and Task checks intact', async () => {
  host.apps = false;
  const ui = mount({ saved });
  await screen.findByText(/App unavailable/);
  expect(screen.queryByRole('button', { name: 'Open app' })).toBeNull();
  host.apps = true;
  host.supported = false;
  ui.update();
  expect(screen.queryByRole('button', { name: 'Open app' })).toBeNull();
  host.supported = true;
  ui.update();
  const app = {
    slug: 'plot',
    id: 'chart',
    config: { plugin: 'charts', tabs: [{ id: 'plot' }] },
  };
  requests.mockImplementationOnce(async () =>
    ok({ ...app, paneReferences: { unavailableTabIds: ['plot'] } }),
  );
  click('Open app');
  await screen.findByText(/App unavailable/);
  expect(host.navigate).not.toHaveBeenCalled();
  expect(screen.getByText('Proposed · Private paper')).toBeTruthy();
  requests.mockImplementationOnce(async () => ok(app));
  click('Open app');
  await waitFor(() =>
    expect(host.navigate).toHaveBeenCalledWith('/boards/plot'),
  );
  requests.mockImplementationOnce(async () => denied());
  click('Open Task Private paper');
  await screen.findByText(/Task changed or unavailable/);
  expect(screen.queryByText(/Private paper/)).toBeNull();
  expect(host.navigate).toHaveBeenCalledTimes(1);
});

test('no Project read for mismatched subjects, unknown definitions or disabled preview', () => {
  mount({
    saved: { ...saved, subject: { kind: 'project', projectSlug: 'web' } },
  }).unmount();
  mount({
    saved: { ...saved, config: { workReview: { version: 2 } } },
  }).unmount();
  host.enabled = false;
  mount({ projectId: 'a' });
  expect(selection).not.toHaveBeenCalled();
  expect(screen.getByText(/Work map is off/)).toBeTruthy();
  expect(requests).not.toHaveBeenCalled();
});

test('a saved draft reads no live facts until a Project is chosen and carries only order and presentation', async () => {
  requests.mockResolvedValueOnce(
    ok({
      revision: 'one',
      previous: null,
      current: {
        order: 'oldest-first',
        scope: 'exclude-tooling',
        trigger: 'monday',
        coordinator: 'coordinate',
        reviewer: 'release-review',
        destination: 'plan',
        presentation: 'grouped',
      },
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ReviewDraft onClose={() => {}} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Preview draft' }));
  click('Try on live Tasks…');
  await screen.findByRole('button', { name: 'Project, Choose a Project' });
  expect(requests.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    '/api/pull-request-feedback/work-map/review-draft',
  ]);
  choose('Project', 'Web');
  expect(await screen.findByText('Proposed · Private release')).toBeTruthy();
  expect(screen.getByText('Insufficient evidence')).toBeTruthy();
  expect(requests).toHaveBeenCalledTimes(2);
  click('Back to draft');
  expect(screen.getByText('Review preview')).toBeTruthy();
  expect(screen.queryByText('Proposed · Private release')).toBeNull();
});

test('a second save after editing keeps both views private and uses a new identity', async () => {
  mount({ projectSlug: 'web' });
  await screen.findByText('Private release');
  choose('Second Project', 'Research');
  await screen.findByText('Private paper');
  requests
    .mockClear()
    .mockImplementation(async () =>
      ok({ slug: 'review-copy', name: 'Both teams' }),
    );
  click('Save as my view');
  fireEvent.change(screen.getByRole('textbox', { name: 'View name' }), {
    target: { value: 'Both teams' },
  });
  click('Save privately');
  await screen.findByRole('button', { name: 'Open saved view' });
  choose('Presentation', 'Grouped by rank');
  click('Save a private copy');
  click('Save privately');
  await screen.findByRole('button', { name: 'Open saved view' });
  expect(requests).toHaveBeenCalledTimes(2);
  const [first, second] = requests.mock.calls.map(([, init]) =>
    JSON.parse(String(init?.body)),
  );
  expect(first.subject).toBeUndefined();
  expect(first.config.workReview.projects).toEqual(projects);
  expect(first.config.workReview.presentation).toBe('compact');
  expect(second.slug).not.toBe(first.slug);
  expect(second.subject).toBeUndefined();
  expect(second.name).toBe('Both teams copy');
  expect(second.config.workReview.presentation).toBe('grouped');
});

const offer = {
  name: 'review',
  author: 'Research',
  version: '2.1.0',
  question: 'What is waiting?',
  order: 'downstream-impact',
  packageDigest: `sha256:${'a'.repeat(64)}`,
};

test('the optional order follows reviewed bytes until a person picks a ranking', async () => {
  selection.mockResolvedValueOnce(ok(offer));
  mount({ projectId: 'a' });
  await screen.findByText('Proposed · Schema');
  expect(screen.getByText(offer.question)).toBeTruthy();
  fireEvent.click(screen.getByText(/Suggested by Research/));
  expect(screen.getByText(new RegExp(offer.packageDigest))).toBeTruthy();
  choose('Presentation', 'Grouped by rank');
  expect(requests).toHaveBeenCalledTimes(1);
  expect(selection).toHaveBeenCalledTimes(1);
  click('Refresh');
  await screen.findByText('Private release');
  await waitFor(() => expect(screen.queryByText(offer.question)).toBeNull());
  expect(screen.queryByText(/Proposed ·/)).toBeNull();
  expect(screen.getAllByText(/No ranking selected/)).toHaveLength(3);
  selection.mockResolvedValueOnce(
    ok({ ...offer, order: 'oldest-first', author: 'Library' }),
  );
  click('Refresh');
  await screen.findByText('Proposed · Private release');
  expect(screen.getByText(/Suggested by Library/)).toBeTruthy();
  choose('Ranking', 'No ranking');
  click('Refresh');
  await screen.findByText('Private release');
  expect(screen.queryByText(/Proposed ·|Suggested by Library/)).toBeNull();
  expect(selection).toHaveBeenCalledTimes(3);
  expect(requests).toHaveBeenCalledTimes(4);
});

test('a refused offer leaves the ordinary Task reader and explicit ranking available', async () => {
  selection.mockResolvedValueOnce(denied());
  mount({ projectId: 'a' });
  await screen.findByText('Suggested ranking unavailable');
  await screen.findByText('Private release');
  expect(screen.queryByText(/Proposed ·/)).toBeNull();
  choose('Ranking', 'Oldest wait first');
  expect(screen.getByText('Proposed · Private release')).toBeTruthy();
  expect(requests).toHaveBeenCalledTimes(1);
  expect(selection).toHaveBeenCalledTimes(1);
});
