/** @vitest-environment jsdom */
import type { TaskRecord } from '@kontourai/station-contracts';
import {
  countThreads,
  parseTaskReviewCreateThreadRequest,
  TASK_REVIEW_LIMITS,
} from '@kontourai/station-contracts/task-review';
import type { Walkthrough } from '@kontourai/station-contracts/walkthrough';
import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  NavigationProvider,
  navigationStore,
} from '../../../../contexts/NavigationContext';
import { TaskReviewTab } from '../TaskReviewTab';
import {
  capture,
  captureArtifact,
  plan,
  text,
  thread,
} from './review-fixtures';

vi.mock('../../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://review.test' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://review.test',
    authorityKey: 'review-test-person',
    isCurrent: () => true,
  }),
}));
vi.mock('../../../../contexts/ProjectsContext', () => ({
  useScopedProjectsQuery: () => ({
    data: [{ id: 'project-1', slug: 'project-slug' }],
    isLoading: false,
    isSuccess: true,
    error: null,
    refetch: vi.fn(),
  }),
}));

const task: TaskRecord = {
  id: 'task-1',
  projectId: 'project-1',
  title: 'Review test',
  description: '',
  priority: 'normal',
  createdBy: 'person-1',
  status: 'in_progress',
  sessionId: 'lead',
  createdAt: '2026-10-25T00:00:00Z',
  updatedAt: '2026-10-25T00:00:00Z',
};
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  sessionStorage.clear();
  window.getSelection()?.removeAllRanges();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setClientCredentialResolver(undefined);
});

function clip(id: string, title: string): Walkthrough {
  return {
    schema: 'station.walkthrough/v1',
    id,
    title,
    createdAt: '2026-10-25T00:00:00Z',
    source: {
      adapter: 'browser-screencast',
      adapterVersion: '1',
      durationMs: 12500,
      commit: 'a'.repeat(40),
      recording: {
        file: 'recording.webm',
        mediaType: 'video/webm',
        byteLength: 4,
        digest: `sha256:${'b'.repeat(64)}`,
      },
    },
    capture: { platform: 'web' },
    coverage: {
      transcript: 'absent',
      frames: 'absent',
      marks: 'absent',
      elements: 'absent',
      route: 'absent',
      console: 'absent',
      network: 'absent',
    },
    events: [],
  };
}

