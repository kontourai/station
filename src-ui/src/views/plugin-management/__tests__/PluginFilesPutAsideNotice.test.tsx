/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({ remove: vi.fn(), reset: vi.fn() }));
vi.mock('@kontourai/station-sdk', () => ({
  useDeletePluginFilesPutAsideMutation: () => ({
    mutate: state.remove,
    reset: state.reset,
    isPending: false,
    error: null,
  }),
}));

import { PluginFilesPutAsideNotice } from '../PluginFilesPutAsideNotice';

afterEach(cleanup);
const show = (filesPutAside?: { folder: string; bytes: number }) =>
  render(
    <PluginFilesPutAsideNotice plugin={{ name: 'demo', filesPutAside }} />,
  );

test('says nothing when there are none', () => {
  expect(show().container.childElementCount).toBe(0);
});

test('names the folder with its size, and deletes only after a second word', () => {
  show({ folder: '/station/plugins/.kept/demo', bytes: 3 * 1024 * 1024 });
  const notice = screen.getByRole('region', { name: 'Earlier files' });
  expect(notice.textContent).toMatch(
    /kept in \/station\/plugins\/\.kept\/demo \(3(\.0)? MB\)/,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Delete them' }));
  expect(state.remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  expect(state.remove).toHaveBeenCalledWith('demo', expect.anything());
});
