import { ORCHESTRATION_STREAM_CAUGHT_UP_EVENT } from '@kontourai/station-contracts/runtime-events';
import {
  type FetchSseConnection,
  type FetchSseMessage,
  fetchSSE,
  getJson,
  StationHttpError,
} from '@kontourai/station-sdk';
import type { FetchSseOptions } from '@kontourai/station-sdk/client';
import type { StationConnection } from '../../connections/station-connection';
import {
  chatBelongsToStation,
  type StationStateScope,
} from '../../connections/station-state';
import { isTurnInFlight } from '../../contexts/active-chats-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { workObservation } from '../../contexts/work-observation';
import { createStreamCursorTracker } from './resumeCursor';
import {
  applyOrchestrationSnapshot,
  type SnapshotSubject,
} from './snapshotHandlers';
import {
  currentStreamQueryClient,
  relayedChatViewListeners,
  relayedChatViews,
} from './streamQueryClientRegistry';
import type { OrchestrationSnapshotPayload } from './types';

/** How often chats nobody looks at are asked whether their turn has ended. */
const LOOK_MS = 10_000;
/** The longest wait between two tries while the Station can't be reached. */
const AWAY_LOOK_MS = 30_000;
/** The same for a chat on screen at rest: another device may continue it. */
const REST_LOOK_MS = 30_000;
const LOOK_TIMEOUT_MS = 15_000;

/** A frame of one chat; `about` is absent on what holds for the Station. */
export type RelayedChatMessage = FetchSseMessage & { about?: SnapshotSubject };

export interface RelayedChatFeedOptions
  extends Omit<FetchSseOptions, 'onMessage'> {
  onMessage: (message: RelayedChatMessage) => unknown;
  /** Where a chat without a kept stream stands now. */
  onLook: (
    payload: OrchestrationSnapshotPayload,
    about: SnapshotSubject,
  ) => void;
}

/** Sessions this page has followed, by their address; see `about.again`. */
const followed = new Set<string>();

interface KeptChat {
  chatKey: string;
  threadId: string;
  connection: FetchSseConnection;
  /** Everything up to now has arrived since the last connect. */
  current: boolean;
  applied: number;
  askedAt: number;
}

/**
 * The live events of the chats on a paired Station, in the shape of the one
 * stream every other Station has.
 *
 * A paired Station answers for one chat at a time. So each chat on screen has
 * its stream; a chat elsewhere whose turn is running is asked at intervals
 * where it stands, which keeps the browser's few connections free. With no chat
 * on screen the Station itself is asked whether it can be reached, because
 * queued messages wait for that.
 */
