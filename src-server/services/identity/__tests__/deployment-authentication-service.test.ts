import { APPLICATION_SESSION_HEADER } from '@kontourai/station-contracts/application-session';
import {
  DEPLOYMENT_AUTHENTICATION_VERSION,
  type DeploymentAuthenticationProvider,
  type DeploymentAuthenticationResult,
  type VerifiedAuthenticationSession,
} from '@kontourai/station-contracts/deployment-authentication';
import { describe, expect, test, vi } from 'vitest';
import { DeploymentAuthenticationService } from '../deployment-authentication-service.js';

const now = Date.parse('2026-09-12T12:00:00.000Z');
function session(subject = 'opaque-person'): VerifiedAuthenticationSession {
  return {
    subject,
    displayName: 'Example Person',
    sessionId: 'session-record',
    authenticatedAt: '2026-09-12T11:00:00.000Z',
    expiresAt: '2026-09-12T13:00:00.000Z',
    contacts: [
      {
        kind: 'email',
        value: 'person@example.test',
        verifiedAt: '2026-09-12T10:00:00.000Z',
      },
    ],
  };
}
function provider(
  result: DeploymentAuthenticationResult = {
    kind: 'authenticated',
    session: session(),
  },
): DeploymentAuthenticationProvider {
  return {
    version: DEPLOYMENT_AUTHENTICATION_VERSION,
    issuer: 'https://identity.example.test',
    displayName: 'Example login',
    sessionCookies: ['fixture_account'],
    endpoints: [{ path: '/logout', methods: ['POST'], operation: 'logout' }],
    authenticate: vi.fn(async () => result),
    handle: vi.fn(async () => new Response(null, { status: 204 })),
  };
}
function pendingProvider() {
  const adapter = provider();
  const result = {
    kind: 'pending' as const,
    session: {
      enrollmentId: 'A'.repeat(43),
      sessionId: 'pending-session-record',
      subject: 'opaque-person',
      displayName: 'Example Person',
      expiresAt: '2026-09-12T12:05:00.000Z',
    },
  };
  const pending = {
    create: vi.fn(async (_enrollmentId: string, _request: Request) => result),
    verify: vi.fn(
      async (_enrollmentId: string, _sessionId: string, _signal: AbortSignal) =>
        result,
    ),
    promote: vi.fn(
      async (
        _enrollmentId: string,
        _sessionId: string,
        _signal: AbortSignal,
      ) => {},
    ),
    discard: vi.fn(
      async (
        _enrollmentId: string,
        _sessionId: string | undefined,
        _signal: AbortSignal,
      ) => {},
    ),
  };
  adapter.login = {
    kind: 'username-password',
    signInPath: '/sign-in/username',
  };
  adapter.endpoints = [
    ...adapter.endpoints,
    {
      path: '/sign-in/username',
      methods: ['POST'],
      operation: 'begin-login',
    },
  ];
  adapter.sessionReferences = {
    verify: vi.fn(
      async (): Promise<DeploymentAuthenticationResult> => ({
        kind: 'invalid',
        reason: 'revoked',
      }),
    ),
    revoke: vi.fn(async (_sessionId: string, _signal: AbortSignal) => {}),
    pendingEnrollment: pending,
  };
  return { adapter, pending, result };
}
const request = (cookie = 'fixture_account=valid') =>
  new Request('https://station.example.test/api/account/session', {
    headers: cookie ? { Cookie: cookie } : {},
  });

