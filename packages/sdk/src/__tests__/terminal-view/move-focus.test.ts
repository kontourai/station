/** @vitest-environment jsdom */
import { afterEach, expect, test } from 'vitest';
import { moveFocus } from '../../terminal-view/a11y/move-focus';

afterEach(() => document.body.replaceChildren());

test.each(['next', 'previous'] as const)(
  'leaving the terminal at the %s edge wraps inside the dialog',
  (direction) => {
    const terminal = '<div><textarea></textarea><button>Ctrl</button></div>';
    const controls = `
      <button disabled>Unavailable</button>
      <button tabindex="-1">Skipped</button>
      <button id="first">First</button>
      <button id="last">Last</button>
      <section inert><button>Inactive</button></section>`;
    document.body.innerHTML = `
      <button>Outside</button>
      <dialog open>${direction === 'next' ? controls + terminal : terminal + controls}</dialog>
      <button>Outside</button>`;
    const input = document.querySelector('textarea')!;
    input.focus();
    moveFocus(input.parentElement!, direction);
    expect(document.activeElement?.id).toBe(
      direction === 'next' ? 'first' : 'last',
    );
  },
);

test('releases focus when only terminal controls are available', () => {
  document.body.innerHTML =
    '<div><textarea></textarea><button>Tab</button></div>';
  const input = document.querySelector('textarea')!;
  input.focus();
  moveFocus(input.parentElement!, 'next');
  expect(document.activeElement).toBe(document.body);
});
