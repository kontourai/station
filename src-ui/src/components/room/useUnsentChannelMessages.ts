import type { ProjectRoomMessageIntent } from '@kontourai/station-sdk/project-rooms';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  _forgetChannelLines,
  channelLinesVersion,
  channelTurn,
  channelWaits,
  leaveChannelLine,
  takeChannelTurn,
  watchChannelLines,
} from '../../lib/channelSendLine';
import {
  draftAwaitsPerson,
  sameDraft,
  usePersonalDraftKey,
} from '../../lib/personalDraft';
import {
  CHANNEL_SEND_MS,
  channelRefusal,
  dropUnsentChannelMessage,
  isInProject,
  keepUnsentChannelMessage,
  onUnsentChannelMessages,
  readUnsentChannelMessages,
  takeOldUnsentMessages,
  type UnsentChannelMessage,
} from '../../lib/unsentChannelMessages';

/**
 * Whose unsent messages these are, by the lasting name that drafts have. The
 * one place that decides it for channels.
 */
export const useUnsentOwner = (partition: string | undefined) =>
  usePersonalDraftKey(partition);

/**
 * Before anybody is known here. Each page has its own, so whoever comes next is
 * not shown what this one wrote.
 */
const nobodyYet = () =>
  JSON.stringify(['unconfirmed', '', randomCorrelationId()]);

/**
 * The same list when nothing leaves it. A new one would draw the channel again,
 * and what the channel shows decides what is dropped.
 */
const without = (
  list: readonly UnsentChannelMessage[],
  intentId: string,
): readonly UnsentChannelMessage[] =>
  list.some((item) => item.message.intentId === intentId)
    ? list.filter((item) => item.message.intentId !== intentId)
    : list;

/** A browser's store that doesn't answer holds nothing up for longer. */
const STORE_ANSWERS_WITHIN_MS = 2_000;
const inTime = <T>(answer: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    answer,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('The store did not answer')),
        STORE_ANSWERS_WITHIN_MS,
      );
    }),
  ]).finally(() => clearTimeout(timer));
};

/** Two changes of one entry must not overtake each other. */
let writes: Promise<unknown> = Promise.resolve();
const inOrder = <T>(write: () => Promise<T>): Promise<T> => {
  const next = writes.then(write);
  // One that never ends must not keep the store from working again.
  writes = inTime(next).catch(() => undefined);
  return next;
};

/**
 * What the store did not take: it refused, or the author is not confirmed yet.
 * It lasts until the window closes, whichever channel is open meanwhile, and is
 * shown to its author only, as the store's are.
 */
let onlyHere: readonly UnsentChannelMessage[] = [];
const watching = new Set<() => void>();
const changeOnlyHere = (
  change: (
    list: readonly UnsentChannelMessage[],
  ) => readonly UnsentChannelMessage[],
) => {
  const next = change(onlyHere);
  if (next === onlyHere) return;
  onlyHere = next;
  for (const tell of watching) tell();
};
const watchOnlyHere = (tell: () => void) => {
  watching.add(tell);
  return () => void watching.delete(tell);
};
const readOnlyHere = () => onlyHere;

/** Discarded or arrived: a send that ends later doesn't bring it back. */
const gone = new Set<string>();

/** For tests: the window was closed, and what lived in it is lost. */
export function _closeWindow() {
  _forgetChannelLines();
  onlyHere = [];
}

/** How soon the store is asked again to keep what it didn't take. */
const SAVE_AGAIN_MS = 5_000;

/** Another window discarded it, or saw it arrive. */
async function isGone({ owner, projectId, message }: UnsentChannelMessage) {
  const isIt = (kept: UnsentChannelMessage) =>
    kept.message.intentId === message.intentId;
  if (draftAwaitsPerson(owner) || onlyHere.some(isIt)) return false;
  try {
    return !(await inTime(readUnsentChannelMessages(owner, projectId))).some(
      isIt,
    );
  } catch {
    return false;
  }
}

