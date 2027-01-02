/**
 * Whose unsent words a browser shows, over the REAL connection and identity
 * providers (`ApiBaseProvider`, `AuthorityQueryProvider`) and the three real
 * places that keep a draft. Only the wire is replaced: who the Station says is
 * here, and what the rooms contain. Two people use one browser.
 *
 * @vitest-environment jsdom
 */
import { useConnections } from '@kontourai/station-connect';
import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import type { ProjectTaskRoomBrowserRecord } from '@kontourai/station-contracts/project-task-room-browser';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const answer = vi.hoisted(() => ({ records: [] as unknown[] }));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set<string>(),
}));
vi.mock('../lib/local-ui-bootstrap', () => ({
  resolveLocalUiSession: vi.fn(async () => ({ kind: 'host-unavailable' })),
}));
vi.mock('../platform/useBundledServerStatus', () => ({
  useBundledServerStatus: () => null,
  restartBundledServer: vi.fn(),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useAgentsQuery: () => ({ data: [] }),
  useMarkReadMutation: () => ({ mutate: () => {} }),
  useTaskMemoryQuery: () => ({ data: { taskId: 'task-1', records: [] } }),
  useTaskTurnReferencesQuery: () => ({ data: [] }),
  useCreateTaskReferenceMutation: () => ({}),
  useWriteTaskRecordMutation: () => ({}),
  useUpdateTaskStatusMutation: () => ({ isPending: false }),
}));
vi.mock('../workspace-panes/ProjectTaskRoomContext', () => ({
  useProjectTaskRoomContext: () => ({
    stream: 'live',
    live: { participants: [] },
  }),
}));
vi.mock(
  '@kontourai/station-sdk/project-task-rooms',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@kontourai/station-sdk/project-task-rooms')
    >()),
    useProjectTaskRoomDiscoveryQuery: () => ({
      data: {
        kind: 'existing',
        capabilities: { historyRead: true, messageWrite: true },
      },
    }),
    useProjectTaskRoomHistoryQuery: () => ({
      data: { pages: [{ kind: 'available', records: answer.records }] },
      refetch: () => {},
    }),
    useAppendProjectTaskRoomHumanMessageMutation: () => ({ isPending: false }),
    useSubmitTaskRoomAgentRequestMutation: () => ({ isPending: false }),
    useTaskRoomAgentRequestsQuery: () => ({ data: { records: [] } }),
    useTaskRoomAgentOptionsQuery: () => ({ data: { targets: [] } }),
  }),
);

import { AccessDoubtGate } from '../components/AccessDoubtGate';
import {
  ApiBaseProvider,
  useHostRequestAuthorityScope,
} from '../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';
import { AuthorityQueryProvider } from '../contexts/AuthorityQueryContext';
import { announceAccountChange } from '../lib/accountChange';
import { resetWaitingDraftsForTests } from '../lib/personalDraft';
import { ProjectRoom } from '../views/project-page/ProjectRoom';
import { ProjectTaskRoomConversation } from '../workspace-panes/ProjectTaskRoomConversation';

const PROJECT_ROOM = '11111111-1111-4111-8111-111111111111';
const at = '2026-10-22T12:00:00.000Z';
answer.records = [
  {
    actor: { kind: 'agent', label: 'Claude' },
    sequence: 1,
    body: { kind: 'human-message', text: 'An answer' },
    occurredAt: at,
    digests: { proposal: 'a'.repeat(64), checkpoint: 'b'.repeat(64) },
    integrity: 'L0',
    execution: { sessionId: 'session-1', turnId: 'turn-1' },
  } satisfies ProjectTaskRoomBrowserRecord,
];

const person = (id: string): AuthorityObservation => ({
  schemaVersion: 'station.authority-observation/v1',
  environmentId: 'env-shared',
  principal: { kind: 'human', id },
  grant: { kind: 'operator' },
});
const ALICE = person('human:deployment:alice');
const BOB = person('human:deployment:bob');
const OPERATOR = person('human:local:operator');
/** The Station cannot say who is here; everything else on the page works. */
const NOBODY_CONFIRMED = new StationHttpError(503, 'busy', {
  code: 'authentication_unavailable',
});

/** Who the Station answers for. The test moves people in and out through this. */
let here: AuthorityObservation | Error = ALICE;
/** Whom the rooms answer for while the Station cannot say who is here. */
let signedIn = 'someone';
let connections: ReturnType<typeof useConnections>;
let persistence: ReturnType<typeof useAuthorityPersistence>;

