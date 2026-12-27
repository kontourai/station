// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const account = vi.hoisted(() => ({
  getAccountAuthentication: vi.fn(),
  getAccountSession: vi.fn(),
}));
vi.mock('@kontourai/station-sdk/account-authentication', () => account);

import { InvitedSignIn } from '../InvitedSignIn';

const open = vi.fn();
const settled = () => new Promise((done) => setTimeout(done, 0));
beforeEach(() => {
  vi.clearAllMocks();
  account.getAccountAuthentication.mockResolvedValue({ version: 1 });
  account.getAccountSession.mockResolvedValue(null);
});
afterEach(cleanup);

test('somebody invited who is not signed in finds the way to their own page', async () => {
  render(<InvitedSignIn stay={false} open={open} />);
  const link = await screen.findByRole('link', { name: /Were you invited\?/ });
  expect(link.getAttribute('href')).toBe('/account');
  expect(
    screen.getByText('Sign in to see what was shared with you.'),
  ).toBeTruthy();
  await settled();
  expect(open).not.toHaveBeenCalled();
});

test('somebody signed in goes to their own page from any address', async () => {
  account.getAccountSession.mockResolvedValue({ principal: { id: 'casey' } });
  render(<InvitedSignIn stay={false} open={open} />);
  await waitFor(() => expect(open).toHaveBeenCalledOnce());
});

test('a page that explains a sign-in link stays', async () => {
  account.getAccountSession.mockResolvedValue({ principal: { id: 'casey' } });
  render(<InvitedSignIn stay open={open} />);
  await screen.findByRole('link', { name: /Were you invited\?/ });
  await settled();
  expect(open).not.toHaveBeenCalled();
});

test('a page left before the answer sends nobody anywhere', async () => {
  let answer = (_: unknown) => {};
  account.getAccountSession.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  const { unmount } = render(<InvitedSignIn stay={false} open={open} />);
  await waitFor(() => expect(account.getAccountSession).toHaveBeenCalled());
  unmount();
  answer({ principal: { id: 'casey' } });
  await settled();
  expect(open).not.toHaveBeenCalled();
});

test('a Station without accounts shows nothing', async () => {
  account.getAccountAuthentication.mockRejectedValue(new Error('501'));
  const { container } = render(<InvitedSignIn stay={false} open={open} />);
  await settled();
  expect(container.textContent).toBe('');
  expect(account.getAccountSession).not.toHaveBeenCalled();
});
