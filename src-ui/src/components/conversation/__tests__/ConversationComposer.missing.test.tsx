/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

const box = vi.hoisted(() => ({ mark: 'lost' as 'lost' | 'gone' | undefined }));
vi.mock('../../chat/ChatInputArea', () => ({
  get ChatInputArea() {
    if (box.mark)
      throw Object.assign(new TypeError('no file'), { [box.mark]: true });
    return () => <textarea aria-label="Message" />;
  },
}));

import { recoverLazyBoundaries } from '../../recoverLazyBoundaries';
import { ConversationComposer } from '../ConversationComposer';

const props = {} as ComponentProps<typeof ConversationComposer>;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test('a message box that an update has taken offers the reload, also when Station was away first', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  render(<ConversationComposer {...props} />);
  expect(await screen.findByText("Couldn't load the composer")).toBeTruthy();
  // Station is back, with another version.
  box.mark = 'gone';
  await act(() => recoverLazyBoundaries());
  expect(
    screen.getByText('Station was updated. Reload to go on.'),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Reload Station' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry composer' })).toBeNull();
});

test('a message box that did not arrive opens by itself once Station is back', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  box.mark = 'lost';
  render(<ConversationComposer {...props} />);
  expect(await screen.findByText("Couldn't load the composer")).toBeTruthy();
  box.mark = undefined;
  await act(() => recoverLazyBoundaries());
  expect(await screen.findByRole('textbox', { name: 'Message' })).toBeTruthy();
});
