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
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { markHomeStartPainted } from '../app-shell/after-home-paint';
import { StartComposer } from '../components/chat-start/StartComposer';
import { giveTypingTo } from '../lib/typing-ahead';

type Props = React.ComponentProps<typeof StartComposer>;
const client = new QueryClient();
const onStart = vi.fn();
function Box({
  text = 'List the free berths',
  ...given
}: Partial<Props> & { text?: string }) {
  const [prompt, setPrompt] = useState(text);
  const props = {
    prompt,
    onPromptChange: setPrompt,
    agent: { status: 'ready', agent: { slug: 'station', name: 'Station' } },
    project: { status: 'ready', label: '' },
    canStart: false,
    checking: true,
    pending: false,
    onStart,
    onOpenAgents: () => {},
    ...given,
  } as unknown as Props;
  return (
    <QueryClientProvider client={client}>
      <StartComposer {...props} />
    </QueryClientProvider>
  );
}
const WAITS = 'Starts when Station is ready';
const MINUTE = 60_000;
const field = () =>
  screen.getByRole<HTMLTextAreaElement>('textbox', {
    name: 'What would you like done?',
  });
const enter = (more = {}) =>
  fireEvent.keyDown(field(), { key: 'Enter', ...more });
const start = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: /^Start/ });

// What the box says is loaded after the first view; it is there from now on.
beforeAll(async () => {
  markHomeStartPainted();
  render(<Box />);
  fireEvent.submit(screen.getByRole('form', { name: 'Start work' }));
  await screen.findByText(WAITS, undefined, { timeout: 15_000 });
  cleanup();
}, 20_000);
beforeEach(() => {
  vi.useFakeTimers();
  onStart.mockReset();
});
afterEach(() => {
  giveTypingTo(() => {});
  (document.activeElement as HTMLElement | null)?.blur();
  cleanup();
  vi.useRealTimers();
});

test('Enter before Station is ready starts the chat once it is, exactly once', () => {
  const box = render(<Box />);
  field().focus();
  enter();
  expect(onStart).not.toHaveBeenCalled();
  expect(start().textContent).toContain('Starting…');
  fireEvent.submit(screen.getByRole('form', { name: 'Start work' }));
  act(() => vi.advanceTimersByTime(560));
  box.rerender(<Box canStart checking={false} />);
  expect(onStart).toHaveBeenCalledOnce();
  act(() => vi.advanceTimersByTime(10_000));
  expect(onStart).toHaveBeenCalledOnce();
});

test('a tap on Start counts as well', () => {
  const box = render(<Box />);
  expect(start().disabled).toBe(false);
  fireEvent.click(start());
  box.rerender(<Box canStart checking={false} />);
  expect(onStart).toHaveBeenCalledOnce();
});

test('after a second the box says that it waits, and offers Cancel', () => {
  const box = render(<Box />);
  field().focus();
  enter();
  act(() => vi.advanceTimersByTime(900));
  expect(screen.queryByText(WAITS)).toBeNull();
  act(() => vi.advanceTimersByTime(100));
  expect(screen.getByText(WAITS)).toBeTruthy();
  expect(start().textContent).toBe('Start');
  expect(start().disabled).toBe(true);
  // Nothing was typed since: the person can go on in the box they see.
  expect(document.activeElement).toBe(field());
  act(() => vi.advanceTimersByTime(9 * MINUTE));
  expect(onStart).not.toHaveBeenCalled();
  box.rerender(<Box canStart checking={false} />);
  expect(onStart).toHaveBeenCalledOnce();
  expect(screen.queryByText(WAITS)).toBeNull();
});

test('Cancel ends the wait and keeps the message', () => {
  const box = render(<Box />);
  enter();
  act(() => vi.advanceTimersByTime(1_000));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByText(WAITS)).toBeNull();
  expect(field().value).toBe('List the free berths');
  expect(document.activeElement).toBe(field());
  box.rerender(<Box canStart checking={false} />);
  expect(onStart).not.toHaveBeenCalled();
});

test('what is typed in the first second stands behind the message, which then waits for nobody', () => {
  const box = render(<Box />);
  field().focus();
  enter();
  const held = document.activeElement as HTMLTextAreaElement;
  expect(held.getAttribute('aria-label')).toBe('Next message');
  held.value = ' and the prices';
  act(() => vi.advanceTimersByTime(1_000));
  expect(field().value).toBe('List the free berths\nand the prices');
  expect(document.activeElement).toBe(field());
  expect(screen.queryByText(WAITS)).toBeNull();
  box.rerender(<Box canStart checking={false} />);
  expect(onStart).not.toHaveBeenCalled();
});

