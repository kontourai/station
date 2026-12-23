/** @vitest-environment jsdom */

/**
 * #5869: the Automations settings with the new item triggers preview, mounted
 * whole with the real SDK hooks; only the network is stubbed.
 */
import {
  AUTOMATION_POLL_STREAM_REASONS,
  type AutomationPollStreamRecord,
} from '@kontourai/station-contracts/automation';
import { _setApiBase } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  AUTOMATION_STREAM_CLOCK_MS,
  AUTOMATION_STREAM_REFRESH_MS,
} from '../AutomationStreams';
import { AutomationsSection } from '../AutomationsSection';

const PREVIEW = 'github-automation-new-items';
const NOW = Date.parse('2026-11-06T12:00:00.000Z');
const GRANT = { projectId: 'p1', agentId: 'a1', actions: ['dispatch-task'] };
const ACTION = { kind: 'dispatch-task', projectId: 'p1', agentId: 'a1' };

const SOURCE = {
  id: 'source-1',
  kind: 'github-poll',
  name: 'Main',
  repository: 'acme/widgets',
  enabled: true,
  grants: [GRANT],
};
const rule = (id: string, type: string, where: object, mode = 'live') => ({
  id,
  name: id,
  mode,
  sourceId: 'source-1',
  match: { type, where },
  action: ACTION,
  rateLimit: { maxStartsPerHour: 2 },
});
const WORKFLOW = rule('Diagnose red main', 'github.workflow_run.completed', {});
const ISSUES = rule('Triage issues', 'github.issue.opened', {
  'issue.author_association': ['OWNER', 'MEMBER'],
});
const OUTSIDE_PRS = rule('Review outside PRs', 'github.pull_request.opened', {
  'pull_request.author_association': ['CONTRIBUTOR'],
});

const stream = (
  name: AutomationPollStreamRecord['stream'],
  extra: Partial<AutomationPollStreamRecord> = {},
): AutomationPollStreamRecord => ({
  stream: name,
  lastPolledAt: new Date(NOW - 5 * 60_000).toISOString(),
  lastOutcome: extra.reason ? 'unavailable' : 'ok',
  nextDueAt: new Date(NOW + 10 * 60_000).toISOString(),
  ...extra,
});

type World = {
  source?: object;
  previews: string[];
  rules: object[];
  streams: AutomationPollStreamRecord[];
  topOutcome?: string;
  deliveries?: object[];
  resetStatus?: number;
  enableStatus?: number;
};
let world: World;
const requests: { method: string; path: string }[] = [];

const clients: QueryClient[] = [];
function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <AutomationsSection />
    </QueryClientProvider>,
  );
}

function respond(data: unknown, status = 200, code?: string) {
  return Response.json(
    status < 400
      ? { success: true, data }
      : { success: false, error: data, ...(code ? { code } : {}) },
    { status },
  );
}