describe('deployment authentication identity boundary', () => {
  test.each([
    'station-device',
    '__Host-station-device',
    'station-device-0123456789abcdef',
    '__Host-station-device-0123456789abcdef',
  ])('refuses the device-cookie namespace for account cookie %s', (name) => {
    const adapter = provider();
    adapter.sessionCookies = [name];
    expect(
      () => new DeploymentAuthenticationService(adapter, () => now),
    ).toThrow('Unsupported deployment authentication provider contract.');
  });

  test('ignores unrelated device cookies and refuses duplicate or empty account credentials', async () => {
    const adapter = provider();
    const service = new DeploymentAuthenticationService(adapter, () => now);
    expect(
      await service.authenticate(request('station-device=personal-device')),
    ).toEqual({ kind: 'absent' });
    expect(adapter.authenticate).not.toHaveBeenCalled();
    for (const cookie of [
      'fixture_account=',
      'fixture_account',
      'fixture_account=one; fixture_account=two',
    ]) {
      expect(await service.authenticate(request(cookie))).toEqual({
        kind: 'invalid',
        reason: 'invalid-credential',
      });
    }
    expect(adapter.authenticate).not.toHaveBeenCalled();
  });

  test('aborted and retired requests never publish a late authenticated identity', async () => {
    const adapter = provider();
    let finish!: (value: DeploymentAuthenticationResult) => void;
    const pending = new Promise<DeploymentAuthenticationResult>((resolve) => {
      finish = resolve;
    });
    vi.mocked(adapter.authenticate).mockReturnValue(pending);
    adapter.close = vi.fn(async () => {});
    const service = new DeploymentAuthenticationService(adapter, () => now);
    const controller = new AbortController();
    const incoming = new Request('https://station.example.test', {
      signal: controller.signal,
      headers: { Cookie: 'fixture_account=valid' },
    });
    const reading = service.authenticate(incoming);
    try {
      controller.abort();
      expect(await reading).toEqual({ kind: 'unavailable' });
      await service.close();
      await service.close();
      expect(adapter.close).toHaveBeenCalledOnce();
    } finally {
      finish({ kind: 'authenticated', session: session() });
    }
    await Promise.resolve();
    expect(service.current(incoming)).toEqual({ kind: 'unavailable' });
    expect(await service.authenticate(request())).toEqual({
      kind: 'unavailable',
    });
    expect((await service.handle(request(), '/logout')).status).toBe(503);
  });

  test('keeps exact issuer/subject identity stable across display, email and session changes', async () => {
    const adapter = provider();
    const service = new DeploymentAuthenticationService(adapter, () => now);
    const first = await service.authenticate(request());
    const next = session();
    next.displayName = 'Renamed Person';
    next.contacts = [];
    next.sessionId = 'second-device-session';
    vi.mocked(adapter.authenticate).mockResolvedValue({
      kind: 'authenticated',
      session: next,
    });
    const second = await service.authenticate(request());
    expect(first.kind).toBe('authenticated');
    expect(second.kind).toBe('authenticated');
    if (first.kind !== 'authenticated' || second.kind !== 'authenticated')
      throw new Error('fixture authentication failed');
    expect(second.principal.id).toBe(first.principal.id);
    expect(second.principal.display).toBe('Renamed Person');
    expect(second.principal.id).not.toContain('person@example.test');
    expect(second.principal.id).not.toBe('human:local:operator');
  });

  test('keeps equal contacts on different issuers or subjects separate', async () => {
    const a = provider();
    const b = provider();
    b.issuer = 'urn:station:another-authority';
    const c = provider({
      kind: 'authenticated',
      session: session('another-person'),
    });
    const results = await Promise.all(
      [a, b, c].map((adapter) =>
        new DeploymentAuthenticationService(adapter, () => now).authenticate(
          request(),
        ),
      ),
    );
    const principals = results.map((result) => {
      if (result.kind !== 'authenticated')
        throw new Error('fixture authentication failed');
      return result.principal.id;
    });
    expect(new Set(principals).size).toBe(3);
  });

  test.each([
    { kind: 'absent' },
    { kind: 'invalid', reason: 'invalid-credential' },
    { kind: 'invalid', reason: 'revoked' },
    { kind: 'invalid', reason: 'conflicting-identity' },
    { kind: 'unavailable' },
  ] satisfies DeploymentAuthenticationResult[])(
    'preserves the $kind outcome without operator fallback',
    async (result) => {
      const service = new DeploymentAuthenticationService(
        provider(result),
        () => now,
      );
      expect(
        await service.authenticate(
          request(result.kind === 'absent' ? '' : 'fixture_account=valid'),
        ),
      ).toEqual(result);
    },
  );

  test('rechecks account/session state for each request and refuses expiry at the boundary', async () => {
    const adapter = provider();
    const service = new DeploymentAuthenticationService(adapter, () => now);
    expect((await service.authenticate(request())).kind).toBe('authenticated');
    vi.mocked(adapter.authenticate).mockResolvedValue({
      kind: 'invalid',
      reason: 'revoked',
    });
    expect(await service.authenticate(request())).toEqual({
      kind: 'invalid',
      reason: 'revoked',
    });
    vi.mocked(adapter.authenticate).mockResolvedValue({
      kind: 'authenticated',
      session: { ...session(), expiresAt: new Date(now).toISOString() },
    });
    expect(await service.authenticate(request())).toEqual({
      kind: 'invalid',
      reason: 'expired',
    });
    expect(adapter.authenticate).toHaveBeenCalledTimes(3);
  });

  test('pending enrollment stays outside generic request authentication and verifies the exact provider attempt', async () => {
    const { adapter, pending, result } = pendingProvider();
    const service = new DeploymentAuthenticationService(adapter, () => now);
    expect(service.pendingEnrollmentCapabilities()).toEqual({
      available: true,
    });
    const incoming = new Request(
      'https://station.example.test/enrollment/login',
      {
        method: 'POST',
        headers: {
          Origin: 'https://client.example.test',
          'Content-Type': 'application/json',
          Cookie: 'fixture_account=must-not-adopt',
          Authorization: 'Bearer existing-device-credential',
          'X-Station-Account-Continuation': 'existing-continuation',
          'X-Station-Account-Proof': 'existing-proof',
        },
        body: '{}',
      },
    );
    expect(
      await service.createPendingEnrollment('A'.repeat(43), incoming),
    ).toEqual(result);
    const createRequest = vi.mocked(pending.create).mock.calls[0]?.[1];
    expect(createRequest?.headers.get('Cookie')).toBeNull();
    expect(createRequest?.headers.get('Authorization')).toBeNull();
    expect(createRequest?.headers.get('Origin')).toBe(
      'https://client.example.test',
    );
    expect(
      createRequest?.headers.get('X-Station-Account-Continuation'),
    ).toBeNull();
    expect(createRequest?.headers.get('X-Station-Account-Proof')).toBeNull();
    expect(adapter.authenticate).not.toHaveBeenCalled();
    expect(adapter.sessionReferences?.verify).not.toHaveBeenCalled();
    expect(service.current(request())).toBeUndefined();
    expect(
      await service.verifyPendingEnrollment(
        'A'.repeat(43),
        'pending-session-record',
        new AbortController().signal,
      ),
    ).toEqual(result);
    expect(pending.verify).toHaveBeenCalledWith(
      'A'.repeat(43),
      'pending-session-record',
      expect.any(AbortSignal),
    );

    vi.mocked(pending.verify).mockResolvedValueOnce({
      ...result,
      session: { ...result.session, enrollmentId: 'B'.repeat(43) },
    });
    expect(
      await service.verifyPendingEnrollment(
        'A'.repeat(43),
        'pending-session-record',
        new AbortController().signal,
      ),
    ).toEqual({ kind: 'invalid', reason: 'conflicting-identity' });
  });

  test('pending-session promotion reports a commit that settles after caller abort', async () => {
    const { adapter, pending } = pendingProvider();
    const service = new DeploymentAuthenticationService(adapter, () => now);
    let committed!: () => void;
    const promotion = new Promise<void>((resolve) => {
      committed = resolve;
    });
    vi.mocked(pending.promote).mockReturnValue(promotion);
    const controller = new AbortController();
    const result = service.promotePendingEnrollment(
      'A'.repeat(43),
      'pending-session-record',
      controller.signal,
    );
    await Promise.resolve();
    controller.abort();
    committed();
    await expect(result).resolves.toBeUndefined();
  });

  test('pending-session discard reports settled cleanup after caller abort', async () => {
    const { adapter, pending } = pendingProvider();
    const service = new DeploymentAuthenticationService(adapter, () => now);
    let committed!: () => void;
    const cleanup = new Promise<void>((resolve) => {
      committed = resolve;
    });
    vi.mocked(pending.discard).mockReturnValue(cleanup);
    const controller = new AbortController();
    const result = service.discardPendingEnrollment(
      'A'.repeat(43),
      'pending-session-record',
      controller.signal,
    );
    await Promise.resolve();
    controller.abort();
    committed();
    await expect(result).resolves.toBeUndefined();
  });

  test('generic session revocation reports provider commit after caller abort', async () => {
    const { adapter } = pendingProvider();
    const revoke = vi.fn();
    adapter.sessionReferences!.revoke = revoke;
    const service = new DeploymentAuthenticationService(adapter, () => now);
    let committed!: () => void;
    const revocation = new Promise<void>((resolve) => {
      committed = resolve;
    });
    vi.mocked(revoke).mockReturnValue(revocation);
    const controller = new AbortController();
    const result = service.revokeSessionReference(
      'pending-session-record',
      controller.signal,
    );
    await Promise.resolve();
    controller.abort();
    committed();
    await expect(result).resolves.toBeUndefined();
  });

  test('treats provider exceptions, malformed results and authority-bearing claims as unavailable', async () => {
    const adapter = provider();
    const service = new DeploymentAuthenticationService(adapter, () => now);
    vi.mocked(adapter.authenticate).mockRejectedValueOnce(
      new Error('SECRET_CALLBACK_TOKEN'),
    );
    expect(await service.authenticate(request())).toEqual({
      kind: 'unavailable',
    });
    for (const value of [
      { kind: 'authenticated', session: { ...session(), operator: true } },
      { kind: 'authenticated', session: { ...session(), subject: '' } },
      {
        kind: 'authenticated',
        session: {
          ...session(),
          contacts: [{ kind: 'email', value: 'person@example.test' }],
        },
      },
      { kind: 'absent', principal: 'human:local:operator' },
      { kind: 'invalid', reason: 'provider-invented-outcome' },
    ]) {
      vi.mocked(adapter.authenticate).mockResolvedValue(
        value as unknown as DeploymentAuthenticationResult,
      );
      expect(await service.authenticate(request())).toEqual({
        kind: 'unavailable',
      });
    }
  });

  test('captures provider metadata and returns detached session data', async () => {
    const value = session();
    const adapter = provider({ kind: 'authenticated', session: value });
    const service = new DeploymentAuthenticationService(adapter, () => now);
    const description = service.describe();
    description.issuer = 'https://changed.example.test';
    adapter.issuer = 'https://another.example.test';
    const result = await service.authenticate(request());
    value.contacts = [];
    value.subject = 'changed';
    expect(result.kind).toBe('authenticated');
    if (result.kind !== 'authenticated')
      throw new Error('fixture authentication failed');
    expect(result.issuer).toBe('https://identity.example.test');
    expect(result.session.subject).toBe('opaque-person');
    expect(result.session.contacts).toHaveLength(1);
  });

  test('refuses unsupported contracts and endpoint ambiguity at setup', () => {
    const unknown = {
      ...provider(),
      version: 'station.authentication/v2',
    } as unknown as DeploymentAuthenticationProvider;
    expect(() => new DeploymentAuthenticationService(unknown)).toThrow(
      'Unsupported',
    );
    expect(
      () =>
        new DeploymentAuthenticationService({ ...provider(), endpoints: [] }),
    ).toThrow('logout');
    const duplicate = provider();
    duplicate.endpoints = [...duplicate.endpoints, ...duplicate.endpoints];
    expect(() => new DeploymentAuthenticationService(duplicate)).toThrow(
      'endpoint method',
    );
  });
});

