/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { GuestSharedTaskView } from '../GuestSharedTaskView';

const apiBase = 'https://station.example.test';
const principalA = `human:deployment:${'a'.repeat(64)}`;
const principalB = `human:deployment:${'b'.repeat(64)}`;
const taskId = 'same-local-task';
const project = (id: string, slug: string) => ({ id, slug });
const summary = (projectId: string, slug: string, title: string) => ({
  version: 'station.shared-project-task/v1',
  project: {
    stationId: 'station-1',
    localProjectId: projectId,
    localProjectSlug: slug,
    portableProjectId: `portable-${projectId}`,
  },
  task: {
    id: taskId,
    title,
    status: 'in_progress',
    createdAt: '2026-09-20T00:00:00.000Z',
  },
  shareId: '11111111-1111-4111-8111-111111111111',
  sharedAt: '2026-09-20T00:01:00.000Z',
});
const history = (text: string) => ({
  kind: 'available',
  records: [
    {
      actor: { kind: 'human', label: 'Project member' },
      sequence: 1,
      body: { kind: 'human-message', text },
      digests: { proposal: 'a'.repeat(64), checkpoint: 'b'.repeat(64) },
      integrity: 'L0',
    },
  ],
  checkpoint: {
    throughSeq: 1,
    checkpointDigest: 'b'.repeat(64),
    retainedAnchorSeq: 0,
    retainedAnchorDigest: 'c'.repeat(64),
  },
  hasMore: false,
});
const account = (principalId = principalA) =>
  Response.json({
    data: {
      principal: { id: principalId, kind: 'human', display: 'Guest' },
      issuer: 'station:test',
      expiresAt: '2099-01-01T00:00:00.000Z',
      contacts: [],
    },
  });
const success = (data: unknown) => Response.json({ success: true, data });

afterEach(() => vi.unstubAllGlobals());

function mount(
  selectedProject = project('project-a', 'alpha'),
  onScopeLost = vi.fn(),
  initialShareId?: string,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rendered = render(
    <QueryClientProvider client={client}>
      <GuestSharedTaskView
        key={`${selectedProject.id}:${selectedProject.slug}`}
        apiBase={apiBase}
        principalId={principalA}
        project={selectedProject}
        initialShareId={initialShareId}
        onScopeLost={onScopeLost}
      />
    </QueryClientProvider>,
  );
  return { client, onScopeLost, rendered };
}

test('the Brief and history share a fresh opening check and recheck before display', async () => {
  let checks = 0;
  let current = principalA;
  const before = new Map<string, number>();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal('fetch', async (input: string) => {
    const path = new URL(input).pathname;
    if (path === '/api/account-auth/session') {
      checks++;
      return account(current);
    }
    if (path.endsWith('/shared-work'))
      return success([summary('project-a', 'alpha', 'Shared planning')]);
    if (path.endsWith('/history') || path.endsWith('/document')) {
      const kind = path.split('/').pop()!;
      before.set(kind, checks);
      await gate;
      return success(
        kind === 'history'
          ? history('Prior account message')
          : {
              kind: 'snapshot',
              project: { id: 'project-a', slug: 'alpha' },
              task: { id: taskId, createdAt: '2026-09-20T00:00:00.000Z' },
              revision: 'revision-1',
              text: 'Prior account Brief',
            },
      );
    }
    return new Response(null, { status: 500 });
  });
  const { onScopeLost } = mount();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Shared planning' }),
  );
  await waitFor(() => expect(before.size).toBe(2));
  expect(before.get('history')).toBe(3);
  expect(before.get('document')).toBe(3);
  current = principalB;
  release();
  await waitFor(() => expect(onScopeLost).toHaveBeenCalled());
  expect(checks).toBeGreaterThan(3);
  expect(screen.queryByText(/Prior account/)).toBeNull();
});

