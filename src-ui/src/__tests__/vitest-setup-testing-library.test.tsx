/** @vitest-environment jsdom */
import { getConfig } from '@testing-library/dom';
import { expect, test } from 'vitest';

/**
 * #1531: `vitest.setup.ts` raises Testing Library's async wait from its 1 s
 * default to a figure that follows the test budget, for jsdom suites only.
 * Pinned here so an edit to the setup file that drops the `configure` call
 * reddens one named test instead of reappearing as a load-dependent nightly
 * failure in whichever `waitFor` happens to be slowest that night.
 */
test('a short test leaves one second for Testing Library to report the missing element', {
  timeout: 7_500,
}, () => {
  expect(getConfig().asyncUtilTimeout).toBe(6_500);
});

test('a subsecond test keeps half its budget for the wait', {
  timeout: 800,
}, () => {
  expect(getConfig().asyncUtilTimeout).toBe(400);
});

test('Testing Library waits follow the scaled Vitest budget under jsdom', ({
  task,
}) => {
  expect(getConfig().asyncUtilTimeout).toBe(Math.ceil(task.timeout / 3));
});
