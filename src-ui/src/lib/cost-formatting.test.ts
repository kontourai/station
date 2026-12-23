/** @vitest-environment jsdom */
import { expect, test } from 'vitest';
import {
  formatCost,
  formatCostBuckets,
  formatUsdBreakdown,
} from './cost-formatting';

test('small charges keep their units and sources in summaries and chat details', () => {
  expect(formatUsdBreakdown(0.0012, 0.000001, true)).toBe(
    '$0.0012 · $0.000001 est.',
  );
  expect(formatUsdBreakdown(0.0012, 0.000001, false)).toBe('$0.0012');
  expect(formatUsdBreakdown(undefined, 0.000001, false)).toBeUndefined();
  const credit = { amount: 1.2e-10, currency: 'credits' };
  expect(formatCost(credit, 'reported')).toBe('1.2e-10 credits');
  expect(
    formatCostBuckets(
      [credit],
      [{ amount: 0.000002, currency: 'EUR' }],
      true,
      'details',
    ),
  ).toBe('1.2e-10 credits reported · 0.000002 EUR est.');
});
