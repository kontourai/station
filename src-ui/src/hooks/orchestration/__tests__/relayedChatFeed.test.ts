// @vitest-environment jsdom
/**
 * The chats of a paired Station through the real shared stream, store and
 * snapshot handling; only the network is played.
 */
import {
  ORCHESTRATION_STREAM_CAUGHT_UP_EVENT,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import type {
  FetchSseConnection,
  FetchSseOptions,
} from '@kontourai/station-sdk/client';
import { renderHook } from '@testing-library/react';
import { act, createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ConversationConnectionProvider } from '../../../components/conversation/ConversationConnectionContext';
import type { StationConnection } from '../../../connections/station-connection';
import { isTurnInFlight } from '../../../contexts/active-chats-state';
import { activeChatsStore } from '../../../contexts/active-chats-store';
import { ensureOrchestrationEventStream } from '../ensureOrchestrationEventStream';
import { readSequencedLiveEvents } from '../sequencedLiveEvents';
import { getStreamConnectionState } from '../streamConnectionState';
import { viewRelayedChat } from '../streamQueryClientRegistry';
import { useActiveChatTranscript } from '../useActiveChatTranscript';

interface Opened {
  url: string;
  options: FetchSseOptions;
  closed: boolean;
}
const net = vi.hoisted(() => ({
  opened: [] as unknown[],
  reach: vi.fn(),
  history: vi.fn(),
}));
const opened = net.opened as Opened[];
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<object>()),
  getJson: (url: string) => net.reach(url),
  fetchOrchestrationConversationEventWindow: (...args: unknown[]) =>
    net.history(...args),
  fetchSSE: (url: string, options: FetchSseOptions): FetchSseConnection => {
    const controller = new AbortController();
    let finish = () => {};
    const completed = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const stream: Opened = { url, options, closed: false };
    opened.push(stream);
    return {
      completed,
      signal: controller.signal,
      retry: vi.fn(),
      restart: vi.fn(),
      close: () => {
        stream.closed = true;
        controller.abort();
        finish();
      },
    };
  },
}));

let base = '';
let run = 0;
let station: StationConnection;
let releases: Array<() => void> = [];
const live = () => opened.filter(({ closed }) => !closed);
const threads = (streams: Opened[]) =>
  streams.map(({ url }) => new URL(url).searchParams.get('threadId'));
const streamOf = (thread: string) => {
  const found = live().find(({ url }) => url.endsWith(`threadId=${thread}`));
  if (!found) throw new Error(`No stream for ${thread}`);
  return found;
};
const say = (stream: Opened, event: string, data: object, id?: number) =>
  stream.options.onMessage({
    event,
    data: JSON.stringify(data),
    ...(id === undefined ? {} : { id: String(id) }),
  });
const event = (threadId: string, method: string, more: object = {}) => ({
  event: {
    method,
    provider: 'claude',
    threadId,
    turnId: 'turn',
    eventId: `${threadId}:${method}:${JSON.stringify(more)}`,
    createdAt: '2026-11-04T00:00:00Z',
    ...more,
  },
});
const row = (threadId: string, running: boolean) => ({
  sessions: [
    {
      threadId,
      provider: 'claude',
      status: running ? 'running' : 'ready',
      hasActiveTurn: running,
      createdAt: '2026-11-04T00:00:00Z',
      ...(running ? {} : { lastEventMethod: 'turn.completed' }),
    },
  ],
});
const answer = (thread: string, running: boolean, id = 1) => {
  const stream = streamOf(thread);
  say(stream, 'orchestration:snapshot', row(thread, running), id);
  if (!stream.closed) say(stream, ORCHESTRATION_STREAM_CAUGHT_UP_EVENT, {}, id);
};
const chat = (key: string, more: object = {}) =>
  activeChatsStore.initChat(key, {
    stationBinding: station.binding,
    agentSlug: 'assistant',
    agentName: 'Assistant',
    title: key,
    conversationId: key,
    currentSessionId: `${key}-session`,
    orchestrationSessionStarted: true,
    ...more,
  } as never);
const running = (key: string) =>
  isTurnInFlight(activeChatsStore.getSnapshot()[key]);
const phase = () => getStreamConnectionState(base).phase;
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const realSetTimeout = setTimeout;

