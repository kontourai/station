/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { FinishedLine } from '../FinishedLine';

const AT = '2026-12-24T12:00:00.000Z';
afterEach(cleanup);

test('says what finished, what came of it and when, and that it is new', () => {
  const { container } = render(
    <FinishedLine
      title="Late check-out on Sundays"
      detail="4 files changed"
      at={AT}
      unread
    />,
  );
  expect(container.textContent).toContain('New: Late check-out on Sundays');
  expect(screen.getByText('4 files changed')).toBeTruthy();
  expect(container.querySelector('time')?.dateTime).toBe(AT);
  expect(container.querySelector('[data-unread]')).toBeTruthy();
});

test("the caller's mark takes the dot's place, and nothing known adds no words", () => {
  const { container } = render(
    <FinishedLine
      mark={<span data-testid="face" />}
      title="Late check-out on Sundays"
      at={AT}
      unread={false}
    />,
  );
  expect(screen.getByTestId('face')).toBeTruthy();
  expect(container.querySelector('.finished-row__mark')).toBeNull();
  expect(container.querySelector('.need-row__detail')).toBeNull();
  expect(container.textContent).not.toContain('New');
});
