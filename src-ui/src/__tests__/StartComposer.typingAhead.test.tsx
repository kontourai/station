/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

const device = vi.hoisted(() => ({ coarsePointer: false }));
vi.mock('../hooks/useIsMobile', async (original) => ({
  ...(await original<object>()),
  useDockSlotDevice: () => ({ isMobile: device.coarsePointer, ...device }),
}));

import { StartComposer } from '../components/chat-start/StartComposer';
import { giveTypingTo } from '../lib/typing-ahead';

const client = new QueryClient();
function Box({
  onStart,
  pending = false,
}: {
  onStart(): void;
  pending?: boolean;
}) {
  const [prompt, setPrompt] = useState('First message');
  const props = {
    prompt,
    onPromptChange: setPrompt,
    agent: { status: 'ready', agent: { slug: 'station', name: 'Station' } },
    project: { status: 'ready', label: '' },
    canStart: true,
    pending,
    onStart,
    onOpenAgents: () => {},
  } as unknown as React.ComponentProps<typeof StartComposer>;
  return (
    <QueryClientProvider client={client}>
      <StartComposer {...props} />
    </QueryClientProvider>
  );
}
const field = () =>
  screen.getByRole('textbox', { name: 'What would you like done?' });
/** What the press on Start does in a browser: the field loses the focus. */
const pressStart = () => {
  const start = screen.getByRole('button', { name: 'Start' });
  start.focus();
  fireEvent.click(start);
};
const holdsTyping = () =>
  document.activeElement?.getAttribute('aria-label') === 'Next message';

afterEach(() => {
  giveTypingTo(() => {});
  (document.activeElement as HTMLElement | null)?.blur();
  cleanup();
  vi.useRealTimers();
});

test.each([false, true])(
  'pressing Start while writing holds what is typed next (phone: %s)',
  (coarsePointer) => {
    device.coarsePointer = coarsePointer;
    const onStart = vi.fn();
    render(<Box onStart={onStart} />);
    field().focus();
    pressStart();
    expect(onStart).toHaveBeenCalledOnce();
    expect(holdsTyping()).toBe(true);
  },
);

test('a phone whose keyboard was away does not get it back from Start', () => {
  device.coarsePointer = true;
  vi.useFakeTimers();
  render(<Box onStart={() => {}} />);
  field().focus();
  field().blur();
  vi.advanceTimersByTime(3_000);
  pressStart();
  expect(holdsTyping()).toBe(false);
});

test('a press that begins nothing gives back what was typed since', () => {
  device.coarsePointer = false;
  vi.useFakeTimers();
  render(<Box onStart={() => {}} />);
  field().focus();
  pressStart();
  (document.activeElement as HTMLTextAreaElement).value = 'and one more';
  act(() => vi.advanceTimersByTime(500));
  expect((field() as HTMLTextAreaElement).value).toBe(
    'First message\nand one more',
  );
  expect(document.activeElement).toBe(field());
  expect(screen.queryByRole('textbox', { name: 'Next message' })).toBeNull();
});

test('a start under way keeps holding, and gives back when it ends without a chat', () => {
  device.coarsePointer = false;
  vi.useFakeTimers();
  const box = render(<Box onStart={() => {}} />);
  field().focus();
  pressStart();
  box.rerender(<Box onStart={() => {}} pending />);
  (document.activeElement as HTMLTextAreaElement).value = 'and one more';
  act(() => vi.advanceTimersByTime(3_000));
  expect(holdsTyping()).toBe(true);
  box.rerender(<Box onStart={() => {}} />);
  expect((field() as HTMLTextAreaElement).value).toBe(
    'First message\nand one more',
  );
});
