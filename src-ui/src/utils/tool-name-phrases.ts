/**
 * The phrase tables behind `toolNameWords`. Kept out of the first-paint
 * bundle: lazily loaded surfaces import this module directly, and eager ones
 * (Home's work line, the status pill) reach it through `tool-name-words.ts`,
 * which loads it after first paint.
 */
import { toolNamePhrase } from '@kontourai/station-contracts/engine-tool-phrases';
import {
  type StationToolPhase,
  stationToolOf,
  stationToolPhrase,
} from '@kontourai/station-contracts/station-tool-phrases';
import { formatToolName } from './chat-progress';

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