/**
 * The reader's own unsent messages in this Project. `all` is every channel's;
 * a channel picks its own. Without storage they last as long as this window.
 */
export function useUnsentChannelMessages({
  partition,
  project,
  old,
}: {
  partition: string | undefined;
  /** Its id, or its address where only that is known. */
  project: string;
  /** Known once the room answered: for what an earlier build kept. */
  old?: { apiBase: string; slug: string; actorId: string };
}) {
  const [nobody] = useState(nobodyYet);
  const owner = useUnsentOwner(partition) ?? nobody;
  const [stored, setStored] = useState<{
    owner: string;
    list: readonly UnsentChannelMessage[];
  }>();
  const onPage = useSyncExternalStore(watchOnlyHere, readOnlyHere);
  const lasting = draftAwaitsPerson(owner) ? undefined : owner;
  const latest = useRef(lasting);
  latest.current = lasting;
  const read = useCallback(async () => {
    if (!lasting) return;
    let list: UnsentChannelMessage[] = [];
    try {
      list = await inTime(readUnsentChannelMessages(lasting, project));
    } catch {
      // Nothing can be read here; what this page knows is still shown.
    }
    if (latest.current !== lasting) return;
    setStored((known) =>
      known?.owner === lasting &&
      JSON.stringify(known.list) === JSON.stringify(list)
        ? known
        : { owner: lasting, list },
    );
  }, [lasting, project]);
  useEffect(() => {
    void read();
    return onUnsentChannelMessages(() => void read());
  }, [read]);
  const write = useCallback(async (kept: UnsentChannelMessage) => {
    if (gone.has(kept.message.intentId)) return;
    const others = (list: readonly UnsentChannelMessage[]) =>
      without(list, kept.message.intentId);
    try {
      if (draftAwaitsPerson(kept.owner)) throw new Error('No author yet');
      await inTime(inOrder(() => keepUnsentChannelMessage(kept)));
      changeOnlyHere(others);
    } catch {
      if (gone.has(kept.message.intentId)) return;
      changeOnlyHere((list) => [...others(list), kept]);
    }
  }, []);
  const dropping = useRef(new Set<string>());
  const drop = useCallback(async (from: string, intentId: string) => {
    // The channel shows it at every drawing until the store has let it go.
    if (dropping.current.has(intentId)) return;
    dropping.current.add(intentId);
    gone.add(intentId);
    leaveChannelLine(intentId);
    changeOnlyHere((list) => without(list, intentId));
    try {
      if (!draftAwaitsPerson(from))
        await inTime(inOrder(() => dropUnsentChannelMessage(from, intentId)));
    } catch {
      // It stays kept, and is tried again when the channel is opened again.
    } finally {
      dropping.current.delete(intentId);
    }
  }, []);
  // The author is confirmed: what they wrote before that is theirs now.
  useEffect(() => {
    if (!lasting) return;
    for (const kept of onPage)
      if (draftAwaitsPerson(kept.owner) && sameDraft(kept.owner, lasting))
        void write({ ...kept, owner: lasting });
  }, [lasting, onPage, write]);
  // The store may work again: then it keeps them, and the page says no more.
  const unsaved = !!lasting && onPage.some((kept) => kept.owner === lasting);
  useEffect(() => {
    if (!unsaved) return;
    const timer = window.setInterval(() => {
      for (const kept of onlyHere)
        if (kept.owner === lasting)
          void inTime(inOrder(() => keepUnsentChannelMessage(kept)))
            // Shown from the store before it leaves the page.
            .then(read)
            .then(() =>
              changeOnlyHere((list) =>
                list.includes(kept)
                  ? list.filter((item) => item !== kept)
                  : list,
              ),
            )
            .catch(() => {
              // Not yet: it is asked again.
            });
    }, SAVE_AGAIN_MS);
    return () => window.clearInterval(timer);
  }, [unsaved, lasting, read]);
  const { apiBase, slug, actorId } = old ?? {};
  useEffect(() => {
    if (!lasting || !apiBase || !slug || !actorId) return;
    void (async () => {
      for (const { key, channelId, message } of takeOldUnsentMessages({
        apiBase,
        projectId: project,
        slug,
        actorId,
      })) {
        try {
          await inOrder(() =>
            keepUnsentChannelMessage({
              owner: lasting,
              projectId: project,
              slug,
              channelName: '',
              message,
              createdAt: Date.now(),
              ...(channelId ? { channelId } : {}),
            }),
          );
          sessionStorage.removeItem(key);
        } catch {
          // It stays where it is, for the next time.
        }
      }
    })();
  }, [lasting, apiBase, slug, actorId, project]);
  const all = useMemo(() => {
    const mine = [
      ...(stored && stored.owner === lasting ? stored.list : []),
      ...onPage.filter((kept) => kept.owner === owner),
    ].filter((kept) => isInProject(kept, project));
    return [
      ...new Map(mine.map((kept) => [kept.message.intentId, kept])).values(),
    ].sort((a, b) => a.createdAt - b.createdAt);
  }, [stored, onPage, lasting, owner, project]);
  /** Sent after all, by what the channel shows, or given up by its author. */
  const dropKept = useCallback(
    (kept: UnsentChannelMessage) => drop(kept.owner, kept.message.intentId),
    [drop],
  );
  // A window that was closed while sending leaves the message to its author.
  const [now, setNow] = useState(Date.now);
  const next = Math.min(
    ...all.flatMap(({ sendingUntil: until }) =>
      until && until > now ? [until] : [],
    ),
  );
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(0, next - Date.now()) + 50,
    );
    return () => window.clearTimeout(timer);
  }, [next]);
  useSyncExternalStore(watchChannelLines, channelLinesVersion);
  /** `waiting` is for the connection, and then it goes by itself. */
  const stateOf = (
    kept: UnsentChannelMessage,
  ): 'sending' | 'waiting' | 'failed' =>
    channelTurn(kept.message.intentId) ??
    (kept.sendingUntil && kept.sendingUntil > now ? 'sending' : 'failed');
  return {
    /** Nothing may be sent before what waits is known: it would jump ahead. */
    ready: !lasting || stored?.owner === lasting,
    all,
    stateOf,
    /** The browser's store doesn't take it: closing the window loses it. */
    isOnlyHere: (kept: UnsentChannelMessage) =>
      !!lasting && onPage.includes(kept) && kept.owner === lasting,
    /** Sends a new or kept message, and keeps it unless Station has it. */
    async send(
      entry: {
        projectId: string;
        slug: string;
        channelId?: string;
        channelName: string;
        message: ProjectRoomMessageIntent;
      },
      deliver: (message: ProjectRoomMessageIntent) => Promise<unknown>,
      onKept?: () => void,
    ): Promise<boolean> {
      const { intentId } = entry.message;
      const known = all.find((item) => item.message.intentId === intentId);
      const from = known?.owner ?? owner;
      const line = JSON.stringify([from, entry.projectId, entry.channelId]);
      const kept: UnsentChannelMessage = {
        ...(known ?? { ...entry, createdAt: Date.now() }),
        owner: from,
        refused: undefined,
        sendingUntil: channelWaits(line)
          ? undefined
          : Date.now() + CHANNEL_SEND_MS,
      };
      setNow(Date.now());
      // Kept before the network can take it.
      await write(kept);
      onKept?.();
      try {
        await takeChannelTurn(line, {
          id: intentId,
          deliver: () => deliver(entry.message),
          isGone: () => isGone(kept),
          // Should the window close meanwhile, it is its author's at once.
          onWait: () => void write({ ...kept, sendingUntil: undefined }),
        });
        await drop(from, intentId);
        return true;
      } catch (error) {
        await write({
          ...kept,
          sendingUntil: undefined,
          refused: channelRefusal(error),
        });
        return false;
      }
    },
    drop: dropKept,
  };
}

export type UnsentChannelMessages = ReturnType<typeof useUnsentChannelMessages>;
