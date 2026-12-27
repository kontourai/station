import { afterEach, expect, test, vi } from 'vitest';
import {
  GuestAccountRequired,
  GuestAccountUnavailable,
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

const unavailable = () =>
  Response.json(
    { error: { code: 'authentication_unavailable' } },
    { status: 503 },
  );

test('waits for a Station too busy to check, asking less and less often', async () => {
  vi.useFakeTimers();
  try {
    let busy = true;
    const read = vi.fn(async () => (busy ? unavailable() : session()));
    vi.stubGlobal('fetch', read);
    const settled = vi.fn();
    const check = requireGuestAccount(
      station,
      guest,
      new AbortController().signal,
    ).then(settled);
    // At once, then after 1, 2, 4 and 8 seconds more.
    await vi.advanceTimersByTimeAsync(16_000);
    expect(read).toHaveBeenCalledTimes(5);
    expect(settled).not.toHaveBeenCalled();
    busy = false;
    await vi.advanceTimersByTimeAsync(16_000);
    await check;
    expect(read).toHaveBeenCalledTimes(6);
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  [
    'a refusal',
    () => new Response(null, { status: 401 }),
    GuestAccountRequired,
  ],
  [
    'another failure',
    () => Response.json({ error: 'broken' }, { status: 500 }),
    GuestAccountUnavailable,
  ],
])(
  '%s while waiting ends the wait at once',
  async (_name, answer, expected) => {
    vi.useFakeTimers();
    try {
      const read = vi.fn(async () => answer());
      read.mockImplementationOnce(async () => unavailable());
      vi.stubGlobal('fetch', read);
      const check = expect(
        requireGuestAccount(station, guest, new AbortController().signal),
      ).rejects.toBeInstanceOf(expected);
      await vi.advanceTimersByTimeAsync(1_000);
      await check;
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  },
);

test('leaving the page stops the wait', async () => {
  vi.useFakeTimers();
  try {
    const read = vi.fn(async () => unavailable());
    vi.stubGlobal('fetch', read);
    const controller = new AbortController();
    const check = expect(
      requireGuestAccount(station, guest, controller.signal),
    ).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    await vi.advanceTimersByTimeAsync(60_000);
    await check;
    expect(read).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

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
