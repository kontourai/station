import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { StationRuntime } from '../station-runtime.js';

const read = vi.fn<() => Promise<string | undefined>>();

vi.mock('../device-owner-migration.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../device-owner-migration.js')>()),
  readHostTailnetLogin: () => read(),
}));

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  read.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
});

async function start(login?: string, wanted = true) {
  const pairing = {
    loginsHere: () => (wanted ? ['me@example.test'] : []),
    deviceOwnersDecided: () => true,
    ownLogin: () => login,
    ownLoginRead: (value: string) => {
      login = value;
    },
    ownLoginWanted: vi.fn(() => wanted && login === undefined),
    noteForgottenDevices: () => {},
  };
  const runtime: {
    reconcileDeviceOwners(): Promise<void>;
    readOwnLogin(): Promise<void>;
    timers: NodeJS.Timeout[];
  } = Object.create(StationRuntime.prototype);
  Object.assign(runtime, {
    environmentSecurityService: { devicePairing: pairing },
    stationPeopleSources: () => ({ recordedLogins: () => [] }),
    timers: [],
  });
  await runtime.reconcileDeviceOwners();
  return { runtime, pairing };
}

test('startup gets an answer on the third try and stops asking', async () => {
  read
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce('me@example.test');
  const { pairing } = await start();
  expect(read).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(6_000);
  expect(pairing.ownLogin()).toBe('me@example.test');
  expect(read).toHaveBeenCalledTimes(3);
  pairing.ownLoginWanted.mockClear();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(pairing.ownLoginWanted.mock.calls.length).toBeLessThanOrEqual(2);
  expect(read).toHaveBeenCalledTimes(3);
});

test('timer and route share a slow read, then find a login available at second eight', async () => {
  read
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) =>
          setTimeout(resolve, 4_500, undefined),
        ),
    )
    .mockImplementation(async () =>
      Date.now() >= 8_000 ? 'me@example.test' : undefined,
    );
  const { runtime, pairing } = await start();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(read).toHaveBeenCalledTimes(2);
  const route = runtime.readOwnLogin();
  await vi.advanceTimersByTimeAsync(4_500);
  expect(read).toHaveBeenCalledTimes(2);
  await route;
  await vi.advanceTimersByTimeAsync(1_500);
  expect(pairing.ownLogin()).toBe('me@example.test');
  expect(read).toHaveBeenCalledTimes(3);
});

test('after one minute retries are a minute apart and route reads pause for ten seconds', async () => {
  const { runtime } = await start();
  await vi.advanceTimersByTimeAsync(60_000);
  const attempts = read.mock.calls.length;
  expect(attempts).toBeGreaterThanOrEqual(21);
  await vi.advanceTimersByTimeAsync(9_999);
  await runtime.readOwnLogin();
  expect(read).toHaveBeenCalledTimes(attempts);
  await vi.advanceTimersByTimeAsync(1);
  await runtime.readOwnLogin();
  expect(read).toHaveBeenCalledTimes(attempts + 1);
  await vi.advanceTimersByTimeAsync(49_999);
  expect(read).toHaveBeenCalledTimes(attempts + 1);
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(attempts + 2);
  for (const timer of runtime.timers) clearInterval(timer);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(attempts + 2);
});

test('a home with a recorded login skips fast polling on restart', async () => {
  const { pairing } = await start('me@example.test');
  await vi.advanceTimersByTimeAsync(59_999);
  expect(pairing.ownLoginWanted).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

test('no login is requested without demand', async () => {
  await start(undefined, false);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(read).not.toHaveBeenCalled();
});