test('opens only the clicked shared Task human history and document', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const path = new URL(input).pathname;
      if (path === '/api/account-auth/session') return account();
      if (path.endsWith('/shared-work'))
        return success([summary('project-a', 'alpha', 'Shared planning')]);
      if (path.endsWith('/history')) {
        const cursor = new URL(input).searchParams.get('cursor');
        return success(
          cursor
            ? {
                ...history('Second page message'),
                records: history('Second page message').records.map(
                  (record) => ({ ...record, sequence: 2 }),
                ),
              }
            : {
                ...history('**@Planner** Visible message'),
                hasMore: true,
                nextCursor: 'page-two',
              },
        );
      }
      if (path.endsWith('/document'))
        return success({
          kind: 'snapshot',
          project: { id: 'project-a', slug: 'alpha' },
          task: { id: taskId, createdAt: '2026-09-20T00:00:00.000Z' },
          revision: 'revision-1',
          text: '## Shared goal\n\nVisible document\n\n<script>not markup</script>',
        });
      return new Response(null, { status: 500 });
    }),
  );
  mount();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Shared planning' }),
  );
  expect(
    screen.getByRole('tab', { name: 'Plan' }).getAttribute('aria-selected'),
  ).toBe('true');
  expect(screen.queryByText('Visible message')).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
  expect(await screen.findByText('Visible message')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Shared planning' })).toBeNull();
  expect(screen.getByText('@Planner')).toBeTruthy();
  expect(screen.queryByText(/\*\*@Planner/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Load more messages' }));
  expect(await screen.findByText('Second page message')).toBeTruthy();
  expect(
    screen.getAllByText('Project member', { selector: 'strong' }),
  ).toHaveLength(1);
  expect(screen.getByText('Visible message')).toBeTruthy();
  const chatTab = screen.getByRole('tab', { name: 'Chat' });
  expect(chatTab.tabIndex).toBe(0);
  expect(screen.getByRole('tab', { name: 'Plan' }).tabIndex).toBe(-1);
  fireEvent.keyDown(chatTab, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(
    screen.getByRole('tab', { name: 'Plan' }),
  );
  expect(
    await screen.findByRole('heading', { name: 'Shared goal' }),
  ).toBeTruthy();
  expect(screen.getByText('Visible document')).toBeTruthy();
  expect(document.querySelector('script')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Shared planning' }),
    ),
  );
});

const discoveredRoom = (messageWrite: boolean, projectId = 'project-a') =>
  success({
    kind: 'existing',
    scope: { projectId, taskId },
    channelId: 'task-room',
    assurance: 'L0',
    capabilities: {
      historyRead: true,
      messageWrite,
      live: true,
      documentRead: true,
      documentWrite: false,
      revisionLinks: false,
    },
  });

test.each(['project-a', 'alpha'])(
  'a Viewer in room %s can recheck a role change but only a fresh room grant reveals the composer',
  async (roomProjectKey) => {
    let role = 'viewer';
    let writable = false;
    const accessReads: string[] = [];
    vi.stubGlobal('fetch', async (input: string) => {
      const path = new URL(input).pathname;
      if (path === '/api/account-auth/session') return account();
      if (path.endsWith('/shared-work'))
        return success([summary('project-a', 'alpha', 'Shared planning')]);
      if (path.endsWith('/history')) return success(history('Visible message'));
      if (path.endsWith('/document')) return success({ kind: 'unavailable' });
      if (path === `/api/tasks/${taskId}/room`)
        return discoveredRoom(writable, roomProjectKey);
      if (path === '/api/tool-library/access') {
        accessReads.push(role);
        return Response.json({
          success: true,
          principalId: principalA,
          data: {
            principalId: principalA,
            station: { operator: false },
            projects: [
              { id: 'project-b', slug: 'alpha', role: 'owner' },
              { id: 'project-a', slug: 'old', role: 'admin' },
              { id: 'project-a', slug: 'alpha', role },
            ],
          },
        });
      }
      throw new Error(`Unexpected fixture request ${path}`);
    });
    mount();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Shared planning' }),
    );
    expect(await screen.findByText('Viewer')).toBeTruthy();
    const check = screen.getByRole('button', { name: 'Check access' });
    const hint = () =>
      document.getElementById(check.getAttribute('aria-describedby')!)
        ?.textContent;
    expect(hint()).toBe('Ask a Project admin for the Commenter role.');
    const reply = () =>
      screen.queryByRole('textbox', { name: 'Reply to this Task' });
    expect(reply()).toBeNull();
    role = 'commenter';
    fireEvent.click(check);
    expect(await screen.findByText('Commenter')).toBeTruthy();
    expect(screen.getByText('Still read-only')).toBeTruthy();
    expect(hint()).toContain(
      'Ask the operator to check “Participate in shared Projects”',
    );
    expect(reply()).toBeNull();
    writable = true;
    fireEvent.click(check);
    expect(
      await screen.findByRole('textbox', { name: 'Reply to this Task' }),
    ).toBeTruthy();
    expect(screen.queryByText('Still read-only')).toBeNull();
    expect(await screen.findByText('Commenter · Can reply')).toBeTruthy();
    expect(accessReads).toEqual(['viewer', 'commenter', 'commenter']);
    const draft = '  Keep these lines.\nOne more.  ';
    fireEvent.change(reply()!, { target: { value: draft } });
    role = 'viewer';
    writable = false;
    fireEvent.click(
      screen.getByRole('button', { name: 'Refresh shared Tasks' }),
    );
    expect(await screen.findByText('Viewer')).toBeTruthy();
    expect(reply()).toBeNull();
    expect(screen.getByText('Read-only')).toBeTruthy();
    const unsent = screen.getByRole('textbox', { name: 'Read-only draft' });
    expect(unsent).toHaveProperty('value', draft);
    expect(unsent).toHaveProperty('readOnly', true);
    expect(screen.getByRole('button', { name: 'Send reply' })).toHaveProperty(
      'disabled',
      true,
    );
    role = 'commenter';
    writable = true;
    fireEvent.click(screen.getByRole('button', { name: 'Check access' }));
    expect(
      await screen.findByRole('textbox', { name: 'Reply to this Task' }),
    ).toHaveProperty('value', draft);
    expect(
      screen.queryByRole('textbox', { name: 'Read-only draft' }),
    ).toBeNull();
  },
);

test('a different Project’s writable room cannot authorize a guest reply', async () => {
  vi.stubGlobal('fetch', async (input: string) => {
    const path = new URL(input).pathname;
    if (path === '/api/account-auth/session') return account();
    if (path.endsWith('/shared-work'))
      return success([summary('project-a', 'alpha', 'Shared planning')]);
    if (path.endsWith('/history')) return success(history('Visible message'));
    if (path.endsWith('/document')) return success({ kind: 'unavailable' });
    if (path === `/api/tasks/${taskId}/room`)
      return discoveredRoom(true, 'project-b');
    throw new Error(`Unexpected fixture request ${path}`);
  });
  mount();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Shared planning' }),
  );
  expect(
    await screen.findByRole('button', { name: 'Retry access' }),
  ).toBeTruthy();
  expect(
    screen.queryByRole('textbox', { name: 'Reply to this Task' }),
  ).toBeNull();
});

