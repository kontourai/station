import { describe, expect, test } from 'vitest';
import { getInitials } from '../utils/layout';

describe('project initials', () => {
  test.each([
    ['Station', 'ST'],
    ['open-therapist', 'OT'],
    ['Kontour AI', 'KA'],
    ['  ', '?'],
  ])(
    'derives stable one or two character initials from %j',
    (name, expected) => {
      expect(getInitials(name)).toBe(expected);
    },
  );
});