function setup(
  history: boolean | Parameters<typeof thread>[2] = false,
  sessionUrls = ['https://example.test/preview'],
  clips?: Record<string, Walkthrough[]>,
  strict = false,
  holdVideo?: (signal: AbortSignal | undefined) => Promise<void>,
) {
  _setApiBase('https://review.test');
  if (clips) {
    const requestAuthority = {
      apiBase: 'https://review.test',
      authorityKey: 'review-test-person',
      isCurrent: () => true,
    };
    setClientCredentialResolver(() => ({
      origin: requestAuthority.apiBase,
      requestAuthority,
    }));
  }
  navigationStore.navigate('/projects/project-1/tasks/task-1', {
    taskView: 'review',
    reviewKind: null,
    reviewItem: null,
    inboxReview: null,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  const entries = [
    thread(
      'one',
      1,
      typeof history === 'object'
        ? history
        : history
          ? ['comment', 'sent', 'agent-reply']
          : ['comment'],
    ),
  ];
  const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
  const reads: string[] = [];
  let sendCode: string | undefined;
  let actionCode: string | undefined;
  let captureCode: string | undefined;
  let createCode: string | undefined;
  let pickerFails = false;
  let deviceSessions: Array<{
    sourceSessionId: string;
    hostId: string;
    sessionId: string;
    surfaceId: string;
    deviceId: string;
    platform: 'ios' | 'android';
    runtime: string;
    openedAt: string;
    name: string;
  }> = [];
  let hasCapture = false;
  let outdated = false;
  let loseCreateResponse = false;
  const planCounts = () =>
    countThreads(
      entries
        .filter((entry) => entry.artifact.kind === 'plan')
        .map((entry) =>
          outdated
            ? { ...entry, state: 'outdated' as const, outdated: true as const }
            : entry,
        ),
    );
  const json = (data: unknown) =>
    new Response(JSON.stringify({ success: true, data }), {
      headers: { 'Content-Type': 'application/json' },
    });
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname;
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        writes.push({ path, body });
        if (path.endsWith('/send')) {
          if (sendCode)
            return new Response(
              JSON.stringify({
                success: false,
                code: sendCode,
                error: 'Internal detail that should not be shown',
              }),
              { status: 409 },
            );
          return json({
            deliveryKey: `delivery-${writes.length}`,
            status: 'queued',
            threads: entries,
          });
        }
        if (path.endsWith('/captures') || path.endsWith('/device-captures')) {
          if (captureCode)
            return new Response(
              JSON.stringify({
                success: false,
                code: captureCode,
                error: 'Refused at the review boundary.',
              }),
              { status: 409 },
            );
          hasCapture = true;
          return json({ capture });
        }
        if (path.endsWith('/threads')) {
          if (createCode)
            return new Response(
              JSON.stringify({
                success: false,
                code: createCode,
                error: 'Thread creation refused',
              }),
              { status: 409 },
            );
          const parsed = parseTaskReviewCreateThreadRequest(body);
          if (!parsed) throw new Error('Invalid review create request');
          const prior = entries.find(
            (entry) => entry.operationId === parsed.operationId,
          );
          if (prior) return json({ thread: prior });
          const created = {
            ...thread('two', 2),
            artifact: parsed.artifact,
            anchor: parsed.anchor,
            quote: parsed.quote,
            operationId: parsed.operationId,
            events: [
              { ...entries[0]!.events[0]!, body: parsed.body, threadId: 'two' },
            ],
          };
          entries.push(created);
          if (loseCreateResponse) {
            loseCreateResponse = false;
            return new Response('Lost response after commit', { status: 503 });
          }
          return json({ thread: created });
        }
        const target = entries.find((entry) =>
          path.includes(`/threads/${entry.threadId}/`),
        );
        if (target) {
          if (actionCode)
            return new Response(
              JSON.stringify({
                success: false,
                code: actionCode,
                error: 'Refused at the review boundary.',
              }),
              { status: 409 },
            );
          return json({ thread: target });
        }
        throw new Error(`Unexpected Review mutation ${path}`);
      }
      reads.push(path);
      if (path === '/api/feature-previews')
        return json(clips ? [{ id: 'walkthroughs', enabled: true }] : []);
      const clipPath = path.match(
        /^\/api\/tasks\/([^/]+)\/review\/walkthroughs(?:\/([^/]+)\/video)?$/,
      );
      if (clipPath && clips) {
        const available = clips[decodeURIComponent(clipPath[1]!)] ?? [];
        if (!clipPath[2]) {
          const cursor = url.searchParams.get('cursor');
          const after = cursor
            ? available.findIndex((item) => item.id === cursor) + 1
            : 0;
          const items = available.slice(after, after + 5);
          return json({
            items,
            ...(after + items.length < available.length
              ? { nextCursor: items.at(-1)?.id }
              : {}),
          });
        }
        if (available.some((item) => item.id === clipPath[2])) {
          if (holdVideo) await holdVideo(init?.signal ?? undefined);
          return new Response(new Uint8Array([1, 2, 3, 4]), {
            headers: { 'Content-Type': 'video/webm' },
          });
        }
        return new Response(
          JSON.stringify({ success: false, error: 'Not found' }),
          { status: 404 },
        );
      }
      if (path.endsWith('/device-capture-sessions'))
        return json({
          sessions:
            url.searchParams.get('projectSlug') === 'project-slug'
              ? deviceSessions
              : [],
        });
      if (path.endsWith('/capture-sessions')) {
        if (pickerFails)
          return new Response(
            JSON.stringify({
              success: false,
              code: 'unavailable',
              error: 'Browser sessions unavailable.',
            }),
            { status: 503 },
          );
        return json({
          sessions: sessionUrls.map((url, index) => ({
            browserSessionId: `browser-project-${index + 1}`,
            url,
            viewport: { width: 640, height: 400, deviceScaleFactor: 1 },
          })),
        });
      }
      if (path.endsWith('/content'))
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          headers: { 'Content-Type': 'image/png' },
        });
      if (path.endsWith('/items/plan/plan'))
        return json({
          kind: 'plan',
          id: 'plan',
          label: 'Plan',
          status: 'available',
          artifact: plan,
          text,
          counts: planCounts(),
        });
      if (path.includes('/items/capture/'))
        return json({
          kind: 'capture',
          id: capture.captureId,
          label: 'Screen',
          status: 'available',
          artifact: captureArtifact,
          capture,
          counts: { open: 0, outdated: 0, resolved: 0 },
        });
      if (path.includes('/threads/')) {
        const entry = entries.find((entry) =>
          path.endsWith(`/${entry.threadId}`),
        );
        if (!entry) throw new Error(`Unknown thread ${path}`);
        return json({
          thread: {
            ...entry,
            ...(outdated
              ? {
                  state: 'outdated',
                  outdated: true,
                  currentRevision: 'v4',
                  quote: 'Retained quote',
                }
              : {}),
          },
        });
      }
      if (path.endsWith('/review'))
        return json({
          version: 'station.task-review/v1',
          taskId: task.id,
          taskCreatedAt: task.createdAt,
          limits: TASK_REVIEW_LIMITS,
          items: [
            {
              kind: 'plan',
              id: 'plan',
              label: 'Plan',
              status: 'available',
              artifact: plan,
              counts: planCounts(),
            },
            ...(hasCapture
              ? [
                  {
                    kind: 'capture',
                    id: capture.captureId,
                    label: 'Screen',
                    status: 'available',
                    artifact: captureArtifact,
                    capture,
                    counts: { open: 0, outdated: 0, resolved: 0 },
                  },
                ]
              : []),
          ],
          authors: [
            {
              author: { kind: 'person', principalId: 'person-brian' },
              name: 'Brian',
            },
            {
              author: { kind: 'session', sessionId: 'lead' },
              name: 'Claude Code',
              startedBy: { name: 'Brian' },
            },
          ],
          threads: [
            ...entries.map(({ events, ...entry }) => ({
              ...entry,
              ...(outdated
                ? {
                    state: 'outdated',
                    outdated: true,
                    currentRevision: 'v4',
                    quote: 'Retained quote',
                  }
                : {}),
              status: 'available',
              eventCount: events.length,
              openingEvent: events.find((event) => event.kind === 'comment'),
              lastDeliveryEvent: [...events]
                .reverse()
                .find((event) =>
                  ['sent', 'send-failed', 'agent-reply'].includes(event.kind),
                ),
              lastEvent: events.at(-1),
            })),
            {
              status: 'unavailable',
              state: 'unavailable',
              threadId: 'bad',
              artifact: plan,
              ordinal: 9,
              eventCount: 3,
            },
          ],
          counts: planCounts(),
        });
      throw new Error(`Unexpected Review read ${path}`);
    }),
  );
  const content = (
    <QueryClientProvider client={client}>
      <NavigationProvider>
        <TaskReviewTab task={task} visible />
      </NavigationProvider>
    </QueryClientProvider>
  );
  const view = render(strict ? <StrictMode>{content}</StrictMode> : content);
  return {
    ...view,
    reads,
    writes,
    setDeviceSessions: (sessions: typeof deviceSessions) => {
      deviceSessions = sessions;
    },
    client,
    loseNextCreateResponse: () => {
      loseCreateResponse = true;
    },
    setCreateCode: (value: string) => {
      createCode = value;
    },
    setActionCode: (value: string) => {
      actionCode = value;
    },
    setCaptureCode: (value: string) => {
      captureCode = value;
    },
    failPicker: () => {
      pickerFails = true;
    },
    setSendCode: (value?: string) => {
      sendCode = value;
    },
    setOutdated: () => {
      outdated = true;
    },
  };
}