test('only new shared messages signal activity on the Brief without taking the reply draft', async () => {
  const publication = summary('project-a', 'alpha', 'Shared planning');
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let throughSeq = 1;
  const first = history('Existing message');
  const records = [...first.records];
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname;
    if (path === '/api/account-auth/session') return account();
    if (path.endsWith('/shared-work')) return success([publication]);
    if (path === `/api/tasks/${taskId}/room`) return discoveredRoom(true);
    if (path.endsWith('/document')) return success({ kind: 'unavailable' });
    if (path.endsWith('/history')) {
      if (new Headers(init?.headers).get('Accept') === 'text/event-stream')
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller;
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        );
      return success({
        ...first,
        records,
        checkpoint: { ...first.checkpoint, throughSeq },
      });
    }
    throw new Error(`Unexpected fixture request ${path}`);
  });
  const { client } = mount(
    project('project-a', 'alpha'),
    vi.fn(),
    publication.shareId,
  );
  const field = await screen.findByRole('textbox', {
    name: 'Reply to this Task',
  });
  await waitFor(() => expect(stream).toBeDefined());
  field.focus();
  fireEvent.change(field, { target: { value: 'Private draft' } });
  const signal = () =>
    stream.enqueue(new TextEncoder().encode('event: changed\ndata: {}\n\n'));
  throughSeq++;
  signal();
  await waitFor(() =>
    expect(
      client.getQueriesData({
        queryKey: ['guest-shared-task-history'],
      })[0]?.[1],
    ).toMatchObject({
      pages: [{ checkpoint: { throughSeq } }],
    }),
  );
  expect(screen.getByRole('tab', { name: 'Chat' })).toBeTruthy();
  throughSeq++;
  records.push({
    ...history('New shared message').records[0]!,
    sequence: throughSeq,
  });
  signal();
  const chat = await screen.findByRole('tab', {
    name: 'Chat, needs attention',
  });
  expect(screen.queryByText('New shared message')).toBeNull();
  expect(document.activeElement).toBe(field);
  expect(screen.getByDisplayValue('Private draft')).toBe(field);
  fireEvent.click(chat);
  expect(await screen.findByText('New shared message')).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Chat' })).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
  expect(screen.getByRole('tab', { name: 'Chat' })).toBeTruthy();
});

test('a live Brief update preserves focus and draft until access is withdrawn', async () => {
  const publication = summary('project-a', 'alpha', 'Shared planning');
  let published = true;
  let text = 'Friday at ten';
  let throttled = false;
  let checksBusy = false;
  let busyAnswers = 0;
  const documentShares: Array<string | null> = [];
  let historyReads = 0;
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const streamShares: Array<string | null> = [];
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const path = url.pathname;
    if (path === '/api/account-auth/session') {
      if (!checksBusy) return account();
      busyAnswers += 1;
      return Response.json(
        { error: { code: 'authentication_unavailable' } },
        { status: 503 },
      );
    }
    if (path.endsWith('/shared-work')) return success([publication]);
    if (path === `/api/tasks/${taskId}/room`) return discoveredRoom(true);
    if (path.endsWith('/document')) {
      documentShares.push(url.searchParams.get('share'));
      if (throttled) return new Response(null, { status: 429 });
      if (!published)
        return Response.json({ error: 'Missing' }, { status: 404 });
      return success({
        kind: 'snapshot',
        project: project('project-a', 'alpha'),
        task: { id: taskId, createdAt: publication.task.createdAt },
        revision: `revision-${documentShares.length}`,
        text,
      });
    }
    if (path.endsWith('/history')) {
      if (new Headers(init?.headers).get('Accept') === 'text/event-stream') {
        streamShares.push(url.searchParams.get('share'));
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller;
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        );
      }
      historyReads += 1;
      return success(history('Chat message'));
    }
    throw new Error(`Unexpected fixture request ${path}`);
  });
  const { onScopeLost } = mount(
    project('project-a', 'alpha'),
    vi.fn(),
    publication.shareId,
  );
  expect(await screen.findByText('Friday at ten')).toBeTruthy();
  expect(
    screen.getByRole('tab', { name: 'Plan' }).getAttribute('aria-selected'),
  ).toBe('true');
  const composer = await screen.findByRole('textbox', {
    name: 'Reply to this Task',
  });
  composer.focus();
  fireEvent.change(composer, { target: { value: 'Hold the release' } });
  expect(screen.getByDisplayValue('Hold the release')).toBeTruthy();
  await waitFor(() => expect(streamShares).toEqual([publication.shareId]));
  const signalBrief = () =>
    stream!.enqueue(
      new TextEncoder().encode('event: document-changed\ndata: {}\n\n'),
    );
  // The Station is too busy to check the account: everything stays, and the
  // update arrives by itself once it can.
  checksBusy = true;
  text = 'Friday at half past ten';
  signalBrief();
  await waitFor(() => expect(busyAnswers).toBe(1));
  expect(screen.getByText('Friday at ten')).toBeTruthy();
  expect(document.activeElement).toBe(composer);
  expect(screen.getByDisplayValue('Hold the release')).toBe(composer);
  checksBusy = false;
  expect(
    await screen.findByText('Friday at half past ten', {}, { timeout: 3_000 }),
  ).toBeTruthy();
  expect(screen.getByDisplayValue('Hold the release')).toBe(composer);
  expect(onScopeLost).not.toHaveBeenCalled();
  throttled = true;
  signalBrief();
  expect(
    await screen.findByText('Shared document is unavailable.'),
  ).toBeTruthy();
  expect(screen.queryByText('Friday at half past ten')).toBeNull();
  expect(onScopeLost).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(composer);
  throttled = false;
  text = 'Friday at eleven';
  signalBrief();
  expect(await screen.findByText('Friday at eleven')).toBeTruthy();
  expect(screen.queryByText('Friday at ten')).toBeNull();
  expect(document.activeElement).toBe(composer);
  expect(screen.getByDisplayValue('Hold the release')).toBe(composer);
  expect(historyReads).toBe(1);
  published = false;
  signalBrief();
  await waitFor(() => expect(onScopeLost).toHaveBeenCalledOnce());
  expect(documentShares).toEqual([
    publication.shareId,
    publication.shareId,
    publication.shareId,
    publication.shareId,
    publication.shareId,
  ]);
  expect(screen.queryByText('Friday at eleven')).toBeNull();
  expect(screen.queryByDisplayValue('Hold the release')).toBeNull();
  expect(
    screen.queryByRole('textbox', { name: 'Reply to this Task' }),
  ).toBeNull();
});

