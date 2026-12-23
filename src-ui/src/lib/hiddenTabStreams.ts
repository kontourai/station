import { setSseRelease } from '@kontourai/station-sdk/client';
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from './documentVisibility';

/**
 * Hidden tabs give their live connections back (#6937, ADR 0018).
 *
 * The browser shares about six HTTP/1.1 connections between every tab of one
 * Station, and a tab holds up to two. So, for the tabs of one browser:
 *
 * - The tab in use is always connected, and so is every other visible one. With
 *   more than two visible, only the one in use keeps its second stream; with
 *   more than four, only that one stays connected. The others take turns to
 *   connect for a moment and catch up, so nobody reads old content in them.
 * - The tab just left stays connected for `HIDDEN_TAB_RELEASE_MS`, so a short
 *   look away changes nothing. It lets go at once when another tab is left
 *   after it, or when two others are visible.
 * - Every other hidden tab is not connected while any tab is visible.
 * - With none visible, one hidden tab keeps its main stream, so notification
 *   sounds still play.
 *
 * Tabs tell each other when they are shown or left. Who stays connected with
 * none visible is settled by Web Locks, which the browser passes on when a tab
 * closes or crashes. Without them (plain HTTP on another address) the tabs
 * call a roll instead: see `keepByRollCall`.
 */
export const HIDDEN_TAB_RELEASE_MS = 30_000;
/** How often tabs without Web Locks check that the connected one is there. */
export const ROLL_CALL_MS = 5_000;
const ROLL_CALL_ANSWER_MS = 1_000;
/** A visible window that is not connected catches up at least this often. */
export const REFRESH_EVERY_MS = 10_000;
/** One window at a time has a turn, and lets go before the next one starts. */
const REFRESH_TURN_MS = 2_000;
const REFRESH_CONNECTED_MS = 1_250;
const CHANNEL = 'station-tabs';
/** Held, shared, by every visible tab. */
const VISIBLE_LOCK = 'station-visible-tab';
/** Held by the hidden tab that connects when no tab is visible. */
const KEEPER_LOCK = 'station-hidden-tab-stream';

type TabMessage =
  | { type: 'shown' | 'left' | 'closed'; id: string }
  | { type: 'here'; id: string; visible: boolean }
  | { type: 'who'; id: string };

const holds = new Set<() => boolean>();

/** Keep this tab's streams while `busy` answers true. Each owner adds its own. */
export function holdTabStreamsWhile(busy: () => boolean): () => void {
  holds.add(busy);
  return () => {
    holds.delete(busy);
  };
}

/** Resolves when `signal` aborts. */
const aborted = (signal: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal.aborted) done();
    else signal.addEventListener('abort', () => done(), { once: true });
  });

