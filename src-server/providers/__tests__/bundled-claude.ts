import { bundledClaudeExecutable } from '../../../scripts/bench/station-weight.mjs';

/**
 * The Claude Code program bundled with its SDK, for a test that runs it
 * against a stand-in for the Messages API; `null` where it is not installed.
 * GitHub's machines install it, so there a missing one fails the file and
 * never turns into a skip that reads as a pass.
 */
export function claudeForTest(): string | null {
  const engine = bundledClaudeExecutable();
  if (
    !engine &&
    process.env.GITHUB_ACTIONS === 'true' &&
    process.platform !== 'win32'
  )
    throw new Error(
      'The bundled Claude Code is required for this run and is not installed',
    );
  return engine;
}