test.each(['Task list', 'reply access'])(
  'a failed %s refresh protects the unconfirmed draft and retries the same reply',
  async (failure) => {
    const publication = summary('project-a', 'alpha', 'Shared planning');
    const replies: string[] = [];
    let interrupted = false;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      if (path === '/api/account-auth/session') return account();
      if (path.endsWith('/shared-work'))
        return interrupted && failure === 'Task list'
          ? new Response(null, { status: 503 })
          : success([publication]);
      if (path.endsWith('/history')) return success(history('Visible message'));
      if (path.endsWith('/document')) return success({ kind: 'unavailable' });
      if (path === '/api/tool-library/access')
        return new Response(null, { status: 503 });
      if (path === `/api/tasks/${taskId}/room`)
        return interrupted && failure === 'reply access'
          ? new Response(null, { status: 503 })
          : discoveredRoom(true);
      if (
        path === `/api/tasks/${taskId}/room/messages` &&
        init?.method === 'POST'
      ) {
        replies.push(String(init.body));
        interrupted = true;
        return new Response(null, { status: 503 });
      }
      throw new Error(`Unexpected fixture request ${path}`);
    });
    const { onScopeLost } = mount();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Shared planning' }),
    );
    const draft = 'Save a place for me';
    const field = await screen.findByRole('textbox', {
      name: 'Reply to this Task',
    });
    fireEvent.change(field, { target: { value: draft } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    if (failure === 'Task list') {
      await screen.findByText(/The reply could not be confirmed/);
      fireEvent.click(
        screen.getByRole('button', { name: 'Refresh shared Tasks' }),
      );
    }
    const retry = await screen.findByRole('button', {
      name: failure === 'Task list' ? 'Retry' : 'Retry access',
    });
    expect(replies).toHaveLength(1);
    expect(JSON.parse(replies[0]!)).toMatchObject({
      text: draft,
      expectedMember: { principalId: principalA, shareId: publication.shareId },
      proposalId: expect.any(String),
    });
    expect(screen.queryByDisplayValue(draft)).toBeNull();
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    expect.soft(leave.defaultPrevented).toBe(true);
    interrupted = false;
    fireEvent.click(retry);
    expect(await screen.findByDisplayValue(draft)).toHaveProperty(
      'readOnly',
      true,
    );
    const resend = screen.getByRole('button', { name: 'Retry reply' });
    await waitFor(() => expect(resend).toHaveProperty('disabled', false));
    expect(replies).toHaveLength(1);
    fireEvent.click(resend);
    await waitFor(() => expect(replies).toEqual([replies[0], replies[0]]));
    expect(onScopeLost).not.toHaveBeenCalled();
  },
);

test('an unavailable reply check offers recovery without claiming the guest is read-only', async () => {
  let available = false;
  let opened = false;
  vi.stubGlobal('fetch', async (input: string) => {
    const path = new URL(input).pathname;
    if (path === '/api/account-auth/session') return account();
    if (path.endsWith('/shared-work'))
      return success([summary('project-a', 'alpha', 'Shared planning')]);
    if (path.endsWith('/history')) return success(history('Visible message'));
    if (path.endsWith('/document')) return success({ kind: 'unavailable' });
    if (path === `/api/tasks/${taskId}/room` && opened)
      return discoveredRoom(false);
    if (path === '/api/tool-library/access')
      return new Response(null, { status: 503 });
    if (path === `/api/tasks/${taskId}/room`)
      return success({ kind: available ? 'denied' : 'unavailable' });
    throw new Error(`Unexpected fixture request ${path}`);
  });
  mount();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Shared planning' }),
  );
  expect(await screen.findByText('Couldn’t check reply access')).toBeTruthy();
  expect(screen.queryByText('Read-only')).toBeNull();
  available = true;
  fireEvent.click(screen.getByRole('button', { name: 'Retry access' }));
  expect(await screen.findByText('Read-only')).toBeTruthy();
  expect(
    screen.queryByRole('textbox', { name: 'Reply to this Task' }),
  ).toBeNull();
  opened = true;
  fireEvent.click(screen.getByRole('button', { name: 'Check access' }));
  expect(await screen.findByText('Still read-only')).toBeTruthy();
  expect(
    screen.getByText(
      /Commenter or higher and “Participate in shared Projects”/,
    ),
  ).toBeTruthy();
  expect(
    screen.queryByRole('textbox', { name: 'Reply to this Task' }),
  ).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
  expect(screen.getByText('Visible message')).toBeTruthy();
});

