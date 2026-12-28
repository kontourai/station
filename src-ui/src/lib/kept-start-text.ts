import { isRecord } from '../utils/isRecord';
import {
  type NewChatStartSelection,
  readStartSelection,
} from './newChatIntent';

/**
 * The message of a Start that waits, kept for the day its window closes. The
 * wait itself ends with the window. Other windows of this browser see the same
 * storage, so a message is taken only once no window answers for it.
 */
const PREFIX = 'station-waiting-start:v1:';
const ANSWER_WITHIN_MS = 300;

/** The keys this window wrote and still answers for. */
const mine = new Set<string>();
let channel: BroadcastChannel | undefined;
let answered: ((key: string) => void) | undefined;

function openChannel() {
  if (channel || typeof BroadcastChannel === 'undefined') return channel;
  channel = new BroadcastChannel('station-waiting-start');
  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (!isRecord(data) || typeof data.key !== 'string') return;
    if (data.here) answered?.(data.key);
    else if (mine.has(data.key))
      channel?.postMessage({ key: data.key, here: true });
  };
  return channel;
}

const scopeKey = (namespace: string, projectSlug?: string) =>
  `${PREFIX}${JSON.stringify([namespace, projectSlug ?? null])}:`;

interface KeptStartText {
  text: string;
  /** Names only: files do not outlive their window. */
  files: string[];
  /** What the box had chosen for it. */
  selection?: NewChatStartSelection;
}

/** Returns the key to drop it by; none where it could not be kept. */
export function keepStartText(
  namespace: string | null,
  projectSlug: string | undefined,
  kept: KeptStartText,
): string | undefined {
  // Whose message it is must be certain, as for Home's other drafts.
  if (!namespace) return undefined;
  const key = `${scopeKey(namespace, projectSlug)}${Date.now()}-${Math.random()}`;
  try {
    localStorage.setItem(key, JSON.stringify(kept));
  } catch {
    // Storage is blocked: the message lives as long as this page.
    return undefined;
  }
  mine.add(key);
  openChannel();
  return key;
}

export function dropStartText(key: string | undefined) {
  if (!key) return;
  mine.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    // Unreachable storage holds nothing to drop.
  }
}

/** Another window has it now: it took this one, asleep, for closed. */
export function startTextTaken(key: string | undefined) {
  if (!key) return false;
  try {
    return localStorage.getItem(key) === null;
  } catch {
    return false;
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

/** What a closed window left behind. `wanted` is asked right before taking. */
export async function takeStartText(
  namespace: string | null,
  projectSlug: string | undefined,
  wanted: () => boolean,
): Promise<
  | {
      text: string;
      lostFiles: string[];
      selection?: NewChatStartSelection;
    }
  | undefined
> {
  if (!namespace) return undefined;
  const scope = scopeKey(namespace, projectSlug);
  let keys: string[] = [];
  try {
    keys = Object.keys(localStorage).filter(
      (key) => key.startsWith(scope) && !mine.has(key),
    );
  } catch {
    return undefined;
  }
  for (const key of keys.sort().reverse()) {
    if ((await anyoneHas(key)) || !wanted()) continue;
    const saved = localStorage.getItem(key);
    if (!saved) continue;
    localStorage.removeItem(key);
    try {
      const kept: unknown = JSON.parse(saved);
      if (!isRecord(kept) || typeof kept.text !== 'string') continue;
      return {
        text: kept.text,
        selection: readStartSelection(kept.selection),
        lostFiles: Array.isArray(kept.files)
          ? kept.files.filter((name) => typeof name === 'string')
          : [],
      };
    } catch {
      // Not ours to read.
    }
  }
  return undefined;
}

/** Test seam: this window closes; what it kept stays. */
export function closeWindowForTests() {
  mine.clear();
}