function ProjectRoomSurface() {
  const scope = useHostRequestAuthorityScope();
  return scope ? (
    <ProjectRoom slug="team" projectId="project" requestScope={scope} />
  ) : null;
}
let showRoom: (next: boolean) => void;
/** The same page, with the room open or left for another view. */
function RoomOrElsewhere() {
  const [shown, setShown] = useState(true);
  showRoom = setShown;
  return shown ? <ProjectRoomSurface /> : <p>Elsewhere</p>;
}
const show = (next: boolean) => act(async () => showRoom(next));
function TaskSurface() {
  return (
    <ProjectTaskRoomConversation
      taskId="task-1"
      projectSlug="team"
      taskCreatedAt={at}
    />
  );
}
function Connections() {
  connections = useConnections();
  return null;
}
function Identity() {
  persistence = useAuthorityPersistence();
  return <output data-testid="status">{persistence.status}</output>;
}

/** Opens the page, as a reload does: same tab storage, nothing on screen. */
async function openPage(
  who: AuthorityObservation | Error,
  Surface: () => React.ReactNode,
) {
  cleanup();
  resetWaitingDraftsForTests();
  here = who;
  render(
    <ApiBaseProvider>
      <Connections />
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <AuthorityQueryProvider
          fetchObservation={async () => {
            if (here instanceof Error) throw here;
            return here;
          }}
          storage={{
            getItem: async () => undefined,
            setItem: async () => {},
            removeItem: async () => {},
          }}
          localUiApiBase="http://127.0.0.1:9"
        >
          <Identity />
          <AccessDoubtGate>
            <Surface />
          </AccessDoubtGate>
        </AuthorityQueryProvider>
      </QueryClientProvider>
    </ApiBaseProvider>,
  );
  await settled();
}
const settled = () =>
  waitFor(() =>
    expect(screen.getByTestId('status').textContent).toBe(
      here instanceof Error ? 'unverified' : 'verified',
    ),
  );
/** The Station can answer again: the page asks, as it does on reconnect. */
async function confirmPerson(who: AuthorityObservation) {
  here = who;
  await act(async () => persistence.reobserve?.());
  await settled();
}
/** The identity check fails on a page that was confirmed a moment ago. */
async function loseConfirmation() {
  if (!(here instanceof Error)) signedIn = here.principal.id;
  here = NOBODY_CONFIRMED;
  await act(async () => {
    connections.setCredential(connections.activeConnection!.id, `c-${++turn}`);
  });
  await settled();
}
let turn = 0;
/** Same page, same sign-in: the Station is asked again who is here. */
async function visitAnotherStationAndReturn(who: AuthorityObservation) {
  const home = connections.activeConnection!.id;
  let other = '';
  await act(async () => {
    other = connections.addConnection('Other', 'http://other.test:3141').id;
    await connections.setActiveConnection(other);
  });
  await settled();
  here = who;
  await act(async () => connections.setActiveConnection(home));
  await settled();
  await act(async () => connections.removeConnection(other));
}

async function threadField() {
  if (!screen.queryByRole('textbox', { name: 'Reply to this agent' }))
    fireEvent.click(
      await screen.findByRole('button', { name: 'Reply in thread' }),
    );
  return screen.findByRole<HTMLTextAreaElement>('textbox', {
    name: 'Reply to this agent',
  });
}
const PLACES = [
  {
    name: 'the Task composer',
    Surface: TaskSurface,
    field: () =>
      screen.findByRole<HTMLTextAreaElement>('textbox', {
        name: 'Message the Task',
      }),
  },
  { name: 'a thread reply', Surface: TaskSurface, field: threadField },
  {
    name: 'a Project room',
    Surface: ProjectRoomSurface,
    field: () =>
      screen.findByRole<HTMLTextAreaElement>('textbox', {
        name: 'Message the project',
      }),
  },
];
/** Everything the page puts in front of this person, a saved draft included. */
async function offered(field: () => Promise<HTMLTextAreaElement>) {
  const input = await field();
  const restore = screen.queryByRole('button', {
    name: 'Restore saved draft',
  });
  if (restore) fireEvent.click(restore);
  return input.value;
}
const type = async (
  field: () => Promise<HTMLTextAreaElement>,
  value: string,
) => {
  const input = await field();
  fireEvent.change(input, { target: { value } });
  await waitFor(() => expect(input.value).toBe(value));
};
const savedInTab = () => JSON.stringify(Object.entries(sessionStorage));

