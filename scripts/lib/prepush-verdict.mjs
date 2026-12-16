/**
 * The exit status a pre-push check uses after reporting its own refusal.
 * Other nonzero statuses are infrastructure failures.
 * The push-range and freshness checks warn on infrastructure failures, while
 * slotted checks refuse the push. 40 is outside the statuses Node itself
 * exits with (1 to 14, and 128 plus a signal number), so a runtime failure
 * cannot read as a finding. The hook hard-codes the same number.
 */
export const PREPUSH_FINDING_EXIT = 40;
