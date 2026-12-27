import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AccountSessionChecks } from '../account-session-checks.js';

type Outcome = { kind: 'authenticated' | 'invalid' | 'unavailable' };
const HERE = '192.0.2.1';
const ELSEWHERE = '192.0.2.2';

/** A provider whose answers arrive only when the test releases them. */
function heldProvider() {
  const releases: Array<() => void> = [];
  const verify = vi.fn(
    (kind: Outcome['kind']) =>
      new Promise<Outcome>((resolve) => {
        releases.push(() => resolve({ kind }));
      }),
  );
  return { verify, releases };
}
const answers = (kind: Outcome['kind']) => async (): Promise<Outcome> => ({
  kind,
});
const flush = () => vi.advanceTimersByTimeAsync(0);

/** Presents one session and waits on whatever the provider answers. */
function check(
  checks: AccountSessionChecks,
  session: string,
  address: string,
  verify: () => Promise<Outcome>,
) {
  return checks.run<Outcome>(session, address, (hold) => hold(verify()));
}

describe('AccountSessionChecks', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('pending checks at one address never hold up another address', async () => {
    const checks = new AccountSessionChecks({ perAddress: 2, maxWaiting: 3 });
    const { verify } = heldProvider();
    const several = Array.from({ length: 10 }, (_, index) =>
      check(checks, `invalid-${index}`, HERE, () => verify('invalid')),
    );
    await flush();
    // Two run, three wait, and the rest are turned away unjudged.
    expect(verify).toHaveBeenCalledTimes(2);
    expect(await Promise.all(several.slice(5))).toEqual(
      Array(5).fill(undefined),
    );

    // Nobody Station has seen before, and answered at once.
    expect(
      await check(checks, 'member', ELSEWHERE, answers('authenticated')),
    ).toEqual({ kind: 'authenticated' });
  });

  test('a session verified recently keeps its own places at a busy address', async () => {
    const checks = new AccountSessionChecks({ perAddress: 2, maxWaiting: 0 });
    await check(checks, 'member', HERE, answers('authenticated'));
    await flush();
    const { verify } = heldProvider();
    for (const invalid of ['one', 'two'])
      void check(checks, invalid, HERE, () => verify('invalid'));
    await flush();
    expect(
      await check(checks, 'newcomer', HERE, answers('authenticated')),
    ).toBeUndefined();
    expect(
      await check(checks, 'member', HERE, answers('authenticated')),
    ).toEqual({ kind: 'authenticated' });
  });

  test('a dropped request keeps its place until the provider finishes', async () => {
    const checks = new AccountSessionChecks({ perAddress: 2, maxWaiting: 0 });
    const { verify, releases } = heldProvider();
    const dropped = (session: string) =>
      checks.run<Outcome>(session, HERE, async (hold) => {
        void hold(verify('invalid'));
        return { kind: 'unavailable' };
      });
    for (let round = 0; round < 10; round++)
      await Promise.all([dropped(`a-${round}`), dropped(`b-${round}`)]);
    expect(verify).toHaveBeenCalledTimes(2);

    releases.shift()!();
    await flush();
    await dropped('later');
    expect(verify).toHaveBeenCalledTimes(3);
  });

  test('a provider call that never settles gives its place back after a minute', async () => {
    const checks = new AccountSessionChecks({ perAddress: 1, maxWaiting: 0 });
    void check(checks, 'stuck', HERE, () => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(59_000);
    expect(
      await check(checks, 'member', HERE, answers('authenticated')),
    ).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(
      await check(checks, 'member', HERE, answers('authenticated')),
    ).toEqual({ kind: 'authenticated' });
  });

  test.each([
    // Each check takes 200 ms and then keeps its place for 800 ms.
    ['slow', 200, 18, 34],
    // A local lookup: nothing worth slowing, so nobody queues behind it.
    ['fast', 1, 500, 500],
  ])(
    'an address presenting invalid sessions to a %s provider is slowed by what they cost, not refused',
    async (_speed, takes, atLeast, atMost) => {
      const checks = new AccountSessionChecks({
        perAddress: 2,
        maxWaiting: 500,
        maxWaitMs: 60_000,
      });
      const answer = (kind: Outcome['kind']) =>
        new Promise<Outcome>((resolve) =>
          setTimeout(() => resolve({ kind }), takes),
        );
      const verify = vi.fn(() => answer('invalid'));
      for (let i = 0; i < 500; i++)
        void check(checks, `invalid-${i}`, HERE, verify);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(verify.mock.calls.length).toBeGreaterThanOrEqual(atLeast);
      expect(verify.mock.calls.length).toBeLessThanOrEqual(atMost);

      // Another address is not slowed by it, and a valid session here still
      // gets its turn.
      const elsewhere = check(checks, 'elsewhere', ELSEWHERE, () =>
        answer('authenticated'),
      );
      await vi.advanceTimersByTimeAsync(takes);
      expect(await elsewhere).toEqual({ kind: 'authenticated' });
      const member = check(checks, 'member', HERE, () =>
        answer('authenticated'),
      );
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await member).toEqual({ kind: 'authenticated' });
    },
  );

  test('a waiting check gives up in time and frees its place in the queue', async () => {
    const checks = new AccountSessionChecks({
      perAddress: 1,
      maxWaiting: 1,
      maxWaitMs: 1_000,
    });
    const { verify, releases } = heldProvider();
    const running = check(checks, 'first', HERE, () => verify('invalid'));
    const waiting = check(checks, 'second', HERE, () => verify('invalid'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await waiting).toBeUndefined();
    const next = check(checks, 'third', HERE, () => verify('authenticated'));
    releases.shift()!();
    await flush();
    releases.shift()!();
    expect(await running).toEqual({ kind: 'invalid' });
    expect(await next).toEqual({ kind: 'authenticated' });
  });

  test.each([
    ['is forgotten once it stops verifying', 'invalid', 0, false],
    ['keeps its places through an outage', 'unavailable', 0, true],
    ['is forgotten after fifteen minutes', undefined, 15 * 60_000, false],
  ] as const)('a verified session %s', async (_name, next, elapsed, kept) => {
    const checks = new AccountSessionChecks({ perAddress: 1, maxWaiting: 0 });
    await check(checks, 'member', HERE, answers('authenticated'));
    await flush();
    if (next) await check(checks, 'member', HERE, answers(next));
    await vi.advanceTimersByTimeAsync(elapsed);
    const { verify } = heldProvider();
    void check(checks, 'invalid', HERE, () => verify('invalid'));
    const member = await check(
      checks,
      'member',
      HERE,
      answers('authenticated'),
    );
    expect(member !== undefined).toBe(kept);
  });

  test('a check that throws still frees its place', async () => {
    const checks = new AccountSessionChecks({ perAddress: 1, maxWaiting: 0 });
    const failing = async (): Promise<Outcome> => {
      throw new Error('provider failed');
    };
    await expect(check(checks, 'one', HERE, failing)).rejects.toThrow(
      'provider failed',
    );
    await flush();
    expect(await check(checks, 'two', HERE, answers('invalid'))).toEqual({
      kind: 'invalid',
    });
    await expect(
      checks.run('three', ELSEWHERE, async () => {
        throw new Error('gave up before asking');
      }),
    ).rejects.toThrow('gave up before asking');
    expect(await check(checks, 'four', ELSEWHERE, answers('invalid'))).toEqual({
      kind: 'invalid',
    });
  });

  async function remember(
    checks: AccountSessionChecks,
    session: string,
    principal: string,
    expiresAt: number,
  ) {
    await checks.run<Outcome>(
      session,
      HERE,
      (hold) => hold(answers('authenticated')()),
      (result) =>
        result.kind === 'authenticated' ? { principal, expiresAt } : undefined,
    );
    await flush(); // let the fire-and-forget remember settle
  }

  test('a session is remembered until it expires, not a fixed 15 minutes', async () => {
    let now = 0;
    const checks = new AccountSessionChecks({ now: () => now, maxWaiting: 0 });
    await remember(checks, 'member', 'alice', 60 * 60_000);
    now = 20 * 60_000; // past the old 15-minute window
    expect(checks.remembers('member')).toBe(true);
    now = 61 * 60_000; // past the session's own expiry
    expect(checks.remembers('member')).toBe(false);
  });

  test('a session expiry is capped so it cannot be remembered forever', async () => {
    let now = 0;
    const checks = new AccountSessionChecks({ now: () => now, maxWaiting: 0 });
    await remember(checks, 'member', 'alice', 10 * 365 * 24 * 60 * 60_000);
    now = 23 * 60 * 60_000;
    expect(checks.remembers('member')).toBe(true);
    now = 25 * 60 * 60_000; // past the 24-hour cap
    expect(checks.remembers('member')).toBe(false);
  });

  test('each person has their own share of what is remembered', async () => {
    let now = 0;
    const checks = new AccountSessionChecks({
      now: () => now,
      maxWaiting: 0,
      maxPerPrincipal: 4,
      maxRemembered: 100,
    });
    const hour = 60 * 60_000;
    await remember(checks, 'alice-1', 'alice', hour);
    for (let i = 0; i < 50; i++) {
      now += 1;
      await remember(checks, `mallory-${i}`, 'mallory', hour);
    }
    expect(checks.remembers('alice-1')).toBe(true);
    let mallory = 0;
    for (let i = 0; i < 50; i++)
      if (checks.remembers(`mallory-${i}`)) mallory += 1;
    expect(mallory).toBe(4);
  });

  test('the total number of remembered sessions is bounded', async () => {
    let now = 0;
    const checks = new AccountSessionChecks({
      now: () => now,
      maxWaiting: 0,
      maxPerPrincipal: 10,
      maxRemembered: 5,
    });
    for (let i = 0; i < 20; i++) {
      now += 1;
      await remember(checks, `s-${i}`, `p-${i}`, 60_000 + i);
    }
    let remembered = 0;
    for (let i = 0; i < 20; i++)
      if (checks.remembers(`s-${i}`)) remembered += 1;
    expect(remembered).toBe(5);
    for (let i = 15; i < 20; i++) expect(checks.remembers(`s-${i}`)).toBe(true);
  });
});

