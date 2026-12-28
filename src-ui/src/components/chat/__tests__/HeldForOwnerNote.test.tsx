/**
 * @vitest-environment jsdom
 */

import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const viewer = vi.hoisted(() => ({
  owner: true,
  narrowed: false,
  navigation: true,
  navigate: vi.fn(),
  /** What Needs you holds; `undefined` while it is still being read. */
  attention: [{ kind: 'device-owner' }] as { kind: string }[] | undefined,
}));
vi.mock('../../../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({
    observation: viewer.owner
      ? {
          principal: { kind: 'human', id: 'human:local:operator' },
          grant: { kind: 'operator' },
        }
      : {
          principal: { kind: 'human', id: 'human:tailscale-serve:bob' },
          grant: { kind: 'person' },
        },
  }),
}));
vi.mock('../../../hooks/useOperatorNarrowedByDevice', async (original) => ({
  ...(await original<object>()),
  useOperatorNarrowedByDevice: () => viewer.narrowed,
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigationOptional: () =>
    viewer.navigation ? { navigate: viewer.navigate } : null,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useAttentionQuery: () =>
    viewer.attention
      ? { isSuccess: true, data: { items: viewer.attention } }
      : { isSuccess: false, data: undefined },
}));

import { HeldForOwnerNote } from '../HeldForOwnerNote';

const entry = (
  over: Partial<ConversationInboxEntry> = {},
): ConversationInboxEntry => ({
  conversationId: 'chat',
  kind: 'follow-up',
  state: 'queued',
  message: 'Please go on',
  createdAt: '2026-12-28T00:00:00.000Z',
  updatedAt: '2026-12-28T00:00:00.000Z',
  reasonCode: 'device_waiting',
  reason:
    'Waiting for the owner to answer about the device or token that queued this message.',
  ...over,
});
/** What the notice says; its button stands beside it. */
const line = () =>
  screen.queryByTestId('held-for-owner')
    ? screen.getByRole('status').textContent
    : undefined;
const tone = () =>
  document.querySelector('.attached-notice__strip')?.getAttribute('data-tone');
const button = () => screen.queryByRole('button', { name: 'See the question' });

beforeEach(() => {
  viewer.owner = true;
  viewer.narrowed = false;
  viewer.navigation = true;
  viewer.navigate.mockReset();
  viewer.attention = [{ kind: 'device-owner' }];
});

describe('the notice at messages that wait for the owner', () => {
  test('the owner reads that it waits for their answer, and opens Needs you in one press', () => {
    render(<HeldForOwnerNote entries={[entry()]} />);
    expect(line()).toBe('A message waits for your answer under Needs you.');
    expect(tone()).toBe('warning');
    fireEvent.click(button()!);
    expect(viewer.navigate).toHaveBeenCalledWith('/inbox');
  });

  test('several waiting messages are one notice, never one sentence each', () => {
    render(
      <HeldForOwnerNote
        entries={[
          entry(),
          entry({ message: 'Two' }),
          entry({ message: 'Three' }),
        ]}
      />,
    );
    expect(screen.getAllByTestId('held-for-owner')).toHaveLength(1);
    expect(line()).toBe('3 messages wait for your answer under Needs you.');
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  test('while Station doesn’t know its own sign-in, it says where an answer counts, with no button', () => {
    render(
      <HeldForOwnerNote
        entries={[entry({ reasonCode: 'own_login_waiting' })]}
      />,
    );
    expect(line()).toBe(
      'A message waits until Station knows whose it is.Station may settle it once Tailscale runs on its computer. Otherwise, answer on Station’s computer.',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('with no question under Needs you (a list of devices was lost) it says so, with nothing to press', () => {
    viewer.attention = [{ kind: 'automations-held' }];
    render(<HeldForOwnerNote entries={[entry()]} />);
    expect(line()).toBe(
      'A message waits, but Station can’t tell any more whose it is.',
    );
    expect(button()).toBeNull();
  });

  test('a waiting access token is a question too: its Keep sends the message', () => {
    viewer.attention = [{ kind: 'access-tokens-waiting' }];
    render(<HeldForOwnerNote entries={[entry()]} />);
    expect(line()).toBe('A message waits for your answer under Needs you.');
    expect(button()).toBeTruthy();
  });

  test('while Needs you is still being read, it points there as usual', () => {
    viewer.attention = undefined;
    render(<HeldForOwnerNote entries={[entry()]} />);
    expect(line()).toBe('A message waits for your answer under Needs you.');
  });

  test('somebody who is not the owner reads only that it waits, with no way to answer and no names', () => {
    viewer.owner = false;
    render(
      <HeldForOwnerNote
        entries={[entry(), entry({ reasonCode: 'own_login_waiting' })]}
      />,
    );
    expect(line()).toBe('2 messages wait for the Station owner’s answer.');
    expect(tone()).toBe('info');
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('the owner on a narrowed device reads where it can be answered', () => {
    viewer.narrowed = true;
    render(<HeldForOwnerNote entries={[entry()]} />);
    expect(line()).toBe(
      'A message waits. Answer this on the computer running Station, or on a device paired with standard access.',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('outside the app’s navigation it still says so, without a button', () => {
    viewer.navigation = false;
    render(<HeldForOwnerNote entries={[entry()]} />);
    expect(line()).toBe('A message waits for your answer under Needs you.');
    expect(button()).toBeNull();
  });

  test.each([
    [
      'refused',
      entry({ state: 'refused', reasonCode: 'device_not_permitted' }),
    ],
    [
      'stopped by the owner',
      entry({ state: 'refused', reasonCode: 'owner_stopped' }),
    ],
    [
      'waiting for the engine',
      entry({ reasonCode: undefined, reason: undefined }),
    ],
    ['sent', entry({ state: 'sent' })],
  ])('a message %s gets no such notice', (_, other) => {
    render(<HeldForOwnerNote entries={[other]} />);
    expect(line()).toBeUndefined();
  });
});