test('cached external authentication without a synchronous witness cannot authorize a commit seam', async () => {
  const service = new DeploymentAuthenticationService(provider(), () => now);
  const request = new Request(
    'https://station.example.test/api/tasks/task/children',
    { headers: { Cookie: 'fixture_account=credential' } },
  );
  expect((await service.authenticate(request)).kind).toBe('authenticated');
  expect(service.current(request)?.kind).toBe('authenticated');
  expect(service.captureCurrentSession(request)()).toBe(false);
  await service.close();
});

function directAuthentication() {
  const adapter = provider();
  adapter.isVerifiedSessionCurrent = vi.fn(() => true);
  const verify = vi.fn(
    async (): Promise<DeploymentAuthenticationResult> => ({
      kind: 'authenticated',
      session: session(),
    }),
  );
  adapter.sessionReferences = { verify, revoke: vi.fn() };
  const service = new DeploymentAuthenticationService(adapter, () => now);
  return { service, adapter, verify };
}

test('only a directly authenticated request and its unchanged bounded-body transfer can capture the original account', async () => {
  const { service } = directAuthentication();
  const original = request();
  expect(service.captureSharedTaskSession(original)).toBeUndefined();
  const authenticated = await service.authenticate(original);
  if (authenticated.kind !== 'authenticated')
    throw new Error('Missing verified account');
  const standing = service.captureSharedTaskSession(original);
  if (!standing) throw new Error('Missing direct session');
  expect(standing.reference).toEqual({
    kind: 'provider-session',
    principalId: authenticated.principal.id,
    issuer: authenticated.issuer,
    sessionId: session().sessionId,
    authenticatedAt: session().authenticatedAt,
    expiresAt: session().expiresAt,
  });
  const transferred = new Request(original);
  expect(service.captureSharedTaskSession(transferred)).toBeUndefined();
  service.transferRequest(original, transferred);
  expect(service.captureSharedTaskSession(transferred)?.reference).toEqual(
    standing.reference,
  );
  const changed = request('fixture_account=replaced');
  service.transferRequest(original, changed);
  changed.headers.set('Cookie', 'fixture_account=valid');
  expect(service.captureSharedTaskSession(changed)).toBeUndefined();
  original.headers.set('Cookie', 'fixture_account=replaced');
  expect(standing.current()).toBe(false);
  expect(service.captureSharedTaskSession(original)).toBeUndefined();
  service.transferRequest(original, transferred);
  expect(service.captureSharedTaskSession(transferred)).toBeUndefined();
});

