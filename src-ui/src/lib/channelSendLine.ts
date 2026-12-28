import { onlineManager } from '@tanstack/react-query';
import { isStationTransportFailure } from '../utils/stationTransportFailure';
import { CHANNEL_SEND_MS } from './unsentChannelMessages';

/**
 * What this window sends to a channel, one after the other. A message whose
 * connection broke keeps its place and is tried again by itself, and the ones
 * behind it wait: nobody reads the answer before the question. One that Station
 * turns down, or doesn't answer in time, leaves the line, and the others go on.
 * A line lasts until the window closes, also while another channel is open.
 */
interface Turn {
  /** The message's `intentId`: Station takes it once, however often it goes. */
  id: string;
  deliver(): Promise<unknown>;
  /** Discarded in another window, or it arrived. Asked before every try. */
  isGone(): Promise<boolean>;
  /** The line waits for the connection, and this one with it. */
  onWait(): void;
  /** Settled once it left the line; rejected with why it didn't go. */
  done: Promise<void>;
  leave(error?: unknown): void;
}
interface Line {
  turns: Turn[];
  waiting: boolean;
}
const lines = new Map<string, Line>();

let version = 0;
const watching = new Set<() => void>();
const tell = () => {
  version += 1;
  for (const watcher of watching) watcher();
};
export const watchChannelLines = (watcher: () => void) => {
  watching.add(watcher);
  return () => void watching.delete(watcher);
};
export const channelLinesVersion = () => version;

/** Tried again after this, or as soon as the browser is online again. */
const TRY_AGAIN_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;
const nextTry = (failed: number) =>
  new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const go = () => {
      clearTimeout(timer);
      stop();
      resolve();
    };
    const stop = onlineManager.subscribe((online) => {
      if (online) go();
    });
    if (onlineManager.isOnline())
      timer = setTimeout(go, TRY_AGAIN_MS[failed] ?? TRY_AGAIN_MS.at(-1));
  });

/** Browsers set no limit of their own. */
const inTime = (answer: Promise<unknown>) => {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    answer,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('Station did not answer')),
        CHANNEL_SEND_MS,
      );
    }),
  ]).finally(() => clearTimeout(timer));
};

function setWaiting(line: Line, waiting: boolean) {
  if (line.waiting === waiting) return;
  line.waiting = waiting;
  if (waiting) for (const turn of line.turns) turn.onWait();
  tell();
}

function leave(line: Line, turn: Turn, error?: unknown) {
  if (!line.turns.includes(turn)) return;
  line.turns = line.turns.filter((other) => other !== turn);
  turn.leave(error);
  tell();
}

async function run(channel: string, line: Line) {
  let failed = 0;
  for (let turn = line.turns[0]; turn; turn = line.turns[0]) {
    if (!onlineManager.isOnline()) {
      setWaiting(line, true);
      await nextTry(0);
      continue;
    }
    if (await turn.isGone()) {
      leave(line, turn);
      continue;
    }
    // Discarded while that was asked.
    if (!line.turns.includes(turn)) continue;
    try {
      await inTime(turn.deliver());
      leave(line, turn);
    } catch (error) {
      if (isStationTransportFailure(error)) {
        setWaiting(line, true);
        await nextTry(failed);
        failed += 1;
        continue;
      }
      leave(line, turn, error);
    }
    failed = 0;
    setWaiting(line, false);
  }
  if (lines.get(channel) === line) lines.delete(channel);
}

const find = (id: string) => {
  for (const line of lines.values()) {
    const turn = line.turns.find((known) => known.id === id);
    if (turn) return { line, turn };
  }
  return undefined;
};

/** One that is in the line already joins its own turn. */
export function takeChannelTurn(
  channel: string,
  message: Pick<Turn, 'id' | 'deliver' | 'isGone' | 'onWait'>,
): Promise<void> {
  const known = find(message.id);
  if (known) return known.turn.done;
  let settle: Turn['leave'] = () => {};
  const done = new Promise<void>((resolve, reject) => {
    settle = (error) => (error === undefined ? resolve() : reject(error));
  });
  const turn: Turn = { ...message, done, leave: settle };
  const line = lines.get(channel);
  if (line) line.turns.push(turn);
  else {
    const first: Line = { turns: [turn], waiting: false };
    lines.set(channel, first);
    void run(channel, first);
  }
  tell();
  return done;
}

/** Its author discarded it, or the channel shows it: it isn't tried again. */
export function leaveChannelLine(id: string) {
  const known = find(id);
  if (known) leave(known.line, known.turn);
}

/** Where a message stands in this window; undefined when it isn't in a line. */
export const channelTurn = (id: string): 'sending' | 'waiting' | undefined => {
  const known = find(id);
  return known && (known.line.waiting ? 'waiting' : 'sending');
};
export const channelWaits = (channel: string) =>
  lines.get(channel)?.waiting === true;

/** The window was closed. */
export function _forgetChannelLines() {
  for (const line of lines.values()) line.turns = [];
  lines.clear();
}
