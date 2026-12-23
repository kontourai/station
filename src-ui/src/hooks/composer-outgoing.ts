/**
 * Text a person sent that Station does not hold yet.
 *
 * Enter empties the message box at once, so the next words start in an empty
 * box, but the message is only prepared then: it can still be refused, and it
 * is not stored anywhere else. Until it is, its text is kept here, in the order
 * it was sent, beside the chat and not in a component, which a switch to
 * another chat unmounts.
 */
interface Outgoing {
  readonly text: string;
  readonly left: Promise<void>;
  leave(): void;
}

const outgoingByChat = new Map<string, Outgoing[]>();

const textsOf = (sessionId: string) =>
  (outgoingByChat.get(sessionId) ?? []).map(({ text }) => text);

/** Sent texts first, then what has been typed since, each on its own line. */
const joined = (texts: readonly string[], typed: string) =>
  [...texts, typed].filter(Boolean).join('\n');

export const hasOutgoingText = (sessionId: string) =>
  textsOf(sessionId).length > 0;

/** What a saved draft must hold so that nothing is lost if Station closes now. */
export const draftWithOutgoing = (sessionId: string, typed: string) =>
  joined(textsOf(sessionId), typed);

export interface TakenText {
  readonly text: string;
  /** Settles when the message before this one has left, or was given back. */
  readonly previousLeft: Promise<void>;
  /** False once this text went back to the box with an earlier refused one. */
  isHeld(): boolean;
  /** It is on its way: the next message may follow. */
  leave(): void;
  /** Station holds it, so nothing here needs to. */
  release(): void;
  /**
   * It was not sent. The box's text with this one in front, and with every
   * later one between them: a message must not overtake a refused one.
   */
  giveBack(typed: string): string;
}

export function takeText(sessionId: string, text: string): TakenText {
  const list = outgoingByChat.get(sessionId) ?? [];
  outgoingByChat.set(sessionId, list);
  const previousLeft = list.at(-1)?.left ?? Promise.resolve();
  let leave = () => {};
  const left = new Promise<void>((resolve) => {
    leave = resolve;
  });
  const own: Outgoing = { text, left, leave };
  list.push(own);
  const drop = (from: number, count?: number) => {
    const dropped = list.splice(from, count ?? list.length);
    if (!list.length && outgoingByChat.get(sessionId) === list)
      outgoingByChat.delete(sessionId);
    for (const each of dropped) each.leave();
    return dropped;
  };
  return {
    text,
    previousLeft,
    isHeld: () => list.includes(own),
    leave,
    release: () => {
      const at = list.indexOf(own);
      if (at >= 0) drop(at, 1);
    },
    giveBack: (typed) => {
      const at = list.indexOf(own);
      if (at < 0) return typed;
      return joined(
        drop(at).map((each) => each.text),
        typed,
      );
    },
  };
}

/** `input` without `line` at its start: what was typed after a command. */
export const withoutSentLine = (input: string, line: string) =>
  input.startsWith(line) ? input.slice(line.length) : input;
