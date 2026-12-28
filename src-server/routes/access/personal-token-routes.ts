/**
 * #3557: a person's own personal access tokens. The caller must be a paired
 * device tied to a person or one of the operator's own with no account signed
 * in on it (never a token, the operator credential, the app on this computer,
 * another Station or a device nobody answered for): the
 * token acts as its owner, so it may carry no more than the calling device may
 * use right now, and a person's stays capped by their Station group for as long
 * as it lives. The operator manages anyone's tokens from the People routes
 * instead.
 */

import {
  isPairingScopeSubset,
  type PairedDevice,
} from '@kontourai/station-contracts/environment-security';
import {
  isPersonalTokenScope,
  MAX_PERSONAL_TOKEN_LIFETIME_MS,
} from '@kontourai/station-contracts/personal-tokens';
import { type Context, Hono } from 'hono';
import { requestMayBeAnAgent } from '../../security/coding-authority.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  requestAccountSignedIn,
} from '../../security/runtime-request-security.js';
import { principalForDeviceBinding } from '../../services/access/device-binding-principal.js';
import { PersonalTokenUnavailableError } from '../../services/access/personal-token-store.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import {
  DevicePairingError,
  type DevicePairingService,
} from '../../services/ssh/device-pairing-service.js';

const DAY_MS = 24 * 60 * 60 * 1000;

type TokenPairing = Pick<
  DevicePairingService,
  | 'identifyDevice'
  | 'deviceOwner'
  | 'deviceLocality'
  | 'effectiveScope'
  | 'mintPersonalToken'
  | 'listPersonalTokens'
  | 'revokePersonalToken'
>;

/** `expiresInDays` from a request body: none, or 1..365 whole days. */
export function parseTokenExpiry(
  value: unknown,
  now: number,
): number | null | 'invalid' {
  if (value === undefined || value === null) return null;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value * DAY_MS > MAX_PERSONAL_TOKEN_LIFETIME_MS
  )
    return 'invalid';
  return now + value * DAY_MS;
}

export function createPersonalTokenRoutes(
  pairing: TokenPairing,
  now: () => number = Date.now,
) {
  const app = new Hono();

  /** The calling device and whose it is, or why it may not manage tokens. */
  const caller = (
    c: Context,
  ):
    | {
        credential: string;
        device: PairedDevice;
        /** Whom the token names: the device's person, or nobody (the operator). */
        binding?: NonNullable<PairedDevice['principalBinding']>;
        ownerPrincipalId: string;
      }
    | Response => {
    const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    if (principal?.authority !== 'device-credential')
      return c.json({ error: { code: 'person_device_required' } }, 403);
    const device = pairing.identifyDevice(principal.credential);
    if (
      !device ||
      device.kind !== 'device' ||
      device.credentialKind === 'personal-token'
    )
      return c.json({ error: { code: 'person_device_required' } }, 403);
    const own = { credential: principal.credential, device };
    // Not the app or browser on this computer: any program here can have that
    // credential, and it makes nobody a token (the People routes neither).
    // Nor with somebody's account signed in on the owner's device: that makes
    // the device the account's person, who holds no token of the owner's.
    if (
      pairing.deviceOwner(device.id)?.kind === 'operator' &&
      pairing.deviceLocality(device.id) !== 'home-possession' &&
      !requestAccountSignedIn(c.req.raw)
    )
      return { ...own, ownerPrincipalId: LOCAL_OPERATOR_PRINCIPAL_ID };
    if (!device.principalBinding)
      return c.json({ error: { code: 'person_device_required' } }, 403);
    return {
      ...own,
      binding: device.principalBinding,
      ownerPrincipalId: principalForDeviceBinding(device.principalBinding).id,
    };
  };

  app.get('/', (c) => {
    c.header('Cache-Control', 'no-store');
    const self = caller(c);
    if (self instanceof Response) return self;
    return c.json({
      tokens: pairing.listPersonalTokens(self.ownerPrincipalId),
    });
  });

  app.post('/', async (c) => {
    c.header('Cache-Control', 'no-store');
    const self = caller(c);
    if (self instanceof Response) return self;
    // A token outlasts the run it was made in: no agent makes one, whatever
    // credential it holds.
    if (requestMayBeAnAgent(c.req.raw))
      return c.json({ error: { code: 'person_device_required' } }, 403);
    const body = (await c.req.json().catch(() => null)) as {
      name?: unknown;
      scope?: unknown;
      expiresInDays?: unknown;
    } | null;
    const expiresAt = parseTokenExpiry(body?.expiresInDays, now());
    if (
      typeof body?.name !== 'string' ||
      typeof body.scope !== 'string' ||
      !isPersonalTokenScope(body.scope) ||
      expiresAt === 'invalid'
    )
      return c.json({ error: { code: 'invalid_request' } }, 400);
    // Never more than this device may use now (its group's cap included).
    const usable = pairing.effectiveScope(self.credential);
    if (usable === undefined || !isPairingScopeSubset(body.scope, usable))
      return c.json({ error: { code: 'scope_exceeds_access' } }, 400);
    try {
      return c.json(
        await pairing.mintPersonalToken(
          {
            name: body.name,
            ...(self.binding ? { binding: self.binding } : {}),
            ownerPrincipalId: self.ownerPrincipalId,
            scope: body.scope,
            expiresAt,
            // It ends with this device.
            madeByDevice: self.device.id,
          },
          // Checked again once the store is held: a device removed while
          // this waited makes nothing.
          () => {
            if (
              pairing.identifyDevice(self.credential)?.id !== self.device.id ||
              (!self.binding &&
                (pairing.deviceOwner(self.device.id)?.kind !== 'operator' ||
                  requestAccountSignedIn(c.req.raw)))
            )
              throw new DevicePairingError('device_revoked');
          },
        ),
        201,
      );
    } catch (error) {
      if (
        error instanceof DevicePairingError &&
        error.code === 'identity_credential_quota_reached'
      )
        return c.json({ error: { code: 'token_limit_reached' } }, 409);
      if (
        error instanceof DevicePairingError &&
        error.code === 'account_bound_person'
      )
        return c.json({ error: { code: 'account_bound_person' } }, 400);
      if (error instanceof PersonalTokenUnavailableError)
        return c.json({ error: { code: 'tokens_unavailable' } }, 503);
      if (error instanceof DevicePairingError)
        return c.json({ error: { code: 'invalid_request' } }, 400);
      throw error;
    }
  });

  app.delete('/:tokenId', async (c) => {
    const self = caller(c);
    if (self instanceof Response) return self;
    try {
      return (await pairing.revokePersonalToken(
        c.req.param('tokenId'),
        self.ownerPrincipalId,
      ))
        ? c.json({ revoked: true })
        : c.json({ error: { code: 'not_found' } }, 404);
    } catch (error) {
      if (error instanceof PersonalTokenUnavailableError)
        return c.json({ error: { code: 'tokens_unavailable' } }, 503);
      throw error;
    }
  });

  return app;
}