test('renders summary identities and delivery previews, expands history on demand, and keeps server counts and filters consistent', async () => {
  const fixture = setup(true);
  await screen.findByRole('button', { name: 'Expand thread 1' });
  await screen.findByRole('article', { name: 'Plan content' });
  expect(fixture.reads.some((path) => path.includes('/threads/'))).toBe(false);
  const summary = screen.getByRole('article', { name: 'Thread 1' });
  await within(summary).findByText('Claude Code');
  expect(within(summary).getByText('Brian')).toBeTruthy();
  expect(within(summary).getByText('CC')).toBeTruthy();
  expect(within(summary).getByText("Brian's agent")).toBeTruthy();
  expect(within(summary).getByText('Replied')).toBeTruthy();
  expect(
    within(summary).getByText(
      'Keeps every exact tie, drops float error. Added a property test.',
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Resolved' }));
  expect(
    screen
      .getByRole('button', { name: 'Resolved' })
      .getAttribute('aria-pressed'),
  ).toBe('true');
  expect(screen.queryByRole('article', { name: 'Thread 1' })).toBeNull();
  expect(screen.getByText('Thread #9 is unavailable.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open 1' }));
  fireEvent.click(screen.getByRole('button', { name: 'Expand thread 1' }));
  await screen.findByRole('button', { name: 'Write reply to thread 1' });
  expect(
    screen.getByRole('button', { name: 'Open 1' }).getAttribute('aria-pressed'),
  ).toBe('true');
  expect(within(summary).getByText('#1')).toBeTruthy();
  expect(fixture.reads.filter((path) => path.includes('/threads/'))).toEqual([
    '/api/tasks/task-1/review/threads/one',
  ]);
  fireEvent.click(screen.getByRole('button', { name: /^Outdated/ }));
  expect(
    screen
      .getAllByRole('status')
      .some((node) => node.textContent === 'Thread #9 is unavailable.'),
  ).toBe(true);
  fixture.setOutdated();
  await act(async () => {
    await fixture.client.invalidateQueries({
      queryKey: ['task-review', task.id],
    });
  });
  const outdatedCard = await screen.findByRole('article', { name: 'Thread 1' });
  expect(
    screen
      .getByRole('button', { name: 'Outdated 1' })
      .getAttribute('aria-pressed'),
  ).toBe('true');
  expect(screen.queryByRole('button', { name: 'Open 1' })).toBeNull();
  expect(within(outdatedCard).getByText('Retained quote')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty(
    'disabled',
    true,
  );
});

test('opens a resolved thread in one press, and still folds it on Collapse', async () => {
  setup(['comment', 'sent', 'agent-reply', 'resolved']);
  fireEvent.click(await screen.findByRole('button', { name: 'Resolved 1' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Expand thread 1' }),
  );
  await screen.findByRole('button', { name: 'Write reply to thread 1' });
  expect(
    screen.getByText(
      'Keeps every exact tie, drops float error. Added a property test.',
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Thread 1 actions' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Collapse' }));
  await screen.findByRole('button', { name: 'Expand resolved thread 1' });
  expect(
    screen.queryByRole('button', { name: 'Write reply to thread 1' }),
  ).toBeNull();
});

test('keeps a saved reply behind expansion until full thread detail is loaded', async () => {
  const fixture = setup();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Expand thread 1' }),
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Write reply to thread 1' }),
  );
  fireEvent.change(screen.getByRole('textbox', { name: 'Reply to thread 1' }), {
    target: { value: 'A saved reply that still needs context.' },
  });
  fixture.unmount();
  const remounted = setup();
  const expand = await screen.findByRole('button', { name: 'Expand thread 1' });
  expect(
    screen.queryByRole('textbox', { name: 'Reply to thread 1' }),
  ).toBeNull();
  expect(remounted.reads.some((path) => path.includes('/threads/'))).toBe(
    false,
  );
  fireEvent.click(expand);
  expect(
    await screen.findByRole('textbox', { name: 'Reply to thread 1' }),
  ).toHaveProperty('value', 'A saved reply that still needs context.');
  expect(remounted.reads.filter((path) => path.includes('/threads/'))).toEqual([
    '/api/tasks/task-1/review/threads/one',
  ]);
});

test('retries a committed comment with the same key, then uses fresh send keys with compact inline refusals', async () => {
  const fixture = setup();
  fixture.loseNextCreateResponse();
  fireEvent.click(screen.getByRole('button', { name: 'Resolved' }));
  const article = await screen.findByRole('article', { name: 'Plan content' });
  const node = within(article).getByText('half-even rounding').firstChild!;
  const range = document.createRange();
  range.selectNodeContents(node);
  window.getSelection()!.addRange(range);
  fireEvent.mouseUp(article);
  const selection = screen.queryByRole('toolbar', {
    name: 'Selection actions',
  });
  if (selection)
    fireEvent.click(
      within(selection).getByRole('button', { name: 'Comment C' }),
    );
  fireEvent.change(
    await screen.findByRole('textbox', { name: 'New comment' }),
    { target: { value: 'Keep this rule.' } },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
  await waitFor(() => expect(fixture.writes).toHaveLength(1));
  expect(fixture.writes[0]).toMatchObject({
    path: '/api/tasks/task-1/review/threads',
    body: {
      artifact: plan,
      body: 'Keep this rule.',
      anchor: { kind: 'text-quote', exact: 'half-even rounding' },
    },
  });
  await screen.findByText('Review action failed. Try again.');
  expect(screen.getByRole('textbox', { name: 'New comment' })).toHaveProperty(
    'value',
    'Keep this rule.',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
  await waitFor(() => expect(fixture.writes).toHaveLength(2));
  expect(fixture.writes[1]!.body.operationId).toBe(
    fixture.writes[0]!.body.operationId,
  );
  await waitFor(() =>
    expect(
      fixture.client.getQueryData(['task-review', task.id]),
      JSON.stringify(fixture.reads),
    ).toMatchObject({
      threads: [
        expect.objectContaining({ threadId: 'one' }),
        expect.objectContaining({ threadId: 'two' }),
        expect.objectContaining({ threadId: 'bad' }),
      ],
    }),
  );
  await screen.findByRole('button', { name: 'Write reply to thread 2' });
  expect(
    screen.getByRole('button', { name: 'Open 2' }).getAttribute('aria-pressed'),
  ).toBe('true');
  fixture.setSendCode('no-live-agent');
  fireEvent.click(screen.getByRole('button', { name: 'Send 2' }));
  await screen.findByText('Start the lead agent before sending.');
  expect(
    screen.queryByText('Internal detail that should not be shown'),
  ).toBeNull();
  fixture.setSendCode();
  fireEvent.click(screen.getByRole('button', { name: 'Send 2' }));
  await waitFor(() =>
    expect(
      fixture.writes.filter((write) => write.path.endsWith('/send')),
    ).toHaveLength(2),
  );
  expect(screen.queryByText('Sent to the lead agent.')).toBeNull();
  const sends = fixture.writes.filter((write) => write.path.endsWith('/send'));
  expect(sends).toHaveLength(2);
  expect(sends[0]!.body.operationId).not.toBe(sends[1]!.body.operationId);
  expect(sends[1]!.body).toMatchObject({
    threadIds: ['one', 'two'],
    mode: 'send',
  });
});

test('lists Task clips without reading video, then releases the opened clip on close and unmount', async () => {
  const createUrl = vi.fn(() => 'blob:review-clip');
  const revokeUrl = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = createUrl;
      static revokeObjectURL = revokeUrl;
    },
  );
  const deviceClip = clip('clip-a', 'Checkout tour');
  deviceClip.capture.platform = 'ios';
  deviceClip.source.device = {
    hostId: 'ssh-0123456789ab',
    deviceId: 'device-1',
    name: 'Phone',
    runtime: 'iOS',
    appId: null,
    appObservedAt: null,
  };
  const fixture = setup(false, undefined, { 'task-1': [deviceClip] });
  const entry = await screen.findByRole('button', {
    name: /Checkout tour.*aaaaaaa.*12s/,
  });
  expect(fixture.reads.filter((path) => path.endsWith('/video'))).toEqual([]);
  fireEvent.click(entry);
  const dialog = await screen.findByRole('dialog', { name: 'Checkout tour' });
  expect(
    within(dialog).getByText(
      /Phone.*ssh-0123456789ab.*device-1.*App at start: Unknown/,
    ),
  ).toBeTruthy();
  await waitFor(() =>
    expect(dialog.querySelector('video')?.getAttribute('src')).toBe(
      'blob:review-clip',
    ),
  );
  expect(fixture.reads.filter((path) => path.endsWith('/video'))).toEqual([
    '/api/tasks/task-1/review/walkthroughs/clip-a/video',
  ]);
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Close walkthrough clip' }),
  );
  expect(revokeUrl).toHaveBeenCalledTimes(1);
  expect(revokeUrl).toHaveBeenCalledWith('blob:review-clip');
  fireEvent.click(entry);
  await waitFor(() => expect(createUrl).toHaveBeenCalledTimes(2));
  expect(fixture.reads.filter((path) => path.endsWith('/video'))).toHaveLength(
    2,
  );
  fixture.unmount();
  expect(revokeUrl).toHaveBeenCalledTimes(2);
});

test('opens one video read under StrictMode', async () => {
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = vi.fn(() => 'blob:strict-clip');
      static revokeObjectURL = vi.fn();
    },
  );
  const fixture = setup(
    false,
    undefined,
    { 'task-1': [clip('clip-a', 'Strict clip')] },
    true,
  );
  fireEvent.click(await screen.findByRole('button', { name: /Strict clip/ }));
  const dialog = await screen.findByRole('dialog', { name: 'Strict clip' });
  await waitFor(() => expect(dialog.querySelector('video')).toBeTruthy());
  expect(fixture.reads.filter((path) => path.endsWith('/video'))).toEqual([
    '/api/tasks/task-1/review/walkthroughs/clip-a/video',
  ]);
});

