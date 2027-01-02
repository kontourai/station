import type { PairedDevice } from '@kontourai/station-contracts/environment-security';
import { describe, expect, test } from 'vitest';
import {
  localAccountPeople,
  stationHasOtherPeople,
} from '../station-people.js';

const facts = (
  overrides: Partial<Parameters<typeof stationHasOtherPeople>[0]> = {},
) => ({
  devices: (): PairedDevice[] => [],
  memberPrincipalIds: () => [],
  groupPrincipalIds: () => [],
  localAccounts: () => 0,
  logins: { whoseLogin: () => 'open' as const, ownLogin: () => undefined },
  ...overrides,
});

describe('stationHasOtherPeople (RD-2)', () => {
  test('a one-person Station has nobody else', () => {
    expect(stationHasOtherPeople(facts())).toBe(false);
  });

  test('every local account is another person, even one named as this computer’s own login', () => {
    // An open invitation lets anyone choose the name, and emailVerified is
    // only an OIDC provider's claim, so no account is exempt.
    for (const own of [undefined, 'owner@example.test'])
      expect(
        stationHasOtherPeople(
          facts({
            localAccounts: () => 1,
            logins: { whoseLogin: () => 'owners', ownLogin: () => own },
          }),
        ),
      ).toBe(true);
  });

  const phone = (tied: boolean, login = 'sam@example.test') =>
    ({
      id: 'd',
      kind: 'device',
      revokedAt: null,
      ...(tied
        ? { principalBinding: { provider: 'tailscale-serve', subject: login } }
        : { requester: { provider: 'tailscale-serve', login } }),
    }) as unknown as PairedDevice;
  test.each([
    // [tied, the login's record, this computer's login, somebody else?]
    [true, 'open', undefined, true],
    [true, 'open', 'me@example.test', true],
    [true, 'open', 'sam@example.test', false],
    [true, 'owners', 'me@example.test', false],
    [true, 'anothers', 'sam@example.test', true],
    // Tied to nobody it goes on as before, until this computer's is read.
    [false, 'open', undefined, false],
    [false, 'open', 'me@example.test', true],
    [false, 'open', 'sam@example.test', false],
    [false, 'owners', 'me@example.test', false],
    [false, 'anothers', undefined, true],
  ] as const)(
    'a phone (tied: %s) on a login that is %s, with this computer on %s → %s',
    (tied, whose, own, others) => {
      expect(
        stationHasOtherPeople(
          facts({
            devices: () => [phone(tied)],
            logins: { whoseLogin: () => whose, ownLogin: () => own },
          }),
        ),
      ).toBe(others);
    },
  );

  test('the inbox counts enabled accounts; the startup decision counts disabled ones too', () => {
    const list = () => [{ disabled: false }, { disabled: true }];
    expect(localAccountPeople(list, { includeDisabled: false })()).toBe(1);
    expect(localAccountPeople(list, { includeDisabled: true })()).toBe(2);
    expect(
      localAccountPeople(() => [{ disabled: true }], {
        includeDisabled: false,
      })(),
    ).toBe(0);
  });

  test('an unreadable account store counts as another person', () => {
    expect(
      stationHasOtherPeople(
        facts({
          localAccounts: () => {
            throw new Error('unavailable');
          },
        }),
      ),
    ).toBe(true);
  });
});
