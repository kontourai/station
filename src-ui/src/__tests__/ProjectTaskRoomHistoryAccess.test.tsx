/** @vitest-environment jsdom */
/**
 * Discovery opens a new Task's room, so history must wait for its grant. The
 * real provider, SDK hooks and stream run here; only Station's wire is held.
 */
import type { ProjectTaskRoomBrowserHistory } from '@kontourai/station-contracts/project-task-room-browser';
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
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const authority = vi.hoisted(() => ({
  apiBase: 'http://station.test',
  authorityKey: 'owner',
  isCurrent: () => true,
}));
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => authority,
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(),
}));
vi.mock('../workspace-panes/TaskRoomComposer', () => ({
  TaskRoomComposer: () => null,
}));

import { ProjectTaskRoomProvider } from '../workspace-panes/ProjectTaskRoomContext';
import {
  ProjectTaskRoomConversation,
  TaskRoomHistoryDetails,
} from '../workspace-panes/ProjectTaskRoomConversation';

const NOT_SHARED = 'History is not shared with this connection.';
const refused = (status: number) =>
  Response.json({ success: false, error: 'Room not found' }, { status });

function discovery(taskId: string, historyRead = true) {
  return Response.json({
    success: true,
    data: {
      kind: 'opened',
      scope: { projectId: 'project', taskId },
      channelId: `channel-${taskId}`,
      assurance: 'L0',
      capabilities: {
        historyRead,
        messageWrite: true,
        // History must not depend on live availability.
        live: false,
        documentRead: true,
        documentWrite: true,
        revisionLinks: false,
      },
    },
  });
}

function history(text: string) {
  const data: ProjectTaskRoomBrowserHistory = {
    kind: 'available',
    records: [
      {
        sequence: 1,
        actor: { kind: 'human', label: 'Owner' },
        body: { kind: 'human-message', text },
        integrity: 'L0',
        digests: { proposal: 'a'.repeat(64), checkpoint: 'b'.repeat(64) },
      },
    ],
    checkpoint: {
      throughSeq: 1,
      checkpointDigest: 'b'.repeat(64),
      retainedAnchorSeq: 0,
      retainedAnchorDigest: 'c'.repeat(64),
    },
    hasMore: false,
    integrity: 'L0',
  };
  return Response.json({ success: true, data });
}

type Reply = () => Response;
let discoveries: Record<string, ((reply: Response) => void)[]>;
let historyReads: string[];
let historyReply: (taskId: string) => Response;
let streams: Record<string, ReadableStreamDefaultController<Uint8Array>>;
let client: QueryClient;

beforeEach(() => {
  discoveries = {};
  historyReads = [];
  historyReply = (taskId) => history(`Message in ${taskId}`);
  streams = {};
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  _setApiBase(authority.apiBase);
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const { pathname } = new URL(String(input));
      const [, taskId, leaf] =
        /^\/api\/tasks\/([^/]+)\/room(?:\/(.+))?$/.exec(pathname) ?? [];
      if (!taskId) return refused(404);
      const replies: Record<string, Reply> = {
        history: () => {
          historyReads.push(taskId);
          return historyReply(taskId);
        },
        events: () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start: (controller) => {
                streams[taskId] = controller;
              },
            }),
            { headers: { 'Content-Type': 'text/event-stream' } },
          ),
      };
      if (leaf) return replies[leaf]?.() ?? refused(404);
      return new Promise<Response>((resolve) => {
        discoveries[taskId] ??= [];
        discoveries[taskId].push(resolve);
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

function room(taskId: string) {
  return (
    <QueryClientProvider client={client}>
      <ProjectTaskRoomProvider key={taskId} taskId={taskId}>
        <ProjectTaskRoomConversation
          taskId={taskId}
          projectSlug="project"
          taskCreatedAt="2026-10-01T00:00:00.000Z"
        />
        <TaskRoomHistoryDetails taskId={taskId} requestScope={authority} />
      </ProjectTaskRoomProvider>
    </QueryClientProvider>
  );
}
function openDisclosure() {
  const details = screen
    .getByText('Raw room history')
    .closest<HTMLDetailsElement>('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
}
/** Let queued requests, stream frames and their renders finish. */
const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 5; turn++)
      await new Promise((resolve) => setTimeout(resolve, 0));
  });
/** Answer the oldest discovery still waiting for this Task. */
async function answer(taskId: string, reply: Response) {
  await waitFor(() => expect(discoveries[taskId]?.length).toBeGreaterThan(0));
  discoveries[taskId].shift()!(reply);
  await settle();
}
async function emit(taskId: string, event: 'room' | 'snapshot') {
  await waitFor(() => expect(streams[taskId]).toBeDefined());
  streams[taskId].enqueue(
    new TextEncoder().encode(`event: ${event}\ndata: {}\n\n`),
  );
  await settle();
}

test('history waits for the room grant, with the disclosure already open, then both readers share one read', async () => {
  render(room('new'));
  openDisclosure();
  await emit('new', 'room');
  expect(historyReads).toEqual([]);
  expect(screen.queryByText(NOT_SHARED)).toBeNull();
  expect(screen.getByLabelText('Loading room history')).toBeTruthy();

  await answer('new', discovery('new'));
  expect(await screen.findByText('Message in new')).toBeTruthy();
  expect(screen.getByText(/"Message in new"/)).toBeTruthy();
  expect(historyReads).toEqual(['new']);

  historyReply = () => history('A later message');
  await emit('new', 'room');
  expect(await screen.findByText('A later message')).toBeTruthy();
  expect(historyReads).toEqual(['new', 'new']);
});