test('closing a pending video read cancels its caller and drops its cache', async () => {
  const createUrl = vi.fn(() => 'blob:late-video');
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = createUrl;
      static revokeObjectURL = vi.fn();
    },
  );
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let signal: AbortSignal | undefined;
  const fixture = setup(
    false,
    undefined,
    { 'task-1': [clip('clip-a', 'Pending clip')] },
    false,
    async (value) => {
      signal = value;
      await pending;
    },
  );
  fireEvent.click(await screen.findByRole('button', { name: /Pending clip/ }));
  const dialog = await screen.findByRole('dialog', { name: 'Pending clip' });
  await waitFor(() => expect(signal).toBeDefined());
  const query = fixture.client
    .getQueryCache()
    .find({ queryKey: ['task-walkthrough-video'], exact: false });
  expect(query).toBeDefined();
  const waiting = fixture.client
    .fetchQuery({
      queryKey: query!.queryKey,
      queryFn: async () => {
        throw new Error('Unexpected second read');
      },
    })
    .then(
      () => 'resolved',
      () => 'cancelled',
    );
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Close walkthrough clip' }),
  );
  await waitFor(() => expect(signal?.aborted).toBe(true));
  expect(await waiting).toBe('cancelled');
  release();
  await act(async () => {
    await pending;
  });
  expect(
    fixture.client
      .getQueryCache()
      .find({ queryKey: ['task-walkthrough-video'], exact: false }),
  ).toBeUndefined();
  expect(createUrl).not.toHaveBeenCalled();
});

