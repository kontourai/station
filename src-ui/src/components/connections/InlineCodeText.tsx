import type { ReactNode } from 'react';

/**
 * A sentence from the server whose commands are set in backticks, drawn with
 * the commands as code and no backtick characters: "Install the Claude CLI and
 * ensure `claude` is on PATH." Only a paired run of backticks becomes code;
 * text with no pair, or one stray backtick, is shown as it came.
 */
export function InlineCodeText({ text }: { text: string }) {
  const nodes: ReactNode[] = [];
  let from = 0;
  for (const match of text.matchAll(/`([^`]+)`/g)) {
    if (match.index > from) nodes.push(text.slice(from, match.index));
    // The offset names the run: it is unique and never reorders.
    nodes.push(<code key={match.index}>{match[1]}</code>);
    from = match.index + match[0].length;
  }
  if (from < text.length) nodes.push(text.slice(from));
  return <>{nodes}</>;
}
