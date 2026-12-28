import { isRecord } from '../utils/isRecord';
import { storageIsFull } from '../utils/storage-is-full';
import {
  type NewChatStartSelection,
  readStartSelection,
} from './newChatIntent';
import { KEPT_TEXT_PREFIX as PREFIX } from './text-is-kept';

/**
 * What somebody wrote to start a chat, kept for the day its window closes, is
 * loaded again or crashes. It belongs to one person on one Station.
 *
 * Other windows of this browser see the same storage. A window gets its own
 * text back; any other window gets only the last one written in that place,
 * for a day, and only once no window answers for it. So nobody meets an old
 * text of a tab that was closed long ago.
 */
/** Names the last one written in a place, also when it is gone again. */
const LAST = 'station-start-text:last:v1:';
const DAY_MS = 24 * 60 * 60_000;
/** Longer than a tab that was put to sleep usually waits for its person. */
const FORGET_AFTER_MS = 7 * DAY_MS;
const ANSWER_WITHIN_MS = 300;
/** Two windows that take the same one see each other's name in it by then. */
const SETTLES_WITHIN_MS = 60;

/** This window, until it is loaded again. */
let me = newName();
function newName() {
  return `${Date.now()}-${Math.random()}`;
}

/** What this window keeps and answers for: one text for each place. */
const mine = new Map<string, string>();
const isMine = (key: string) => [...mine.values()].includes(key);
let channel: BroadcastChannel | undefined;
let answered: ((key: string) => void) | undefined;

function openChannel() {
  if (channel || typeof BroadcastChannel === 'undefined') return channel;
  channel = new BroadcastChannel('station-start-text');
  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (!isRecord(data) || typeof data.key !== 'string') return;
    if (data.here) answered?.(data.key);
    else if (isMine(data.key))
      channel?.postMessage({ key: data.key, here: true });
  };
  return channel;
}

/** Where it was written: each place has its own text. */
export type TextPlace = `home` | `project:${string}` | `new-chat:${string}`;

const scopeKey = (person: string, place: TextPlace) =>
  `${PREFIX}${JSON.stringify([person, place])}:`;

export interface KeptText {
  text: string;
  /** Start was pressed with it, and has not happened yet. */
  pressed?: boolean;
  /** Names only: files do not outlive their window. */
  files: string[];
  /** What the box had chosen for it. */
  selection?: NewChatStartSelection;
}

interface Stored extends KeptText {
  /** The window that has it. */
  by: string;
  at: number;
  /** That window said it goes away: nobody has to be asked about it. */
  left?: boolean;
}

function read(key: string): Stored | undefined {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (
      !isRecord(kept) ||
      typeof kept.text !== 'string' ||
      typeof kept.by !== 'string' ||
      typeof kept.at !== 'number'
    )
      return undefined;
    return {
      text: kept.text,
      by: kept.by,
      at: kept.at,
      left: kept.left === true,
      pressed: kept.pressed === true,
      selection: readStartSelection(kept.selection),
      files: Array.isArray(kept.files)
        ? kept.files.filter((name) => typeof name === 'string')
        : [],
    };
  } catch {
    // Not ours to read, or the storage cannot be reached.
    return undefined;
  }
}

/**
 * Which one a tab had, for the tab itself after a reload: several tabs that
 * are loaded again together must not swap their texts.
 */
function ownKey(scope: string, key?: string): string | null {
  try {
    if (key) sessionStorage.setItem(scope, key);
    return sessionStorage.getItem(scope);
  } catch {
    return null;
  }
}

/** Another window has it now: it took this one, asleep, for closed. */
export function textTaken(person: string | null, place: TextPlace) {
  const key = person && mine.get(scopeKey(person, place));
  return Boolean(key) && read(key as string)?.by !== me;
}

/**
 * Keeps it, in place of what this window had there before. `full`: there was
 * no room for it.
 */
