/** @vitest-environment jsdom */
import {
  PUBLIC_HANDSHAKE_SCHEMA_VERSION,
  REMOTE_AUTH_PROTOCOL_VERSION,
  STATION_COMPAT_MIN_CLIENT_PROTOCOL,
  STATION_COMPAT_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import { _setApiBase } from '@kontourai/station-sdk';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const signedIn = vi.hoisted(() => ({
  id: 'ada',
  /** Whom the room answers for, when that is somebody else. */
  room: undefined as string | undefined,
  drawn: 0,
}));
vi.mock(
  '../../contexts/AuthorityPersistenceContext',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../contexts/AuthorityPersistenceContext')
    >()),
    useAuthorityPersistence: () => {
      // No time limit ends a page that never rests, so this does.
      signedIn.drawn += 1;
      if (signedIn.drawn > 3_000)
        throw new Error('The page draws itself for ever.');
      return {
        status: 'verified',
        namespace: `ns-${signedIn.id}`,
        observation: {
          environmentId: 'env-1',
          principal: { kind: 'human', id: signedIn.id },
        },
      };
    },
  }),
);
vi.mock('../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set<string>(),
}));

import { setClientCredentialResolver } from '../../../../packages/sdk/src/client/http';
import { UnsentProjectNotes } from '../../components/room/UnsentChannelNotes';
import { _closeWindow } from '../../components/room/useUnsentChannelMessages';
import { _resetOutboundQueueStorage } from '../../lib/outboundQueue';
import { ProjectRoom } from './ProjectRoom';

const GENERAL = '11111111-1111-4111-8111-111111111111';
const TIDES = '22222222-2222-4222-8222-222222222222';
const apiBase = 'https://room.example';
const at = '2026-10-22T12:00:00.000Z';
type Posted = { intentId: string; text: string };
let messages: Record<string, (Posted & Record<string, unknown>)[]>;
let writes: Posted[];
let tides: boolean;
let archived: boolean;
/** What the next sends meet; then Station answers again. */
let trouble: (
  | 'none'
  /** Nothing gets through: it goes by itself afterwards. */
  | 'offline'
  | 'answer-lost'
  /** Station answers with an error of its own: the author decides. */
  | 'failed'
  | 'too-large'
  | 'removed'
)[];
let removed: boolean;
let authority: number;
/** Station answers a send only once this is done. */
let held: Promise<void> | undefined;

const refuse = (status: number, code: string) =>
  Response.json({ success: false, error: 'No access', code }, { status });