beforeEach(() => {
  sessionStorage.clear();
  signedIn = 'someone';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const { pathname } = new URL(input);
      const ok = (data: unknown) => Response.json({ success: true, data });
      if (pathname === '/api/auth/authority') {
        if (here instanceof StationHttpError && here.accountFailure) {
          return Response.json(
            { error: { code: here.code }, details: here.details },
            {
              status: here.status,
              headers: { 'X-Station-Authentication-Failure': 'account' },
            },
          );
        }
        if (here instanceof Error) throw here;
        return Response.json(here);
      }
      if (pathname.endsWith('/channels'))
        return ok({
          channels: [
            { channelId: PROJECT_ROOM, name: 'general', isDefault: true },
          ],
        });
      if (pathname.endsWith('/events'))
        return new Response(new ReadableStream(), {
          headers: { 'Content-Type': 'text/event-stream' },
        });
      if (pathname.endsWith('/messages'))
        return ok({
          scope: ROOM_SCOPE,
          roomId: PROJECT_ROOM,
          messages: [],
          checkpoint: { roomId: PROJECT_ROOM, lastSeq: 0 },
          nextAfter: null,
        });
      if (pathname.endsWith('/room'))
        return ok({
          scope: ROOM_SCOPE,
          roomId: PROJECT_ROOM,
          // Whoever is signed in now, whatever the page was opened for.
          actor: {
            id: here instanceof Error ? signedIn : here.principal.id,
            displayName: 'Someone',
            kind: 'person',
          },
          presence: [],
          capabilities: {
            view: true,
            discuss: true,
            edit: true,
            execute: true,
          },
          checkpoint: { roomId: PROJECT_ROOM, lastSeq: 0 },
          note: null,
        });
      return ok([]);
    }),
  );
});
const ROOM_SCOPE = {
  stationId: 'station',
  localProjectId: 'project',
  localProjectSlug: 'team',
  portableProjectId: 'portable',
};
afterEach(() => {
  act(() => {
    if (connections?.activeConnection)
      connections.removeCredential(connections.activeConnection.id);
  });
  cleanup();
  vi.unstubAllGlobals();
});

describe('words typed before anyone was confirmed', () => {
  test('belong to the first person confirmed, though that person never opens the room', async () => {
    const field = PLACES[2]!.field;
    await openPage(NOBODY_CONFIRMED, RoomOrElsewhere);
    await type(field, 'Left behind before Alice came');
    await show(false);
    await confirmPerson(ALICE);
    await visitAnotherStationAndReturn(BOB);
    await show(true);
    expect(await offered(field)).toBe('');
  });
});

describe.each(PLACES)('unsent words in $name', ({ Surface, field, name }) => {
  const words = (what: string) => `${what} in ${name}`;

  test('come back to the person who wrote them and to nobody else', async () => {
    await openPage(ALICE, Surface);
    await type(field, words('For Alice only'));
    await openPage(BOB, Surface);
    expect(await offered(field)).toBe('');
    await type(field, words('Bob wrote this'));
    await openPage(OPERATOR, Surface);
    expect(await offered(field)).toBe('');
    await openPage(ALICE, Surface);
    expect(await offered(field)).toBe(words('For Alice only'));
    await openPage(BOB, Surface);
    expect(await offered(field)).toBe(words('Bob wrote this'));
  });

  test('are neither saved nor offered until the person is confirmed, and stay on the page meanwhile', async () => {
    await openPage(NOBODY_CONFIRMED, Surface);
    await type(field, words('Typed during an outage'));
    expect(savedInTab()).not.toContain('Typed during an outage');

    await confirmPerson(ALICE);
    // On the page as she left it, with nothing to restore, and now saved.
    expect((await field()).value).toBe(words('Typed during an outage'));
    await waitFor(() =>
      expect(savedInTab()).toContain('Typed during an outage'),
    );

    for (const other of [NOBODY_CONFIRMED, BOB, OPERATOR]) {
      await openPage(other, Surface);
      expect(await offered(field)).toBe('');
    }
    await openPage(ALICE, Surface);
    expect(await offered(field)).toBe(words('Typed during an outage'));
  });

  test('typed during an outage do not replace the ones already saved', async () => {
    await openPage(ALICE, Surface);
    await type(field, words('Saved earlier'));
    await openPage(NOBODY_CONFIRMED, Surface);
    expect(await offered(field)).toBe('');
    await type(field, words('Typed later'));
    await confirmPerson(ALICE);
    const both = `${words('Saved earlier')}\n\n${words('Typed later')}`;
    expect((await field()).value).toBe(both);
    await openPage(ALICE, Surface);
    expect(await offered(field)).toBe(both);
  });

  test('typed on a page last confirmed for one person never reach the next', async () => {
    await openPage(ALICE, Surface);
    await loseConfirmation();
    await type(field, words('Alice, still here'));
    await confirmPerson(BOB);
    expect(await offered(field)).toBe('');
    expect(savedInTab()).not.toContain('Alice, still here');
  });
});