test('switching Tasks discards the first Task’s clip and closes its player', async () => {
  const revokeUrl = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = vi.fn(() => 'blob:first-task');
      static revokeObjectURL = revokeUrl;
    },
  );
  const fixture = setup(false, undefined, {
    'task-1': [clip('clip-a', 'First Task clip')],
    'task-2': [clip('clip-b', 'Second Task clip')],
  });
  fireEvent.click(
    await screen.findByRole('button', { name: /First Task clip/ }),
  );
  await waitFor(() =>
    expect(
      screen
        .getByRole('dialog', { name: 'First Task clip' })
        .querySelector('video'),
    ).toBeTruthy(),
  );
  fixture.rerender(
    <QueryClientProvider client={fixture.client}>
      <NavigationProvider>
        <TaskReviewTab task={{ ...task, id: 'task-2' }} visible />
      </NavigationProvider>
    </QueryClientProvider>,
  );
  expect(screen.queryByRole('button', { name: /First Task clip/ })).toBeNull();
  expect(screen.queryByRole('dialog', { name: 'First Task clip' })).toBeNull();
  await screen.findByRole('button', { name: /Second Task clip/ });
  expect(screen.queryByRole('button', { name: /First Task clip/ })).toBeNull();
  expect(screen.queryByRole('dialog', { name: 'First Task clip' })).toBeNull();
  expect(revokeUrl).toHaveBeenCalledWith('blob:first-task');
  expect(fixture.reads).toContain('/api/tasks/task-2/review/walkthroughs');
  expect(fixture.reads.filter((path) => path.endsWith('/video'))).toEqual([
    '/api/tasks/task-1/review/walkthroughs/clip-a/video',
  ]);
});