const fetchRoom = async (input: string, init?: RequestInit) => {
  const { pathname, searchParams } = new URL(input);
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  const ok = (data: unknown) => Response.json({ success: true, data });
  const id = pathname.match(/channels\/([0-9a-f-]+)/)?.[1] ?? GENERAL;
  const who = signedIn.room ?? signedIn.id;
  const actor = {
    id: who,
    displayName: who === 'ada' ? 'Ada' : 'Kim',
    kind: 'person',
  };
  if (pathname === '/.well-known/station/v1')
    return Response.json({
      schemaVersion: PUBLIC_HANDSHAKE_SCHEMA_VERSION,
      environmentId: 'env-1',
      authentication: {
        scheme: 'bearer',
        protocolVersion: REMOTE_AUTH_PROTOCOL_VERSION,
      },
      transports: {
        http: REMOTE_AUTH_PROTOCOL_VERSION,
        sse: REMOTE_AUTH_PROTOCOL_VERSION,
        websocket: REMOTE_AUTH_PROTOCOL_VERSION,
      },
      compatibility: {
        serverVersion: '0.4.1',
        protocolVersion: STATION_COMPAT_PROTOCOL_VERSION,
        minClientProtocol: STATION_COMPAT_MIN_CLIENT_PROTOCOL,
      },
      capabilities: { projectRoomMessageActions: true },
    });
  if (pathname === '/api/agents') return ok([]);
  if (pathname === '/api/projects/team/channels')
    return ok({
      channels: [
        { channelId: GENERAL, name: 'general', isDefault: true },
        ...(tides
          ? [
              {
                channelId: TIDES,
                name: 'tides',
                isDefault: false,
                ...(archived ? { archivedAt: at } : {}),
              },
            ]
          : []),
      ],
    });
  if (!pathname.startsWith('/api/projects/team/')) return ok({});
  if (removed) return refuse(403, 'project_room_forbidden');
  if (id === TIDES && !tides) return refuse(404, 'project_room_not_found');
  if (pathname.endsWith('/events'))
    return new Response(new ReadableStream(), {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  if (pathname.endsWith('/presence')) return ok([]);
  messages[id] ??= [];
  const list = messages[id];
  if (pathname.endsWith('/messages') && init?.method === 'POST') {
    writes.push(body);
    await held;
    const met = trouble.shift();
    if (met === 'offline') throw new TypeError('Failed to fetch');
    if (met === 'failed') return refuse(500, 'internal_error');
    if (met === 'too-large') return refuse(413, 'project_room_too_large');
    if (met === 'removed') {
      removed = true;
      return refuse(403, 'project_room_forbidden');
    }
    let message = list.find(({ intentId }) => intentId === body.intentId);
    if (!message) {
      const {
        expectedRoomId: _room,
        expectedProjectId: _project,
        expectedActorId: _actor,
        ...kept
      } = body;
      message = {
        ...kept,
        roomId: id,
        messageId: randomCorrelationId(),
        seq: list.length + 1,
        actor,
        createdAt: at,
      };
      list.push(message!);
    }
    if (met === 'answer-lost') throw new TypeError('Failed to fetch');
    return ok(message);
  }
  const scope = {
    stationId: 'station',
    localProjectId: 'project',
    localProjectSlug: 'team',
    portableProjectId: 'portable',
  };
  const checkpoint = { roomId: id, lastSeq: list.length };
  if (pathname.endsWith('/messages'))
    return ok({
      scope,
      roomId: id,
      messages: list.filter(
        ({ seq }) => Number(seq) > Number(searchParams.get('after')),
      ),
      checkpoint,
      nextAfter: null,
    });
  return ok({
    scope,
    roomId: id,
    actor,
    presence: [],
    capabilities: { view: true, discuss: true, edit: true, execute: true },
    checkpoint,
    note: null,
  });
};

/** The page as it is after a reload: a new sign-in session, the same device. */
function open(channelId?: string) {
  authority += 1;
  const requestScope = {
    apiBase,
    authorityKey: `session-${authority}`,
    draftRecoveryKey: 'this-device',
  };
  setClientCredentialResolver(() => ({
    origin: apiBase,
    requestAuthority: { ...requestScope, isCurrent: () => true },
  }));
  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      <ProjectRoom
        slug="team"
        projectId="project"
        requestScope={requestScope}
        routeChannel={{ id: channelId }}
      />
    </QueryClientProvider>,
  );
}
const reload = (page: ReturnType<typeof open>, channelId?: string) => {
  page.unmount();
  _closeWindow();
  return open(channelId);
};
/** The app was closed: what lives in the tab is gone. */
const restart = (page: ReturnType<typeof open>, channelId?: string) => {
  page.unmount();
  _closeWindow();
  sessionStorage.clear();
  return open(channelId);
};
async function say(text: string) {
  const box = await screen.findByRole('textbox', { name: /^Message / });
  fireEvent.change(box, { target: { value: text } });
  const send = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Send message',
  });
  await waitFor(() => expect(send.disabled).toBe(false));
  const before = writes.length;
  fireEvent.click(send);
  await waitFor(() => expect(writes).toHaveLength(before + 1));
}
// Markdown can replace its plain-text placeholder between finding the text
// and awaiting it. Resolve the owning row in the same read of the live list.
const row = (text: string) =>
  waitFor(() => {
    const list = screen.getByRole('list', { name: 'Conversation' });
    const item = within(list)
      .getByText(text)
      .closest<HTMLElement>('[role="listitem"]');
    if (!item || !list.contains(item))
      throw new Error(`No message row for ${text}`);
    return item;
  });