test('the same Task id in two Projects never reuses content or cache authority', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const path = new URL(input).pathname;
      if (path === '/api/account-auth/session') return account();
      const beta = path.includes('/projects/beta/');
      if (path.endsWith('/shared-work'))
        return success([
          summary(
            beta ? 'project-b' : 'project-a',
            beta ? 'beta' : 'alpha',
            beta ? 'Beta Task' : 'Alpha Task',
          ),
        ]);
      if (path.endsWith('/history'))
        return success(history(beta ? 'Beta message' : 'Alpha message'));
      if (path.endsWith('/document')) return success({ kind: 'unavailable' });
      return new Response(null, { status: 500 });
    }),
  );
  const { client, rendered } = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Alpha Task' }));
  fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
  expect(await screen.findByText('Alpha message')).toBeTruthy();
  rendered.rerender(
    <QueryClientProvider client={client}>
      <GuestSharedTaskView
        key="project-b:beta"
        apiBase={apiBase}
        principalId={principalA}
        project={project('project-b', 'beta')}
        onScopeLost={vi.fn()}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByText('Beta Task')).toBeTruthy();
  expect(screen.queryByText('Alpha message')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Beta Task' }));
  fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
  expect(await screen.findByText('Beta message')).toBeTruthy();
  expect(
    client.getQueryData([
      'guest-shared-task-history',
      apiBase,
      principalA,
      'project-a',
      'alpha',
      'station-1',
      'project-a',
      'portable-project-a',
      '11111111-1111-4111-8111-111111111111',
      taskId,
      '2026-09-20T00:00:00.000Z',
    ]),
  ).toBeUndefined();
});

test('a late Project response cannot repopulate a replacement Project', async () => {
  let resolveAlpha!: (response: Response) => void;
  const alphaHistory = new Promise<Response>((resolve) => {
    resolveAlpha = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const path = new URL(input).pathname;
      if (path === '/api/account-auth/session')
        return Promise.resolve(account());
      const beta = path.includes('/projects/beta/');
      if (path.endsWith('/shared-work'))
        return Promise.resolve(
          success([
            summary(
              beta ? 'project-b' : 'project-a',
              beta ? 'beta' : 'alpha',
              beta ? 'Beta Task' : 'Alpha Task',
            ),
          ]),
        );
      if (path.endsWith('/history'))
        return beta
          ? Promise.resolve(success(history('Beta message')))
          : alphaHistory;
      if (path.endsWith('/document'))
        return Promise.resolve(success({ kind: 'unavailable' }));
      return Promise.resolve(new Response(null, { status: 500 }));
    }),
  );
  const { client, rendered } = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Alpha Task' }));
  rendered.rerender(
    <QueryClientProvider client={client}>
      <GuestSharedTaskView
        key="project-b:beta"
        apiBase={apiBase}
        principalId={principalA}
        project={project('project-b', 'beta')}
        onScopeLost={vi.fn()}
      />
    </QueryClientProvider>,
  );
  resolveAlpha(success(history('Late Alpha message')));
  expect(await screen.findByText('Beta Task')).toBeTruthy();
  expect(screen.queryByText('Late Alpha message')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Beta Task' }));
  fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
  expect(await screen.findByText('Beta message')).toBeTruthy();
});

test('revoked publication hides content and reports scope loss', async () => {
  const onScopeLost = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const path = new URL(input).pathname;
      if (path === '/api/account-auth/session') return account();
      return Response.json({ error: 'forbidden' }, { status: 403 });
    }),
  );
  mount(project('project-a', 'alpha'), onScopeLost);
  await waitFor(() => expect(onScopeLost).toHaveBeenCalledOnce());
  expect(screen.queryByText('Shared Tasks')).toBeNull();
});

test.each([
  ['gap', 'Earlier history is unavailable'],
  ['too-large', 'Shared history is too large'],
  ['unavailable', 'Shared history is unavailable'],
] as const)(
  'names %s history without presenting it as empty',
  async (kind, copy) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const path = new URL(input).pathname;
        if (path === '/api/account-auth/session') return account();
        if (path.endsWith('/shared-work'))
          return success([summary('project-a', 'alpha', 'Shared planning')]);
        if (path.endsWith('/history')) return success({ kind });
        if (path.endsWith('/document')) return success({ kind: 'too-large' });
        return new Response(null, { status: 500 });
      }),
    );
    mount();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Shared planning' }),
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(await screen.findByText(new RegExp(copy))).toBeTruthy();
    expect(
      screen.queryByText('Shared document is too large to display.'),
    ).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    expect(screen.queryByText(new RegExp(copy))).toBeNull();
    expect(
      screen.getByText('Shared document is too large to display.'),
    ).toBeTruthy();
    expect(screen.queryByText(/No human messages/)).toBeNull();
  },
);

