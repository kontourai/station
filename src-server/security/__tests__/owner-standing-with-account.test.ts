import { afterEach, describe, expect, test } from 'vitest';
import { isOperatorInPersonNotAgent } from '../coding-authority.js';
import { isOperatorActingInPerson } from '../narrowed-operator-device.js';
import {
  bindRuntimeLocalOperator,
  installRequestAccountSignedIn,
  isBoundRuntimeOwner,
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../runtime-request-security.js';

/**
 * The owner's authority with an account signed in alongside: at the
 * computer it stays the owner's, on one of the owner's devices it does not,
 * because a device with an account sign-in is that account's person. The
 * answer lives in the function, so every check built on it agrees.
 */
const COMPUTER: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'test-only-home-credential',
  authority: 'device-credential',
  source: 'bearer',
  locality: 'home-possession',
};
const PHONE: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'test-only-owner-phone-credential',
  authority: 'device-credential',
  deviceId: 'owner-phone',
  deviceKind: 'device',
  source: 'bearer',
  standing: 'owner-device',
};

function request(principal: RuntimeAuthenticatedRequestPrincipal) {
  const raw = new Request('http://station.test/api/settings');
  setRuntimeAuthenticatedRequestPrincipal(raw, principal);
  bindRuntimeLocalOperator(raw);
  return raw;
}

describe('the owner’s authority with an account signed in alongside', () => {
  const signedIn = new WeakSet<Request>();
  installRequestAccountSignedIn((raw) => signedIn.has(raw));
  afterEach(() => installRequestAccountSignedIn((raw) => signedIn.has(raw)));

  test.each([
    ['the owner’s computer with an account', COMPUTER, true, true],
    ['the owner’s phone without one', PHONE, false, true],
    ['the owner’s phone with one', PHONE, true, false],
  ] as const)('%s', (_name, principal, withAccount, owner) => {
    const raw = request(principal);
    if (withAccount) signedIn.add(raw);
    expect(isBoundRuntimeOwner(raw)).toBe(owner);
    expect(isOperatorInPersonNotAgent(raw)).toBe(owner);
    expect(isOperatorActingInPerson(raw)).toBe(owner);
  });

  test('an answer that fails counts as signed in', () => {
    installRequestAccountSignedIn(() => {
      throw new Error('cannot tell');
    });
    expect(isBoundRuntimeOwner(request(PHONE))).toBe(false);
    expect(isBoundRuntimeOwner(request(COMPUTER))).toBe(true);
  });
});
