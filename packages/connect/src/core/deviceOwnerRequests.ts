/**
 * The owner's answers about devices and Tailscale sign-ins, as requests.
 * Kept free of React so that the Station's own tests can send them through
 * the real client.
 */

import type {
  LoginUse,
  PairedDevice,
} from '@kontourai/station-contracts/environment-security';

export type OwnerDecision = 'mine' | 'keep';

type Send = (path: string, init: RequestInit) => Promise<Response>;

export function answerSignIn(
  request: Send,
  login: string,
  decision: OwnerDecision,
) {
  return request('/api/pairing/logins/owner', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login, decision }),
  });
}

/** Takes the name of an answered sign-in, which nothing uses any more, out. */
export function removeSignInName(request: Send, login: string) {
  return request('/api/pairing/logins/remove', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login }),
  });
}

/** What still stands under a sign-in, in a few words; `undefined`: nothing. */
export function stillUsedBy(use: LoginUse): string | undefined {
  const some = (count: number | undefined, one: string, many: string) =>
    count ? [count === 1 ? one : `${count} ${many}`] : [];
  const parts = [
    ...some(use.devices, 'a device', 'devices'),
    ...some(use.chats, 'a chat', 'chats'),
    ...some(use.automations, 'an automation', 'automations'),
    ...some(use.tokens, 'an access token', 'access tokens'),
    ...(use.people ? ['a place under People'] : []),
  ];
  const last = parts.pop();
  if (!last) return undefined;
  return `Still used by ${parts.length > 0 ? `${parts.join(', ')} and ` : ''}${last}.`;
}

export function answerDeviceOwner(
  request: Send,
  deviceId: string,
  decision: OwnerDecision,
) {
  return request(`/api/pairing/devices/${deviceId}/owner`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision }),
  });
}

/**
 * What a connected device's row says while the owner hasn't answered for it: it
 * can open nothing of theirs until then, so it has no access yet.
 */
export function waitingForOwner(device: PairedDevice): string | undefined {
  if (device.revokedAt !== null || device.ownerConfirmation !== 'unconfirmed')
    return undefined;
  return device.viewerCanAnswerOwner === true
    ? 'Waiting for your answer'
    : 'Waiting for the owner’s answer';
}

/**
 * Whether the question on top is all there is to show of a device: it has no
 * access yet, and both answers stand there. One with a sign-in has no "Not
 * mine", so it stays listed, where it can be removed.
 */
export function shownAsQuestionOnly(device: PairedDevice): boolean {
  return (
    waitingForOwner(device) !== undefined &&
    device.viewerCanAnswerOwner === true &&
    device.principalBinding === undefined &&
    device.requester === undefined
  );
}

/**
 * Whether deleting this device's record asks whose it was: removed before the
 * owner answered, and without a sign-in that could still answer it later.
 */
export function asksWhoseBeforeDeleting(device: PairedDevice): boolean {
  return (
    device.viewerCanAnswerOwner === true &&
    device.revokedAt !== null &&
    device.ownerConfirmation === 'unconfirmed' &&
    device.principalBinding === undefined &&
    device.requester === undefined
  );
}

/** Deletes a removed device's record; the owner's "It was mine" goes first. */
export async function deleteDeviceRecord(
  request: Send,
  deviceId: string,
  wasMine = false,
) {
  if (wasMine) {
    const answered = await answerDeviceOwner(request, deviceId, 'mine');
    if (!answered.ok) return answered;
  }
  return request(`/api/pairing/devices/${deviceId}/record`, {
    method: 'DELETE',
  });
}

/** Ask once through the Station's throttled reader, using this viewer's credential. */
export async function checkStationLogin(
  request: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<string | null> {
  const response = await request('/api/pairing/devices?checkOwnLogin=1');
  if (!response.ok) throw new Error('Sign-in check unavailable');
  const { stationLogin } = (await response.json()) as {
    stationLogin?: unknown;
  };
  if (stationLogin !== null && typeof stationLogin !== 'string')
    throw new Error('Missing Station sign-in');
  return stationLogin;
}
