/**
 * How untrusted engine or model text is shown on a one-line surface: a
 * transcript row's label, an approval toast, an inbox notification, a button.
 *
 * The text a person is asked to approve must read the same on every surface
 * that shows it, so every surface goes through these helpers. The raw value is
 * never changed: the call's arguments, and the details views that print them,
 * keep the text exactly as the engine sent it.
 *
 * The one implementation (#3417): `@kontourai/station-shared/display-text`
 * re-exports it, and `sanitizeUntrustedDisplayText` in `./orchestration` is a
 * bounded wrapper over `displayText`.
 */

/**
 * Characters that change how text reads without being seen, removed from
 * every displayed form: every format character (general category Cf) except
 * ZWJ and ZWNJ. That covers the bidi marks, embeddings, overrides and
 * isolates (ALM U+061C, LRM, RLM, U+202A–202E, U+2066–2069), so shown text
 * cannot reorder ("Trojan source"); the invisible characters that can hide or
 * smuggle text (soft hyphen, zero-width space, word joiner and invisible
 * operators U+2060–2064, BOM, tag characters U+E0000–E007F); and the rarer
 * ones a renderer may draw as nothing, such as the shorthand format controls
 * (U+1BCA0–1BCA3), the musical formatting controls (U+1D173–1D17A) and the
 * interlinear annotation marks (U+FFF9–FFFB), so "ad\u{1D173}min" reads as
 * the 5 characters it shows (#3417). Also removed: the fillers that draw as
 * blank space without being whitespace, so they cannot push a command's tail
 * out of view: CGJ (U+034F), Hangul fillers (U+115F, U+1160, U+3164,
 * U+FFA0), Mongolian variation selectors (U+180B–180F), the blank braille
 * pattern (U+2800), and variation selectors (U+FE00–FE0F, U+E0100–E01EF),
 * except VS15/VS16 after an emoji, which choose how it is drawn. ZWJ and ZWNJ
 * are kept between the characters they join: emoji and several scripts need
 * them, and they cannot hide a word. At either end of a word they join
 * nothing, so `EDGE_JOINERS` removes them there.
 */
const INVISIBLE_FORMAT =
  /[^\P{Cf}\u200C\u200D]|[\u115F\u1160\u2800\u3164\uFFA0]|\u034F|[\u180B-\u180F]|[\uFE00-\uFE0D]|[\u{E0100}-\u{E01EF}]|(?<!\p{Emoji})(?:\uFE0E|\uFE0F)/gu;

/** ZWJ and ZWNJ at the start or end of a word, where they join nothing. */
const EDGE_JOINERS = /(?<=^|\s)[\u200C\u200D]+|[\u200C\u200D]+(?=\s|$)/gu;

/** C0, DEL and C1 controls. Replaced by a space, not deleted, so "a\u0085b"
 * does not merge into one word. */
const CONTROL_CHARACTERS = /\p{Cc}/gu;

/**
 * The line breaks a shown value is split on: CRLF as one break, then LF, CR,
 * LINE SEPARATOR and PARAGRAPH SEPARATOR. Splitting on all of them, on every
 * surface, is what makes "how many lines is this" one answer: before, a
 * command split by CR or U+2028 showed whole on one line while one split by
 * LF showed only its first line. Other controls (NEL, BEL, ...) are not
 * breaks; `displayText` turns them into spaces.
 */
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/u;

/**
 * The displayed form of untrusted text: invisible format characters
 * (`INVISIBLE_FORMAT`) and joiners at a word's edge removed, control
 * characters turned into spaces, whitespace collapsed onto one trimmed line.
 */
