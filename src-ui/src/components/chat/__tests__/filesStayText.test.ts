import { expect, test } from 'vitest';
import { filesStayText } from '../filesStayText';

test.each([
  [['a.pdf'], 'a.pdf stays in this chat. Attach it again in the new one.'],
  [
    ['a.pdf', 'b.png'],
    'a.pdf and b.png stay in this chat. Attach them again in the new one.',
  ],
  [
    ['a', 'b', 'c'],
    'a, b and c stay in this chat. Attach them again in the new one.',
  ],
  [
    ['a', 'b', 'c', 'd', 'e'],
    'a, b and 3 more stay in this chat. Attach them again in the new one.',
  ],
])('%j are named', (names, text) => {
  expect(filesStayText(names)).toBe(text);
});
