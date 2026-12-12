/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  ConversationOpenRecoveryNotice,
  type ConversationOpenRecoveryNoticeProps,
} from '../ConversationOpenRecoveryNotice';

afterEach(cleanup);

function renderNotice(state: ConversationOpenRecoveryNoticeProps['state']) {
  render(
    <ConversationOpenRecoveryNotice
      title="Cool chat"
      state={state}
      onRetry={() => {}}
    />,
  );
  return screen.getByRole('status').textContent ?? '';
}

// #2424: "read-only" is a verdict. Only a Session that is gone, or one the
// server resolved and refused, may be called read-only; a failed or unresolved
// open read is a failed check and must say so, with its Retry.
describe('ConversationOpenRecoveryNotice verdicts (#2424)', () => {
  // `resolved` reaches the notice only as a resolution that refused
  // continuation.
  test.each(['missing-session', 'resolved', 'fork-ready'] as const)(
    '%s is a verdict and says read-only',
    (state) => {
      expect(renderNotice(state)).toContain('This chat is read-only.');
    },
  );

  test.each([
    // The picker path passes its recovery status through unmapped: `error`
    // is a failed resolution request, `unavailable` a server that could not
    // resolve it.
    'error',
    'unavailable',
    // The open chat's own point-read failed.
    'unverified',
    undefined,
  ] as const)('%s is a failed check and never claims read-only', (state) => {
    const text = renderNotice(state);
    expect(text).not.toContain('read-only');
    expect(text).toContain("Couldn't check this chat.");
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

// Owner direction: never offer an action the caller cannot take, and never
// point at one that is not on screen.
test('a notice with no Retry does not tell the reader to retry', () => {
  render(
    <ConversationOpenRecoveryNotice title="New chat" state="unverified" />,
  );
  const notice = screen.getByRole('status');
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  expect(notice.textContent).not.toContain('Retry');
  expect(notice.textContent).toContain('Sending is paused.');
});

test('a disconnected engine offers handoff while keeping the chat read-only', () => {
  const onContinue = vi.fn();
  render(
    <ConversationOpenRecoveryNotice
      title="Existing chat"
      state="engine-disconnected"
      onContinue={onContinue}
    />,
  );
  expect(screen.getByRole('status').textContent).toContain(
    'This chat is read-only.',
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Continue with another agent' }),
  );
  expect(onContinue).toHaveBeenCalledOnce();
});

test('a failed check offers Retry first and keeps starting over separate', () => {
  const retry = vi.fn();
  const start = vi.fn();
  render(
    <ConversationOpenRecoveryNotice
      state="unverified"
      title="Notes"
      onRetry={retry}
      onStartNew={start}
    />,
  );
  const [first, second] = screen.getAllByRole('button');
  expect(first?.textContent).toBe('Retry');
  expect(first?.classList.contains('button--primary')).toBe(true);
  fireEvent.click(first!);
  expect(retry).toHaveBeenCalledOnce();
  expect(start).not.toHaveBeenCalled();
  fireEvent.click(second!);
  expect(start).toHaveBeenCalledOnce();
});
