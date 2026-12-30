/** @vitest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { OutboundStationIdentity } from '../../../lib/outboundQueue';
import type { UnsentMessage } from '../../notifications/unsent-messages';
import { UnsentRow } from '../UnsentRow';

const dispatch = vi.hoisted(() => ({
  retry: vi.fn(),
  sendHeld: vi.fn(),
  discard: vi.fn(),
}));
vi.mock('../../../lib/outboundQueue', () => ({ outboundDispatch: dispatch }));

const station = { apiBase: 'https://station.test' } as OutboundStationIdentity;
const message = (over: Partial<UnsentMessage> = {}): UnsentMessage => ({
  id: 'm1',
  sessionId: 'bread',
  conversationId: 'c1',
  text: 'Forty rolls please',
  why: 'Not sent · only on this device',
  at: 1_800_000_000_000,
  send: 'retry',
  ...over,
});
const names = () =>
  screen.getAllByRole('button').map((button) => button.textContent);

beforeEach(() => {
  for (const call of Object.values(dispatch))
    call.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

test('its answers stand on the row in the order agreed for every unsent message', () => {
  render(<UnsentRow message={message()} station={station} />);
  expect(names().slice(1)).toEqual(['Send now', 'Discard', 'Open chat']);
  // Only these words are the sign; the reason beside them is quiet.
  expect(screen.getByText('Not sent').className).toBe('need-row__unsent');
  expect(screen.getByRole('status').textContent).toBe(
    'Not sent · only on this device',
  );
});

test.each([
  ['retry', 'retry'],
  ['held', 'sendHeld'],
] as const)(
  'Send now sends a %s message with its own key',
  async (send, call) => {
    render(<UnsentRow message={message({ send })} station={station} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Send now: Forty rolls please' }),
    );
    await waitFor(() =>
      expect(dispatch[call]).toHaveBeenCalledExactlyOnceWith(
        'm1',
        station,
        'c1',
      ),
    );
    expect(dispatch.discard).not.toHaveBeenCalled();
  },
);

test('Discard throws it away, and a second press meanwhile does nothing', async () => {
  let done = () => {};
  dispatch.discard.mockReturnValue(
    new Promise<void>((resolve) => {
      done = resolve;
    }),
  );
  render(<UnsentRow message={message()} station={station} />);
  const discard = screen.getByRole('button', {
    name: 'Discard: Forty rolls please',
  });
  fireEvent.click(discard);
  await waitFor(() => expect(dispatch.discard).toHaveBeenCalledTimes(1));
  fireEvent.click(discard);
  fireEvent.click(
    screen.getByRole('button', { name: 'Send now: Forty rolls please' }),
  );
  done();
  await waitFor(() =>
    expect(
      (
        screen.getByRole('button', {
          name: 'Send now: Forty rolls please',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  expect(dispatch.discard).toHaveBeenCalledTimes(1);
  expect(dispatch.retry).not.toHaveBeenCalled();
});

test('a failed try still begins with what matters, and says why', async () => {
  dispatch.retry.mockRejectedValue(new TypeError('Failed to fetch'));
  dispatch.discard.mockRejectedValue(new Error('locked'));
  render(<UnsentRow message={message()} station={station} />);
  fireEvent.click(
    screen.getByRole('button', { name: 'Send now: Forty rolls please' }),
  );
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toBe(
      'Not sent · Station couldn’t be reached',
    ),
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Discard: Forty rolls please' }),
  );
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toBe(
      'Not sent · it couldn’t be discarded',
    ),
  );
});

test('where sending can’t help, or its Station isn’t the one shown, it isn’t offered', () => {
  const { rerender } = render(
    <UnsentRow
      message={message({
        send: undefined,
        why: 'Not sent · choose a provider in the chat first',
      })}
      station={station}
    />,
  );
  expect(names().slice(1)).toEqual(['Open chat', 'Discard']);
  rerender(<UnsentRow message={message()} />);
  expect(names().slice(1)).toEqual(['Open chat']);
});