export function installHiddenTabStreamRelease(): () => void {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const locks = navigator.locks;
  const channel =
    typeof BroadcastChannel === 'undefined'
      ? undefined
      : new BroadcastChannel(CHANNEL);
  /** The other tabs that answered, and whether each is visible. */
  const others = new Map<string, boolean>();
  /** Aborted when this tab is shown, left or closed. */
  let turn = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refresh: ReturnType<typeof setInterval> | undefined;
  /** Set while this tab still has its look-away time. */
  let letGo: (() => void) | undefined;
  /** Called when another tab is shown. */
  let otherShown: (() => void) | undefined;
  /** Called when another tab closes, while tabs call the roll. */
  let otherClosed: (() => void) | undefined;

  const say = (type: 'shown' | 'left' | 'closed' | 'who') =>
    channel?.postMessage({ type, id } satisfies TabMessage);
  const visibleOthers = () => [...others.values()].filter(Boolean).length;

  const connectVisible = () => {
    clearInterval(refresh);
    const visible = visibleOthers() + 1;
    if (document.hasFocus() || visible <= 2) {
      setSseRelease('none');
      return;
    }
    const resting = visible <= 4 ? 'secondary' : 'all';
    // Every window counts the same turns off the same clock.
    const rank = [...others].filter(([other, up]) => up && other < id).length;
    const round = Math.max(REFRESH_EVERY_MS, visible * REFRESH_TURN_MS);
    const take = () => {
      const into = (Date.now() % round) - rank * REFRESH_TURN_MS;
      const mine = into >= 0 && into < REFRESH_CONNECTED_MS;
      setSseRelease(mine ? 'none' : resting);
    };
    take();
    refresh = setInterval(take, REFRESH_TURN_MS / 8);
  };

  /** Hold the keeper's place, and connect only while no tab is visible. */
  const keepByLocks = async (signal: AbortSignal) => {
    await locks.request(KEEPER_LOCK, { signal }, async () => {
      while (!signal.aborted) {
        await locks.request(VISIBLE_LOCK, { signal }, async () => {
          const shown = new Promise<void>((done) => {
            otherShown = done;
          });
          // A tab may have said it was shown just before this listened. It asks
          // for the lock first, so then it is waiting for this one.
          const { pending = [] } = await locks.query();
          const waiting = pending.some(({ name }) => name === VISIBLE_LOCK);
          if (!signal.aborted && !waiting) {
            setSseRelease('secondary');
            await Promise.race([aborted(signal), shown]);
          }
          otherShown = undefined;
        });
        // A shown tab asks for the lock before it says so, and gets it next.
        if (!signal.aborted) setSseRelease('all');
      }
    });
  };

  /**
   * Ask who is there, then decide: connect only when no tab is visible and no
   * hidden tab comes before this one. A tab that does not answer has closed,
   * crashed or been frozen. Browsers slow the timers of a long-hidden tab to
   * one a minute, so taking over can take that long here.
   */
  const keepByRollCall = (signal: AbortSignal) => {
    const decide = () => {
      if (signal.aborted) return;
      const first = [...others.keys()].every((other) => id < other);
      setSseRelease(visibleOthers() === 0 && first ? 'secondary' : 'all');
    };
    const call = () => {
      clearTimeout(timer);
      if (signal.aborted) return;
      others.clear();
      say('who');
      timer = setTimeout(() => {
        decide();
        timer = setTimeout(call, ROLL_CALL_MS);
      }, ROLL_CALL_ANSWER_MS);
    };
    otherShown = () => setSseRelease('all');
    otherClosed = call;
    call();
  };

  const release = () => {
    clearTimeout(timer);
    letGo = undefined;
    if ([...holds].some((busy) => busy())) {
      timer = setTimeout(release, HIDDEN_TAB_RELEASE_MS);
      return;
    }
    const { signal } = turn;
    if (locks) {
      setSseRelease('all');
      void keepByLocks(signal).catch(() => {
        // Aborted: this tab was shown or closed, and says what it needs itself.
        if (!signal.aborted) setSseRelease('secondary');
      });
    } else if (channel) {
      setSseRelease('all');
      keepByRollCall(signal);
    } else {
      setSseRelease('secondary');
    }
  };

  const update = () => {
    clearTimeout(timer);
    clearInterval(refresh);
    turn.abort();
    turn = new AbortController();
    otherShown = undefined;
    otherClosed = undefined;
    letGo = undefined;
    if (isDocumentVisible()) {
      connectVisible();
      const { signal } = turn;
      void locks
        ?.request(VISIBLE_LOCK, { mode: 'shared', signal }, () =>
          aborted(signal),
        )
        .catch(() => {});
      say('shown');
      return;
    }
    say('left');
    letGo = release;
    if (visibleOthers() > 1) release();
    else timer = setTimeout(release, HIDDEN_TAB_RELEASE_MS);
  };

  const hear = ({ data }: MessageEvent<TabMessage>) => {
    if (data.type === 'closed') {
      others.delete(data.id);
      if (isDocumentVisible()) connectVisible();
      else otherClosed?.();
      return;
    }
    if (data.type === 'who') {
      channel?.postMessage({
        type: 'here',
        id,
        visible: isDocumentVisible(),
      } satisfies TabMessage);
      if (!others.has(data.id)) others.set(data.id, false);
      return;
    }
    others.set(
      data.id,
      data.type === 'here' ? data.visible : data.type === 'shown',
    );
    if (isDocumentVisible()) {
      connectVisible();
      return;
    }
    if (data.type === 'shown') otherShown?.();
    // Someone else is now the tab just left, or two windows need the room.
    if (data.type === 'left' || visibleOthers() > 1) letGo?.();
  };

  channel?.addEventListener('message', hear);
  const close = () => say('closed');
  window.addEventListener('pagehide', close);
  const refocus = () => {
    if (isDocumentVisible()) connectVisible();
  };
  window.addEventListener('focus', refocus);
  window.addEventListener('blur', refocus);
  const unsubscribe = subscribeDocumentVisibility(update);
  say('who');
  if (isDocumentVisible()) update();
  // Opened in the background: nobody is reading it yet.
  else release();
  return () => {
    unsubscribe();
    window.removeEventListener('pagehide', close);
    window.removeEventListener('focus', refocus);
    window.removeEventListener('blur', refocus);
    channel?.removeEventListener('message', hear);
    say('closed');
    channel?.close();
    clearTimeout(timer);
    clearInterval(refresh);
    turn.abort();
    setSseRelease('none');
  };
}