beforeEach(() => {
  _setApiBase('http://station.test');
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  requests.length = 0;
  world = {
    previews: [PREVIEW],
    rules: [WORKFLOW, ISSUES],
    streams: [stream('workflow_run'), stream('issue')],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://station.test');
      const method = init?.method ?? 'GET';
      requests.push({ method, path: url.pathname });
      const path = url.pathname;
      if (path.endsWith('/api/feature-previews'))
        return respond(
          [PREVIEW, 'automation-steps'].map((id) => ({
            id,
            label: id,
            description: id,
            enabled: world.previews.includes(id),
          })),
        );
      if (path.endsWith('/automations/sources'))
        return respond({
          configurationFingerprint: 'f'.repeat(64),
          sources: [world.source ?? SOURCE],
        });
      if (path.endsWith('/automations/rules'))
        return respond({
          configurationFingerprint: 'f'.repeat(64),
          rules: world.rules,
        });
      if (path.endsWith('/automations/episodes'))
        return respond({ episodes: [] });
      if (path.endsWith('/automations/deliveries'))
        return respond({
          deliveries: world.deliveries ?? [],
          polls: [
            {
              sourceId: 'source-1',
              lastPolledAt: new Date(NOW - 5 * 60_000).toISOString(),
              lastOutcome: world.topOutcome ?? 'ok',
              streams: world.streams,
            },
          ],
        });
      if (method === 'PUT' && path.endsWith('/sources/source-1/enable')) {
        if ((world.enableStatus ?? 200) !== 200)
          return respond(
            'This source grants isolated repair or publication; enable it from the isolated repair surface.',
            world.enableStatus,
            'repair_surface_required',
          );
        world.source = { ...SOURCE, enabled: true };
        return respond({});
      }
      if (method === 'POST' && path.includes('/streams/')) {
        const status = world.resetStatus ?? 200;
        if (status === 200)
          world.streams = world.streams.filter((s) => s.stream !== 'issue');
        return status === 200
          ? respond({})
          : respond(
              'That stream has not stopped, so there is nothing to start again.',
              status,
              'automation_stream_not_stopped',
            );
      }
      return respond('not found', 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** The source's health chip: its own chip, not a stream's. */
const health = () => {
  const row = sourceRow();
  const streams = within(row).getByRole('list', { name: 'Streams of Main' });
  return within(row)
    .queryAllByText(
      /^(Working|Needs you|Needs a look|Waiting|First look soon)$/,
    )
    .filter((chip) => !streams.contains(chip))
    .map((chip) => chip.textContent);
};
const streamRow = (name: string) =>
  screen.getByTestId(`automation-stream-source-1-${name}`);
const sourceRow = () =>
  within(screen.getByRole('region', { name: /^Sources/ })).getAllByRole(
    'listitem',
  )[0] as HTMLElement;

test('each armed stream says when it looked and when it looks next; one with no rule and no record is not listed', async () => {
  mount();
  const streams = await screen.findByRole('list', { name: 'Streams of Main' });
  expect(within(streams).getAllByRole('listitem')).toHaveLength(2);
  expect(streamRow('workflow_run').textContent).toContain('Workflow runs');
  expect(streamRow('workflow_run').textContent).toContain('Working');
  expect(streamRow('workflow_run').textContent).toMatch(
    /Looked 5m ago · next \d{1,2}:\d{2}/,
  );
  expect(streamRow('issue').textContent).toContain('Working');
  // No rule names pull requests and it has never looked: nothing to say.
  expect(
    screen.queryByTestId('automation-stream-source-1-pull_request'),
  ).toBeNull();
});

test('a source that is off is one line: no stream rows and no health', async () => {
  world.source = { ...SOURCE, enabled: false };
  mount();
  await within(
    await screen.findByRole('region', { name: /^Sources/ }),
  ).findByText('paused');
  expect(screen.queryByRole('list', { name: 'Streams of Main' })).toBeNull();
  expect(screen.queryByText(/^(Working|Needs you|Needs a look)$/)).toBeNull();
});

test('Turn on resumes a paused source at the listed fingerprint', async () => {
  world.source = { ...SOURCE, enabled: false };
  mount();
  fireEvent.click(
    within(await screen.findByRole('region', { name: /^Sources/ })).getByRole(
      'button',
      { name: 'Turn on' },
    ),
  );
  await screen.findByRole('list', { name: 'Streams of Main' });
  expect(
    requests.filter(
      (r) =>
        r.method === 'PUT' &&
        r.path.endsWith('/automations/sources/source-1/enable'),
    ),
  ).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Turn on' })).toBeNull();
});

test('a refused Turn on is said on that source', async () => {
  world.source = { ...SOURCE, enabled: false };
  world.enableStatus = 409;
  mount();
  fireEvent.click(
    within(await screen.findByRole('region', { name: /^Sources/ })).getByRole(
      'button',
      { name: 'Turn on' },
    ),
  );
  expect(await within(sourceRow()).findByText('Not turned on')).toBeTruthy();
  expect(within(sourceRow()).getByText('paused')).toBeTruthy();
});

test('GitHub out of reach is something to watch, not something a person must fix', async () => {
  world.streams = [
    stream('workflow_run'),
    stream('issue', { reason: 'unavailable' }),
  ];
  mount();
  await screen.findByRole('list', { name: 'Streams of Main' });
  await waitFor(() =>
    expect(streamRow('issue').textContent).toContain('Unavailable'),
  );
  expect(health()).toEqual(['Needs a look']);
});

test('streams that have not looked yet roll up to that neutral state, never to Working', async () => {
  world.streams = [];
  mount();
  await screen.findByRole('list', { name: 'Streams of Main' });
  await waitFor(() =>
    expect(streamRow('issue').textContent).toContain('First look soon'),
  );
  expect(health()).toEqual(['First look soon']);
});

/** Fakes the clock and the intervals; React Query's own timeouts stay real. */
function fakeIntervals() {
  vi.useRealTimers();
  vi.useFakeTimers({
    now: NOW,
    toFake: ['Date', 'setInterval', 'clearInterval'],
  });
}

test('a look more than one interval late reads Overdue as the clock moves on', async () => {
  fakeIntervals();
  // Due four minutes ago; the source looks every five minutes by default.
  world.streams = [
    stream('workflow_run'),
    stream('issue', { nextDueAt: new Date(NOW - 4 * 60_000).toISOString() }),
  ];
  mount();
  await screen.findByRole('list', { name: 'Streams of Main' });
  await waitFor(() =>
    expect(streamRow('issue').textContent).toContain('next now'),
  );
  // One clock tick: four and a half minutes late, still within one interval.
  await act(async () => vi.advanceTimersByTime(AUTOMATION_STREAM_CLOCK_MS));
  expect(streamRow('issue').textContent).toContain('next now');
  // Two more ticks: five and a half minutes late.
  await act(async () => vi.advanceTimersByTime(2 * AUTOMATION_STREAM_CLOCK_MS));
  await waitFor(() =>
    expect(streamRow('issue').textContent).toContain('Overdue'),
  );
  expect(streamRow('issue').textContent).not.toContain('next now');
  expect(streamRow('workflow_run').textContent).not.toContain('Overdue');
});

test('the streams are read again every minute while the page is visible, and not while it is hidden', async () => {
  fakeIntervals();
  const reads = () =>
    requests.filter((r) => r.path.endsWith('/automations/deliveries')).length;
  mount();
  await screen.findByRole('list', { name: 'Streams of Main' });
  const first = reads();
  await act(async () => vi.advanceTimersByTime(AUTOMATION_STREAM_REFRESH_MS));
  await waitFor(() => expect(reads()).toBe(first + 1));

  const visibility = vi
    .spyOn(document, 'visibilityState', 'get')
    .mockReturnValue('hidden');
  await act(async () =>
    vi.advanceTimersByTime(2 * AUTOMATION_STREAM_REFRESH_MS),
  );
  expect(reads()).toBe(first + 1);
  visibility.mockRestore();
  await act(async () => vi.advanceTimersByTime(AUTOMATION_STREAM_REFRESH_MS));
  await waitFor(() => expect(reads()).toBe(first + 2));

  // Unmounted, nothing reads.
  cleanup();
  await act(async () =>
    vi.advanceTimersByTime(2 * AUTOMATION_STREAM_REFRESH_MS),
  );
  expect(reads()).toBe(first + 2);
});

test.each(AUTOMATION_POLL_STREAM_REASONS)(
  'a new issue stream whose last look ended with %s says so in words',
  async (reason) => {
    world.streams = [stream('workflow_run'), stream('issue', { reason })];
    mount();
    await screen.findByRole('list', { name: 'Streams of Main' });
    const row = streamRow('issue');
    await waitFor(() => expect(row.textContent).not.toContain('Working'));
    expect(row.textContent).not.toContain(reason);
    expect(row.textContent?.length).toBeGreaterThan(20);
  },
);

test('a rate limit names when the allowance returns, and a missing permission reads as no access', async () => {
  world.streams = [
    stream('workflow_run'),
    stream('issue', {
      reason: 'rate_limited',
      retryAt: new Date(NOW + 30 * 60_000).toISOString(),
    }),
  ];
  world.rules = [WORKFLOW, ISSUES, OUTSIDE_PRS];
  world.streams.push(stream('pull_request', { reason: 'forbidden' }));
  mount();
  await screen.findByRole('list', { name: 'Streams of Main' });
  await waitFor(() =>
    expect(streamRow('issue').textContent).toContain('Rate limited'),
  );
  expect(streamRow('issue').textContent).toMatch(
    /allowance is used up until \d{1,2}:\d{2}/,
  );
  expect(streamRow('pull_request').textContent).toContain('No access');
  expect(streamRow('pull_request').textContent).toContain(
    'Give it read access',
  );
  expect(health()).toEqual(['Needs you']);
});

test('health counts only streams armed now, never the record of one no rule names or the source-wide outcome', async () => {
  // The pull request stream kept a refused look from before its rule was
  // removed, and the source-wide outcome repeats it.
  world.streams = [
    stream('workflow_run'),
    stream('issue'),
    stream('pull_request', { reason: 'unauthorized' }),
  ];
  world.topOutcome = 'unauthorized';
  mount();
  await screen.findByRole('list', { name: 'Streams of Main' });
  await waitFor(() => expect(health()).toEqual(['Working']));
  expect(streamRow('pull_request').textContent).toContain('No rule');

  // Arm it again and the same record now counts.
  cleanup();
  world.rules = [WORKFLOW, ISSUES, OUTSIDE_PRS];
  mount();
  await screen.findByRole('list', { name: 'Streams of Main' });
  await waitFor(() => expect(health()).toEqual(['Needs you']));
});

test('a stream whose rule is off is not armed and does not count', async () => {
  world.rules = [
    WORKFLOW,
    rule('Triage issues', 'github.issue.opened', ISSUES.match.where, 'off'),
  ];
  world.streams = [
    stream('workflow_run'),
    stream('issue', { reason: 'forbidden' }),
  ];
  mount();
  await screen.findByRole('list', { name: 'Streams of Main' });
  await waitFor(() =>
    expect(streamRow('issue').textContent).toContain('No rule'),
  );
  expect(health()).toEqual(['Working']);
});

test('a stopped stream starts again from now only after the person confirms, and the request names that stream', async () => {
  world.streams = [
    stream('workflow_run'),
    stream('issue', { reason: 'invalid_cursor', nextDueAt: undefined }),
  ];
  mount();
  await screen.findByRole('list', { name: 'Streams of Main' });
  const start = await within(streamRow('issue')).findByRole('button', {
    name: 'Start again from now',
  });
  expect(within(streamRow('workflow_run')).queryByRole('button')).toBeNull();
  fireEvent.click(start);
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('Start new issues again from now?');
  expect(dialog.textContent).toContain(
    'Items opened while it was stopped won’t start runs.',
  );
  // Cancel sends nothing.
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(requests.filter((r) => r.method === 'POST')).toEqual([]);

  fireEvent.click(
    within(streamRow('issue')).getByRole('button', {
      name: 'Start again from now',
    }),
  );
  fireEvent.click(
    within(await screen.findByRole('dialog')).getByRole('button', {
      name: 'Start again',
    }),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(requests.filter((r) => r.method === 'POST')).toEqual([
    {
      method: 'POST',
      path: expect.stringMatching(
        /\/automations\/sources\/source-1\/streams\/issue\/reset$/,
      ),
    },
  ]);
  await waitFor(() =>
    expect(streamRow('issue').textContent).toContain('First look soon'),
  );
});

test('a refused start again stays in the dialog with the reason', async () => {
  world.streams = [
    stream('workflow_run'),
    stream('issue', { reason: 'repository_changed', nextDueAt: undefined }),
  ];
  world.resetStatus = 409;
  mount();
  fireEvent.click(
    await within(
      await screen.findByTestId('automation-stream-source-1-issue'),
    ).findByRole('button', { name: 'Start again from now' }),
  );
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Start again' }));
  const alert = await within(dialog).findByRole('alert');
  expect(alert.textContent?.trim()).toBeTruthy();
  expect(alert.textContent).not.toContain('automation_stream_not_stopped');
  expect(screen.getByRole('dialog')).toBeTruthy();
});

test('rule rows name their trigger and mark one outside authors can start; delivery reasons read as words', async () => {
  world.rules = [WORKFLOW, ISSUES, OUTSIDE_PRS];
  world.deliveries = [
    ['rate-limited', 'suppressed'],
    ['untrusted-marks-unavailable', 'failed'],
    ['clock_behind', 'refused'],
  ].map(([reason, outcome], index) => ({
    deliveryKey: String(index).repeat(64),
    sourceId: 'source-1',
    semanticKey: `issue:${index}:opened`,
    eventType: 'github.issue.opened',
    receivedAt: '2026-11-06T00:00:00.000Z',
    updatedAt: '2026-11-06T00:00:00.000Z',
    outcome,
    reason,
  }));
  mount();
  const rules = await screen.findByRole('region', { name: /^Rules/ });
  await waitFor(() =>
    expect(within(rules).getAllByRole('listitem')).toHaveLength(3),
  );
  const [workflow, issues, prs] = within(rules).getAllByRole('listitem');
  expect(workflow?.textContent).toContain('Diagnose red main · Workflow run ·');
  expect(issues?.textContent).toContain('Triage issues · New issue ·');
  expect(issues?.textContent).not.toContain('Outside authors');
  expect(prs?.textContent).toContain('New pull request');
  expect(prs?.textContent).toContain('Outside authors');

  const deliveries = screen.getByRole('region', { name: /^Recent deliveries/ });
  await within(deliveries).findByText(
    'suppressed · Hourly start limit reached',
  );
  expect(
    within(deliveries).getByText('failed · Chat could not be marked untrusted'),
  ).toBeTruthy();
  expect(
    within(deliveries).getByText(
      'refused · Dated far after this Station’s clock',
    ),
  ).toBeTruthy();
});

test('with the preview off, the section is what it was: no streams, raw rule rows and reasons', async () => {
  world.previews = [];
  world.rules = [WORKFLOW, OUTSIDE_PRS];
  world.streams = [stream('workflow_run', { reason: 'unauthorized' })];
  world.deliveries = [
    {
      deliveryKey: 'a'.repeat(64),
      sourceId: 'source-1',
      semanticKey: 'workflow_run:a:1:completed',
      eventType: 'github.workflow_run.completed',
      receivedAt: '2026-11-06T00:00:00.000Z',
      updatedAt: '2026-11-06T00:00:00.000Z',
      outcome: 'suppressed',
      reason: 'rate-limited',
    },
  ];
  mount();
  await screen.findByText('suppressed · rate-limited');
  // The previews answer has arrived and rendered, so "off" is not "not yet".
  await waitFor(() =>
    expect(requests.some((r) => r.path.endsWith('/api/feature-previews'))).toBe(
      true,
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  const rules = screen.getByRole('region', { name: /^Rules/ });
  await waitFor(() =>
    expect(within(rules).getAllByRole('listitem')).toHaveLength(2),
  );
  expect(within(rules).getAllByRole('listitem')[0]?.textContent).toContain(
    'Diagnose red main · dispatch-task',
  );
  expect(screen.queryByText('Outside authors')).toBeNull();
  expect(screen.queryByRole('list', { name: 'Streams of Main' })).toBeNull();
  expect(screen.queryByText('Needs you')).toBeNull();
  expect(screen.queryByText('Start again from now')).toBeNull();
});
