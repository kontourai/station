import {
  ACCOUNT_SIGN_OUT_HELPS,
  CONNECTED_FOR_SOMEONE_ELSE,
} from '@kontourai/station-contracts/application-session';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { expect, test } from 'vitest';
import { accountInTheWay } from '../account-in-the-way';

/** Every answer about an account, and what the page makes of it. */
test.each([
  [401, 'account_identity_conflict', ACCOUNT_SIGN_OUT_HELPS, 'signed-in'],
  [403, 'account_identity_conflict', ACCOUNT_SIGN_OUT_HELPS, 'signed-in'],
  [
    401,
    'account_identity_conflict',
    CONNECTED_FOR_SOMEONE_ELSE,
    'someone-else',
  ],
  [
    403,
    'account_identity_conflict',
    CONNECTED_FOR_SOMEONE_ELSE,
    'someone-else',
  ],
  [403, 'station_owner_only', ACCOUNT_SIGN_OUT_HELPS, 'owner-only'],
  [403, 'station_owner_only', undefined, undefined],
  [401, 'account_authentication_invalid', ACCOUNT_SIGN_OUT_HELPS, 'run-out'],
  // Without a word on what helps, or with another one: no page.
  [401, 'account_identity_conflict', undefined, undefined],
  [401, 'account_authentication_invalid', undefined, undefined],
  [401, 'account_authentication_required', undefined, undefined],
  [403, 'account_bound_device_route_forbidden', { retry: true }, undefined],
  [401, 'authentication_required', undefined, undefined],
] as const)('%i %s with %o', (status, code, details, kind) => {
  const refusal = new StationHttpError(status, 'refused', {
    code,
    ...(details ? { details } : {}),
  });
  expect(accountInTheWay(refusal)).toBe(kind);
});
