/** @vitest-environment jsdom */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { type ComponentProps, useRef, useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

const station = vi.hoisted(() => ({ away: true, updated: false }));
// The list's code cannot be fetched while the Station is away, and never again
// once an update replaced it.
vi.mock('../StartPickerMenus', () => ({
  get StartPickerMenus() {
    if (station.updated)
      throw Object.assign(new TypeError('gone'), { gone: true });
    if (station.away)
      throw new TypeError('Failed to fetch dynamically imported module');
    return ({ menu }: { menu: Menu }) => (
      <div role="dialog" aria-label="Choose agent">
        {menu.asking && menu.trigger?.textContent}
      </div>
    );
  },
}));

import { StartPickerMenus } from '../StartComposer';

type Menu = NonNullable<ComponentProps<typeof StartPickerMenus>['menu']>;

function StartBox() {
  const start = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const props = { menu, setMenu } as ComponentProps<typeof StartPickerMenus>;
  return (
    <>
      <textarea defaultValue="Ship it" />
      <button
        ref={start}
        type="button"
        onClick={() =>
          setMenu({ kind: 'agents', trigger: start.current, asking: true })
        }
      >
        Start
      </button>
      {menu && <StartPickerMenus {...props} />}
    </>
  );
}

afterEach(() => {
  cleanup();
  station.updated = false;
  vi.restoreAllMocks();
});

// Runs first: a list that has loaded once does not load again.
test('Start asks and only a reload brings the list: nothing promises that the message is kept', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  station.updated = true;
  render(<StartBox />);
  fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  expect(
    await screen.findByRole('button', { name: 'Reload Station' }),
  ).toBeTruthy();
  expect(
    screen.getByRole('dialog', { name: 'Who should do this?' }),
  ).toBeTruthy();
  expect(screen.queryByText('Your message is kept.')).toBeNull();
});

test('Start asks while the list cannot load: the question says so, keeps the message, and becomes the list by itself', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  render(<StartBox />);
  const message = screen.getByDisplayValue('Ship it');
  const start = screen.getByRole('button', { name: 'Start' });
  start.focus();
  fireEvent.click(start);
  expect(
    await screen.findByText("Couldn't load this. Trying again."),
  ).toBeTruthy();
  expect(
    screen.getByRole('dialog', { name: 'Who should do this?' }),
  ).toBeTruthy();
  expect(screen.getByText('Your message is kept.')).toBeTruthy();

  // Closing leaves everything as it was, at the button that asked.
  fireEvent.click(screen.getByRole('button', { name: 'Close agent list' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(start));

  fireEvent.click(start);
  await screen.findByText("Couldn't load this. Trying again.");
  station.away = false;
  fireEvent(window, new Event('online'));
  const list = await screen.findByRole('dialog', { name: 'Choose agent' });
  expect(list.textContent).toBe('Start');
  expect(screen.queryByText("Couldn't load this. Trying again.")).toBeNull();
  expect(screen.getByDisplayValue('Ship it')).toBe(message);
});
