// @vitest-environment jsdom

/**
 * The one Stop control: a turn stops at once through the composer's round
 * button; a task stop always confirms first, whichever button carries it.
 * `iconLabel` gives a row the round button under its own name.
 */

import { ChatHttpError } from '@kontourai/station-sdk/client';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ConversationStopControl } from '../ConversationStopControl';

afterEach(cleanup);

test('iconLabel renders the composer’s round stop button under that name', () => {
  const onCancel = vi.fn();
  render(
    <ConversationStopControl
      iconLabel="Stop Survey the repo"
      onCancel={onCancel}
    />,
  );
  const button = screen.getByRole('button', { name: 'Stop Survey the repo' });
  expect(button.classList.contains('chat-input__stop-btn')).toBe(true);
  expect(button.title).toBe('Stop Survey the repo');
  expect(button.textContent).toBe('');
  // A turn stop needs no confirmation.
  fireEvent.click(button);
  expect(onCancel).toHaveBeenCalledOnce();
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

test('without iconLabel a turn keeps the composer’s own name', () => {
  render(<ConversationStopControl onCancel={vi.fn()} />);
  expect(
    screen
      .getByRole('button', { name: 'Stop the current turn' })
      .classList.contains('chat-input__stop-btn'),
  ).toBe(true);
});

test('a task stop behind the round button confirms before it calls onCancel', async () => {
  const onCancel = vi.fn().mockResolvedValue(undefined);
  render(
    <ConversationStopControl
      intent={{ kind: 'task', name: 'Nightly audit' }}
      iconLabel="Stop Nightly audit"
      onCancel={onCancel}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Stop Nightly audit' }));
  const confirm = screen.getByRole('alertdialog');
  expect(confirm.textContent).toContain(
    'Stop “Nightly audit” and its delegated work?',
  );
  expect(onCancel).not.toHaveBeenCalled();
  fireEvent.click(within(confirm).getByRole('button', { name: 'Stop' }));
  expect(onCancel).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
});

test('a task stop that is cancelled at the confirmation never calls onCancel', () => {
  const onCancel = vi.fn();
  render(
    <ConversationStopControl
      intent={{ kind: 'task', name: 'Nightly audit' }}
      iconLabel="Stop Nightly audit"
      onCancel={onCancel}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Stop Nightly audit' }));
  fireEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Cancel',
    }),
  );
  expect(onCancel).not.toHaveBeenCalled();
});

test('a disabled round stop neither confirms nor stops', () => {
  const onCancel = vi.fn();
  render(
    <ConversationStopControl
      intent={{ kind: 'task', name: 'Nightly audit' }}
      iconLabel="Open on Receiver to stop this work"
      disabled
      onCancel={onCancel}
    />,
  );
  const button = screen.getByRole('button', {
    name: 'Open on Receiver to stop this work',
  }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(onCancel).not.toHaveBeenCalled();
});

test('a pending stop says it is waiting, in place of the row’s name', () => {
  render(
    <ConversationStopControl
      iconLabel="Stop Survey the repo"
      stopPending
      onCancel={vi.fn()}
    />,
  );
  const button = screen.getByRole('button', {
    name: 'Stop requested — waiting for the engine',
  });
  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(
    screen.queryByRole('button', { name: 'Stop Survey the repo' }),
  ).toBeNull();
});

test('keyboard focus stays on Stop while it stops, then goes to the message box', async () => {
  let finish = () => {};
  const onCancel = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const composer = (stop: boolean) => (
    <div className="chat-input">
      <textarea aria-label="Message" />
      {stop && <ConversationStopControl onCancel={onCancel} />}
    </div>
  );
  const view = render(composer(true));
  const button = screen.getByRole('button', { name: 'Stop the current turn' });
  button.focus();
  fireEvent.click(button);
  expect(button.getAttribute('aria-disabled')).toBe('true');
  expect((button as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(button);
  expect(onCancel).toHaveBeenCalledOnce();
  finish();
  view.rerender(composer(false));
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByLabelText('Message')),
  );
});

test('a refused stop says Station refused to stop it, not that a message was refused', async () => {
  const refused = () => Promise.reject(new ChatHttpError(403, 'forbidden'));
  render(<ConversationStopControl onCancel={refused} />);
  fireEvent.click(
    screen.getByRole('button', { name: 'Stop the current turn' }),
  );
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Station refused to stop the turn.',
  );
  cleanup();
  render(
    <ConversationStopControl
      intent={{ kind: 'task', name: 'Nightly audit' }}
      onCancel={refused}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  fireEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Stop',
    }),
  );
  await within(screen.getByRole('alertdialog')).findByText(
    'Station refused to stop the task.',
  );
  expect(screen.queryByText(/accept this message/)).toBeNull();
});