export function displayText(value: string): string {
  return value
    .replace(INVISIBLE_FORMAT, '')
    .replace(CONTROL_CHARACTERS, ' ')
    .replace(EDGE_JOINERS, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The lines of a value that show anything, as written (not sanitised). A line
 * that is blank once displayed (whitespace, controls or bidi marks only) is
 * dropped: it cannot hide a command, and counting it would overstate what is
 * not shown.
 */
export function displayLines(value: string): string[] {
  // Printable ASCII other than space always survives displayText. Keep the
  // original line either way so callers can still inspect its whitespace.
  return value
    .split(LINE_BREAK)
    .filter((line) => /[!-~]/.test(line) || displayText(line) !== '');
}

/** What joins the lines of a value shown whole on one line. */
export const DISPLAY_LINE_SEPARATOR = ' ⏎ ';

/**
 * A multi-line value shown whole on one line: each line in `displayText`
 * form, joined by ` ⏎ `, not by a space. Joined by a space, `echo a` and
 * `rm -rf /` read as one `echo` printing `a rm -rf /`.
 */
export function displayJoinedLines(value: string): string {
  return displayLines(value).map(displayText).join(DISPLAY_LINE_SEPARATOR);
}

/**
 * The marker for lines a surface does not show: "(+1 line)", "(+3 lines)".
 * Empty for none.
 */
export function hiddenLinesMarker(hidden: number): string {
  if (hidden <= 0) return '';
  return `(+${hidden} ${hidden === 1 ? 'line' : 'lines'})`;
}

/**
 * Cut to at most `max` code points, ending in "…" when anything was cut. By
 * code point, so an emoji at the cut is never split into a lone surrogate.
 * Does not sanitise: pass `displayText` output.
 */
export function truncateDisplay(value: string, max: number): string {
  if (value.length <= max || lengthWithin(value, max) <= max) return value;
  return `${displayPrefix(value, max - 1)}…`;
}

// A code point occupies at most two UTF-16 units. If the text cannot fit,
// callers only need to know that it exceeds the limit.
function lengthWithin(value: string, max: number): number {
  return value.length > 2 * max ? Infinity : displayLength(value);
}

// Copy whole code points so a short result cannot retain the source buffer.
function displayPrefix(value: string, max: number): string {
  const points: string[] = [];
  for (const point of value) {
    if (points.length + 1 <= max) points.push(point);
    else break;
  }
  return points.join('');
}

/** The length of a value in code points, the unit `truncateDisplay` cuts in. */
export function displayLength(value: string): number {
  let count = 0;
  for (const _ of value) count += 1;
  return count;
}

/** Controls other than the line breaks `displayLines` splits on. */
const NON_BREAK_CONTROLS = /[^\P{Cc}\n\r]/gu;
/** Runs of whitespace that do not break a line. */
const INLINE_WHITESPACE = /[^\S\n\r\u2028\u2029]+/gu;
/** Runs of line breaks, with the spaces around them. */
const LINE_BREAK_RUNS = / ?(?:(?:\r\n|[\n\r\u2028\u2029]) ?)+/gu;

/**
 * A value with its padding taken out, keeping its lines: invisible format
 * characters removed, controls turned into spaces, every run of spaces made
 * one space and every run of blank lines one LF. Linear, so it runs on the
 * whole unbounded value before a coarse cut: 5000 spaces or 5000 RLOs
 * between `echo a` and `; rm -rf /` can then not push the second command past
 * the cut, which they did when padding was only collapsed after it. What a
 * line says is unchanged; only `displayText` would change it further.
 */
export function compactDisplaySource(value: string): string {
  return value
    .replace(INVISIBLE_FORMAT, '')
    .replace(NON_BREAK_CONTROLS, ' ')
    .replace(INLINE_WHITESPACE, ' ')
    .replace(LINE_BREAK_RUNS, '\n');
}

/**
 * Lines already in display form, shown whole on one line (joined by
 * `DISPLAY_LINE_SEPARATOR`) within `max` code points.
 *
 * - Anything cut ends in "…". `truncated` says the lines themselves are
 *   already a cut of a longer value, so "…" is added even when they fit.
 * - When lines go unshown (cut off here, or past `totalLines`), "(+N lines)"
 *   follows, inside `max`: room for the widest marker the value can need is
 *   reserved first, so the marker can never push the text past the bound.
 * - A line counts as shown when its first character is shown.
 */
export function boundedJoinedLines(
  lines: readonly string[],
  max: number,
  options: { truncated?: boolean; totalLines?: number } = {},
): string {
  const total = Math.max(options.totalLines ?? lines.length, lines.length);
  const truncated = options.truncated === true;
  const joined = lines.join(DISPLAY_LINE_SEPARATOR);
  const length = lengthWithin(joined, Math.max(1, max));
  if (!truncated && total === lines.length && length <= max) return joined;
  const reserve =
    total > 1 ? displayLength(` ${hiddenLinesMarker(total - 1)}`) : 0;
  const budget = Math.max(1, max - reserve);
  let shown: string;
  let visible: number;
  if (length <= budget - 1 || (!truncated && length <= budget)) {
    shown = truncated ? `${joined}…` : joined;
    visible = length;
  } else {
    visible = budget - 1;
    // Trailing spaces before the "…" would only push it away from the text.
    shown = `${displayPrefix(joined, visible).trimEnd()}…`;
  }
  const marker = hiddenLinesMarker(total - linesStartedWithin(lines, visible));
  return marker ? `${shown} ${marker}` : shown;
}

/**
 * Untrusted text in display form that keeps its line breaks, for a surface
 * that can show more than one line (a notification body, an OS
 * notification): each line in `displayText` form, blank lines dropped,
 * joined by LF.
 */
export function displayMultilineText(value: string): string {
  return displayLines(value).map(displayText).join('\n');
}

/**
 * Untrusted text shown on one line next to a decision: its lines in display
 * form, joined and bounded by `boundedJoinedLines`. The one call for a title
 * or body that arrives raw (a stored notification, a request title).
 */
export function boundedDisplayText(value: string, max: number): string {
  const lines = displayLines(value).map(displayText);
  const joined = lines.join(DISPLAY_LINE_SEPARATOR);
  // Text that already says how many lines it hides (a Codex approval title,
  // stored as a notification title) keeps saying so when it is cut again.
  const marker = TRAILING_LINES_MARKER.exec(joined);
  if (!marker || lengthWithin(joined, max) <= max) {
    return boundedJoinedLines(lines, max);
  }
  const head = joined.slice(0, marker.index);
  const room = Math.max(1, max - marker[0].length);
  const title = boundedJoinedLines([head], room, { truncated: true });
  // Join the ASCII marker into the result without retaining its source buffer.
  return [title, marker[0]].join('');
}

/** A " (+N lines)" marker (`hiddenLinesMarker`) ending a value. */
const TRAILING_LINES_MARKER = / \(\+\d+ lines?\)$/;

/** How many of `lines`, joined by `DISPLAY_LINE_SEPARATOR`, have their first
 * character within the first `visible` code points. */
function linesStartedWithin(lines: readonly string[], visible: number): number {
  const separator = displayLength(DISPLAY_LINE_SEPARATOR);
  let offset = 0;
  let started = 0;
  for (const line of lines) {
    if (offset >= visible) break;
    started += 1;
    offset += lengthWithin(line, visible - offset) + separator;
  }
  return started;
}
