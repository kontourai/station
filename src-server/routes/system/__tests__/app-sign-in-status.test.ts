import type { AuthStatus } from '@kontourai/station-contracts/auth';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { IAuthProvider } from '../../../providers/provider-interfaces.js';
import { AppSignInStatus } from '../app-sign-in-status.js';

const signedIn: AuthStatus = {
  provider: 'acme',
  status: 'valid',
  expiresAt: null,
  message: 'OK',
};
const never = () => new Promise<never>(() => undefined);

let getStatus: ReturnType<typeof vi.fn<IAuthProvider['getStatus']>>;
let app: IAuthProvider;
let status: AppSignInStatus;

beforeEach(() => {
  vi.useFakeTimers();
  getStatus = vi.fn<IAuthProvider['getStatus']>();
  app = { getStatus, renew: never };
  status = new AppSignInStatus();
});
afterEach(() => vi.useRealTimers());

/** What a page is told that waits no longer than a second for it. */
const told = async (of = app) => {
  const read = status.read(of, () => 'Acme');
  await vi.advanceTimersByTimeAsync(1_000);
  return read;
};
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

test('an App that answers is passed on as it answered', async () => {
  getStatus.mockResolvedValue(signedIn);
  expect(await status.read(app, () => 'Acme')).toEqual(signedIn);
});

test('a silent App is being checked, then gives no answer, and is asked once at a time', async () => {
  getStatus.mockImplementation(never);
  expect(await told()).toEqual({
    provider: 'Acme',
    status: 'checking',
    expiresAt: null,
    message: '',
  });
  await told();
  expect(getStatus).toHaveBeenCalledTimes(1);
  await pass(8_000);
  expect(await told()).toMatchObject({ status: 'no-answer' });
  expect(getStatus).toHaveBeenCalledTimes(2);
});

test('it never repeats an earlier "signed in" while the App is silent', async () => {
  getStatus.mockResolvedValueOnce(signedIn).mockImplementation(never);
  await status.read(app, () => 'Acme');
  expect(await told()).toMatchObject({ status: 'checking' });
  await pass(9_000);
  expect(await told()).toMatchObject({ status: 'no-answer' });
});

test('it comes back by itself once the App answers', async () => {
  getStatus.mockImplementationOnce(never).mockResolvedValue(signedIn);
  await told();
  await pass(9_000);
  expect(await status.read(app, () => 'Acme')).toEqual(signedIn);
});

test('an App that fails has not said that anybody is signed out', async () => {
  getStatus.mockRejectedValue(new Error('down'));
  expect(await status.read(app, () => 'Acme')).toMatchObject({
    status: 'no-answer',
  });
});

test('another App does not inherit the silence of the one before', async () => {
  getStatus.mockImplementation(never);
  await told();
  await pass(9_000);
  expect(await told({ getStatus: never, renew: never })).toMatchObject({
    status: 'checking',
  });
});