test('a failed look in between is no answer', () => {
  const box = render(<Box />);
  enter();
  act(() => vi.advanceTimersByTime(1_000));
  box.rerender(<Box checking={false} />);
  act(() => vi.advanceTimersByTime(900));
  box.rerender(<Box />);
  act(() => vi.advanceTimersByTime(5_000));
  expect(screen.getByText(WAITS)).toBeTruthy();
  box.rerender(<Box canStart checking={false} />);
  expect(onStart).toHaveBeenCalledOnce();
});

test.each([
  [
    'the Agent',
    () =>
      fireEvent.click(
        screen
          .getByRole('group', { name: 'Chat setup' })
          .querySelector('button') as HTMLButtonElement,
      ),
  ],
  [
    'a file',
    () =>
      fireEvent.paste(field(), {
        clipboardData: {
          files: [new File(['a'], 'a.txt', { type: 'text/plain' })],
          items: [],
        },
      }),
  ],
])('touching %s takes the early Start back', (_choice, touch) => {
  const files = { list: [], onAdd: vi.fn(), onRemove: vi.fn() };
  const box = render(<Box files={files} />);
  enter();
  act(() => vi.advanceTimersByTime(1_000));
  touch();
  expect(screen.queryByText(WAITS)).toBeNull();
  box.rerender(<Box files={files} canStart checking={false} />);
  expect(onStart).not.toHaveBeenCalled();
});

test('if it turns out that it cannot start, the box says so and keeps every word', () => {
  const box = render(<Box />);
  field().focus();
  enter();
  (document.activeElement as HTMLTextAreaElement).value = 'and the prices';
  box.rerender(<Box checking={false} />);
  act(() => vi.advanceTimersByTime(1_000));
  act(() => vi.advanceTimersByTime(500));
  expect(onStart).not.toHaveBeenCalled();
  expect(screen.getByText(/can’t start with the current choices/)).toBeTruthy();
  expect(field().value).toBe('List the free berths\nand the prices');
  expect(document.activeElement).toBe(field());
  // Ready later on: nothing starts by itself any more, and the line goes.
  box.rerender(<Box canStart checking={false} />);
  expect(onStart).not.toHaveBeenCalled();
  expect(screen.queryByText(/can’t start with/)).toBeNull();
});

test('a reason that is shown already is not said twice', () => {
  const box = render(<Box />);
  enter();
  box.rerender(
    <Box checking={false} startUnavailableReason="Choose a folder first." />,
  );
  act(() => vi.advanceTimersByTime(2_000));
  expect(screen.getByText('Choose a folder first.')).toBeTruthy();
  expect(screen.queryByText(/current choices/)).toBeNull();
});

test.each([
  [
    'the timer',
    (box: ReturnType<typeof render>) => {
      act(() => vi.advanceTimersByTime(10 * MINUTE));
      return box;
    },
  ],
  // Asleep: no timer ran, and Station is ready the moment the phone wakes.
  [
    'the clock after a sleep',
    (box: ReturnType<typeof render>) => {
      vi.setSystemTime(Date.now() + 11 * MINUTE);
      return box;
    },
  ],
])('ten minutes are the limit, by %s', (_by, pass) => {
  const box = render(<Box />);
  enter();
  pass(box);
  box.rerender(<Box canStart checking={false} />);
  expect(onStart).not.toHaveBeenCalled();
  expect(screen.getByText('Not started. Your message is kept.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Start now' }));
  expect(onStart).toHaveBeenCalledOnce();
  expect(screen.queryByText(/^Not started/)).toBeNull();
});

test('changing the message takes the early Enter back', () => {
  const box = render(<Box />);
  enter();
  fireEvent.change(field(), { target: { value: 'Something else' } });
  box.rerender(<Box canStart checking={false} />);
  expect(onStart).not.toHaveBeenCalled();
});

test('without a message, or when Station already knows it cannot, Enter does nothing', () => {
  const box = render(<Box text="  " />);
  enter();
  expect(start().disabled).toBe(true);
  box.rerender(<Box text="  " canStart checking={false} />);
  expect(onStart).not.toHaveBeenCalled();
  box.unmount();
  render(<Box checking={false} />);
  enter();
  expect(start().disabled).toBe(true);
  expect(onStart).not.toHaveBeenCalled();
});

