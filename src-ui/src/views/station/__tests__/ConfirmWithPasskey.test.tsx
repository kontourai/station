/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ConfirmWithPasskey } from '../ConfirmWithPasskey';

afterEach(cleanup);

const props = {
  stationName: 'Studio Mac',
  reviewUrl: 'https://studio.example.test/confirm',
  onClose: vi.fn(),
};

test('without a number the sheet asks only for the passkey', () => {
  render(<ConfirmWithPasskey {...props} />);
  expect(
    screen.getByText(
      'Studio Mac opens a page where you confirm with your passkey.',
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/number/)).toBeNull();
  expect(
    screen.getByText('To cancel, choose Cancel on that page.'),
  ).toBeTruthy();
});

test('with a number the sheet says which device shows it', () => {
  render(<ConfirmWithPasskey {...props} asksForNumber="Maya’s phone" />);
  expect(
    screen.getByText(
      'Studio Mac opens a page. Type the number shown on Maya’s phone, then confirm with your passkey.',
    ),
  ).toBeTruthy();
});
