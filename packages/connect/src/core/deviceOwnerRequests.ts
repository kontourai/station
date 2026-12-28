/**
 * The owner's answers about devices and Tailscale sign-ins, as requests.
 * Kept free of React so that the Station's own tests can send them through
 * the real client.
 */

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
