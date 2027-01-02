import { expect, test } from 'vitest';
import { cutToWidth } from '../NamedWords';

/** Every character is ten wide. */
const measure = (text: string) => text.length * 10;

test.each([
  // The mark follows the last whole word or letter, never a space.
  ['Page 2 of the booking list', 100, 'Page 2 of…'],
  ['Page 2 of the booking list', 105, 'Page 2 of…'],
  ['Page 2 of the booking list', 110, 'Page 2 of…'],
  ['Page 2 of the booking list', 120, 'Page 2 of t…'],
  ['Page 2', 5, '…'],
])('cuts %j to %i as %j', (name, width, cut) => {
  expect(cutToWidth(name, width, measure)).toBe(cut);
});
