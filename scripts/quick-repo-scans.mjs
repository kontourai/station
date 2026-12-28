#!/usr/bin/env node
/**
 * Run the source scans that are quick enough for every push
 * (`QUICK_REPO_SCAN_SUITES`), so a rule they hold is refused here and not by
 * the `repo-scans` job after an hour of pre-push checks.
 *
 * A subset of `REPO_SCAN_SUITES`: CI still runs all of them. Unlike
 * `run-repo-scan-suites.mjs` it builds nothing and needs no browser, so no
 * suite that does may be listed.
 *
 * `--list` prints the suites and runs nothing.
 */
import { holdHeavyCheckSlotForProcess } from './lib/heavy-check-slots.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { runFocusedTests } from './run-focused-tests.mjs';
import { QUICK_REPO_SCAN_SUITES } from './test-impact-manifest.mjs';

/**
 * @param {{
 *   run?: (args: string[]) => Promise<number>,
 *   holdSlot?: (label: string) => Promise<boolean>
 * }} [options]
 * @returns {Promise<number>} 1 when no slot was admitted, otherwise the focused runner's exit code
 */
export async function runQuickRepoScans({
  run = runFocusedTests,
  holdSlot = holdHeavyCheckSlotForProcess,
} = {}) {
  // Inside a push the static gates already hold the slot and this is admitted
  // under it; run by hand it takes its own.
  if (!(await holdSlot('quick-repo-scans'))) return 1;
  return run([...QUICK_REPO_SCAN_SUITES]);
}

if (invokedDirectly(import.meta.url)) {
  if (process.argv.includes('--list')) {
    process.stdout.write(`${QUICK_REPO_SCAN_SUITES.join('\n')}\n`);
  } else {
    process.exitCode = await runQuickRepoScans();
  }
}
