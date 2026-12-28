/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { forgetKeptTexts, useKeptDraft, useKeptText } from '../kept-text';
import { ConfirmedPerson } from './confirmed-person';

const KEY = 'text:alpha:/srv/alpha:app.ts:additions:2';

function Field() {
  const [text, setText] = useKeptText(KEY);
  return (
    <input
      aria-label="Comment"
      value={text}
      onChange={(event) => setText(event.target.value)}
    />
  );
}

/** The panel as `person` on `station` finds it; nobody is confirmed without. */
function open(person?: string, station = 'home') {
  cleanup();
  render(
    <ConfirmedPerson person={person ?? null} station={station}>
      <Field />
    </ConfirmedPerson>,
  );
  const field = screen.getByLabelText<HTMLInputElement>('Comment');
  return {
    text: () => field.value,
    write: (value: string) => fireEvent.change(field, { target: { value } }),
  };
}

afterEach(() => {
  cleanup();
  forgetKeptTexts();
});

test('a text waits for its writer', () => {
  open('robin').write('Half a thought');
  expect(open('robin').text()).toBe('Half a thought');
});

test('the next person at the same place finds an empty field, and the first one their words', () => {
  open('robin').write('Half a thought');
  const next = open('sam');
  expect(next.text()).toBe('');
  next.write('Mine');
  expect(open('robin').text()).toBe('Half a thought');
  expect(open('sam').text()).toBe('Mine');
});

test('a Project and folder of the same name on another Station has its own text', () => {
  open('robin', 'home').write('Half a thought');
  expect(open('robin', 'office').text()).toBe('');
  expect(open('robin', 'home').text()).toBe('Half a thought');
});

test('while nobody is confirmed, nothing is shown and nothing is kept', () => {
  open('robin').write('Half a thought');
  const nobody = open();
  expect(nobody.text()).toBe('');
  nobody.write('Whose is this?');
  expect(nobody.text()).toBe('Whose is this?');
  expect(open().text()).toBe('');
  expect(open('sam').text()).toBe('');
});

function Review() {
  const { text, write, discardOnLeaving } = useKeptDraft('review');
  return (
    <>
      <input
        aria-label="Review"
        value={text}
        onChange={(event) => write(event.target.value)}
      />
      <button type="button" onClick={discardOnLeaving}>
        Discard
      </button>
    </>
  );
}

test('discarded text goes with its panel, and stays when the panel stays', () => {
  const show = () => {
    cleanup();
    render(<Review />, { wrapper: ConfirmedPerson });
    return screen.getByLabelText<HTMLInputElement>('Review');
  };
  const type = (field: HTMLElement, value: string) =>
    fireEvent.change(field, { target: { value } });
  const field = show();
  type(field, 'Half-written');
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  // Leaving was called off: the panel is still here, and so is the text.
  expect(field.value).toBe('Half-written');
  // Whoever writes on has changed their mind.
  type(field, 'Half-written, and more');
  expect(show().value).toBe('Half-written, and more');
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(show().value).toBe('');
});
