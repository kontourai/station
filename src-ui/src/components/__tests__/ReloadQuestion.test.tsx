// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { reloadStation } from '../../lib/reload-station';
import { ReloadQuestion } from '../ReloadQuestion';

const reload = vi.fn();
const press = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));
const typed = (text: string) =>
  fireEvent.input(screen.getByRole('textbox'), { target: { value: text } });

const openPage = (asksItself = true) =>
  render(
    <>
      <textarea />
      <button type="button" onClick={reloadStation}>
        Reload Station
      </button>
      {asksItself && <ReloadQuestion />}
    </>,
  );

beforeEach(() => {
  // As a browser does before it leaves the page.
  reload
    .mockReset()
    .mockImplementation(() =>
      window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
    );
  vi.stubGlobal('location', { ...window.location, reload });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('it asks in the app, with the text still there', () => {
  openPage();
  typed('Which departures still have space?');
  press('Reload Station');
  const question = screen.getByRole('alertdialog', { name: 'Reload Station?' });
  expect(question.textContent).toContain('Text you haven’t sent may be lost.');
  // The safe answer has the focus.
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: 'Cancel' }),
  );
  press('Cancel');
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(reload).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox')).toHaveProperty(
    'value',
    'Which departures still have space?',
  );

  press('Reload Station');
  press('Reload');
  // Not held up by the browser once more.
  expect(reload.mock.results.map(({ value }) => value)).toEqual([true]);
});

test('it asks on a page with nothing in it as well: it does not claim to know', () => {
  openPage();
  press('Reload Station');
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
});

test('while the app is not there to ask, the browser is told to', () => {
  openPage(false);
  typed('https://my-station');
  press('Reload Station');
  expect(reload.mock.results[0]!.value).toBe(false);
});
