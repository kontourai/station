import { StationHttpError } from '@kontourai/station-sdk';
import { getAccountSession } from '@kontourai/station-sdk/account-authentication';

export class GuestApprovalRequired extends Error {}
export class GuestAccountRequired extends Error {}
export class GuestAccountUnavailable extends Error {}

// Chat, Brief and reply access start together. Only join checks queued
// before the request starts. A later account check, including the one
// after each protected read, must never reuse an earlier observation.
const queued = new Map<string, ReturnType<typeof queueCheck>>();

function queueCheck(key: string, apiBase: string) {
  const controller = new AbortController();
  const result = Promise.resolve().then(() => {
    queued.delete(key);
    if (!check.readers) return null;
    return getAccountSession(apiBase, { signal: controller.signal });
  });
  const check = { controller, result, readers: 0 };
  return check;
}

export async function requireGuestAccount(
  apiBase: string,
  principalId: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const key = JSON.stringify([apiBase, principalId]);
  let check = queued.get(key);
  if (!check) {
    check = queueCheck(key, apiBase);
    queued.set(key, check);
  }
  check.readers++;
  const cancel = () => {
    if (--check.readers === 0 && queued.get(key) !== check)
      check.controller.abort();
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const account = await check.result;
    signal.throwIfAborted();
    if (!account || account.principal.id !== principalId)
      throw new GuestAccountRequired();
  } catch (cause) {
    if (
      cause instanceof GuestAccountRequired ||
      (cause instanceof DOMException && cause.name === 'AbortError')
    )
      throw cause;
    throw new GuestAccountUnavailable();
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export async function classifyGuestReadFailure(
  cause: unknown,
  apiBase: string,
  principalId: string,
  signal: AbortSignal,
): Promise<never> {
  if (!(cause instanceof StationHttpError) || cause.status !== 401) throw cause;
  await requireGuestAccount(apiBase, principalId, signal);
  throw new GuestApprovalRequired();
}
