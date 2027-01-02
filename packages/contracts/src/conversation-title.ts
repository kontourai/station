/**
 * Whether a prompt says nothing a conversation could be named by.
 *
 * A conversation is titled from what its person first wrote, and a
 * continuation often opens with "Continue" or "ok go ahead" (or Station's own
 * memory-recovery prompt). Every surface that derives a title (the server's
 * `displayTitle` and history row, and the client's fallback before the server
 * title arrives) skips such a prompt and keeps the previous title, so this is
 * the one rule they share.
 *
 * The rule, after lowercasing, NFKC folding and treating everything that is
 * not a letter or digit as a word break:
 * - nothing is left (punctuation, emoji, whitespace); or
 * - every word is conversational filler from `FILLER_WORDS` ("ok", "yes",
 *   "continue", "go", "on", "please", "thanks"…), so "Continue.",
 *   "OK, go ahead!", "yes please" and "keep going" are low-content; or
 * - it is one of the exact `STATION_CONTINUATION_PROMPTS`.
 *
 * Deliberately NOT a length rule ("two words or fewer"): "Deploy staging" and
 * "Fix login" are real titles, and skipping them would title the conversation
 * from whatever the person said next. A word outside the filler list is
 * content, however short the prompt is.
 */

/**
 * Words that carry no subject on their own. A prompt made only of these is
 * an instruction to carry on, an acknowledgement or a greeting.
 */
const FILLER_WORDS = new Set([
  'ahead',
  'again',
  'alright',
  'and',
  'carry',
  'continue',
  'cool',
  'do',
  'done',
  'go',
  'going',
  'good',
  'great',
  'hello',
  'hey',
  'hi',
  'it',
  'k',
  'keep',
  'let',
  'lets',
  'more',
  'next',
  'nice',
  'no',
  'nope',
  'now',
  'ok',
  'okay',
  'on',
  'please',
  'pls',
  'plz',
  'proceed',
  'resume',
  'retry',
  's',
  'sure',
  'thank',
  'thanks',
  'that',
  'the',
  'then',
  'this',
  'thx',
  'try',
  'ty',
  'y',
  'yeah',
  'yep',
  'yes',
  'you',
]);

/**
 * Prompts Station itself sends to carry a conversation on. Compared after
 * the same normalization as the filler words; the server pins each against
 * its source constant (`MEMORY_CONTINUATION_TEXT`).
 */
const STATION_CONTINUATION_PROMPTS = new Set([
  'continue the task from where it stopped',
]);

function promptWords(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export function isLowContentPrompt(text: string | undefined): boolean {
  if (text === undefined) return true;
  const words = promptWords(text);
  if (words.length === 0) return true;
  if (words.every((word) => FILLER_WORDS.has(word))) return true;
  return STATION_CONTINUATION_PROMPTS.has(words.join(' '));
}

/**
 * Station frames every Automation run's message with its own words, naming
 * the automation (`automationRunMessage`). Before #5863 that first message
 * doubled as the chat's title, and an older wording said the automation "is
 * running". A title derived from such a prompt is the automation's name, so
 * a chat never reads "[Station] The automation "…" is running. This message
 * is…". The name is quoted and never holds a line break.
 */
const AUTOMATION_RUN_PREAMBLE =
  /^\s*\[Station\] (?:This is a run of the automation|The automation) "([^"\r\n]{1,200})"/;

/** The automation an Automation run's framed prompt names, if it is one. */
export function automationRunPromptName(
  text: string | undefined,
): string | undefined {
  const name = text
    ? AUTOMATION_RUN_PREAMBLE.exec(text)?.[1]?.trim()
    : undefined;
  return name || undefined;
}

const TASK_REVIEW_PREAMBLE =
  /^\s*\[Station\] Review comments on the Task "([^"\r\n]{1,200})"/;
/** Room for the kind after the Task's name, within every title bound. */
const TASK_REVIEW_NAME_CHARS = 48;

/** The first line of a review sent to a Task's lead. It names the chat too. */
export function taskReviewPromptOpening(taskTitle: string): string {
  const name = taskTitle.replace(/\s+/g, ' ').replaceAll('"', "'").trim();
  const chars = Array.from(name || 'Untitled');
  const bounded =
    chars.length <= TASK_REVIEW_NAME_CHARS
      ? chars.join('')
      : `${chars
          .slice(0, TASK_REVIEW_NAME_CHARS - 1)
          .join('')
          .trimEnd()}\u2026`;
  return `[Station] Review comments on the Task "${bounded}".`;
}

/**
 * The name for a chat whose first message Station framed: an Automation run's,
 * or review comments sent to a Task's lead. Undefined for any other message.
 */
export function stationPromptName(
  text: string | undefined,
): string | undefined {
  const task = text ? TASK_REVIEW_PREAMBLE.exec(text)?.[1]?.trim() : undefined;
  return task
    ? `${task} \u00b7 review comments`
    : automationRunPromptName(text);
}

/** What a chat is called while nothing names it: in every list, alert and card. */
export const UNTITLED_CHAT_TITLE = 'New chat';
