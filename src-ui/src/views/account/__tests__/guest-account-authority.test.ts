import { afterEach, expect, test, vi } from 'vitest';
import {
  GuestAccountRequired,
  requireGuestAccount,
} from '../guest-account-authority';

const station = 'https://station.example.test';
const guest = `human:deployment:${'a'.repeat(64)}`;
const other = `human:deployment:${'b'.repeat(64)}`;
const session = () =>
  Response.json({
    data: {
      principal: { id: guest, kind: 'human', display: 'Guest' },
      issuer: 'station:test',
      expiresAt: '2099-01-01T00:00:00.000Z',
      contacts: [],
    },
  });

afterEach(() => vi.unstubAllGlobals());

test('only checks queued for the same account and Station share a request', async () => {
  const read = vi.fn(async () => session());
  vi.stubGlobal('fetch', read);
  const { signal } = new AbortController();
  await Promise.all([
    requireGuestAccount(station, guest, signal),
    requireGuestAccount(station, guest, signal),
    requireGuestAccount('https://second.example.test', guest, signal),
    expect(requireGuestAccount(station, other, signal)).rejects.toBeInstanceOf(
      GuestAccountRequired,
    ),
  ]);
  expect(read).toHaveBeenCalledTimes(3);
});

test('a check started during a pending request sees the new sign-out', async () => {
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const read = vi.fn(async () => new Response(null, { status: 401 }));
  read.mockImplementationOnce(() => pending);
  vi.stubGlobal('fetch', read);
  const { signal } = new AbortController();
  const first = requireGuestAccount(station, guest, signal);
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  const next = requireGuestAccount(station, guest, signal);
  finish(session());
  await expect(next).rejects.toBeInstanceOf(GuestAccountRequired);
  await first;
});

test('cancelling one reader leaves its sibling active and does not authorize the cancelled read', async () => {
  const read = vi.fn(async () => session());
  vi.stubGlobal('fetch', read);
  const controller = new AbortController();
  const cancelled = requireGuestAccount(station, guest, controller.signal);
  const active = requireGuestAccount(
    station,
    guest,
    new AbortController().signal,
  );
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  await active;
  expect(read).toHaveBeenCalledOnce();
});
