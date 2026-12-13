import { revealHiddenCharacters } from '@kontourai/station-shared/display-reveal';

/**
 * A prompt link: an address on this Station that opens a new-chat draft with
 * the request already written. It only ever fills a draft. Nothing a link
 * carries can send, choose an Agent or a permission mode, or start a Task; the
 * person reads the draft and presses Start.
 *
 * The link's keys sit in the address fragment (after `#`), which a browser
 * never sends to a server: the text stays out of the Station's request logs
 * and is not bounded by a request's header size.
 */

/** The Feature Preview that turns prompt links on. */
export const PROMPT_LINKS_PREVIEW = 'prompt-links';

/** How long a named Project can wait for a list that has failed or has yet to load. */
export const PROJECT_LIST_WAIT_MS = 5000;

const KEYS = { prompt: 'prompt', project: 'project' } as const;

/** The longest draft a link may carry. Longer text is refused, never cut. */
export const PROMPT_LINK_MAX_LENGTH = 8000;

/**
 * Text this long is refused before it is looked at. Cleaning can only shorten
 * a link's text, but no honest link needs several times the limit, and the
 * bound keeps the work of reading one small whatever it carries.
 */
const RAW_MAX_LENGTH = PROMPT_LINK_MAX_LENGTH * 4;

const NAME_MAX_LENGTH = 128;

/** Zero-width non-joiner and joiner. */
const JOINERS = new Set([0x200c, 0x200d]);
const ENDS_IN_LETTER = /[\p{L}\p{M}]$/u;
const STARTS_WITH_LETTER = /^[\p{L}\p{M}]/u;

/**
 * More than two blank lines in a row (two is how code is often spaced). A line
 * of nothing but spacing, of any kind of space, is blank. A kept joiner always
 * sits between two letters, so it is never part of a gap.
 */
const BLANK_LINE_RUN = /\n(?:[\p{Zs}\t]*\n){3,}/gu;

/** A run of spacing longer than any indentation, which wraps into blank lines. */
const SPACING_RUN = /[\p{Zs}\t]{81,}/gu;

export interface PromptLinkDraft {
  prompt: string;
  /** The link's text was changed so that all of it can be seen. */
  cleaned: boolean;
  /** The Project the link names, as written; the reader checks it exists. */
  projectSlug?: string;
  /** The link names a Project that cannot be read as a name. */
  projectUnreadable?: true;
}

export type PromptLinkRead =
  | { kind: 'draft'; draft: PromptLinkDraft }
  /** The text is over {@link PROMPT_LINK_MAX_LENGTH}. */
  | { kind: 'too-long' }
  /** The link carries no text a person could read. */
  | { kind: 'empty' };

function fragmentParams(fragment: string): URLSearchParams {
  return new URLSearchParams(
    fragment.startsWith('#') ? fragment.slice(1) : fragment,
  );
}

/** A Project name a link may carry: short, and nothing but the name. */
function readName(value: string): string | undefined {
  if (!value || value.length > NAME_MAX_LENGTH || value !== value.trim())
    return undefined;
  return revealHiddenCharacters(value).some(
    (segment) => segment.kind === 'hidden',
  )
    ? undefined
    : value;
}

/**
 * The link's text as a person will see all of it. It was written by someone
 * else, so what would change how it reads without being seen is taken out:
 *
 * - direction overrides, zero-width and tag characters and controls are
 *   removed. A joiner is kept only between two letters, where Persian and
 *   Indic text need it (inside an emoji it is part of the emoji and stays);
 * - more than two blank lines in a row become two, and a run of spacing
 *   longer than any indentation becomes one space. Either can push the rest
 *   of a request below the visible part of the draft.
 *
 * Line breaks, tabs and ordinary indentation are kept.
 */
function visibleText(written: string): string {
  const segments = revealHiddenCharacters(written);
  let text = '';
  segments.forEach((segment, index) => {
    if (segment.kind === 'text') {
      text += segment.text;
      return;
    }
    if (!JOINERS.has(segment.codePoint)) return;
    const next = segments[index + 1];
    if (
      ENDS_IN_LETTER.test(text) &&
      next?.kind === 'text' &&
      STARTS_WITH_LETTER.test(next.text)
    )
      text += String.fromCodePoint(segment.codePoint);
  });
  return text.replace(BLANK_LINE_RUN, '\n\n\n').replace(SPACING_RUN, ' ');
}

/**
 * The prompt link in an address fragment (`location.hash`), or `null` when it
 * holds none. `cleaned` says the text was changed to be fully visible.
 */
export function readPromptLink(fragment: string): PromptLinkRead | null {
  const params = fragmentParams(fragment);
  const raw = params.get(KEYS.prompt);
  if (raw === null) return null;
  if (raw.length > RAW_MAX_LENGTH) return { kind: 'too-long' };
  // Every kind of line ending is one line break.
  const written = raw.replace(/\r\n?|[\u2028\u2029]/g, '\n').trim();
  const prompt = visibleText(written).trim();
  if (!prompt) return { kind: 'empty' };
  if (prompt.length > PROMPT_LINK_MAX_LENGTH) return { kind: 'too-long' };
  const named = params.get(KEYS.project);
  const projectSlug = named === null ? undefined : readName(named);
  return {
    kind: 'draft',
    draft: {
      prompt,
      cleaned: prompt !== written,
      ...(projectSlug ? { projectSlug } : {}),
      ...(named !== null && !projectSlug ? { projectUnreadable: true } : {}),
    },
  };
}

/** Why a draft cannot be turned into a link, or `undefined` when it can. */
export function promptLinkRefusal(prompt: string): string | undefined {
  const text = prompt.trim();
  if (!text) return 'Write the request first';
  if (text.length > PROMPT_LINK_MAX_LENGTH) return 'Too long for a link';
  return undefined;
}

/**
 * The link that opens `draft` on the Station at `origin`, or `null` when the
 * draft cannot be a link ({@link promptLinkRefusal}).
 */
export function promptLinkUrl(
  origin: string,
  draft: { prompt: string; projectSlug?: string },
): string | null {
  if (promptLinkRefusal(draft.prompt)) return null;
  const params = new URLSearchParams({ [KEYS.prompt]: draft.prompt.trim() });
  if (draft.projectSlug) params.set(KEYS.project, draft.projectSlug);
  return `${origin}/#${params}`;
}

/**
 * `fragment` with a prompt link's keys taken out, for the address once the
 * link has been read: `''` when nothing else was in it.
 */
export function withoutPromptLink(fragment: string): string {
  const params = fragmentParams(fragment);
  params.delete(KEYS.prompt);
  params.delete(KEYS.project);
  const rest = params.toString();
  return rest ? `#${rest}` : '';
}
