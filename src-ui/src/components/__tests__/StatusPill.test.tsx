/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { StatusPill } from '../StatusPill';

describe('StatusPill', () => {
  test.each([
    ['positive', 'Signed in'],
    ['caution', '2 need you'],
    ['negative', 'Check failed'],
    ['neutral', 'Off'],
  ] as const)(
    'renders the %s tone with its words and a decorative dot',
    (tone, words) => {
      render(<StatusPill tone={tone}>{words}</StatusPill>);
      const pill = screen.getByText(words);
      expect(pill.className).toBe(`status-pill status-pill--${tone}`);
      // The dot is decoration: the words alone name the state.
      const dot = pill.querySelector('.status-pill__dot');
      expect(dot?.getAttribute('aria-hidden')).toBe('true');
      expect(pill.textContent).toBe(words);
    },
  );
});
