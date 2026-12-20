import {
  displayText,
  truncateDisplay,
} from '@kontourai/station-contracts/display-text';

/** Enough of a reasoning step to find its first sentence; it can be tens of KB. */
const SOURCE_CHARS = 2_000;
const MAX_HEADLINE_CHARS = 120;
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/u;

/** `**Inspecting the adapter**` or `## Inspecting the adapter` on its own line. */
const HEADING =
  /^\s*(?:#{1,6}[ \t]+(.+?)|\*\*([^*\n]+)\*\*|__([^_\n]+)__)[ \t]*$/u;

function stripInlineMarkdown(line: string): string {
  return (
    line
      .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
      .replace(/^(?:#{1,6}|[-*+]|\d+[.)])[ \t]+/u, '')
      .replace(/(\*\*|__)(.+?)\1/gu, '$2')
      .replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?!\w)/gu, '$1$2')
      .replace(/(^|[^\w_])_(?!\s)([^_\n]+?)_(?!\w)/gu, '$1$2')
      .replace(/`+/gu, '')
      .replace(/~~/gu, '')
      // Unpaired emphasis markers left over from a cut or empty span.
      .replace(/[*_]{2,}/gu, '')
  );
}

/**
 * What one reasoning step is about, as a single line: its heading when it
 * opens with one (Codex reasoning summaries open with a bold title), otherwise
 * its first sentence. Markdown is stripped and the text is shown in its
 * `displayText` form. `undefined` when the step shows nothing.
 */
export function reasoningHeadline(content: string): string | undefined {
  const lines = content.slice(0, SOURCE_CHARS).split(LINE_BREAK);
  const start = lines.findIndex((line) => line.trim());
  if (start < 0) return undefined;
  const heading = HEADING.exec(lines[start]!);
  const headingText = heading?.[1] ?? heading?.[2] ?? heading?.[3];
  if (headingText) {
    const shown = displayText(stripInlineMarkdown(headingText));
    if (shown) return truncateDisplay(shown, MAX_HEADLINE_CHARS);
  }
  // The opening paragraph: its lines up to the first blank one.
  const blank = lines.findIndex((line, index) => index > start && !line.trim());
  const paragraph = displayText(
    stripInlineMarkdown(
      lines.slice(start, blank < 0 ? undefined : blank).join(' '),
    ),
  );
  if (!paragraph) return undefined;
  // A sentence ends at . ? or ! followed by a space, or a full-width mark.
  const end = /[.?!]["'\u201D\u2019)]?(?=\s)|[\u3002\uFF01\uFF1F]/u.exec(
    paragraph,
  );
  const sentence = end
    ? paragraph.slice(0, end.index + end[0].length)
    : paragraph;
  return truncateDisplay(sentence, MAX_HEADLINE_CHARS);
}