test('loads further clip pages only on request and does not fetch their video', async () => {
  const entries = Array.from({ length: 7 }, (_, index) =>
    clip(`clip-${index}`, `Tour ${index}`),
  );
  const fixture = setup(false, undefined, { 'task-1': entries });
  await screen.findByRole('button', { name: /Tour 0/ });
  expect(screen.queryByRole('button', { name: /Tour 6/ })).toBeNull();
  expect(
    fixture.reads.filter((path) => path.endsWith('/walkthroughs')),
  ).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Show more clips' }));
  await screen.findByRole('button', { name: /Tour 6/ });
  expect(screen.queryByRole('button', { name: 'Show more clips' })).toBeNull();
  expect(
    fixture.reads.filter((path) => path.endsWith('/walkthroughs')),
  ).toHaveLength(2);
  expect(fixture.reads.filter((path) => path.endsWith('/video'))).toHaveLength(
    0,
  );
});

test('captures from the Project session picker, loads authenticated content and posts a keyboard region pin', async () => {
  const createUrl = vi.fn(() => 'blob:review-screen');
  const revokeUrl = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = createUrl;
      static revokeObjectURL = revokeUrl;
    },
  );
  const fixture = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Capture' }));
  await screen.findByRole('option', { name: 'example.test · /preview' });
  fireEvent.click(screen.getByRole('button', { name: 'Capture Screen' }));
  const pin = await screen.findByRole('button', { name: 'Place region pin' });
  expect(screen.queryByText('Thread #9 is unavailable.')).toBeNull();
  expect(fixture.writes[0]!.body).toMatchObject({
    sourceKind: 'browser',
    sourceSessionId: 'browser-project-1',
  });
  expect(
    fixture.reads.some((path) =>
      path.endsWith(`/captures/${capture.captureId}/content`),
    ),
  ).toBe(true);
  fireEvent.keyDown(pin, { key: 'ArrowRight' });
  fireEvent.click(pin, { detail: 0 });
  fireEvent.change(
    await screen.findByRole('textbox', { name: 'New comment' }),
    { target: { value: 'Align this region.' } },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
  await waitFor(() => expect(fixture.writes).toHaveLength(2));
  expect(fixture.writes[1]!.body).toMatchObject({
    artifact: captureArtifact,
    anchor: { kind: 'region', x: 0.5, y: 0.48, w: 0.04, h: 0.04 },
    body: 'Align this region.',
  });
  fixture.unmount();
  expect(revokeUrl).toHaveBeenCalledWith('blob:review-screen');
});