beforeEach(() => {
  vi.useFakeTimers();
  run += 1;
  opened.length = 0;
  releases = [];
  base = `https://source.test/api/environments/peers/studio-${run}/chat-api`;
  net.reach.mockReset();
  net.reach.mockImplementation(async () => Response.json({ success: true }));
  station = {
    routeKind: 'relay',
    environmentId: `studio-${run}`,
    stationName: 'Studio',
    targetApiBase: base,
    requestScope: { apiBase: 'https://source.test', authorityKey: 'owner' },
    runtimeKey: `studio-${run}`,
    binding: {
      version: 1,
      environmentId: `studio-${run}`,
      stationName: 'Studio',
      affinity: {
        kind: 'peer',
        sourceEnvironmentId: 'source',
        sourceConnectionId: 'device',
        principalNamespace: 'delegation',
      },
    },
    isCurrent: () => true,
  } as unknown as StationConnection;
});
afterEach(() => {
  for (const release of releases.splice(0).reverse()) release();
  for (const key of Object.keys(activeChatsStore.getSnapshot()))
    activeChatsStore.removeChat(key);
  vi.useRealTimers();
});
const start = (ensure = ensureOrchestrationEventStream) => {
  const stop = ensure(base, undefined, undefined, false, false, station);
  releases.push(stop);
  return stop;
};
/** The feed is there: it loads with the first paired Station. */
const arrived = async () => {
  await vi.dynamicImportSettled();
  await pass(0);
};
const connect = async () => {
  start();
  await arrived();
};
/** A page that has not needed the feed yet. */
const freshPage = async () => {
  vi.resetModules();
  // The chats of an earlier test would be restored in place of this one's.
  sessionStorage.clear();
  const [stream, views, chats, state] = await Promise.all([
    import('../ensureOrchestrationEventStream'),
    import('../streamQueryClientRegistry'),
    import('../../../contexts/active-chats-store'),
    import('../../../contexts/active-chats-state'),
  ]);
  return { ...stream, ...views, ...chats, ...state };
};
const look = (key: string) => {
  const leave = viewRelayedChat(base, key);
  releases.push(leave);
  return leave;
};

test('a chat on screen has its own stream, and the chat hears that its answer is finished', async () => {
  chat('plan');
  look('plan');
  await connect();
  await pass(0);
  expect(threads(live())).toEqual(['plan-session']);
  const stream = streamOf('plan-session');
  answer('plan-session', true, 5);
  expect(running('plan')).toBe(true);
  expect(phase()).toBe('caught-up');
  say(
    stream,
    SERVER_EVENTS.ORCHESTRATION_EVENT,
    event('plan-session', 'turn.completed'),
    6,
  );
  expect(running('plan')).toBe(false);
  // No request about everything, ever.
  expect(threads(opened).every(Boolean)).toBe(true);
});

test('a chat nobody looks at is asked at intervals until its turn has ended, and holds no connection', async () => {
  chat('plan');
  chat('build', { status: 'sending', orchestrationTurnOpen: true });
  chat('idle');
  look('plan');
  await connect();
  await pass(0);
  answer('plan-session', false);
  // Asked once at the start already.
  answer('build-session', true);
  expect(threads(live())).toEqual(['plan-session']);
  expect(running('build')).toBe(true);
  await pass(10_000);
  answer('build-session', false, 9);
  await pass(0);
  expect(running('build')).toBe(false);
  expect(activeChatsStore.getSnapshot().idle?.orchestrationStatus).not.toBe(
    'exited',
  );
  await pass(10_000);
  expect(threads(live())).toEqual(['plan-session']);
  expect(threads(opened)).not.toContain('idle-session');
});

test('two chats on screen keep every event, though their numbers arrive mixed', async () => {
  chat('plan');
  chat('build');
  look('plan');
  look('build');
  await connect();
  await pass(0);
  answer('plan-session', true);
  expect(phase()).not.toBe('caught-up');
  answer('build-session', true);
  expect(phase()).toBe('caught-up');
  for (const [thread, id] of [
    ['plan-session', 10],
    ['build-session', 8],
    ['plan-session', 12],
    ['build-session', 11],
    // Sent again after a short break: known already.
    ['build-session', 11],
  ] as const)
    say(
      streamOf(thread),
      SERVER_EVENTS.ORCHESTRATION_EVENT,
      event(thread, 'content.text-delta', { itemId: 'text', delta: `${id}` }),
      id,
    );
  expect(readSequencedLiveEvents(base).map(({ sequence }) => sequence)).toEqual(
    [8, 10, 11, 12],
  );
});