test.each(['successor', 'revocation', 'request change'] as const)(
  'identical direct rechecks preserve the witness until a %s, even if the original returns',
  async (change) => {
    const { service, adapter } = directAuthentication();
    const original = request();
    await service.authenticate(original);
    const standing = service.captureSharedTaskSession(original);
    if (!standing) throw Error('Expected a verified direct session');
    await service.authenticate(original);
    expect(standing.current()).toBe(true);
    const authenticate = vi.mocked(adapter.authenticate);
    if (change === 'successor') {
      authenticate.mockResolvedValueOnce({
        kind: 'authenticated',
        session: { ...session(), sessionId: 'successor' },
      });
    } else if (change === 'revocation') {
      authenticate.mockResolvedValueOnce({
        kind: 'invalid',
        reason: 'revoked',
      });
    } else {
      original.headers.set('Cookie', 'fixture_account=replaced');
    }
    await service.authenticate(original);
    expect(standing.current()).toBe(false);
    original.headers.set('Cookie', 'fixture_account=valid');
    await service.authenticate(original);
    expect(authenticate).toHaveBeenCalledTimes(4);
    expect(standing.current()).toBe(false);
    expect(service.captureSharedTaskSession(original)?.current()).toBe(true);
  },
);

test('removing a verified continuation cannot reclassify a matching cookie as direct', async () => {
  const { service } = directAuthentication();
  const direct = await new DeploymentAuthenticationService(
    provider(),
    () => now,
  ).authenticate(request());
  if (direct.kind !== 'authenticated')
    throw new Error('Missing verified account');
  service.installContinuationResolver({
    authenticate: async () => direct,
    captureCurrentSession: () => () => true,
    transferRequest: vi.fn(),
    revoke: vi.fn(),
  });
  const original = request();
  original.headers.set(APPLICATION_SESSION_HEADER, 'proof-admitted');
  expect((await service.authenticate(original)).kind).toBe('authenticated');
  expect(service.captureCurrentSession(original)()).toBe(true);
  expect(service.captureSharedTaskSession(original)).toBeUndefined();
  original.headers.delete(APPLICATION_SESSION_HEADER);
  const replacement = new Request(original);
  service.transferRequest(original, replacement);
  expect(service.captureSharedTaskSession(original)).toBeUndefined();
  expect(service.captureSharedTaskSession(replacement)).toBeUndefined();
});

