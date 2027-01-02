import { expect, test } from 'vitest';
import { countPhrase, listNames } from '../phrases';

const removed = {
  one: '{count} rule was removed.',
  other: '{count} rules were removed.',
};

test.each([
  [0, '0 rules were removed.'],
  [1, '1 rule was removed.'],
  [2, '2 rules were removed.'],
  [1200, '1,200 rules were removed.'],
])('a count of %i uses its whole phrase', (count, expected) => {
  expect(countPhrase(count, removed)).toBe(expected);
});

test('a phrase may leave the number out or repeat it', () => {
  expect(
    countPhrase(1, { one: 'First result', other: '{count}/{count}' }),
  ).toBe('First result');
  expect(
    countPhrase(3, { one: 'First result', other: '{count}/{count}' }),
  ).toBe('3/3');
});

test.each([
  [[], ''],
  [['Maya'], 'Maya'],
  [['Maya', 'Jonas'], 'Maya and Jonas'],
  [['Maya', 'Priya', 'Jonas'], 'Maya, Priya and Jonas'],
])('names %j read as a list', (items, expected) => {
  expect(listNames(items)).toBe(expected);
});