test('a chat that moves to a new session is followed there', async () => {
  chat('plan');
  look('plan');
  await connect();
  await pass(0);
  answer('plan-session', false);
  activeChatsStore.updateChat('plan', { currentSessionId: 'plan-next' });
  expect(threads(live())).toEqual(['plan-next']);
  answer('plan-next', true, 7);
  expect(running('plan')).toBe(true);
});

test('a chat without a message yet asks nothing, and gets its stream with the first one', async () => {
  chat('draft', {
    currentSessionId: undefined,
    orchestrationSessionStarted: false,
  });
  look('draft');
  await connect();
  await pass(0);
  expect(live()).toEqual([]);
  expect(phase()).toBe('caught-up');
  activeChatsStore.updateChat('draft', { currentSessionId: 'draft-session' });
  expect(threads(live())).toEqual(['draft-session']);
});

test('with no chat on screen it says whether the Station can be reached, and finds out by itself', async () => {
  net.reach.mockImplementation(async () => new Response('', { status: 502 }));
  await connect();
  await pass(0);
  expect(net.reach).toHaveBeenCalledWith(
    base.replace('/chat-api', '/chat-connection'),
  );
  expect(phase()).toBe('interrupted');
  net.reach.mockImplementation(async () => Response.json({ success: true }));
  await pass(20_000);
  expect(phase()).toBe('caught-up');
});

test('it asks nothing while the page is hidden, and less often while the Station is away', async () => {
  chat('build', { status: 'sending', orchestrationTurnOpen: true });
  await connect();
  await pass(0);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  answer('build-session', true);
  await pass(120_000);
  expect(opened).toHaveLength(1);
  hidden.mockRestore();
  // Whoever comes back doesn't wait for the next turn of the clock.
  document.dispatchEvent(new Event('visibilitychange'));
  await pass(0);
  expect(opened).toHaveLength(2);
  const away = () => {
    const stream = streamOf('build-session');
    stream.options.onError?.(new Error('unreachable'));
    return pass(0);
  };
  await away();
  expect(phase()).toBe('interrupted');
  await pass(19_000);
  expect(opened).toHaveLength(2);
  await pass(1_000);
  expect(opened).toHaveLength(3);
  await away();
  await pass(29_000);
  expect(opened).toHaveLength(3);
  await pass(1_000);
  expect(opened).toHaveLength(4);
  // It answers again: as often as before.
  answer('build-session', true, 3);
  await pass(10_000);
  expect(phase()).toBe('caught-up');
  expect(opened).toHaveLength(5);
});

test('an interrupted stream shows, and is over when the chat is left', async () => {
  chat('plan');
  const leave = look('plan');
  await connect();
  await pass(0);
  answer('plan-session', true);
  streamOf('plan-session').options.onError?.(new Error('gone'));
  expect(phase()).toBe('interrupted');
  leave();
  await pass(0);
  expect(threads(live())).toEqual(['plan-session']);
  // Now only a look: its turn is still running.
  answer('plan-session', false, 4);
  await pass(0);
  expect(live()).toEqual([]);
  expect(running('plan')).toBe(false);
  expect(phase()).toBe('caught-up');
});

test('an answer from before the last event changes nothing', async () => {
  chat('plan');
  look('plan');
  await connect();
  await pass(0);
  const stream = streamOf('plan-session');
  answer('plan-session', false, 20);
  // At rest on screen: asked now and then, in case another device goes on.
  await pass(40_000);
  const asked = live().find((other) => other !== stream);
  if (!asked) throw new Error('Not asked');
  say(
    stream,
    SERVER_EVENTS.ORCHESTRATION_EVENT,
    event('plan-session', 'turn.started'),
    22,
  );
  say(asked, 'orchestration:snapshot', row('plan-session', false), 21);
  await pass(0);
  expect(asked.closed).toBe(true);
  expect(running('plan')).toBe(true);
});

