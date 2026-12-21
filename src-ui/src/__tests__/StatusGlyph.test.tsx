/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { StatusGlyph } from '../components/status/StatusGlyph';

describe('StatusGlyph', () => {
  test('pins the accessible glyph and color for every lifecycle state', () => {
    // Accessible names are the USER's vocabulary (lifecycleLabelText rule,
    // archive#1783): 'Unanswerable' is the system's internal term and must
    // never be spoken to a screen reader.
    const cases = [
      ['Needs attention', 'Needs you', 'needs-you', 'attention'],
      ['Failed', 'Failed', 'failed', 'danger'],
      ['Stopped', 'Canceled', 'canceled', 'muted'],
      ['Running', 'Working', 'working', 'active'],
      ['Ready', 'Idle', 'idle', 'muted'],
      ['Draft', 'Draft', '◇', 'muted'],
      ['Unanswerable', 'Read only', '?', 'warning'],
      ['Completed', 'Idle', 'idle', 'muted'],
    ] as const;
    for (const [state, accessibleName, glyphText, color] of cases) {
      const rendered = render(<StatusGlyph state={state} />);
      const glyph = screen.getByRole('img', { name: accessibleName });
      const workGlyph = glyph.querySelector('[data-kind]');
      if (state === 'Draft' || state === 'Unanswerable') {
        expect(glyph.textContent).toBe(glyphText);
        expect(workGlyph).toBeNull();
      } else {
        expect(workGlyph?.getAttribute('data-kind')).toBe(glyphText);
        expect(workGlyph?.getAttribute('data-animate')).toBe(
          String(glyphText === 'working'),
        );
      }
      expect(glyph.classList.contains(`status-glyph--${color}`)).toBe(true);
      expect(glyph.getAttribute('data-lifecycle-state')).toBe(state);
      rendered.unmount();
    }
  });
});
