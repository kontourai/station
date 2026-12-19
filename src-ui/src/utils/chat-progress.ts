import { toolNamePhrase } from '@kontourai/station-contracts/engine-tool-phrases';
import {
  type StationToolPhase,
  stationToolOf,
  stationToolPhrase,
} from '@kontourai/station-contracts/station-tool-phrases';

/**
 * Whether `value` is a programmatic tool NAME (`shell_exec`, `Bash`,
 * `mcp__github__create_issue`, `github/create-issue`) rather than display
 * text. Engines that report no programmatic name hand Station the call's
 * human title instead — an ACP call's `title`, which for OpenCode's shell tool
 * is the whole command line and for its file tools a path. Only a name is
 * safe to humanize; rewriting a title rewrites the command it quotes
 * (`ps -o pid` became `ps o pid`, `gate:for -- x` lost its `--`).
 */
export function isProgrammaticToolName(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    /^[A-Za-z][A-Za-z0-9]*(?:(?:[-_]+|\/)[A-Za-z0-9]+)*$/.test(value.trim())
  );
}

/**
 * Human-readable tool-name normalization shared by the streaming progress
 * indicator and the collapsed tool-call batch summary (`tool-call-groups.ts`)
 * — one label vocabulary, not two parallel ones.
 *
 * A programmatic name has its underscores humanized (`shell_exec` →
 * `shell exec`). Hyphens are kept: a hyphenated single token is as often a
 * command or file name (`git-lfs`, `docker-compose`) as a tool name, and
 * `create-issue` reads fine as written. Anything else is display text the engine already wrote for a
 * person — a command line, a path — and is returned as written, with only
 * its whitespace collapsed onto one line.
 */
export function formatToolName(value: unknown): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) return 'tool';
  // Codex dynamic tools arrive without a server. Label them without
  // treating a bare name as a Station publication.
  if (trimmed === 'html_preview') return 'static PNG preview';
  if (trimmed === 'html_render') return 'interactive HTML publishing';
  return trimmed.replace(isProgrammaticToolName(trimmed) ? /_+/g : /\s+/g, ' ');
}

/**
 * A tool known only by its name (a live status line carries no arguments), in
 * words: Station's own phrase, an engine built-in's or another server's
 * ("Updating the plan", "Creating issue"), else the humanized name.
 * `phrase` says the text carries its own verb, so a caller drops its "Running".
 */
export function toolNameWords(
  name: unknown,
  phase: StationToolPhase,
): { text: string; phrase: boolean } {
  const toolName = typeof name === 'string' ? name : undefined;
  const station = stationToolOf(toolName);
  const text =
    (station && stationToolPhrase(station.tool, phase)) ||
    toolNamePhrase(toolName, phase);
  return text
    ? { text, phrase: true }
    : { text: formatToolName(name), phrase: false };
}