test('everything ends with its last owner', async () => {
  chat('plan');
  look('plan');
  await connect();
  await pass(0);
  releases.pop()?.();
  expect(live()).toEqual([]);
  const before = opened.length;
  await pass(60_000);
  expect(opened).toHaveLength(before);
});

test('an answer that finishes while the feed still loads is not missed', async () => {
  const page = await freshPage();
  page.activeChatsStore.initChat('plan', {
    stationBinding: station.binding,
    agentSlug: 'assistant',
    agentName: 'Assistant',
    title: 'plan',
    conversationId: 'plan',
    currentSessionId: 'plan-session',
    orchestrationSessionStarted: true,
    status: 'sending',
    orchestrationTurnOpen: true,
  } as never);
  releases.push(page.viewRelayedChat(base, 'plan'));
  const runs = () =>
    page.isTurnInFlight(page.activeChatsStore.getSnapshot().plan);
  start(page.ensureOrchestrationEventStream);
  expect(opened).toEqual([]);
  expect(runs()).toBe(true);
  await arrived();
  answer('plan-session', false, 9);
  expect(runs()).toBe(false);
});

test('a Station left before the feed has arrived is asked nothing', async () => {
  const page = await freshPage();
  start(page.ensureOrchestrationEventStream)();
  await arrived();
  await pass(30_000);
  expect(net.reach).not.toHaveBeenCalled();
  expect(opened).toEqual([]);
});

test('a feed that could not be loaded is loaded again by itself, however often that fails', async () => {
  let loads = 0;
  vi.doMock('../relayedChatFeed', async (original) => {
    loads += 1;
    if (loads <= 3) throw new Error('The part could not be loaded');
    return original<object>();
  });
  // Loading a file takes real time, however fast the clock of the page goes:
  // each step waits for what it is about, and only the test's limit ends it.
  const until = async (done: () => boolean) => {
    while (!done()) {
      await pass(1_000);
      await new Promise((resolve) => realSetTimeout(resolve));
    }
  };
  try {
    const page = await freshPage();
    start(page.ensureOrchestrationEventStream);
    for (const failed of [1, 2, 3]) {
      await until(() => loads === failed);
      expect(net.reach).not.toHaveBeenCalled();
    }
    await until(() => net.reach.mock.calls.length > 0);
    expect(loads).toBe(4);
  } finally {
    vi.doUnmock('../relayedChatFeed');
    vi.resetModules();
  }
}, 60_000);