test('an unshared Task hides a concurrently delivered document snapshot', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const path = new URL(input).pathname;
      if (path === '/api/account-auth/session') return account();
      if (path.endsWith('/shared-work'))
        return success([summary('project-a', 'alpha', 'Shared planning')]);
      if (path.endsWith('/history')) return success({ kind: 'not-found' });
      if (path.endsWith('/document'))
        return success({
          kind: 'snapshot',
          project: { id: 'project-a', slug: 'alpha' },
          task: { id: taskId, createdAt: '2026-09-20T00:00:00.000Z' },
          revision: 'stale-revision',
          text: 'Must be hidden',
        });
      return new Response(null, { status: 500 });
    }),
  );
  const { onScopeLost } = mount();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Shared planning' }),
  );
  await waitFor(() => expect(onScopeLost).toHaveBeenCalledOnce());
  expect(screen.queryByText('Shared planning')).toBeNull();
  expect(screen.queryByText('Must be hidden')).toBeNull();
  expect(
    screen.queryByRole('region', { name: 'Shared planning shared content' }),
  ).toBeNull();
});

test.each([false, true])(
  'refresh never follows a new publication with the same Task id (recreated: %s)',
  async (recreated) => {
    const requested: string[] = [];
    let generation = 1;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const path = new URL(input).pathname;
        if (path === '/api/account-auth/session') return account();
        if (path.endsWith('/shared-work')) {
          const value = summary('project-a', 'alpha', 'Shared planning');
          return success([
            {
              ...value,
              shareId:
                generation === 1
                  ? value.shareId
                  : '22222222-2222-4222-8222-222222222222',
              task: {
                ...value.task,
                createdAt:
                  generation === 1 || !recreated
                    ? value.task.createdAt
                    : '2026-09-21T00:00:00.000Z',
              },
            },
          ]);
        }
        if (path.endsWith('/history')) {
          const share = new URL(input).searchParams.get('share');
          requested.push(share!);
          return success(
            history(share?.startsWith('111') ? 'Generation 1' : 'Generation 2'),
          );
        }
        if (path.endsWith('/document')) return success({ kind: 'unavailable' });
        return new Response(null, { status: 500 });
      }),
    );
    const { onScopeLost } = mount();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Shared planning' }),
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(await screen.findByText('Generation 1')).toBeTruthy();
    generation = 2;
    fireEvent.click(
      screen.getByRole('button', { name: 'Refresh shared Tasks' }),
    );
    await waitFor(() => expect(onScopeLost).toHaveBeenCalledOnce());
    expect(new Set(requested)).toEqual(
      new Set(['11111111-1111-4111-8111-111111111111']),
    );
    expect(screen.queryByText('Generation 2')).toBeNull();
    expect(screen.queryByText('Generation 1')).toBeNull();
  },
);

test('a wrong-scope document snapshot closes the shared Project detail', async () => {
  const onScopeLost = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const path = new URL(input).pathname;
      if (path === '/api/account-auth/session') return account();
      if (path.endsWith('/shared-work'))
        return success([summary('project-a', 'alpha', 'Shared planning')]);
      if (path.endsWith('/history')) return success({ kind: 'unavailable' });
      if (path.endsWith('/document'))
        return success({
          kind: 'snapshot',
          project: { id: 'different-project', slug: 'alpha' },
          task: { id: taskId, createdAt: '2026-09-20T00:00:00.000Z' },
          revision: 'wrong-scope',
          text: 'Must not render',
        });
      return new Response(null, { status: 500 });
    }),
  );
  mount(project('project-a', 'alpha'), onScopeLost);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Shared planning' }),
  );
  await waitFor(() => expect(onScopeLost).toHaveBeenCalledOnce());
  expect(screen.queryByText('Must not render')).toBeNull();
});

test('a publication refresh closes selected leaf content when sharing disappears', async () => {
  let published = true;
  let release!: () => void;
  const checking = new Promise<void>((resolve) => {
    release = resolve;
  });
  const onScopeLost = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const path = new URL(input).pathname;
      if (path === '/api/account-auth/session') return account();
      if (path.endsWith('/shared-work')) {
        if (!published) await checking;
        return success(
          published ? [summary('project-a', 'alpha', 'Shared planning')] : [],
        );
      }
      if (path.endsWith('/history'))
        return success(history('Initially shared'));
      if (path.endsWith('/document')) return success({ kind: 'unavailable' });
      return new Response(null, { status: 500 });
    }),
  );
  mount(project('project-a', 'alpha'), onScopeLost);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Shared planning' }),
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
  expect(await screen.findByText('Initially shared')).toBeTruthy();
  published = false;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh shared Tasks' }));
  await screen.findByRole('status', { name: 'Checking Task access' });
  expect(screen.queryByText('Initially shared')).toBeNull();
  release();
  await waitFor(() => expect(onScopeLost).toHaveBeenCalledOnce());
  expect(screen.queryByText('Initially shared')).toBeNull();
});