describe('on a page left open while somebody else signs in', () => {
  const reload = vi.fn();
  const covered = () =>
    document.documentElement.hasAttribute('data-access-doubt');
  beforeEach(() => {
    reload.mockReset();
    vi.stubGlobal('location', {
      ...window.location,
      href: window.location.href,
      reload,
    });
  });

  test.each(PLACES)(
    'the page of $name starts over, and each finds only their own words',
    async ({ Surface, field }) => {
      await openPage(ALICE, Surface);
      await type(field, 'For Alice only');
      here = BOB;
      announceAccountChange();
      await waitFor(() => expect(covered()).toBe(true));
      await waitFor(() => expect(reload).toHaveBeenCalled(), {
        timeout: 3_000,
      });
      await openPage(BOB, Surface);
      expect(await offered(field)).toBe('');
      await openPage(ALICE, Surface);
      expect(await offered(field)).toBe('For Alice only');
    },
  );

  test.each(PLACES)(
    'a conflicting sign-in on a member’s linked browser cannot restore $name',
    async ({ Surface, field }) => {
      const member: AuthorityObservation = {
        ...ALICE,
        grant: {
          kind: 'device',
          deviceId: 'alice-browser',
          grantedScopes: ['orchestration:read', 'orchestration:operate'],
        },
      };
      const conflict = new StationHttpError(401, 'Account conflict', {
        code: 'account_identity_conflict',
        accountFailure: true,
        details: { connectedForSomeoneElse: true },
      });
      await openPage(member, Surface);
      const words = 'Only Alice should see this';
      await type(field, words);
      await waitFor(() => expect(savedInTab()).toContain(words));

      signedIn = BOB.principal.id;
      here = conflict;
      announceAccountChange();
      await screen.findByRole(
        'heading',
        { name: 'Sign in again' },
        { timeout: 3_000 },
      );
      expect(covered()).toBe(true);

      // Reopen the same tab while the device and the account still disagree.
      await openPage(conflict, Surface);
      expect((await field()).value).toBe('');
      expect(
        screen.queryByRole('button', { name: 'Restore saved draft' }),
      ).toBeNull();

      await openPage(member, Surface);
      expect(await offered(field)).toBe(words);
    },
  );

  test.each(PLACES)(
    'the same person signing in again keeps $name as it was',
    async ({ Surface, field }) => {
      await openPage(ALICE, Surface);
      await type(field, 'Half a thought');
      const input = await field();
      const asked = () =>
        vi
          .mocked(fetch)
          .mock.calls.filter(([url]) =>
            String(url).endsWith('/api/auth/authority'),
          ).length;
      const before = asked();
      announceAccountChange();
      await waitFor(() => expect(asked()).toBe(before + 1));
      await settled();
      expect(covered()).toBe(false);
      expect(reload).not.toHaveBeenCalled();
      expect(input.isConnected).toBe(true);
      expect(input.value).toBe('Half a thought');
    },
  );

  test('a room that answers as the next person shows and keeps nothing of the first, without any news', async () => {
    const { field } = PLACES[2]!;
    await openPage(ALICE, RoomOrElsewhere);
    await type(field, 'For Alice only');
    await show(false);
    here = BOB;
    await show(true);
    const input = await field();
    expect(covered()).toBe(true);
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: 'Typed by Bob' } });
    expect(savedInTab()).not.toContain('Typed by Bob');
    expect(savedInTab()).toContain('For Alice only');
    await openPage(ALICE, ProjectRoomSurface);
    expect(await offered(field)).toBe('For Alice only');
  });

  test.each(PLACES)(
    'a page that lost its confirmation shows nothing of $name to the next person either',
    async ({ Surface, field }) => {
      await openPage(ALICE, Surface);
      await loseConfirmation();
      await type(field, 'Alice, still here');
      here = BOB;
      announceAccountChange();
      await waitFor(() => expect(covered()).toBe(true));
      // The Station says it is Bob, and the page opens again as his.
      await waitFor(() => expect(covered()).toBe(false), { timeout: 3_000 });
      await settled();
      expect(await offered(field)).toBe('');
      expect(savedInTab()).not.toContain('Alice, still here');
      // Back on the same page, she finds them again.
      await visitAnotherStationAndReturn(ALICE);
      expect(await offered(field)).toBe('Alice, still here');
    },
  );

  test('a room that answers as the next person covers a page that lost its confirmation', async () => {
    const { field } = PLACES[2]!;
    await openPage(ALICE, RoomOrElsewhere);
    await loseConfirmation();
    await type(field, 'Alice, still here');
    expect(covered()).toBe(false);
    await show(false);
    signedIn = BOB.principal.id;
    await show(true);
    expect((await field()).value).toBe('');
    expect(covered()).toBe(true);
  });
});
