import { expect, test } from 'vitest';
import { readGuide } from '../frames';

test('guide coordinates stay out of spoken answers and only a separate line draws a marker', () => {
  expect(readGuide('Now showing Rome 82. POINT 45 70')).toEqual({
    text: 'Now showing Rome 82.',
  });
  expect(readGuide('Choose Save.\nPOINT 12.5 70')).toEqual({
    text: 'Choose Save.',
    point: { x: 12.5, y: 70 },
  });
  const prose = 'The label POINT 45 70 is visible.';
  expect(readGuide(prose)).toEqual({ text: prose });
});