test('opening a Task checks the account once before parallel Chat, Brief and reply reads and checks again before display', async () => {
  const started = new Set<string>();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const onScopeLost = vi.fn();
  let checks = 0;
  let current = principalA;
  vi.stubGlobal('fetch', async (input: string) => {
    const path = new URL(input).pathname;
    if (path === '/api/account-auth/session') {
      checks++;
      return account(current);
    }
    if (path.endsWith('/shared-work'))
      return success([summary('project-a', 'alpha', 'Shared planning')]);
    started.add(path.split('/').pop()!);
    await pending;
    if (path.endsWith('/history')) return success(history('Private message'));
    if (path.endsWith('/room')) return discoveredRoom(true);
    return success({ kind: 'unavailable' });
  });
  mount(project('project-a', 'alpha'), onScopeLost);
  const task = await screen.findByRole('button', { name: 'Shared planning' });
  checks = 0;
  fireEvent.click(task);
  fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
  try {
    await waitFor(() =>
      expect(started).toEqual(new Set(['history', 'document', 'room'])),
    );
    expect(checks).toBe(1);
  } finally {
    current = principalB;
    release();
  }
  await waitFor(() => expect(onScopeLost).toHaveBeenCalledOnce());
  expect(checks).toBeGreaterThan(1);
  expect(screen.queryByText('Private message')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
});

test('an account replacement closes a delivered shared Task', async () => {
  let currentPrincipal = principalA;
  let sessionReads = 0;
  const onScopeLost = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const path = new URL(input).pathname;
      if (path === '/api/account-auth/session') {
        sessionReads += 1;
        if (sessionReads > 1) currentPrincipal = principalB;
        return account(currentPrincipal);
      }
      if (path.endsWith('/shared-work'))
        return success([summary('project-a', 'alpha', 'Shared planning')]);
      return success({ kind: 'unavailable' });
    }),
  );
  mount(project('project-a', 'alpha'), onScopeLost);
  await waitFor(() => expect(onScopeLost).toHaveBeenCalledOnce());
  expect(screen.queryByText('Shared planning')).toBeNull();
});

test('a history transport outage stays on Chat while Brief remains readable', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const path = new URL(input).pathname;
      if (path === '/api/account-auth/session') return account();
      if (path.endsWith('/shared-work'))
        return success([summary('project-a', 'alpha', 'Shared planning')]);
      if (path.endsWith('/history')) return new Response(null, { status: 503 });
      if (path.endsWith('/document'))
        return success({
          kind: 'snapshot',
          project: { id: 'project-a', slug: 'alpha' },
          task: { id: taskId, createdAt: '2026-09-20T00:00:00.000Z' },
          revision: 'revision-1',
          text: '## Shared goal\n\nThe plan remains readable.',
        });
      return new Response(null, { status: 500 });
    }),
  );
  mount();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Shared planning' }),
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
  expect(
    await screen.findByText('Shared history is unavailable.'),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Plan' }));
  expect(
    await screen.findByRole('heading', { name: 'Shared goal' }),
  ).toBeTruthy();
  expect(screen.queryByText('Shared Task content is unavailable.')).toBeNull();
});

test('a later page stays discoverable without false activity and retries with the same cursor', async () => {
  let pageAttempts = 0;
  let throughSeq = 1;
  const first = history('Retained **decision**');
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const path = url.pathname;
    if (path === '/api/account-auth/session') return account();
    if (path.endsWith('/shared-work'))
      return success([summary('project-a', 'alpha', 'Shared planning')]);
    if (path.endsWith('/document')) return success({ kind: 'unavailable' });
    if (path === `/api/tasks/${taskId}/room`) return discoveredRoom(true);
    if (path.endsWith('/history')) {
      if (new Headers(init?.headers).get('Accept') === 'text/event-stream')
        return new Response(new ReadableStream(), {
          headers: { 'Content-Type': 'text/event-stream' },
        });
      const checkpoint = { ...first.checkpoint, throughSeq };
      if (!url.searchParams.has('cursor'))
        return success({
          ...first,
          checkpoint,
          hasMore: throughSeq > 1,
          nextCursor: throughSeq > 1 ? 'fixed-two' : undefined,
        });
      expect(url.searchParams.get('cursor')).toBe('fixed-two');
      if (++pageAttempts === 1) return new Response(null, { status: 503 });
      return success({
        ...first,
        checkpoint,
        records: [{ ...history('Next decision').records[0]!, sequence: 2 }],
      });
    }
    throw Error(`Unexpected fixture request ${path}`);
  });
  const { client } = mount();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Shared planning' }),
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
  expect(
    await screen.findByText('decision', { selector: 'strong' }),
  ).toBeTruthy();
  throughSeq++;
  await client.refetchQueries({ queryKey: ['guest-shared-task-history'] });
  const more = await screen.findByRole('button', {
    name: 'Load more messages',
  });
  const list = screen.getByRole('list', { name: 'Shared history records' });
  expect(list.nextElementSibling).toBe(more);
  expect(pageAttempts).toBe(0);
  expect(screen.queryByText('New messages')).toBeNull();
  expect(screen.queryByText('Next decision')).toBeNull();
  fireEvent.click(more);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(list.textContent).toContain('Retained decision');
  expect(await within(list).findByText('Next decision')).toBeTruthy();
  expect(pageAttempts).toBe(2);
  expect(screen.queryByText('Load more messages')).toBeNull();
});

