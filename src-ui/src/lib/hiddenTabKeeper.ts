import { type SseRelease, setSseRelease } from '@kontourai/station-sdk/client';
import { aborted, VISIBLE_LOCK } from './hiddenTabRules';

/** Held by the hidden tab that connects when no tab is visible. */
const KEEPER_LOCK = 'station-hidden-tab-stream';

interface Keeper {
  id: string;
  /** The other tabs that answered, and whether each is visible. */
  others: Map<string, boolean>;
  /** Aborted when this tab is shown, left or closed. */
  signal: AbortSignal;
  /** Ask the other tabs who is there. */
  ask: () => void;
  /** Called when another tab is shown, and when one closes. */
  on: (shown?: () => void, closed?: () => void) => void;
}

/** One hidden tab connects while no tab is visible. See `hiddenTabRules.ts`. */
export function keepOne(keeper: Keeper): void {
  const { signal } = keeper;
  if (signal.aborted) return;
  if (!navigator.locks) {
    keepByRollCall(keeper);
    return;
  }
  void keepByLocks(keeper).catch(() => {
    // Aborted: this tab was shown or closed, and says what it needs itself.
    if (!signal.aborted) setSseRelease('secondary');
  });
}

/** Hold the keeper's place, and connect only while no tab is visible. */
async function keepByLocks({ signal, on }: Keeper): Promise<void> {
  const { locks } = navigator;
  await locks.request(KEEPER_LOCK, { signal }, async () => {
    while (!signal.aborted) {
      // Listen before letting a visible tab acquire its shared lock. Its
      // first announcement can arrive before the browser queues that request.
      let shown: Promise<void> | undefined;
      await locks.request(VISIBLE_LOCK, { signal }, async () => {
        if (signal.aborted) return;
        let announced = false;
        const next = new Promise<void>((done) =>
          on(() => {
            announced = true;
            done();
          }),
        );
        const { pending = [] } = await locks.query();
        const waiting = pending.some(({ name }) => name === VISIBLE_LOCK);
        if (!signal.aborted && !announced && !waiting) {
          setSseRelease('secondary');
          shown = next;
        }
      });
      // Keep the keeper lock while waiting, but leave the visible lock free.
      if (shown) await Promise.race([aborted(signal), shown]);
      if (signal.aborted) return;
      on();
      setSseRelease('all');
    }
  });
}

/** How often tabs without Web Locks check that the connected one is there. */
export const ROLL_CALL_MS = 5_000;
const ROLL_CALL_ANSWER_MS = 1_000;

/**
 * Who stays connected with every tab hidden, without Web Locks
 * (`hiddenTabRules.ts`). Ask who is there, then decide: connect only when no
 * tab is visible and no hidden tab comes before this one. A tab that does not
 * answer has closed, crashed or been frozen. Browsers slow the timers of a
 * long-hidden tab to one a minute, so taking over can take that long here.
 */
function keepByRollCall({ id, others, signal, ask, on }: Keeper): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const call = () => {
    clearTimeout(timer);
    if (signal.aborted) return;
    others.clear();
    ask();
    timer = setTimeout(() => {
      const free = ![...others.values()].includes(true);
      const first = [...others.keys()].every((other) => id < other);
      setSseRelease(free && first ? 'secondary' : 'all');
      timer = setTimeout(call, ROLL_CALL_MS);
    }, ROLL_CALL_ANSWER_MS);
  };
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  on(() => setSseRelease('all'), call);
  call();
}

/** A visible window that is not connected catches up at least this often. */
export const REFRESH_EVERY_MS = 10_000;
/** One window at a time has a turn, and lets go before the next one starts. */
const REFRESH_TURN_MS = 2_000;
const REFRESH_CONNECTED_MS = 1_250;

/** Connect this window in its turn. Every window counts off the same clock. */
export function takeTurns({
  id,
  others,
  visible,
  resting,
  signal,
}: {
  id: string;
  others: Map<string, boolean>;
  visible: number;
  resting: SseRelease;
  signal: AbortSignal;
}): void {
  if (signal.aborted) return;
  const rank = [...others].filter(([other, up]) => up && other < id).length;
  const round = Math.max(REFRESH_EVERY_MS, visible * REFRESH_TURN_MS);
  const take = () => {
    const into = (Date.now() % round) - rank * REFRESH_TURN_MS;
    const mine = into >= 0 && into < REFRESH_CONNECTED_MS;
    setSseRelease(mine ? 'none' : resting);
  };
  take();
  const refresh = setInterval(take, REFRESH_TURN_MS / 8);
  signal.addEventListener('abort', () => clearInterval(refresh), {
    once: true,
  });
}