describe('accountCheckNetworkKey', () => {
  test.each([
    ['two Tailscale devices', 'fd7a:115c:a1e0::1', 'fd7a:115c:a1e0::2'],
    ['two private-network devices', 'fc00:1:2:3::1', 'fc00:1:2:3::2'],
    ['two link-local neighbours', 'fe80::1%en0', 'fe80::2%en0'],
    ['the upper link-local range', 'febf::1', 'febf::2'],
    ['this machine and an IPv4-mapped caller', '::1', '::ffff:203.0.113.7'],
  ])('keeps %s apart', async (_name, one, other) => {
    const { accountCheckNetworkKey } = await import(
      '../account-session-checks.js'
    );
    expect(accountCheckNetworkKey(one)).not.toBe(accountCheckNetworkKey(other));
    // One device keeps one key, however its address is spelled.
    expect(accountCheckNetworkKey('fd7a:115c:a1e0:0:0:0:0:1')).toBe(
      accountCheckNetworkKey('FD7A:115C:A1E0::1'),
    );
  });

  test('groups IPv6 by /64, reads IPv4 and IPv4-mapped as themselves', async () => {
    const { accountCheckNetworkKey } = await import(
      '../account-session-checks.js'
    );
    expect(accountCheckNetworkKey('203.0.113.7')).toBe('203.0.113.7');
    expect(accountCheckNetworkKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(accountCheckNetworkKey('2001:db8:abcd:0012:1::1')).toBe(
      '2001:db8:abcd:12::/64',
    );
    expect(
      accountCheckNetworkKey('2001:db8:abcd:0012:ffff:ffff:ffff:ffff'),
    ).toBe('2001:db8:abcd:12::/64');
    // Two addresses in the same /64 share a key.
    expect(accountCheckNetworkKey('2001:db8:abcd:12::beef')).toBe(
      accountCheckNetworkKey('2001:db8:abcd:12::cafe'),
    );
    // A different /64 does not.
    expect(accountCheckNetworkKey('2001:db8:abcd:13::1')).not.toBe(
      accountCheckNetworkKey('2001:db8:abcd:12::1'),
    );
    // Zone id and brackets are stripped; anything else keeps its own key.
    expect(accountCheckNetworkKey('[2001:db8:abcd:12::1]')).toBe(
      '2001:db8:abcd:12::/64',
    );
    expect(accountCheckNetworkKey('<absent>')).toBe('<absent>');
  });
});