export function openRelayedChatFeed(
  apiBase: string,
  station: StationStateScope,
  options: RelayedChatFeedOptions,
): FetchSseConnection {
  const { onLook, initialLastEventId: _cursor, ...shared } = options;
  const controller = new AbortController();
  const { signal } = controller;
  const kept = new Map<string, KeptChat>();
  const asked = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let looking = false;
  let wait = LOOK_MS;
  let again = false;
  let finish: () => void = () => {};
  let fail: (error: unknown) => void = () => {};
  const completed = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  const address = (threadId: string) =>
    `${apiBase}/api/orchestration/events?threadId=${encodeURIComponent(threadId)}`;

  /** The session a chat runs in now; none before its first message. */
  const threadOf = (chatKey: string): string | undefined => {
    const chat = activeChatsStore.getSnapshot()[chatKey];
    return chat && chatBelongsToStation(chat, station)
      ? chat.currentSessionId
      : undefined;
  };

  const settled = () => [...kept.values()].every((chat) => chat.current);
  /** Everything asked for is here: what a caught-up stream says. */
  const caughtUp = (from?: RelayedChatMessage) =>
    options.onMessage(
      from ?? { event: ORCHESTRATION_STREAM_CAUGHT_UP_EVENT, data: '{}' },
    );

  const end = (error?: unknown) => {
    if (signal.aborted) return;
    controller.abort();
    clearTimeout(timer);
    relayedChatViewListeners.delete(sync);
    stopChats();
    globalThis.document?.removeEventListener('visibilitychange', seen);
    for (const chat of kept.values()) chat.connection.close();
    kept.clear();
    if (error === undefined) finish();
    else fail(error);
  };

  const keep = (chatKey: string, threadId: string) => {
    const cursor = createStreamCursorTracker();
    const chat: KeptChat = {
      chatKey,
      threadId,
      current: false,
      applied: -1,
      askedAt: Date.now(),
      connection: fetchSSE(address(threadId), {
        ...shared,
        onMessage: (raw) => {
          if (signal.aborted || kept.get(chatKey) !== chat) return;
          const again = followed.has(address(threadId));
          const message = { ...raw, about: { chatKey, threadId, again } };
          const sequence = Number(raw.id);
          if (raw.event === 'orchestration:snapshot') {
            cursor.adopt(raw.id);
            followed.add(address(threadId));
          }
          if (raw.event === ORCHESTRATION_STREAM_CAUGHT_UP_EVENT) {
            chat.current = true;
            if (settled()) return caughtUp(message);
            // Another chat is still behind: only what this one says of itself.
            return 'sessions' in JSON.parse(raw.data || '{}')
              ? options.onMessage({
                  ...message,
                  event: 'orchestration:snapshot',
                })
              : undefined;
          }
          if (raw.event !== 'orchestration:snapshot' && !cursor.admit(raw.id))
            return;
          if (Number.isFinite(sequence))
            chat.applied = Math.max(chat.applied, sequence);
          return options.onMessage(message);
        },
        onError: (error) => {
          if (signal.aborted || kept.get(chatKey) !== chat) return;
          chat.current = false;
          options.onError?.(error);
        },
      }),
    };
    kept.set(chatKey, chat);
    void chat.connection.completed.then(
      // Ended by the page, not by us: whoever owns this feed opens it again.
      () => kept.get(chatKey) === chat && end(),
      (error: unknown) => kept.get(chatKey) === chat && end(error),
    );
  };

  const sync = () => {
    if (signal.aborted || !station.isCurrent()) return;
    const wanted = new Map<string, string>();
    for (const { apiBase: at, chatKey } of relayedChatViews) {
      if (at !== apiBase) continue;
      const threadId = threadOf(chatKey);
      if (threadId) wanted.set(chatKey, threadId);
    }
    const wasBehind = kept.size > 0 && !settled();
    let left = false;
    for (const [chatKey, chat] of kept)
      if (wanted.get(chatKey) !== chat.threadId) {
        kept.delete(chatKey);
        chat.connection.close();
        left = true;
      }
    for (const [chatKey, threadId] of wanted)
      if (!kept.has(chatKey)) keep(chatKey, threadId);
    if (!left) return;
    // The chat just left was the only one behind, or the last one there is.
    if (kept.size === 0) look();
    else if (wasBehind && settled()) caughtUp();
  };

  /** One answer about one chat, and the connection is free again. */
  const ask = (threadId: string) =>
    new Promise<FetchSseMessage | undefined>((resolve, reject) => {
      const deadline = setTimeout(
        () => done(undefined, new Error('No answer about this chat')),
        LOOK_TIMEOUT_MS,
      );
      const done = (message?: FetchSseMessage, error?: unknown) => {
        clearTimeout(deadline);
        signal.removeEventListener('abort', stopped);
        connection.close();
        if (error === undefined) resolve(message);
        else reject(error);
      };
      const stopped = () => done();
      const connection = fetchSSE(address(threadId), {
        authentication: shared.authentication,
        requestScope: shared.requestScope,
        headers: shared.headers,
        onMessage: (message) => {
          if (message.event === 'orchestration:snapshot') done(message);
        },
        onError: (error) => done(undefined, error),
      });
      signal.addEventListener('abort', stopped, { once: true });
    });

  const reachable = async () => {
    const response = await getJson(
      `${apiBase.replace(/\/chat-api$/, '')}/chat-connection`,
      { requestScope: shared.requestScope, signal },
    );
    await response.body?.cancel().catch(() => {});
    if (!response.ok)
      throw new StationHttpError(
        response.status,
        'The paired Station did not answer',
      );
  };

  /** Chats without a stream whose turn runs, and those at rest for a while. */
  const owed = (now: number): Array<[string, string]> =>
    Object.entries(activeChatsStore.getSnapshot()).flatMap(
      ([chatKey, chat]): Array<[string, string]> => {
        const threadId = threadOf(chatKey);
        if (!threadId || !chat.orchestrationSessionStarted) return [];
        const stream = kept.get(chatKey);
        const running = isTurnInFlight(chat);
        if (stream)
          return !running &&
            stream.current &&
            now - Math.max(stream.askedAt, asked.get(chatKey) ?? 0) >=
              REST_LOOK_MS
            ? [[chatKey, threadId]]
            : [];
        return running ? [[chatKey, threadId]] : [];
      },
    );

  const look = () => {
    if (signal.aborted) return;
    if (looking) {
      again = true;
      return;
    }
    clearTimeout(timer);
    looking = true;
    void (async () => {
      // Nobody sees the answer, or none can come: ask again later.
      const paused =
        globalThis.document?.hidden === true ||
        globalThis.navigator?.onLine === false;
      let answered = false;
      try {
        for (const [chatKey, threadId] of paused ? [] : owed(Date.now())) {
          const message = await ask(threadId);
          answered = true;
          if (signal.aborted || !station.isCurrent()) return;
          asked.set(chatKey, Date.now());
          const stream = kept.get(chatKey);
          // Its own stream has told more by now, or the chat has moved on.
          if (
            !message ||
            threadOf(chatKey) !== threadId ||
            Number(message.id) < (stream?.applied ?? -1)
          )
            continue;
          onLook(JSON.parse(message.data) as OrchestrationSnapshotPayload, {
            chatKey,
            threadId,
          });
        }
        if (!paused && kept.size === 0) {
          if (!answered) await reachable();
          if (!signal.aborted && kept.size === 0) caughtUp();
        }
        wait = LOOK_MS;
      } catch (error) {
        wait = Math.min(wait * 2, AWAY_LOOK_MS);
        // A chat on screen has a stream that says so itself.
        if (!signal.aborted && kept.size === 0) options.onError?.(error);
      } finally {
        looking = false;
        if (!signal.aborted) {
          timer = setTimeout(look, again ? 0 : wait);
          again = false;
        }
      }
    })();
  };

  /** Whoever comes back to the page sees at once what has finished. */
  const seen = () => {
    if (globalThis.document?.hidden === false) look();
  };
  globalThis.document?.addEventListener('visibilitychange', seen);
  relayedChatViewListeners.add(sync);
  const stopChats = activeChatsStore.subscribe(sync);
  const each = (act: (connection: FetchSseConnection) => void) => {
    for (const chat of [...kept.values()]) act(chat.connection);
    look();
  };
  sync();
  look();
  return {
    signal,
    completed,
    close: () => end(),
    retry: () => each((connection) => connection.retry()),
    restart: () => each((connection) => connection.restart()),
  };
}

/** The feed with its answers put where the page keeps what it knows. */
export function openPairedStationFeed(
  station: StationConnection,
  _everything: string,
  options: Omit<RelayedChatFeedOptions, 'onLook'>,
): FetchSseConnection {
  const apiBase = station.targetApiBase;
  return openRelayedChatFeed(apiBase, station, {
    ...options,
    onLook: (payload, about) => {
      const queryClient = currentStreamQueryClient(
        apiBase,
        station.requestScope.authorityKey,
      );
      applyOrchestrationSnapshot(payload, {
        apiBase,
        station,
        about,
        queryClient,
      });
      if (queryClient)
        for (const { conversationActivity } of payload.sessions)
          if (conversationActivity)
            workObservation(queryClient, station).streamObserved(
              conversationActivity,
            );
    },
  });
}