test('before Start now, the box names the permission it would start with', () => {
  const agent = {
    status: 'ready',
    agent: { slug: 'station', name: 'Station' },
    needsSetup: false,
    approvalPick: 'never',
  } as unknown as Props['agent'];
  const box = render(<Box agent={agent} kept={{ ended: 'closed' }} />);
  act(() => vi.advanceTimersByTime(10));
  expect(screen.getByText('Permissions: Full access')).toBeTruthy();
  // No longer allowed here: the usual approvals, and it says so.
  box.rerender(<Box kept={{ ended: 'closed', loweredFrom: 'never' }} />);
  act(() => vi.advanceTimersByTime(10));
  expect(
    screen.getByText(
      'Full access isn’t allowed here any more. The usual approvals apply.',
    ),
  ).toBeTruthy();
});

const BOUND = {
  stationKey: 'here',
  station: 'current',
  connectionId: 'claude',
  agentSlug: 'claude',
  account: 'default' as const,
};
test.each<
  [string, (box: ReturnType<typeof render>, props: Partial<Props>) => void]
>([
  [
    'started',
    (box, props) => box.rerender(<Box {...props} canStart checking={false} />),
  ],
  [
    'cannot',
    (box, props) => {
      box.rerender(<Box {...props} checking={false} />);
      act(() => vi.advanceTimersByTime(1_000));
    },
  ],
  [
    'cannot',
    (box, props) => {
      onStart.mockReturnValue(false);
      box.rerender(<Box {...props} canStart checking={false} />);
    },
  ],
  [
    'asked',
    (box, props) => {
      onStart.mockReturnValue('asked');
      box.rerender(<Box {...props} canStart checking={false} />);
    },
  ],
  ['changed', () => fireEvent.change(field(), { target: { value: 'Other' } })],
  [
    'cancelled',
    () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })),
  ],
  ['late', () => act(() => vi.advanceTimersByTime(10 * MINUTE))],
  [
    'closed',
    (box, props) => box.rerender(<Box {...props} kept={{ ended: 'closed' }} />),
  ],
])('a kept press that ends says how, once: %s', (how, finish) => {
  const onKeptEnd = vi.fn();
  const props = { onKeptEnd };
  const box = render(<Box {...props} />);
  enter();
  act(() => vi.advanceTimersByTime(1_000));
  finish(box, props);
  act(() => vi.advanceTimersByTime(MINUTE));
  expect(onKeptEnd.mock.calls).toEqual([[how]]);
  box.unmount();
  expect(onKeptEnd).toHaveBeenCalledOnce();
});

test('a press that is bound to a sign-in ends with its page, any other goes on', () => {
  const onKeptEnd = vi.fn();
  const since = Date.now();
  const loose = render(<Box onKeptEnd={onKeptEnd} kept={{ since }} />);
  loose.unmount();
  expect(onKeptEnd).not.toHaveBeenCalled();
  const bound = render(
    <Box onKeptEnd={onKeptEnd} kept={{ since, bound: BOUND }} />,
  );
  bound.unmount();
  expect(onKeptEnd.mock.calls).toEqual([['left']]);
});

test('during a sign-in the clock stands still and nothing starts or is said; then what it was bound to goes along', () => {
  const onKeptEnd = vi.fn();
  const props = { onKeptEnd, kept: { since: Date.now(), bound: BOUND } };
  const box = render(<Box {...props} signingIn />);
  act(() => vi.advanceTimersByTime(11 * MINUTE));
  box.rerender(<Box {...props} signingIn canStart checking={false} />);
  act(() => vi.advanceTimersByTime(MINUTE));
  expect(screen.queryByText(WAITS)).toBeNull();
  expect(onStart).not.toHaveBeenCalled();
  expect(onKeptEnd).not.toHaveBeenCalled();
  box.rerender(<Box {...props} />);
  // The ten minutes begin here.
  act(() => vi.advanceTimersByTime(9 * MINUTE));
  expect(screen.getByText(WAITS)).toBeTruthy();
  box.rerender(<Box {...props} canStart checking={false} />);
  expect(onStart).toHaveBeenCalledOnce();
  expect(onStart.mock.calls[0][1]).toEqual({
    waitedMs: 9 * MINUTE,
    bound: BOUND,
  });
  expect(onKeptEnd.mock.calls).toEqual([['started']]);
});