export function keepText(
  person: string | null,
  place: TextPlace,
  kept: KeptText,
  /** The window goes away right now. */
  leaving = false,
): 'full' | undefined {
  // Whose message it is must be certain, as for Home's other drafts.
  if (!person) return;
  const scope = scopeKey(person, place);
  const key =
    (textTaken(person, place) ? undefined : mine.get(scope)) ??
    `${scope}${newName()}`;
  try {
    localStorage.setItem(
      key,
      JSON.stringify({
        ...kept,
        by: me,
        at: Date.now(),
        left: leaving || undefined,
      }),
    );
    localStorage.setItem(`${LAST}${scope}`, key);
  } catch (error) {
    // The message lives as long as this page.
    return storageIsFull(error) ? 'full' : undefined;
  }
  mine.set(scope, key);
  ownKey(scope, key);
  openChannel();
}

const releases = new Set<(place: TextPlace) => void>();
/** Told when a box lets go of the text of a place: another may be waiting. */
export function onTextReleased(listener: (place: TextPlace) => void) {
  releases.add(listener);
  return () => {
    releases.delete(listener);
  };
}

/** This window no longer answers for it; it stays for whoever wrote it. */
export function leaveText(person: string | null, place: TextPlace) {
  if (person && mine.delete(scopeKey(person, place)))
    for (const listener of releases) listener(place);
}

export function dropText(person: string | null, place: TextPlace) {
  const key = person && mine.get(scopeKey(person, place));
  if (!key) return;
  const taken = textTaken(person, place);
  leaveText(person, place);
  if (taken) return;
  try {
    localStorage.removeItem(key);
  } catch {
    // Unreachable storage holds nothing to drop.
  }
}

function anyoneHas(key: string): Promise<boolean> {
  const asked = openChannel();
  if (!asked) return Promise.resolve(false);
  return new Promise((resolve) => {
    const done = (here: boolean) => {
      clearTimeout(timer);
      answered = undefined;
      resolve(here);
    };
    const timer = setTimeout(done, ANSWER_WITHIN_MS, false);
    answered = (here) => {
      if (here === key) done(true);
    };
    asked.postMessage({ key });
  });
}

/**
 * What this window had there before it was loaded again, or else the last text
 * of that place, if its window is closed. It never leaves the storage on the
 * way: only the name in it changes. `wanted` is asked right before.
 */
export async function takeText(
  person: string | null,
  place: TextPlace,
  wanted: () => boolean,
  /** Not the last one of another window. */
  ownOnly = false,
): Promise<KeptText | undefined> {
  if (!person) return undefined;
  const scope = scopeKey(person, place);
  const now = Date.now();
  let last: string | null = null;
  try {
    for (const key of Object.keys(localStorage))
      if (
        key.startsWith(PREFIX) &&
        now - (read(key)?.at ?? 0) > FORGET_AFTER_MS
      )
        localStorage.removeItem(key);
    last = localStorage.getItem(`${LAST}${scope}`);
  } catch {
    return undefined;
  }
  const own = ownKey(scope);
  const kept = own ? read(own) : undefined;
  const recent = last ? read(last) : undefined;
  const key = kept
    ? own
    : !ownOnly && recent && now - recent.at <= DAY_MS
      ? last
      : undefined;
  if (!key || isMine(key)) return undefined;
  if (!read(key)?.left && (await anyoneHas(key))) return undefined;
  const found = read(key);
  if (!found || !wanted()) return undefined;
  try {
    localStorage.setItem(
      key,
      JSON.stringify({ ...found, by: me, left: undefined }),
    );
  } catch {
    return undefined;
  }
  if (key !== own || !found.left) {
    await new Promise((resolve) => setTimeout(resolve, SETTLES_WITHIN_MS));
    if (read(key)?.by !== me || !wanted()) return undefined;
  }
  mine.set(scope, key);
  ownKey(scope, key);
  openChannel();
  const { by: _by, at: _at, left: _left, ...text } = found;
  return text;
}

/** Test seam: this window closes; what it kept stays. */
export function closeWindowForTests() {
  mine.clear();
  me = newName();
}