test.each(['legacy', 'default', 'typing'])(
  'Brief and Chat share a voluntary %s presence watch without revealing drafts or reloading content',
  async (mode) => {
    const publication = summary('project-a', 'alpha', 'Shared planning');
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    let historyReads = 0;
    let documentReads = 0;
    let rosterReads = 0;
    const commands: Record<string, unknown>[] = [];
    const roster = {
      version: 'station.shared-task-presence/v1',
      shareId: publication.shareId,
      generation: '22222222-2222-4222-8222-222222222222',
      canPublish: true,
      selfLabel: 'Participant 99',
      ...(mode === 'legacy' ? {} : { canType: true }),
      people: [] as { key: string; label: string; typing?: true }[],
    };
    const leaseId = '44444444-4444-4444-8444-444444444444';
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const path = url.pathname;
      if (path === '/api/account-auth/session') return account();
      if (path.endsWith('/shared-work')) return success([publication]);
      if (path === `/api/tasks/${taskId}/room`) return discoveredRoom(true);
      if (path.endsWith('/history')) {
        if (new Headers(init?.headers).get('Accept') === 'text/event-stream') {
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                stream = controller;
              },
            }),
            { headers: { 'Content-Type': 'text/event-stream' } },
          );
        }
        historyReads++;
        return success(history('Hello'));
      }
      if (path.endsWith('/document')) {
        documentReads++;
        return success({
          kind: 'snapshot',
          project: project('project-a', 'alpha'),
          task: { id: taskId, createdAt: publication.task.createdAt },
          revision: 'r1',
          text: 'Shared brief',
        });
      }
      if (path.endsWith('/presence')) {
        if (init?.method !== 'POST') {
          rosterReads++;
          return success(roster);
        }
        const command = JSON.parse(String(init.body));
        commands.push(command);
        return success(
          command.command === 'hide' ? roster : { ...roster, leaseId },
        );
      }
      throw new Error(path);
    });
    const { onScopeLost } = mount(
      project('project-a', 'alpha'),
      vi.fn(),
      publication.shareId,
    );
    const composer = await screen.findByRole('textbox', {
      name: 'Reply to this Task',
    });
    fireEvent.change(composer, { target: { value: 'Never share this draft' } });
    await waitFor(() => expect(stream).toBeTruthy());
    const event = (name: string) =>
      stream!.enqueue(
        new TextEncoder().encode(`event: presence-${name}\ndata: {}\n\n`),
      );
    expect(rosterReads).toBe(0);
    expect(screen.queryByRole('button', { name: 'Show me here' })).toBeNull();
    event('available');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Show me here' }),
    );
    expect(screen.getByText('Participant 99 · You')).toBeTruthy();
    expect(screen.getByText('Hidden')).toBeTruthy();
    expect(commands).toEqual([]);
    const dialog = screen.getByRole('dialog', { name: 'Here now' });
    const checkbox = within(dialog).queryByRole('checkbox', {
      name: 'Show when I’m typing',
    });
    if (mode === 'legacy') expect(checkbox).toBeNull();
    else {
      expect(checkbox).toHaveProperty('checked', false);
      if (mode === 'typing') fireEvent.click(checkbox!);
    }
    expect(commands).toEqual([]);
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Show me here' }),
    );
    expect(
      await within(dialog).findByRole('button', { name: 'Hide me' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close presence' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    composer.focus();
    fireEvent.change(composer, { target: { value: 'Private reply' } });
    roster.people = [
      {
        key: '55555555-5555-4555-8555-555555555555',
        label: 'Participant 933467725',
        ...(mode === 'typing' ? { typing: true as const } : {}),
      },
    ];
    event('changed');
    const trigger = await screen.findByRole('button', {
      name: 'Here now · 1, visible here',
    });
    if (mode === 'typing') {
      expect(
        await screen.findByText('Participant 933467725 is typing…'),
      ).toBeTruthy();
      await waitFor(() => expect(commands).toHaveLength(2));
      expect(document.activeElement).toBe(composer);
      composer.blur();
      await waitFor(() => expect(commands).toHaveLength(3));
    }
    fireEvent.click(trigger);
    expect(screen.getByText('Participant 933467725')).toBeTruthy();
    expect(commands).toEqual([
      {
        command: 'show',
        generation: roster.generation,
        visitId: expect.any(String),
      },
      ...(mode === 'typing'
        ? [
            {
              ...commands[0],
              command: 'typing',
              typing: true,
              sequence: 1,
              leaseId,
            },
            {
              ...commands[0],
              command: 'typing',
              typing: false,
              sequence: 2,
              leaseId,
            },
          ]
        : []),
    ]);
    expect(JSON.stringify(commands)).not.toContain('Private reply');
    if (mode === 'typing') {
      const enabled = within(screen.getByRole('dialog')).getByRole('checkbox', {
        name: 'Show when I’m typing',
      });
      expect(enabled).toHaveProperty('checked', true);
      fireEvent.click(enabled);
      expect(enabled).toHaveProperty('checked', false);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Hide me' }));
    expect(await screen.findByText('Hidden')).toBeTruthy();
    expect(commands.at(-1)).toEqual({
      ...commands[0],
      command: 'hide',
      leaseId,
    });
    event('unavailable');
    await waitFor(() =>
      expect(screen.queryByText('Participant 933467725')).toBeNull(),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onScopeLost).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Private reply')).toBe(composer);
    expect(rosterReads).toBe(2);
    expect(historyReads).toBe(1);
    expect(documentReads).toBe(1);
  },
);
