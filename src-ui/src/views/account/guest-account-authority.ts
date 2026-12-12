import { StationHttpError } from '@kontourai/station-sdk';
import { getAccountSession } from '@kontourai/station-sdk/account-authentication';

export class GuestApprovalRequired extends Error {}
export class GuestAccountRequired extends Error {}
export class GuestAccountUnavailable extends Error {}

// The Brief, history and reply controls often need the same check together.
// Seal the group before starting the read. A later check (especially after a
// response) must never join an in-flight request or reuse a previous result.
const queued = new Map<
  string,
  {
    read: ReturnType<typeof getAccountSession>;
    controller: AbortController;
    waiting: number;
  }
>();

async function freshAccount(
  apiBase: string,
  principalId: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const key = JSON.stringify([apiBase, principalId]);
  let batch = queued.get(key);
  if (!batch) {
    const controller = new AbortController();
    const read = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      queued.delete(key);
      return getAccountSession(apiBase, { signal: controller.signal });
    });
    batch = { read, controller, waiting: 0 };
    queued.set(key, batch);
  }
  const group = batch;
  group.waiting++;
  function cancel() {
    if (--group.waiting === 0) {
      if (queued.get(key) === group) queued.delete(key);
      group.controller.abort();
    }
  }
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const session = await group.read;
    signal.throwIfAborted();
    return session;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export async function requireGuestAccount(
  apiBase: string,
  principalId: string,
  signal: AbortSignal,
) {
  try {
    const account = await freshAccount(apiBase, principalId, signal);
    if (!account || account.principal.id !== principalId)
      throw new GuestAccountRequired();
  } catch (cause) {
    if (
      cause instanceof GuestAccountRequired ||
      (cause instanceof DOMException && cause.name === 'AbortError')
    )
      throw cause;
    throw new GuestAccountUnavailable();
  }
}

export async function classifyGuestReadFailure(
  cause: unknown,
  apiBase: string,
  principalId: string,
  signal: AbortSignal,
): Promise<never> {
  if (!(cause instanceof StationHttpError) || cause.status !== 401) throw cause;
  try {
    const account = await getAccountSession(apiBase, { signal });
    if (!account || account.principal.id !== principalId)
      throw new GuestAccountRequired();
    throw new GuestApprovalRequired();
  } catch (accountFailure) {
    if (
      accountFailure instanceof GuestAccountRequired ||
      accountFailure instanceof GuestApprovalRequired ||
      (accountFailure instanceof DOMException &&
        accountFailure.name === 'AbortError')
    )
      throw accountFailure;
    throw new GuestAccountUnavailable();
  }
}