test.each([
  [
    'invalid-transition',
    'resolve',
    'This thread changed. Refresh and try again.',
  ],
  ['message-too-large', 'send', 'Send fewer threads, or use Copy for agent.'],
  ['capture-limit', 'capture', 'This Task has reached its Screen limit.'],
  ['thread-limit', 'create', 'This Task has reached its thread limit.'],
  ['event-limit', 'resolve', 'This thread has reached its reply limit.'],
  ['screenshot-too-large', 'capture', 'This Screen is too large to capture.'],
  [
    'operation-conflict',
    'resolve',
    'This action changed. Refresh and try again.',
  ],
  [
    'capture-unavailable',
    'capture',
    'This Screen is unavailable. Capture it again.',
  ],
])(
  'maps %s to a compact inline state at the mounted action',
  async (code, action, message) => {
    const fixture = setup();
    await screen.findByRole('button', { name: 'Expand thread 1' });
    if (action === 'capture') {
      fixture.setCaptureCode(code);
      fireEvent.click(screen.getByRole('button', { name: 'Capture' }));
      await screen.findByRole('option', { name: 'example.test · /preview' });
      fireEvent.click(screen.getByRole('button', { name: 'Capture Screen' }));
    } else if (action === 'create') {
      fixture.setCreateCode(code);
      const article = await screen.findByRole('article', {
        name: 'Plan content',
      });
      fireEvent.click(within(article).getByText('half-even rounding'));
      fireEvent.keyDown(article, { key: 'c' });
      fireEvent.change(
        await screen.findByRole('textbox', { name: 'New comment' }),
        { target: { value: 'A new thread' } },
      );
      fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
      await waitFor(() => expect(fixture.writes).toHaveLength(1));
      expect(fixture.writes[0]!.path).toBe('/api/tasks/task-1/review/threads');
    } else if (action === 'send') {
      fixture.setSendCode(code);
      fireEvent.click(screen.getByRole('button', { name: 'Send 1' }));
    } else {
      fixture.setActionCode(code);
      fireEvent.click(screen.getByRole('button', { name: 'Expand thread 1' }));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Resolve thread 1' }),
      );
    }
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(message);
    expect(alert.querySelector('.empty--compact')).toBeTruthy();
  },
);