const retry = (within_: HTMLElement) =>
  within(within_).findByRole('button', { name: 'Send now' });

beforeEach(() => {
  sessionStorage.clear();
  _closeWindow();
  vi.stubGlobal('indexedDB', new IDBFactory());
  _resetOutboundQueueStorage();
  signedIn.id = 'ada';
  signedIn.room = undefined;
  signedIn.drawn = 0;
  messages = {};
  writes = [];
  trouble = [];
  tides = true;
  archived = false;
  removed = false;
  authority = 0;
  held = undefined;
  _setApiBase(apiBase);
  vi.stubGlobal('fetch', vi.fn(fetchRoom));
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  _setApiBase('');
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

test.each([
  ['a reload', reload],
  ['a restart of the app', restart],
])(
  'an unsent message is still there after %s, and goes once',
  async (_, again) => {
    trouble = ['failed'];
    let page = open();
    await say('The ferry leaves at six');
    await retry(await row('The ferry leaves at six'));
    page = again(page);
    fireEvent.click(await retry(await row('The ferry leaves at six')));
    await waitFor(() => expect(messages[GENERAL]).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull(),
    );
    expect(writes.map(({ intentId }) => intentId)).toEqual([
      writes[0]!.intentId,
      writes[0]!.intentId,
    ]);
    again(page);
    await row('The ferry leaves at six');
    expect(screen.getAllByText('The ferry leaves at six')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
  },
);

test('several unsent messages stay in their order, and each is its own to send or discard', async () => {
  trouble = ['failed', 'failed', 'failed'];
  const page = open();
  for (const text of ['One', 'Two', 'Three']) {
    await say(text);
    await retry(await row(text));
  }
  restart(page);
  await retry(await row('Three'));
  const shown = screen
    .getByRole('list', { name: 'Conversation' })
    .textContent!.match(/One|Two|Three/g);
  expect(shown).toEqual(['One', 'Two', 'Three']);
  fireEvent.click(
    within(await row('Two')).getByRole('button', { name: 'Discard' }),
  );
  await waitFor(() =>
    expect(screen.getAllByRole('button', { name: 'Send now' })).toHaveLength(2),
  );
  const list = screen.getByRole('list', { name: 'Conversation' });
  expect(within(list).queryByText('Two')).toBeNull();
  fireEvent.click(await retry(await row('One')));
  await waitFor(() =>
    expect(messages[GENERAL]!.map(({ text }) => text)).toEqual(['One']),
  );
  await retry(await row('Three'));
});

test('two that are sent again right after each other both go', async () => {
  trouble = ['failed', 'failed'];
  open();
  for (const text of ['One', 'Two']) {
    await say(text);
    await retry(await row(text));
  }
  const buttons = [
    await retry(await row('One')),
    await retry(await row('Two')),
  ];
  for (const button of buttons) fireEvent.click(button);
  await waitFor(() =>
    expect(messages[GENERAL]!.map(({ text }) => text)).toEqual(['One', 'Two']),
  );
  expect(writes).toHaveLength(4);
});

test('one that had arrived is not sent again once the channel shows it', async () => {
  trouble = ['answer-lost'];
  const page = open();
  await say('High water at 18:40');
  restart(page);
  await row('High water at 18:40');
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull(),
  );
  expect(screen.getAllByText('High water at 18:40')).toHaveLength(1);
  expect(messages[GENERAL]).toHaveLength(1);
});

test.each([1, 10])(
  'of %i messages that had arrived, each is removed once, and then the page rests',
  async (count) => {
    trouble = Array.from({ length: count }, () => 'failed' as const);
    const page = open();
    const texts = Array.from({ length: count }, (_, n) => `Buoy ${n + 1}`);
    for (const text of texts) {
      await say(text);
      await retry(await row(text));
    }
    page.unmount();
    // They got there after all, while this window was closed.
    messages[GENERAL] = writes.map(({ intentId, text }, index) => ({
      intentId,
      text,
      roomId: GENERAL,
      messageId: randomCorrelationId(),
      seq: index + 1,
      actor: { id: 'ada', displayName: 'Ada', kind: 'person' },
      createdAt: at,
    }));
    const put = vi.spyOn(IDBObjectStore.prototype, 'put');
    signedIn.drawn = 0;
    open();
    await row(texts.at(-1)!);
    await waitFor(() => expect(put).toHaveBeenCalledTimes(count));
    const drawn = signedIn.drawn;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(put).toHaveBeenCalledTimes(count);
    expect(put.mock.lastCall![0]).toEqual([]);
    expect(signedIn.drawn - drawn).toBeLessThan(20);
    console.info(
      `${count} arrived: ${put.mock.calls.length} writes, ${signedIn.drawn} drawings`,
    );
    put.mockRestore();
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
  },
);

test('two open windows show one message, and it goes once', async () => {
  trouble = ['failed'];
  const first = open();
  await say('Only once');
  await retry(await row('Only once'));
  const second = open();
  const button = await within(second.container).findByRole('button', {
    name: 'Send now',
  });
  fireEvent.click(button);
  fireEvent.click(
    within(first.container).getByRole('button', { name: 'Send now' }),
  );
  await waitFor(() =>
    expect(screen.queryAllByRole('button', { name: 'Send now' })).toHaveLength(
      0,
    ),
  );
  // Both windows are one page here, so the second press joins the first. Two
  // real windows each send it, and Station takes one `intentId` once.
  await waitFor(() => expect(writes).toHaveLength(2));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(writes).toHaveLength(2);
  expect(messages[GENERAL]).toHaveLength(1);
});

test('the next message goes while Station has not answered the one before, and in its order', async () => {
  let answer = () => {};
  held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  open();
  await say('First');
  const box = await screen.findByRole<HTMLTextAreaElement>('textbox', {
    name: /^Message /,
  });
  await waitFor(() => expect(box.value).toBe(''));
  fireEvent.change(box, { target: { value: 'Second' } });
  const send = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Send message',
  });
  await waitFor(() => expect(send.disabled).toBe(false));
  // Twice, as an impatient finger does.
  fireEvent.click(send);
  fireEvent.click(send);
  await waitFor(() => expect(box.value).toBe(''));
  expect(await row('Second')).toBeTruthy();
  answer();
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(messages[GENERAL]!.map(({ text }) => text)).toEqual([
    'First',
    'Second',
  ]);
});

