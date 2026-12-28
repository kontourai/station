import { describe, expect, it, vi } from 'vitest';
import { PREPUSH_STATIC_GATES } from '../check-prepush-static-gates.mjs';
import { runQuickRepoScans } from '../quick-repo-scans.mjs';
import {
  QUICK_REPO_SCAN_SUITES,
  REPO_SCAN_SUITES,
} from '../test-impact-manifest.mjs';

describe('quick repository scans in the push', () => {
  it('runs with the static gates', () => {
    expect(PREPUSH_STATIC_GATES).toContain('quick-repo-scans');
  });

  it('lists only suites the repo-scans job runs too, each once', () => {
    expect(QUICK_REPO_SCAN_SUITES).toContain(
      'src-ui/src/__tests__/has-invalidation-scope.test.ts',
    );
    expect(new Set(QUICK_REPO_SCAN_SUITES).size).toBe(
      QUICK_REPO_SCAN_SUITES.length,
    );
    expect(
      QUICK_REPO_SCAN_SUITES.filter(
        (suite) => !REPO_SCAN_SUITES.includes(suite),
      ),
    ).toEqual([]);
  });

  it('hands the focused runner exactly the list and returns its result', async () => {
    const run = vi.fn(async (_args: string[]) => 1);
    expect(await runQuickRepoScans({ run, holdSlot: async () => true })).toBe(
      1,
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith([...QUICK_REPO_SCAN_SUITES]);
  });

  it('does not pass when no slot was admitted', async () => {
    const run = vi.fn(async () => 0);
    expect(await runQuickRepoScans({ run, holdSlot: async () => false })).toBe(
      1,
    );
    expect(run).not.toHaveBeenCalled();
  });
});