test('a room that withholds history is never read, whatever asks', async () => {
  render(room('private'));
  await answer('private', discovery('private', false));
  openDisclosure();
  await emit('private', 'room');
  expect(historyReads).toEqual([]);
  expect(screen.getAllByText(NOT_SHARED)).toHaveLength(2);
});

test('a refused history read stays refused through presence and reopening', async () => {
  historyReply = () => refused(403);
  render(room('refused'));
  await answer('refused', discovery('refused'));
  expect(await screen.findAllByText(NOT_SHARED)).toHaveLength(2);
  await emit('refused', 'room');
  openDisclosure();
  await settle();
  expect(historyReads).toEqual(['refused']);
  expect(screen.getAllByText(NOT_SHARED)).toHaveLength(2);
});

test('the same room recovers when discovery later grants, and hides its history when the grant is withdrawn', async () => {
  render(room('role'));
  await answer('role', refused(404));
  openDisclosure();
  await settle();
  expect(historyReads).toEqual([]);
  expect(screen.getAllByText(NOT_SHARED)).toHaveLength(2);

  await emit('role', 'snapshot');
  await answer('role', discovery('role'));
  expect(await screen.findByText('Message in role')).toBeTruthy();
  expect(historyReads).toEqual(['role']);

  await emit('role', 'snapshot');
  await answer('role', discovery('role', false));
  const reads = historyReads.length;
  expect(screen.queryByText(/Message in role/)).toBeNull();
  expect(screen.getAllByText(NOT_SHARED)).toHaveLength(2);
  await emit('role', 'room');
  expect(historyReads).toHaveLength(reads);
});

test('a chat that cannot be read is read again without the person, one that is refused is not', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    historyReply = () => refused(503);
    render(room('busy'));
    await answer('busy', discovery('busy'));
    expect(
      await screen.findByText(
        "This chat can't be read right now. Station keeps trying.",
      ),
    ).toBeTruthy();
    historyReply = (taskId) => history(`Message in ${taskId}`);
    await act(() => vi.advanceTimersByTimeAsync(10_500));
    expect(await screen.findByText('Message in busy')).toBeTruthy();
    cleanup();

    historyReads = [];
    historyReply = () => refused(404);
    render(room('gone'));
    await answer('gone', discovery('gone'));
    await waitFor(() => expect(historyReads).toHaveLength(1));
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(historyReads).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  ['the message list', 0],
  ['the open disclosure', 1],
] as const)(
  'a failed discovery is not a denial: Retry in %s asks the room again, then reads',
  async (_place, index) => {
    render(room('down'));
    openDisclosure();
    await answer('down', refused(503));
    expect(screen.queryByText(NOT_SHARED)).toBeNull();
    expect(
      screen.getByText(
        "This chat can't be read right now. Station keeps trying.",
      ),
    ).toBeTruthy();
    expect(screen.getByText('Room history unavailable.')).toBeTruthy();
    // Reopening asks for history, which has no grant yet.
    openDisclosure();
    await settle();
    expect(discoveries.down).toEqual([]);

    fireEvent.click(screen.getAllByRole('button', { name: 'Retry' })[index]);
    await waitFor(() => expect(discoveries.down).toHaveLength(1));
    expect(historyReads).toEqual([]);
    await answer('down', discovery('down'));
    expect(await screen.findByText('Message in down')).toBeTruthy();
    expect(screen.getByText(/"Message in down"/)).toBeTruthy();
    expect(historyReads).toEqual(['down']);
  },
);

test('a transport failure after a refusal does not restore the earlier grant', async () => {
  render(room('revoked'));
  await answer('revoked', discovery('revoked'));
  expect(await screen.findByText('Message in revoked')).toBeTruthy();

  await emit('revoked', 'snapshot');
  await answer('revoked', refused(403));
  const reads = historyReads.length;
  expect(screen.getAllByText(NOT_SHARED)).toHaveLength(2);

  await emit('revoked', 'snapshot');
  await answer('revoked', refused(503));
  expect(screen.queryByText(/Message in revoked/)).toBeNull();
  expect(historyReads).toHaveLength(reads);

  fireEvent.click(screen.getAllByRole('button', { name: 'Retry' })[0]);
  await answer('revoked', discovery('revoked'));
  expect(await screen.findByText('Message in revoked')).toBeTruthy();
});

test('a transport failure alone keeps the confirmed grant', async () => {
  render(room('blip'));
  await answer('blip', discovery('blip'));
  expect(await screen.findByText('Message in blip')).toBeTruthy();
  await emit('blip', 'snapshot');
  await answer('blip', refused(503));
  expect(screen.getByText('Message in blip')).toBeTruthy();
});

test("switching Tasks while discovery is delayed never uses the previous room's grant or history", async () => {
  const view = render(room('first'));
  await answer('first', discovery('first'));
  expect(await screen.findByText('Message in first')).toBeTruthy();

  view.rerender(room('second'));
  openDisclosure();
  await emit('second', 'room');
  expect(historyReads).toEqual(['first']);
  expect(screen.queryByText(/Message in first/)).toBeNull();
  expect(screen.queryByText(NOT_SHARED)).toBeNull();

  await answer('second', discovery('second'));
  expect(await screen.findByText('Message in second')).toBeTruthy();
  expect(historyReads).toEqual(['first', 'second']);
});