test('session recovery compares the exact original issuer, subject, session and times and rejects malformed records', async () => {
  const { service, verify, adapter } = directAuthentication();
  const original = request();
  await service.authenticate(original);
  const standing = service.captureSharedTaskSession(original);
  if (!standing) throw new Error('Missing direct session');
  const reference = standing.reference;
  const signal = new AbortController().signal;
  const recover = (value: unknown = reference) =>
    service.recoverSharedTaskSession(value, signal);
  for (const invalid of [
    null,
    { ...reference, kind: 'application-continuation' },
    { ...reference, sessionId: '' },
    { ...reference, issuer: 'https://other.example.test' },
    { ...reference, expiresAt: new Date(now).toISOString() },
    { ...reference, extra: 'unexpected' },
  ])
    expect(await recover(invalid)).toBeUndefined();
  expect(verify).not.toHaveBeenCalled();
  for (const changed of [
    { subject: 'new-person' },
    { sessionId: 'new-session' },
    { authenticatedAt: '2026-09-12T11:30:00.000Z' },
    { expiresAt: '2026-09-12T14:00:00.000Z' },
  ]) {
    verify.mockResolvedValueOnce({
      kind: 'authenticated',
      session: { ...session(), ...changed },
    });
    expect(await recover()).toBeUndefined();
  }
  const recovered = await recover();
  expect(recovered?.current()).toBe(true);
  adapter.isVerifiedSessionCurrent = () => false;
  expect(recovered?.current()).toBe(false);
  expect(await recover()).toBeUndefined();
  expect(service.captureSharedTaskSession(original)).toBeUndefined();
});

