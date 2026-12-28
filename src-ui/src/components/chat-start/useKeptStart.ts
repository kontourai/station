import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { sendingHeld, subscribeAccessDoubt } from '../../lib/accessDoubt';
import type { NewChatStartBinding } from '../../lib/newChatIntent';
import { LONGEST_WAIT_MS } from '../../lib/queryDefaults';
import type { WaitEnd } from '../../lib/waiting-start';
import type { ApprovalMode } from '../../utils/approvalMode';

/** A shorter wait than this needs no words: Start reads "Starting…". */
const SAY_IT_WAITS_MS = 1_000;

export const STARTS_WHEN_READY = 'Starts when Station is ready';

/** A wait to take up (`since`), or to say how it ended; neither ends it. */
export interface KeptStart {
  since?: number;
  ended?: WaitEnd;
  /** Names of files that did not outlive their window. */
  lostFiles?: readonly string[];
  /** The permission it was pressed with is not allowed any more. */
  loweredFrom?: ApprovalMode;
  /** What the message is bound to since its sign-in. It ends with its page. */
  bound?: NewChatStartBinding;
}

/** A kept press on Start that is carried out now. */
export interface KeptPress {
  /** How long the person has waited; a sign-in in between doesn't count. */
  waitedMs: number;
  bound?: NewChatStartBinding;
}

/**
 * How a kept press ended. `asked`: the box opened what the person has to answer
 * first. `left`: a bound one, with its page.
 */
export type KeptEnd =
  | 'started'
  | 'asked'
  | 'changed'
  | 'cancelled'
  | 'left'
  | WaitEnd;

/** What a box says that waited, when several can do it and none was chosen. */
export const CHOOSE_WHO = 'Choose who should do this.';

const STILL_LOOKING_MS = 3_000;
/**
 * After a longer wait nobody expects a window to open by itself, so the box
 * says in a sentence what is missing, and the next press opens it.
 */
export const mayOpenByItself = (kept: KeptPress | undefined) =>
  !kept || kept.waitedMs <= STILL_LOOKING_MS;

/**
 * A press on Start while Station is away or does not know yet whether it can
 * start. It is kept with the message as it reads, and carried out once, as
 * soon as `canStart` turns true, for ten minutes. Another message, another
 * choice or Cancel ends it. Every start, by hand or by itself, ends it first,
 * so one press never makes two chats. `KeptStartNotice` says how it stands.
 */
export function useKeptStart({
  prompt,
  canStart,
  signingIn = false,
  onStart,
  onWaiting,
  onEnd,
  given,
}: {
  prompt: string;
  canStart: boolean;
  /** The clock stands still, and nothing starts: the ten minutes begin after. */
  signingIn?: boolean;
  /** `false`: it could not be carried out after all; `asked`: see `KeptEnd`. */
  onStart: (kept: KeptPress) => unknown;
  /** The wait takes longer: the person can go on in the box. */
  onWaiting: () => void;
  /** Told once for each kept press. */
  onEnd?: (how: KeptEnd) => void;
  given?: KeptStart;
}) {
  const [wait, setWait] = useState<{
    since: number;
    text: string;
    bound?: NewChatStartBinding;
  }>();
  const [said, setSaid] = useState(false);
  const [ended, setEnded] = useState<WaitEnd>();
  const open = useRef(false);
  const stoodStill = useRef(false);
  const end = (how: KeptEnd = 'cancelled') => {
    setWait(undefined);
    setSaid(false);
    setEnded(
      how === 'cannot' || how === 'late' || how === 'closed' ? how : undefined,
    );
    if (!open.current) return;
    open.current = false;
    onEnd?.(how);
  };
  const keep = (since = Date.now(), bound?: NewChatStartBinding) => {
    open.current = true;
    stoodStill.current = false;
    setEnded(undefined);
    setWait({ since, text: prompt, bound });
  };

  const takeUp = useEffectEvent(({ since, ended: why, bound }: KeptStart) => {
    if (since === undefined) end(why);
    else keep(since, bound);
  });
  useEffect(() => {
    if (given) takeUp(given);
  }, [given]);

  // While it is open who is here, it would start under somebody else's name.
  const held = useSyncExternalStore(subscribeAccessDoubt, sendingHeld);
  const go = useEffectEvent(() => {
    if (!wait) return;
    if (wait.text !== prompt) return end('changed');
    if (signingIn) {
      stoodStill.current = true;
      return;
    }
    if (stoodStill.current) {
      stoodStill.current = false;
      setWait({ ...wait, since: Date.now() });
      return;
    }
    if (held || !canStart) return;
    // Read from the clock: a phone that slept has not counted.
    const waitedMs = Date.now() - wait.since;
    if (waitedMs >= LONGEST_WAIT_MS) return end('late');
    setWait(undefined);
    const result = onStart({ waitedMs, bound: wait.bound });
    end(result === false ? 'cannot' : result === 'asked' ? 'asked' : 'started');
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at whenever one of them changes.
  useEffect(() => go(), [wait, prompt, canStart, signingIn, held]);
  // Nobody is left to sign in for, and what it was bound to may change.
  const leave = useEffectEvent(() => {
    if (wait?.bound) end('left');
  });
  useEffect(() => () => leave(), []);

  const say = useEffectEvent(() => {
    setSaid(true);
    onWaiting();
  });
  useEffect(() => {
    if (!wait || signingIn) return;
    const saying = setTimeout(say, SAY_IT_WAITS_MS - (Date.now() - wait.since));
    return () => clearTimeout(saying);
  }, [wait, signingIn]);

  const standsStill = wait !== undefined && signingIn;
  return {
    since: wait?.since,
    bound: wait?.bound,
    ended,
    /** The wait is long enough to be said. */
    said: said && !standsStill,
    standsStill,
    keep,
    end,
  };
}