/** Writes and sends without waiting for Station; the box is free again. */
async function sayInARow(texts: readonly string[]) {
  for (const text of texts) {
    const box = await screen.findByRole<HTMLTextAreaElement>('textbox', {
      name: /^Message /,
    });
    fireEvent.change(box, { target: { value: text } });
    const send = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Send message',
    });
    await waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(box.value).toBe(''), { timeout: 6_000 });
  }
}
const shownInOrder = async () =>
  (
    await screen.findByRole('list', { name: 'Conversation' })
  ).textContent!.match(/One|Two|Three/g);

test('three in a row while Station is slow keep their order, and each has its own state', async () => {
  let answer = () => {};
  held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  messages[GENERAL] = [
    {
      intentId: randomCorrelationId(),
      text: 'Low water at noon',
      roomId: GENERAL,
      messageId: randomCorrelationId(),
      seq: 1,
      actor: { id: 'ada', displayName: 'Ada', kind: 'person' },
      createdAt: at,
    },
  ];
  open();
  await sayInARow(['One', 'Two', 'Three']);
  for (const text of ['One', 'Two', 'Three'])
    expect(within(await row(text)).getByText('Sending…')).toBeTruthy();
  expect(await shownInOrder()).toEqual(['One', 'Two', 'Three']);
  await waitFor(() => expect(writes).toHaveLength(1));
  // Meanwhile what is there can be answered and changed.
  const said = within(await row('Low water at noon'));
  for (const name of [/^Reply to /, 'Edit message']) {
    const action = await said.findByRole<HTMLButtonElement>('button', { name });
    expect(action.disabled).toBe(false);
  }
  // The one in the middle fails.
  trouble = ['none', 'too-large'];
  answer();
  await waitFor(() => expect(writes).toHaveLength(3));
  await retry(await row('Two'));
  expect(
    within(await row('Two')).getByText(/Station didn’t accept it/),
  ).toBeTruthy();
  await waitFor(() =>
    expect(messages[GENERAL]!.map(({ text }) => text)).toEqual([
      'Low water at noon',
      'One',
      'Three',
    ]),
  );
  await waitFor(() => expect(screen.queryByText('Sending…')).toBeNull());
  expect(screen.getAllByRole('button', { name: 'Send now' })).toHaveLength(1);
});