test('a direct login cannot establish recoverable standing without both live checks', async () => {
  const { service, adapter } = directAuthentication();
  const original = request();
  await service.authenticate(original);
  expect(service.captureSharedTaskSession(original)?.current()).toBe(true);
  delete adapter.sessionReferences;
  expect(service.captureSharedTaskSession(original)).toBeUndefined();
});

describe('whether the account session a response was opened with still stands', () => {
  // An app or page that continues an account session answers for itself:
  // application-session-service.test.ts asks the real one.
  async function opened() {
    let clock = now;
    const adapter = provider();
    const says = vi.fn((): boolean => true);
    adapter.isVerifiedSessionCurrent = says;
    const service = new DeploymentAuthenticationService(adapter, () => clock);
    const signedIn = request();
    await service.authenticate(signedIn);
    vi.mocked(adapter.authenticate).mockClear();
    return {
      adapter,
      says,
      service,
      signedIn,
      expire: () => {
        clock = Date.parse(session().expiresAt);
      },
    };
  }

  test('signing out ends it, silence does not', async () => {
    const { adapter, says, service, signedIn } = await opened();
    const standing = service.captureSessionStanding(signedIn)!;
    expect(standing()).toBe('allowed');
    says.mockImplementation(() => {
      throw new Error('store unavailable');
    });
    expect(standing()).toBe('unknown');
    says.mockImplementation(() => true);
    expect(standing()).toBe('allowed');
    says.mockImplementation(() => false);
    expect(standing()).toBe('ended');
    // Answered from what this Station holds.
    expect(adapter.authenticate).not.toHaveBeenCalled();
  });

  test('it ends when the session runs out, even if the provider still says yes', async () => {
    const { expire, service, signedIn } = await opened();
    const standing = service.captureSessionStanding(signedIn)!;
    expire();
    expect(standing()).toBe('ended');
  });

  test('a store that is busy as the response opens is asked again, not left out', async () => {
    const { says, service, signedIn } = await opened();
    says.mockImplementation(() => {
      throw new Error('store busy');
    });
    const standing = service.captureSessionStanding(signedIn)!;
    expect(standing()).toBe('unknown');
    says.mockImplementation(() => false);
    expect(standing()).toBe('ended');
  });

  test('a request with no account, or whose provider cannot say here, is left to the check before each piece', async () => {
    const { adapter, service, signedIn } = await opened();
    expect(service.captureSessionStanding(request())).toBeUndefined();
    delete adapter.isVerifiedSessionCurrent;
    expect(service.captureSessionStanding(signedIn)).toBeUndefined();
  });
});

