/** @vitest-environment jsdom */
import { fireEvent, render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { LayoutIcon } from '../LayoutIcon';

test.each(['mic', 'library'])(
  'resolves %s without printing the token',
  (icon) => {
    const { container } = render(
      <LayoutIcon layout={{ name: 'Team calls', icon }} />,
    );
    expect(container.querySelector('svg path')).toBeTruthy();
    expect(container.textContent).toBe('');
  },
);
test('keeps symbols and local images, with initials on failure or an untrusted URL', () => {
  const icon = (value: string) => (
    <LayoutIcon layout={{ name: 'Test App', icon: value }} />
  );
  const { container, rerender } = render(icon('🎙️'));
  expect(container.textContent).toBe('🎙️');
  rerender(icon('data:image/png;base64,AAAA'));
  const image = container.querySelector('img')!;
  expect(image.getAttribute('src')).toBe('data:image/png;base64,AAAA');
  fireEvent.error(image);
  expect(container.textContent).toBe('TA');
  for (const bad of [
    'https://untrusted.invalid/logo',
    '//example.org/icon',
    'long-unknown-name',
    '',
  ]) {
    rerender(icon(bad));
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('TA');
  }
});