test('three in a row without a connection go once each and in their order when it returns', async () => {
  const page = open();
  await screen.findByRole('textbox', { name: /^Message / });
  onlineManager.setOnline(false);
  await sayInARow(['One', 'Two', 'Three']);
  expect(await shownInOrder()).toEqual(['One', 'Two', 'Three']);
  expect(screen.getAllByText(/^Waiting for the connection/)).toHaveLength(3);
  expect(writes).toHaveLength(0);
  onlineManager.setOnline(true);
  await waitFor(() => expect(messages[GENERAL]).toHaveLength(3));
  await waitFor(() => expect(screen.queryByText('Sending…')).toBeNull());
  expect(writes.map(({ text }) => text)).toEqual(['One', 'Two', 'Three']);
  restart(page);
  await row('Three');
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(writes).toHaveLength(3);
  expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
});

test('one whose connection broke keeps its place, and the ones after it wait', async () => {
  trouble = ['offline', 'answer-lost'];
  open();
  await sayInARow(['One', 'Two', 'Three']);
  await waitFor(() =>
    expect(screen.getAllByText(/^Waiting for the connection/)).toHaveLength(3),
  );
  expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
  expect(writes.map(({ text }) => text)).toEqual(['One']);
  // Nobody presses anything. The second try arrives, and its answer is lost.
  await waitFor(
    () =>
      expect(messages[GENERAL]!.map(({ text }) => text)).toEqual([
        'One',
        'Two',
        'Three',
      ]),
    { timeout: 8_000 },
  );
  const tries = writes.filter(({ text }) => text === 'One');
  expect(new Set(tries.map(({ intentId }) => intentId)).size).toBe(1);
  await waitFor(() =>
    expect(screen.queryByText(/^Waiting for|^Sending/)).toBeNull(),
  );
}, 15_000);

test('one that waits for the connection is its author’s again after a restart', async () => {
  const page = open();
  await screen.findByRole('textbox', { name: /^Message / });
  onlineManager.setOnline(false);
  await sayInARow(['One']);
  await within(await row('One')).findByText(/^Waiting for the connection/);
  onlineManager.setOnline(true);
  _closeWindow();
  const sent = writes.length;
  restart(page);
  await retry(await row('One'));
  expect(writes).toHaveLength(sent);
});

test('one that its author discards while it waits its turn is never sent', async () => {
  open();
  await screen.findByRole('textbox', { name: /^Message / });
  onlineManager.setOnline(false);
  await sayInARow(['One', 'Two', 'Three']);
  fireEvent.click(
    await within(await row('Two')).findByRole('button', { name: 'Discard' }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole('list', { name: 'Conversation' }).textContent,
    ).not.toContain('Two'),
  );
  onlineManager.setOnline(true);
  await waitFor(() => expect(messages[GENERAL]).toHaveLength(2));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(writes.map(({ text }) => text)).toEqual(['One', 'Three']);
});