describe('which account counts: none for the operator’s own proof', () => {
  const at = (path: string, cookie = 'fixture_account=value') =>
    new Request(`http://station.test${path}`, { headers: { cookie } });
  const setUp = (result?: DeploymentAuthenticationResult) => {
    const adapter = provider(result);
    const service = new DeploymentAuthenticationService(adapter, () => now);
    const operator = new WeakSet<Request>();
    service.installOperatorProof((request) => operator.has(request));
    return { adapter, service, operator };
  };

  test.each([
    ['a valid account', { kind: 'authenticated', session: session() }],
    ['an expired one', { kind: 'invalid', reason: 'expired' }],
    ['one signed out elsewhere', { kind: 'invalid', reason: 'revoked' }],
    ['a broken one', { kind: 'invalid', reason: 'invalid-credential' }],
  ] as const)(
    'with %s alongside, the operator’s request has no account, and a person’s keeps it',
    async (_name, result) => {
      const { adapter, service, operator } = setUp(result);
      // Admission reads the account before it knows who asks.
      const owner = at('/api/tasks');
      await service.authenticate(owner);
      const person = at('/api/tasks');
      await service.authenticate(person);
      operator.add(owner);
      const calls = vi.mocked(adapter.authenticate).mock.calls.length;
      expect(service.current(owner)).toEqual({ kind: 'absent' });
      expect(await service.authenticate(owner)).toEqual({ kind: 'absent' });
      expect(service.admittedPrincipalSnapshot(owner)).toBeUndefined();
      expect(service.resolvePrincipal(owner)).toBeUndefined();
      expect(service.captureCurrentSession(owner)()).toBe(false);
      expect(service.captureSessionStanding(owner)).toBeUndefined();
      // Setting it aside asks no provider.
      expect(vi.mocked(adapter.authenticate).mock.calls.length).toBe(calls);
      expect(service.current(person)?.kind).toBe(result.kind);
    },
  );

  test('the account’s own pages still read the account, so the owner can see and end it', async () => {
    const { service, operator } = setUp();
    const page = at('/api/account-auth/session');
    operator.add(page);
    expect((await service.authenticate(page)).kind).toBe('authenticated');
    expect(service.current(page)?.kind).toBe('authenticated');
  });

  test('a failing answer sets nothing aside, and without one every account counts', async () => {
    const failing = new DeploymentAuthenticationService(provider(), () => now);
    failing.installOperatorProof(() => {
      throw new Error('cannot tell');
    });
    const request = at('/api/tasks');
    expect((await failing.authenticate(request)).kind).toBe('authenticated');
    const plain = new DeploymentAuthenticationService(provider(), () => now);
    const other = at('/api/tasks');
    expect((await plain.authenticate(other)).kind).toBe('authenticated');
  });
});
