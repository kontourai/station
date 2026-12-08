// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, expect, test } from 'vitest';
import { MatchNumberField } from '../react/RequestedAccess';

afterEach(cleanup);

function ReviewNumber() {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  return (
    <MatchNumberField
      deviceName="Phone · Safari"
      value={value}
      onChange={setValue}
      error={error}
      onError={setError}
      inputRef={input}
    />
  );
}

test('pasting a grouped number fills all six cells and an overlong paste preserves the entry', () => {
  render(<ReviewNumber />);
  const field = screen.getByRole<HTMLInputElement>('textbox', {
    name: 'Number shown on Phone · Safari',
  });
  expect(field.value).toBe('');
  expect(field.getAttribute('aria-describedby')).toBeTruthy();
  fireEvent.paste(field, { clipboardData: { getData: () => '482 913' } });
  expect(field.value).toBe('482913');
  fireEvent.paste(field, { clipboardData: { getData: () => '007 120 5' } });
  expect(field.value).toBe('482913');
  expect(screen.getByRole('alert').textContent).toBe(
    'That’s more than six digits.',
  );
  expect(field.getAttribute('aria-invalid')).toBe('true');
  expect(field.getAttribute('aria-describedby')?.split(' ')).toContain(
    screen.getByRole('alert').id,
  );
});