test('when neither the browser store nor Station takes it, the words stay, also in another channel and back', async () => {
  const broken = vi
    .spyOn(IDBObjectStore.prototype, 'put')
    .mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
  try {
    trouble = ['failed'];
    let page = open();
    await say('Only in this window');
    await retry(await row('Only in this window'));
    const said = within(await row('Only in this window'));
    expect(said.getByText('Only kept in this window.')).toBeTruthy();
    expect(said.getByRole('button', { name: 'Copy' })).toBeTruthy();
    page.unmount();
    page = open(TIDES);
    await screen.findByRole('textbox', { name: /^Message / });
    expect(screen.queryByText('Only in this window')).toBeNull();
    // Nobody else at this window is shown it.
    page.unmount();
    signedIn.id = 'kim';
    page = open();
    await screen.findByRole('textbox', { name: /^Message / });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText('Only in this window')).toBeNull();
    page.unmount();
    signedIn.id = 'ada';
    open();
    fireEvent.click(await retry(await row('Only in this window')));
    await waitFor(() => expect(messages[GENERAL]).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull(),
    );
    expect(screen.getAllByText('Only in this window')).toHaveLength(1);
  } finally {
    broken.mockRestore();
  }
}, 20_000);

test('once the browser store works again it keeps the words, and the page says no more', async () => {
  const broken = vi
    .spyOn(IDBObjectStore.prototype, 'put')
    .mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
  try {
    trouble = ['failed'];
    const page = open();
    await say('Kept after all');
    const words = await within(await row('Kept after all')).findByText(
      'Only kept in this window.',
    );
    const place = words.parentElement!;
    expect(place.className).not.toContain('only-kept-here--over');
    broken.mockRestore();
    // Its place stays, so nothing on the page moves.
    await waitFor(
      () => expect(place.className).toContain('only-kept-here--over'),
      { timeout: 9_000 },
    );
    expect(place.isConnected).toBe(true);
    restart(page);
    await retry(await row('Kept after all'));
    expect(screen.queryByText('Only kept in this window.')).toBeNull();
  } finally {
    broken.mockRestore();
  }
}, 20_000);

test('a browser store that never answers holds no message up', async () => {
  const never = vi
    .spyOn(IDBObjectStore.prototype, 'get')
    .mockImplementation(() => ({}) as IDBRequest);
  try {
    open();
    await screen.findByRole('textbox', { name: /^Message / });
    await waitFor(
      () =>
        expect(
          screen.getByRole<HTMLTextAreaElement>('textbox', {
            name: /^Message /,
          }).disabled,
        ).toBe(false),
      { timeout: 4_000 },
    );
    const box = screen.getByRole('textbox', { name: /^Message / });
    fireEvent.change(box, { target: { value: 'Still gets through' } });
    await waitFor(
      () => {
        expect(
          screen.getByRole<HTMLButtonElement>('button', {
            name: 'Send message',
          }).disabled,
        ).toBe(false);
      },
      { timeout: 4_000 },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(writes).toHaveLength(1), { timeout: 6_000 });
  } finally {
    never.mockRestore();
  }
}, 20_000);

test('somebody else on this device neither sees nor sends it, and it waits for its author', async () => {
  trouble = ['failed'];
  let page = open();
  await say('For the crew only');
  await retry(await row('For the crew only'));
  signedIn.id = 'kim';
  page = restart(page);
  await screen.findByRole('textbox', { name: /^Message / });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByText('For the crew only')).toBeNull();
  expect(writes).toHaveLength(1);
  signedIn.id = 'ada';
  restart(page);
  await retry(await row('For the crew only'));
});