describe('the history of an open chat', () => {
  type Read = {
    signal: AbortSignal;
    answered: boolean;
    answer: (page: object) => void;
  };
  const reads: Read[] = [];
  /** After a break two rules may ask at once; the later one replaces the other. */
  const underWay = () =>
    reads.filter(({ signal, answered }) => !signal.aborted && !answered);
  const activity = (asOfSequence: number) => ({
    conversationId: 'plan',
    asOfSequence,
    openTurn: {
      threadId: 'plan-session',
      turnId: 'turn',
      startedAt: '2026-11-04T00:00:00Z',
    },
  });
  /** What the other Station has written by `watermark`. */
  const page = (watermark: number, words: string[]) => ({
    protocolVersion: 1,
    watermark,
    hasMore: false,
    events: [
      {
        sequence: 1,
        event: { ...event('plan-session', 'turn.started').event, prompt: 'Go' },
      },
      ...words.map((delta, index) => ({
        sequence: index + 2,
        event: event('plan-session', 'content.text-delta', {
          itemId: 'text',
          delta,
        }).event,
      })),
    ],
  });
  const snapshot = (sequence: number) => {
    const { sessions } = row('plan-session', true);
    say(
      streamOf('plan-session'),
      'orchestration:snapshot',
      {
        sessions: [
          { ...sessions[0], conversationActivity: activity(sequence) },
        ],
      },
      sequence,
    );
  };
  const openChat = async (redrawn = false) => {
    reads.length = 0;
    net.history.mockReset();
    net.history.mockImplementation(
      (_id: string, _base: string, _page: object, { signal }: Read) =>
        new Promise((resolve) => {
          const read: Read = {
            signal,
            answered: false,
            answer: (value) => {
              read.answered = true;
              resolve(value);
            },
          };
          reads.push(read);
        }),
    );
    chat('plan');
    const connection = { apiBase: base, station };
    const session = () =>
      ({
        id: 'plan',
        messages: [],
        ...activeChatsStore.getSnapshot().plan,
      }) as never;
    const view = renderHook(
      ({ value }) => useActiveChatTranscript(base, value),
      {
        initialProps: { value: session() },
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(ConversationConnectionProvider, {
            value: redrawn ? { ...connection } : connection,
            children,
          }),
      },
    );
    releases.push(view.unmount);
    const settle = async (act_: () => unknown) => {
      await act(async () => {
        await act_();
        await pass(0);
      });
      view.rerender({ value: session() });
    };
    await settle(connect);
    return { view, settle };
  };
  const text = ({ view }: Awaited<ReturnType<typeof openChat>>) =>
    JSON.stringify(view.result.current.messages);

  /** What the person reads: a message's text, else its parts. */
  const answerOf = ({ view }: Awaited<ReturnType<typeof openChat>>) =>
    view.result.current.messages
      .filter(({ role }) => role === 'assistant')
      .map(({ content }) => content)
      .join('');

  test('the first words come with the read under way, which is not started over', async () => {
    const opened_ = await openChat();
    expect(reads).toHaveLength(1);
    // The other Station had written before this chat's stream could open.
    await opened_.settle(() => snapshot(2));
    expect(reads[0]?.signal.aborted).toBe(false);
    await opened_.settle(() => reads[0]?.answer(page(2, ['First words'])));
    expect(text(opened_)).toContain('First words');
    expect(reads).toHaveLength(1);
  });

  test('a view that hands its connection over anew at every redraw keeps the read', async () => {
    const opened_ = await openChat(true);
    await opened_.settle(() => undefined);
    await opened_.settle(() => undefined);
    expect(reads).toHaveLength(1);
    expect(reads[0]?.signal.aborted).toBe(false);
  });

  test('a read from before the last words is followed by one more', async () => {
    const opened_ = await openChat();
    await opened_.settle(() => snapshot(3));
    await opened_.settle(() => reads[0]?.answer(page(2, ['First'])));
    expect(text(opened_)).toContain('First');
    expect(reads).toHaveLength(2);
    await opened_.settle(() => reads[1]?.answer(page(3, ['First', ' words'])));
    expect(text(opened_)).toContain('First words');
  });

  test.each([
    ['sends what was missed', true],
    ['only says where the chat stands', false],
  ])(
    'a break in the middle of the first words loses and repeats none, when the Station %s',
    async (_how, replayed) => {
      const opened_ = await openChat();
      const live = (sequence: number, delta: string) =>
        say(
          streamOf('plan-session'),
          SERVER_EVENTS.ORCHESTRATION_EVENT,
          event('plan-session', 'content.text-delta', {
            itemId: 'text',
            delta,
          }),
          sequence,
        );
      const words = ['One ', 'two ', 'three ', 'four ', 'five.'];
      await opened_.settle(() => snapshot(2));
      // The connection breaks while the first words are still being read.
      await opened_.settle(() => {
        live(3, words[1]!);
        streamOf('plan-session').options.onError?.(new Error('gone'));
      });
      await opened_.settle(() => reads[0]?.answer(page(2, words.slice(0, 1))));
      expect(answerOf(opened_)).toBe('One two ');
      if (replayed)
        await opened_.settle(() => {
          // The last one before the break may come a second time.
          live(3, words[1]!);
          live(4, words[2]!);
          live(5, words[3]!);
          say(
            streamOf('plan-session'),
            ORCHESTRATION_STREAM_CAUGHT_UP_EVENT,
            {},
            5,
          );
        });
      else {
        await opened_.settle(() => snapshot(5));
        expect(underWay()).toHaveLength(1);
        await opened_.settle(() =>
          underWay()[0]?.answer(page(5, words.slice(0, 4))),
        );
      }
      await opened_.settle(() => live(6, words[4]!));
      expect(answerOf(opened_)).toBe(words.join(''));
    },
  );

  test('after a break the history is read again from the start', async () => {
    const opened_ = await openChat();
    await opened_.settle(() => snapshot(2));
    await opened_.settle(() => reads[0]?.answer(page(2, ['First words'])));
    await opened_.settle(() => snapshot(7));
    expect(underWay()).toHaveLength(1);
  });
});
