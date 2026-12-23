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
  /** Nothing else holds it yet, so the saved draft does. */
  held: boolean;
  /** It went back to the box, which is where it is now. */
  returned: boolean;
  readonly answer: Promise<void>;
  answered(): void;
}

const outgoingByChat = new Map<string, Outgoing[]>();

const textsOf = (sessionId: string) =>
  (outgoingByChat.get(sessionId) ?? [])
    .filter(({ held }) => held)
    .map(({ text }) => text);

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
  /** Settles when the message before this one was answered, or given back. */
  readonly previousAnswered: Promise<void>;
  /** False once this text went back to the box with an earlier refused one. */
  isHeld(): boolean;
  /** Something else holds the text now (the outbox, the chat's queue). */
  release(): void;
  /** Station answered: the next message may go. */
  answered(): void;
  /**
   * It was not sent. The box's text with this one in front and every later one
   * between them: a message must not overtake a refused one.
   */
  giveBack(typed: string): string;
}

export function takeText(sessionId: string, text: string): TakenText {
  const list = outgoingByChat.get(sessionId) ?? [];
  outgoingByChat.set(sessionId, list);
  let answered = () => {};
  const own: Outgoing = {
    text,
    held: true,
    returned: false,
    answer: new Promise<void>((resolve) => {
      answered = resolve;
    }),
    answered: () => answered(),
  };
  const previousAnswered = list.at(-1)?.answer ?? Promise.resolve();
  list.push(own);
  const drop = (from: number, count = list.length) => {
    const dropped = list.splice(from, count);
    if (!list.length && outgoingByChat.get(sessionId) === list)
      outgoingByChat.delete(sessionId);
    for (const each of dropped) each.answered();
    return dropped;
  };
  return {
    text,
    previousAnswered,
    isHeld: () => own.held && !own.returned,
    release: () => {
      own.held = false;
    },
    answered: () => {
      const at = list.indexOf(own);
      if (at >= 0) drop(at, 1);
    },
    giveBack: (typed) => {
      const at = list.indexOf(own);
      if (at < 0 || own.returned) return typed;
      const back = drop(at);
      for (const each of back) each.returned = true;
      return joined(
        back.map((each) => each.text),
        typed,
      );
    },
  };
}

/**
 * `input` without `line` at its start: what was typed after it. A command
 * picked while half typed ("/he" for "/help") leaves nothing.
 */
export function withoutSentLine(input: string, line: string): string {
  if (line.startsWith(input)) return '';
  return input.startsWith(line) ? input.slice(line.length) : input;
}