test('an author who was removed reads why, keeps the words, and nothing goes by itself', async () => {
  trouble = ['failed', 'removed'];
  const page = open();
  await say('Am I still in?');
  fireEvent.click(await retry(await row('Am I still in?')));
  await waitFor(() => expect(writes).toHaveLength(2));
  restart(page);
  // The page is drawn anew once it knows that access is lost.
  await screen.findByText(/^Room access changed/);
  const notes = await screen.findByRole('list', { name: 'Messages not sent' });
  expect(within(notes).getByText('Am I still in?')).toBeTruthy();
  expect(within(notes).getByText('Not sent in #general')).toBeTruthy();
  expect(within(notes).getByRole('button', { name: 'Copy' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
  expect(writes).toHaveLength(2);
  fireEvent.click(within(notes).getByRole('button', { name: 'Discard' }));
  await waitFor(() => expect(screen.queryByText('Am I still in?')).toBeNull());
});

test('a Project that can no longer be opened still gives the words back', async () => {
  trouble = ['failed'];
  const page = open();
  await say('See you on the pier');
  await retry(await row('See you on the pier'));
  page.unmount();
  sessionStorage.clear();
  const { rerender } = render(
    <UnsentProjectNotes slug="team" partition="this-device" />,
  );
  expect(await screen.findByText('See you on the pier')).toBeTruthy();
  rerender(<UnsentProjectNotes slug="another" partition="this-device" />);
  await waitFor(() =>
    expect(screen.queryByText('See you on the pier')).toBeNull(),
  );
});

test('the words of a deleted channel are found in #general', async () => {
  trouble = ['failed'];
  const page = open(TIDES);
  await say('Spring tide on Friday');
  await retry(await row('Spring tide on Friday'));
  tides = false;
  let general = restart(page);
  const notes = await screen.findByRole('list', { name: 'Messages not sent' });
  expect(within(notes).getByText('Not sent in #tides')).toBeTruthy();
  expect(within(notes).getByText('Spring tide on Friday')).toBeTruthy();
  // #general is everybody's place: nobody but the author sees them there, and
  // Station was never told of them again.
  signedIn.id = 'kim';
  general = restart(general);
  await screen.findByRole('textbox', { name: /^Message / });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByText('Spring tide on Friday')).toBeNull();
  expect(screen.queryByText(/Not sent in/)).toBeNull();
  expect(writes).toHaveLength(1);
  expect(messages[GENERAL] ?? []).toEqual([]);
  signedIn.id = 'ada';
  restart(general);
  await screen.findByText('Spring tide on Friday');
});

test('an archived channel says why it takes nothing, and the words can be copied', async () => {
  trouble = ['failed'];
  const page = open(TIDES);
  await say('One more thing');
  await retry(await row('One more thing'));
  archived = true;
  restart(page, TIDES);
  const kept = within(await row('One more thing'));
  expect(kept.getByText(/· You can’t write here any more/)).toBeTruthy();
  expect(kept.getByRole('button', { name: 'Copy' })).toBeTruthy();
  expect(kept.queryByRole('button', { name: 'Send now' })).toBeNull();
});

test('while the room answers for somebody else, the words are hidden and the page says why', async () => {
  trouble = ['failed'];
  let page = open();
  await say('Mine alone');
  await retry(await row('Mine alone'));
  signedIn.room = 'kim';
  page = restart(page);
  await screen.findByText(/your drafts and unsent messages are hidden/);
  expect(screen.queryByText('Mine alone')).toBeNull();
  signedIn.room = undefined;
  restart(page);
  await retry(await row('Mine alone'));
  expect(screen.queryByText(/unsent messages are hidden/)).toBeNull();
});

test('one that an earlier build kept in this tab comes over once', async () => {
  const intentId = randomCorrelationId();
  const old = JSON.stringify({
    expectedRoomId: GENERAL,
    expectedProjectId: 'project',
    expectedActorId: 'ada',
    intentId,
    text: 'From the build before',
  });
  sessionStorage.setItem(
    `station-project-room:${JSON.stringify([apiBase, 'session-0', 'project', 'team'])}`,
    old,
  );
  const page = open();
  await retry(await row('From the build before'));
  await waitFor(() => expect(Object.values(sessionStorage)).not.toContain(old));
  restart(page);
  await retry(await row('From the build before'));
  expect(screen.getAllByText('From the build before')).toHaveLength(1);
});
