/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

// The Station is away: the menu's code cannot be fetched.
vi.mock('../StartPickerMenus', () => {
  throw new Error('Failed to fetch dynamically imported module');
});

import { StartPickerMenusOnDemand } from '../StartPickerMenusOnDemand';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test('a menu that cannot load says so and leaves the page and its message', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const onUnavailable = vi.fn();
  const menus = {} as ComponentProps<typeof StartPickerMenusOnDemand>;
  render(
    <>
      <textarea defaultValue="Read the release notes." />
      <StartPickerMenusOnDemand {...menus} onUnavailable={onUnavailable} />
    </>,
  );
  await waitFor(() => expect(onUnavailable).toHaveBeenCalledTimes(1));
  expect(screen.getByDisplayValue('Read the release notes.')).toBeTruthy();
});
