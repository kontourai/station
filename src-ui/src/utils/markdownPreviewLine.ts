const LIST_ITEM = /^(?:[-*+]|\d+[.)])\s+/;

/** One trimmed Markdown line as the plain text it renders: no block markers, code
 * spans, emphasis or link syntax. */
function plainMarkdownLine(line: string): string {
  // A code fence line renders as no text.
  if (/^(?:`{3,}|~{3,})/.test(line)) return '';
  return line
    .replace(/^(?:#{1,6}\s+|>\s*)+/, '')
    .replace(LIST_ITEM, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(`+)([^`]*?)\1/g, '$2')
    .replace(/`/g, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])[*_]([^*_\s][^*_]*?)[*_](?=[^\w*]|$)/g, '$1$2')
    .trim();
}

/**
 * How an answer begins, in one plain line (#4266): Markdown stripped, so a cut
 * never leaves a stray backtick, and a first line that introduces a list
 * ("Found three issues:") followed by the list's first item.
 */
export function markdownPreviewLine(markdown: string): string {
  let first = '';
  for (let start = 0; start < markdown.length; ) {
    const newline = markdown.indexOf('\n', start);
    const end = newline === -1 ? markdown.length : newline;
    const line = markdown.slice(start, end).trim();
    start = end + 1;
    if (!line) continue;

    if (!first) {
      first = plainMarkdownLine(line);
      if (first && !first.endsWith(':')) return first;
    } else if (LIST_ITEM.test(line)) {
      const item = plainMarkdownLine(line);
      if (item) return `${first} ${item}`;
    }
  }
  return first;
}
