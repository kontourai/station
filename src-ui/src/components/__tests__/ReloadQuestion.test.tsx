// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { reloadStation } from '../../lib/reload-station';
import { ReloadQuestion } from '../ReloadQuestion';

const reload = vi.fn();
const press = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));
const typed = (text: string) =>
  fireEvent.input(screen.getByRole('textbox'), { target: { value: text } });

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

test('Reload Station asks in the app, with the text still there', () => {
  render(
    <>
      <textarea />
      <button type="button" onClick={reloadStation}>
        Reload Station
      </button>
      <ReloadQuestion />
    </>,
  );
  typed('Which departures still have space?');
  press('Reload Station');
  expect(screen.getByRole('alertdialog').textContent).toContain(
    'may not be sent yet',
  );
  press('Not yet');
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(reload).not.toHaveBeenCalled();

  press('Reload Station');
  press('Reload anyway');
  // Not held up by the browser once more.
  expect(reload.mock.results.map(({ value }) => value)).toEqual([true]);
});

test('with nothing unsent it reloads at once', () => {
  render(
    <>
      <textarea />
      <ReloadQuestion />
    </>,
  );
  typed('sent');
  typed('');
  act(reloadStation);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

test('while the app is not there to ask, the browser is told to', () => {
  render(<textarea />);
  typed('https://my-station');
  reloadStation();
  expect(reload.mock.results[0]!.value).toBe(false);
});
