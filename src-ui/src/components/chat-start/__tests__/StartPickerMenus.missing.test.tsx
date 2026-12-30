/** @vitest-environment jsdom */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { type ComponentProps, useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

// The Station is away: the lists' code cannot be fetched.
vi.mock('../StartPickerMenus', () => {
  throw new Error('Failed to fetch dynamically imported module');
});

import { StartPickerMenus } from '../StartComposer';

type Menu = NonNullable<ComponentProps<typeof StartPickerMenus>['menu']>;

function StartBox({ kind }: { kind: Menu['kind'] }) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const props = { menu, setMenu } as ComponentProps<typeof StartPickerMenus>;
  return (
    <>
      <textarea defaultValue="Read the release notes." />
      <button
        type="button"
        onClick={(event) =>
          setMenu({ kind, trigger: event.currentTarget } as Menu)
        }
      >
        Choose
      </button>
      {menu && <StartPickerMenus {...props} />}
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test.each([
  ['agents', 'Agent', 'Close agent list'],
  ['project', 'Project', 'Close project list'],
  ['create-project', 'New Project', 'Close new Project'],
  ['model', 'Model', 'Close model list'],
  ['add-model', 'Model', 'Close model list'],
  ['station', 'Runs on', 'Close Station list'],
] as const)(
  'the %s list that cannot load says so under its own name and keeps the message',
  async (kind, title, closeLabel) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<StartBox kind={kind} />);
    const message = screen.getByDisplayValue('Read the release notes.');
    fireEvent.click(screen.getByRole('button', { name: 'Choose' }));
    expect(
      await screen.findByText("Couldn't load this. Trying again."),
    ).toBeTruthy();
    expect(screen.getByRole('dialog', { name: title })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: closeLabel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByDisplayValue('Read the release notes.')).toBe(message);
  },
);
