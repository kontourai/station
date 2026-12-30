import { expect, test } from 'vitest';
import { daysThatFit } from '../useBarDays';

test('a name comes first: the bars show fewer days, then none', () => {
  // A phone's card, less its padding.
  expect(daysThatFit(80, 324, 16)).toBe(14);
  expect(daysThatFit(156, 324, 16)).toBe(14);
  expect(daysThatFit(157, 324, 16)).toBe(7);
  expect(daysThatFit(212, 324, 16)).toBe(7);
  expect(daysThatFit(213, 324, 16)).toBe(0);
});