test('captures a host-qualified Device session into the Task', async () => {
  const fixture = setup();
  fixture.setDeviceSessions([
    {
      sourceSessionId: 'ssh-123456abcdef:session-1',
      hostId: 'ssh-123456abcdef',
      name: 'iPhone',
      sessionId: 'session-1',
      surfaceId: 'surface-1',
      deviceId: 'device-1',
      platform: 'ios',
      runtime: 'iOS 26.5',
      openedAt: '2026-10-25T00:00:00Z',
    },
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Capture' }));
  const option = await screen.findByRole('option', {
    name: 'Device · iPhone · ssh-123456abcdef',
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Session' }), {
    target: { value: (option as HTMLOptionElement).value },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Capture Screen' }));
  await waitFor(() =>
    expect(
      fixture.writes.some(
        (write) =>
          write.path.endsWith('/device-captures') &&
          write.body.sourceSessionId === 'ssh-123456abcdef:session-1' &&
          write.body.sourceKind === 'device',
      ),
    ).toBe(true),
  );
});

test('shows a compact capture-picker failure and lets the person refresh it', async () => {
  const fixture = setup();
  fixture.failPicker();
  fireEvent.click(screen.getByRole('button', { name: 'Capture' }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain("Couldn't load some capture sessions.");
  const reads = fixture.reads.filter((path) =>
    path.endsWith('/capture-sessions'),
  ).length;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh sessions' }));
  await waitFor(() =>
    expect(
      fixture.reads.filter((path) => path.endsWith('/capture-sessions')).length,
    ).toBe(reads + 1),
  );
});

test('capture picker survives malformed URLs and distinguishes same-host paths and file names', async () => {
  setup(false, [
    'not a URL',
    'https://example.test/first',
    'https://example.test/second',
    'file:///tmp/review%20screen.html',
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Capture' }));
  const picker = await screen.findByRole('combobox', {
    name: 'Session',
  });
  await waitFor(() =>
    expect(
      within(picker)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual([
      'Unavailable page',
      'example.test · /first',
      'example.test · /second',
      'review screen.html',
    ]),
  );
});

test('Inbox focuses only the requested open review version without writing to it', async () => {
  const { client, writes } = setup();
  await screen.findByRole('button', { name: 'Expand thread 1' });
  const route = (events: number) =>
    navigationStore.updateParams({
      reviewKind: 'plan',
      reviewItem: 'plan',
      inboxReview: JSON.stringify([task.createdAt, 'one', events]),
    });
  act(() => {
    client.setQueryData(
      ['feature-previews', 'default'],
      [{ id: 'task-inbox-actions', enabled: true }],
    );
    route(2);
  });
  await screen.findByText(/That review thread changed/);
  expect(document.activeElement?.id).not.toBe('review-thread-one');
  act(() => {
    route(1);
  });
  await waitFor(() =>
    expect(document.activeElement?.id).toBe('review-thread-one'),
  );
  expect(screen.queryByText(/That review thread changed/)).toBeNull();
  expect(writes).toEqual([]);
});

const missingScreen = 'Capture a Browser Screen to add region comments.';
const openScreens = () =>
  act(() =>
    navigationStore.navigate(window.location.pathname, {
      taskView: 'review',
      reviewKind: 'capture',
      reviewItem: null,
    }),
  );

/** Answers matching reads in turn; `undefined` passes one to the fixture. */
function answerReads(
  path: string,
  ...answers: (Promise<Response | undefined> | Response | undefined)[]
) {
  const fixture = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const matches =
        init?.method !== 'POST' &&
        new URL(String(input)).pathname.includes(path);
      const answer = matches ? await answers.shift() : undefined;
      return answer ?? fixture(input, init);
    }),
  );
}
const refusedRead = () =>
  new Response(JSON.stringify({ success: false, error: 'Unavailable' }), {
    status: 503,
  });
function heldRead() {
  let release = () => {};
  const read = new Promise<undefined>((resolve) => {
    release = () => resolve(undefined);
  });
  return { read, release };
}

test('a saved Screen loads, fails with Retry and recovers without reading as missing', async () => {
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = () => 'blob:review-screen';
      static revokeObjectURL = () => {};
    },
  );
  setup();
  const held = heldRead();
  answerReads('/items/capture/', held.read.then(refusedRead));
  fireEvent.click(await screen.findByRole('button', { name: 'Capture' }));
  await screen.findByRole('option', { name: 'example.test · /preview' });
  fireEvent.click(screen.getByRole('button', { name: 'Capture Screen' }));
  await screen.findByRole('button', { name: 'Screen' });
  expect(await screen.findByLabelText('Loading Review')).toBeTruthy();
  expect(screen.queryByText(missingScreen)).toBeNull();

  held.release();
  const retry = await screen.findByRole('button', { name: 'Retry item' });
  expect(screen.getByRole('alert').textContent).toContain(
    "Couldn't load this item.",
  );
  expect(screen.queryByText(missingScreen)).toBeNull();

  fireEvent.click(retry);
  expect(
    await screen.findByRole('button', { name: 'Place region pin' }),
  ).toBeTruthy();
});

test('the first capture never reads as missing while the list catches up', async () => {
  setup();
  openScreens();
  await screen.findByText(missingScreen);
  fireEvent.click(screen.getByRole('button', { name: 'Capture' }));
  await screen.findByRole('option', { name: 'example.test · /preview' });
  const list = heldRead();
  answerReads('/tasks/task-1/review', list.read);
  fireEvent.click(screen.getByRole('button', { name: 'Capture Screen' }));
  await waitFor(() =>
    expect(
      screen.queryByRole('dialog', { name: 'Capture a Screen' }),
    ).toBeNull(),
  );
  expect(screen.getByLabelText('Loading Review')).toBeTruthy();
  expect(screen.queryByText(missingScreen)).toBeNull();

  list.release();
  expect(await screen.findByRole('button', { name: 'Screen' })).toBeTruthy();
  await waitFor(() =>
    expect(screen.queryByLabelText('Loading Review')).toBeNull(),
  );
  expect(screen.queryByText(missingScreen)).toBeNull();
});

test('a Review that has not loaded claims no missing Screen or empty threads', async () => {
  const { client } = setup();
  await screen.findByRole('button', { name: 'Expand thread 1' });
  openScreens();
  await screen.findByText(missingScreen);
  const held = heldRead();
  answerReads('/tasks/task-1/review', held.read.then(refusedRead));
  act(() => void client.resetQueries());

  expect(await screen.findByLabelText('Loading Review')).toBeTruthy();
  expect(screen.getByLabelText('Loading comments')).toBeTruthy();
  const claims = [
    missingScreen,
    'No open threads',
    'This item is unavailable.',
  ];
  for (const claim of claims) expect(screen.queryByText(claim)).toBeNull();

  held.release();
  const retry = await screen.findByRole('button', { name: 'Retry Review' });
  for (const claim of claims) expect(screen.queryByText(claim)).toBeNull();
  expect(screen.queryByLabelText('Loading Review')).toBeNull();

  fireEvent.click(retry);
  expect(await screen.findByText(missingScreen)).toBeTruthy();
});

test('the capture picker asks for a session only when every read found none', async () => {
  setup(false, []);
  answerReads('/device-capture-sessions', refusedRead());
  fireEvent.click(screen.getByRole('button', { name: 'Capture' }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain("Couldn't load some capture sessions.");
  const openFirst = /^Open a Browser or Device session/;
  expect(screen.queryByText(openFirst)).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Refresh sessions' }));
  expect(await screen.findByText(openFirst)).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});
