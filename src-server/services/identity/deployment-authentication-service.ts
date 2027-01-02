import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  APPLICATION_SESSION_HEADER,
  APPLICATION_SESSION_NATIVE_HEADER,
  APPLICATION_SESSION_NATIVE_PROOF_HEADER,
  APPLICATION_SESSION_PROOF_HEADER,
} from '@kontourai/station-contracts/application-session';
import {
  DEPLOYMENT_AUTHENTICATION_BASE_PATH,
  type DeploymentAuthenticationDescriptor,
  type DeploymentAuthenticationEndpoint,
  type DeploymentAuthenticationProvider,
  type DeploymentAuthenticationResult,
  type PendingEnrollmentSessionResult,
  type VerifiedAuthenticationSession,
} from '@kontourai/station-contracts/deployment-authentication';
import {
  humanPrincipal,
  type PrincipalRef,
} from '@kontourai/station-contracts/principal';
import { AccountSessionChecks } from '../../security/account-session-checks.js';
import {
  awaitSettlementWithin,
  raceWithSignal,
} from '../../utils/bounded-async.js';
import { createLogger } from '../../utils/logger.js';
import {
  readDeploymentAuthenticationDescriptor,
  readDeploymentAuthenticationResult,
  readPendingEnrollmentSessionResult,
  sharedTaskSessionReference,
} from './deployment-authentication-validation.js';
import { PrincipalUnresolvedError } from './principal-resolver.js';

const logger = createLogger({ name: 'deployment-authentication' });
const RELAY_ENROLLMENT_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export function deploymentAccountPrincipal(
  issuer: string,
  subject: string,
  displayName: string,
): PrincipalRef {
  const boundedSubject = createHash('sha256')
    .update(JSON.stringify([issuer, subject]))
    .digest('hex');
  return humanPrincipal('deployment', boundedSubject, displayName);
}

/**
 * Whether a principal id is one {@link deploymentAccountPrincipal} mints: the
 * `deployment` provider no other ingress produces. Such a principal's own
 * requests are admitted to Projects by membership, so work acting for it
 * (#2377 slice B: a station-control tool call) must be too.
 */
export function isDeploymentAccountPrincipalId(principalId: string): boolean {
  return principalId.startsWith('human:deployment:');
}

export type ResolvedDeploymentAuthentication =
  | Exclude<DeploymentAuthenticationResult, { kind: 'authenticated' }>
  | {
      kind: 'authenticated';
      issuer: string;
      principal: PrincipalRef;
      session: VerifiedAuthenticationSession;
    };

/**
 * What this Station can say by itself about a session that signed in before.
 * `unknown` when a store could not be asked: never a reason to say it ended.
 */
export type SessionStanding = 'allowed' | 'ended' | 'unknown';

export interface ApplicationSessionResolver {
  authenticate(request: Request): Promise<ResolvedDeploymentAuthentication>;
  authenticateNative?(
    request: Request,
  ): Promise<ResolvedDeploymentAuthentication>;
  captureCurrentSession?(request: Request): () => boolean;
  captureSessionStanding?(request: Request): () => SessionStanding;
  transferRequest(source: Request, replacement: Request): void;
  revoke(request: Request): Promise<void>;
}

/** Validates the adapter boundary and derives identities; never mints Station access credentials. */
export class DeploymentAuthenticationService {
  private readonly description: DeploymentAuthenticationDescriptor;
  private readonly requests = new WeakMap<
    Request,
    { result: ResolvedDeploymentAuthentication; directFingerprint?: string }
  >();
  private readonly admissions = new WeakMap<Request, PrincipalRef>();
  private readonly checks: AccountSessionChecks;
  private readonly callerAddresses = new WeakMap<Request, string>();
  private closing = false;
  private closePromise?: Promise<void>;
  private continuation?: ApplicationSessionResolver;
  private started = false;
  /**
   * Which account counts for a request: none for the operator's own proof
   * (the operator credential, an operator session or this computer's home),
   * whatever account cookie rides along, also one that has expired, was
   * signed out elsewhere or is broken. Installed by the runtime on a
   * personal Station; not installed, every account counts as it is.
   */
  private operatorProof?: (request: Request) => boolean;

  constructor(
    private readonly provider: DeploymentAuthenticationProvider,
    private readonly now: () => number = Date.now,
    private readonly options: {
      /**
       * Whether a declared endpoint is currently offered to browsers, read on
       * each describe(). An unoffered endpoint stays declared, so its owner
       * can still answer a direct request with a typed refusal.
       */
      offers?: (endpoint: DeploymentAuthenticationEndpoint) => boolean;
    } = {},
  ) {
    this.checks = new AccountSessionChecks({ now });
    this.description = readDeploymentAuthenticationDescriptor(provider);
  }

  /** The runtime's one answer to "is this the operator's own proof?". */
  installOperatorProof(isOperatorProof: (request: Request) => boolean): void {
    this.operatorProof = isOperatorProof;
  }

  /**
   * Whether no account counts for this request, because it is the
   * operator's own proof. The one exception is the account's own pages
   * (`/api/account-auth/...`): signing in, reading who is signed in and
   * signing out are about the account itself, so the owner can always see
   * and end an account signed in on this browser. A failing answer sets
   * nothing aside, which keeps the account check as it was.
   */
  private accountSetAside(request: Request): boolean {
    if (!this.operatorProof) return false;
    const path = new URL(request.url).pathname;
    if (
      path === DEPLOYMENT_AUTHENTICATION_BASE_PATH ||
      path.startsWith(`${DEPLOYMENT_AUTHENTICATION_BASE_PATH}/`)
    )
      return false;
    try {
      return this.operatorProof(request) === true;
    } catch {
      return false;
    }
  }

  describe(): DeploymentAuthenticationDescriptor {
    const description = structuredClone(this.description);
    const offers = this.options.offers;
    return offers
      ? {
          ...description,
          endpoints: description.endpoints.filter((endpoint) =>
            offers(endpoint),
          ),
        }
      : description;
  }

  hasCredential(request: Request): boolean {
    return (
      this.presentedCookies(request).length > 0 || this.hasContinuation(request)
    );
  }

  private hasContinuation(request: Request): boolean {
    return (
      this.hasBrowserContinuation(request) ||
      this.hasNativeContinuation(request)
    );
  }
  private hasBrowserContinuation(request: Request): boolean {
    return (
      request.headers.has(APPLICATION_SESSION_HEADER) ||
      request.headers.has(APPLICATION_SESSION_PROOF_HEADER)
    );
  }
  private hasNativeContinuation(request: Request): boolean {
    return (
      request.headers.has(APPLICATION_SESSION_NATIVE_HEADER) ||
      request.headers.has(APPLICATION_SESSION_NATIVE_PROOF_HEADER)
    );
  }
  installContinuationResolver(resolver: ApplicationSessionResolver): void {
    if (this.started || this.closing || this.continuation)
      throw new Error(
        'Application sessions must be composed once before request admission.',
      );
    this.continuation = resolver;
  }
  sessionReferenceCapabilities() {
    return {
      verify:
        typeof this.provider.sessionReferences?.verify === 'function' &&
        typeof this.provider.sessionReferences?.revoke === 'function',
      login: typeof this.provider.sessionReferences?.login === 'function',
    };
  }

  pendingEnrollmentCapabilities(): { available: boolean } {
    const pending = this.provider.sessionReferences?.pendingEnrollment;
    return {
      available:
        this.sessionReferenceCapabilities().verify &&
        this.description.login?.kind === 'username-password' &&
        typeof pending?.create === 'function' &&
        typeof pending.verify === 'function' &&
        typeof pending.promote === 'function' &&
        typeof pending.discard === 'function',
    };
  }
  pendingEnrollmentRegistrationAvailable(): boolean {
    return (
      this.pendingEnrollmentCapabilities().available &&
      typeof this.provider.sessionReferences?.pendingEnrollment?.register ===
        'function'
    );
  }

  async registerPendingEnrollment(
    enrollmentId: string,
    request: Request,
  ): Promise<PendingEnrollmentSessionResult> {
    const pending = this.provider.sessionReferences?.pendingEnrollment;
    if (
      this.closing ||
      !RELAY_ENROLLMENT_ID_PATTERN.test(enrollmentId) ||
      !this.pendingEnrollmentCapabilities().available ||
      !pending?.register
    )
      return { kind: 'unavailable' };
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(10_000),
    ]);
    try {
      const headers = new Headers({ 'Content-Type': 'application/json' });
      const invitation = request.headers.get('x-station-invitation');
      if (invitation) headers.set('x-station-invitation', invitation);
      const bounded = new Request(request, { headers, signal });
      const result = await raceWithSignal(
        pending.register(enrollmentId, bounded),
        signal,
      );
      if (this.closing || signal.aborted) return { kind: 'unavailable' };
      return readPendingEnrollmentSessionResult(
        result,
        enrollmentId,
        this.now(),
      );
    } catch {
      return { kind: 'unavailable' };
    }
  }

  /** Candidate-only provider login; never publishes ordinary request identity. */
  async createPendingEnrollment(
    enrollmentId: string,
    request: Request,
  ): Promise<PendingEnrollmentSessionResult> {
    const pending = this.provider.sessionReferences?.pendingEnrollment;
    if (
      this.closing ||
      !RELAY_ENROLLMENT_ID_PATTERN.test(enrollmentId) ||
      !this.pendingEnrollmentCapabilities().available ||
      !pending
    )
      return { kind: 'unavailable' };
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(10_000),
    ]);
    try {
      const headers = new Headers(request.headers);
      // Provider-owned password verification must not adopt or forward any
      // browser/Device/continuation cookie. Only public request context such
      // as Origin and Content-Type may reach the provider hook.
      headers.delete('Cookie');
      headers.delete('Cookie2');
      headers.delete('Authorization');
      headers.delete(APPLICATION_SESSION_HEADER);
      headers.delete(APPLICATION_SESSION_PROOF_HEADER);
      headers.delete('Content-Length');
      const bounded = new Request(request, { headers, signal });
      const result = await raceWithSignal(
        pending.create(enrollmentId, bounded),
        signal,
      );
      if (this.closing || signal.aborted) return { kind: 'unavailable' };
      return readPendingEnrollmentSessionResult(
        result,
        enrollmentId,
        this.now(),
      );
    } catch {
      return { kind: 'unavailable' };
    }
  }

  /** Recheck an exact still-pending session; this never falls back to generic verify. */
  async verifyPendingEnrollment(
    enrollmentId: string,
    sessionId: string,
    callerSignal: AbortSignal,
  ): Promise<PendingEnrollmentSessionResult> {
    const pending = this.provider.sessionReferences?.pendingEnrollment;
    if (
      this.closing ||
      !RELAY_ENROLLMENT_ID_PATTERN.test(enrollmentId) ||
      !sessionId.trim() ||
      !this.pendingEnrollmentCapabilities().available ||
      !pending
    )
      return { kind: 'unavailable' };
    const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(10_000)]);
    try {
      const result = await raceWithSignal(
        pending.verify(enrollmentId, sessionId, signal),
        signal,
      );
      if (this.closing || signal.aborted) return { kind: 'unavailable' };
      const checked = readPendingEnrollmentSessionResult(
        result,
        enrollmentId,
        this.now(),
      );
      return checked.kind === 'pending' &&
        checked.session.sessionId !== sessionId
        ? { kind: 'invalid', reason: 'conflicting-identity' }
        : checked;
    } catch {
      return { kind: 'unavailable' };
    }
  }

  async promotePendingEnrollment(
    enrollmentId: string,
    sessionId: string,
    callerSignal: AbortSignal,
  ): Promise<void> {
    const pending = this.provider.sessionReferences?.pendingEnrollment;
    if (
      this.closing ||
      !RELAY_ENROLLMENT_ID_PATTERN.test(enrollmentId) ||
      !sessionId.trim() ||
      !this.pendingEnrollmentCapabilities().available ||
      !pending
    )
      throw new Error('Pending enrollment promotion is unavailable.');
    const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(10_000)]);
    const operation = Promise.resolve().then(() =>
      pending.promote(enrollmentId, sessionId, signal),
    );
    if (!(await awaitSettlementWithin(operation, 10_000)))
      throw new Error('Pending enrollment promotion is unconfirmed.');
    await operation;
  }

  async discardPendingEnrollment(
    enrollmentId: string,
    sessionId: string | undefined,
    callerSignal: AbortSignal,
  ): Promise<void> {
    const pending = this.provider.sessionReferences?.pendingEnrollment;
    if (
      this.closing ||
      !RELAY_ENROLLMENT_ID_PATTERN.test(enrollmentId) ||
      (sessionId !== undefined && !sessionId.trim()) ||
      !this.pendingEnrollmentCapabilities().available ||
      !pending
    )
      throw new Error('Pending enrollment cleanup is unavailable.');
    const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(10_000)]);
    const operation = Promise.resolve().then(() =>
      pending.discard(enrollmentId, sessionId, signal),
    );
    if (!(await awaitSettlementWithin(operation, 10_000)))
      throw new Error('Pending enrollment cleanup is unconfirmed.');
    await operation;
  }

  async verifySessionReference(
    sessionId: string,
    callerSignal: AbortSignal,
  ): Promise<ResolvedDeploymentAuthentication> {
    if (this.closing || !this.provider.sessionReferences?.verify)
      return { kind: 'unavailable' };
    const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(10_000)]);
    try {
      const result = this.resolveResult(
        await raceWithSignal(
          this.provider.sessionReferences.verify(sessionId, signal),
          signal,
        ),
      );
      if (this.closing || signal.aborted) return { kind: 'unavailable' };
      if (
        result.kind === 'authenticated' &&
        result.session.sessionId !== sessionId
      )
        return { kind: 'invalid', reason: 'conflicting-identity' };
      return result;
    } catch {
      return { kind: 'unavailable' };
    }
  }
  async revokeSessionReference(
    sessionId: string,
    callerSignal: AbortSignal,
  ): Promise<void> {
    if (this.closing || !this.provider.sessionReferences?.revoke)
      throw new Error('Account session revocation is unavailable.');
    const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(10_000)]);
    const operation = Promise.resolve().then(() =>
      this.provider.sessionReferences!.revoke(sessionId, signal),
    );
    if (!(await awaitSettlementWithin(operation, 10_000)))
      throw new Error('Account session revocation is unconfirmed.');
    await operation;
  }
  async loginVirtualSession(
    request: Request,
  ): Promise<ResolvedDeploymentAuthentication> {
    if (this.closing || !this.provider.sessionReferences?.login)
      return { kind: 'unavailable' };
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(10_000),
    ]);
    try {
      const bounded = new Request(request, { signal });
      const result = this.resolveResult(
        await raceWithSignal(
          this.provider.sessionReferences.login(bounded),
          signal,
        ),
      );
      return this.closing || signal.aborted ? { kind: 'unavailable' } : result;
    } catch {
      return { kind: 'unavailable' };
    }
  }

  private presentedCookies(request: Request): string[] {
    return (request.headers.get('cookie') ?? '')
      .split(';')
      .filter((entry) =>
        this.description.sessionCookies.includes(
          entry.trim().split('=')[0]!.trim(),
        ),
      );
  }

  current(request: Request): ResolvedDeploymentAuthentication | undefined {
    if (this.accountSetAside(request)) return { kind: 'absent' };
    if (this.closing || request.signal.aborted) return { kind: 'unavailable' };
    const result = this.requests.get(request)?.result;
    if (
      result?.kind === 'authenticated' &&
      Date.parse(result.session.expiresAt) <= this.now()
    ) {
      return { kind: 'invalid', reason: 'expired' };
    }
    return result ? structuredClone(result) : undefined;
  }
  // Retain the verified mechanism across request replacement. Removing
  // continuation headers must never turn that grant into direct sign-in.
  private directFingerprint(request: Request) {
    return createHash('sha256')
      .update(
        JSON.stringify([request.method, request.url, [...request.headers]]),
      )
      .digest('hex');
  }

  /** Only the reference can cross a restart. It is private to the owning host. */
  captureSharedTaskSession(request: Request) {
    const original = this.requests.get(request);
    const account = this.current(request);
    if (
      !original?.directFingerprint ||
      account?.kind !== 'authenticated' ||
      !this.provider.sessionReferences?.verify ||
      this.admissions.get(request)?.id !== account.principal.id
    )
      return undefined;
    const verified = this.captureCurrentSession(request);
    const current = () =>
      this.requests.get(request) === original &&
      this.directFingerprint(request) === original.directFingerprint &&
      verified();
    if (!current()) return undefined;
    const { sessionId, authenticatedAt, expiresAt } = account.session;
    const reference = {
      kind: 'provider-session' as const,
      issuer: account.issuer,
      principalId: account.principal.id,
      sessionId,
      authenticatedAt,
      expiresAt,
    };
    return {
      kind: reference.kind,
      principalId: reference.principalId,
      reference,
      current,
    };
  }

  /** For the original server-held record only, never an identifier from a client. */
  async recoverSharedTaskSession(value: unknown, signal: AbortSignal) {
    const parsed = sharedTaskSessionReference.safeParse(value);
    if (!parsed.success || signal.aborted) return undefined;
    const expected = parsed.data;
    if (
      expected.issuer !== this.description.issuer ||
      Date.parse(expected.expiresAt) <= this.now()
    )
      return undefined;
    const account = await this.verifySessionReference(
      expected.sessionId,
      signal,
    );
    if (
      account.kind !== 'authenticated' ||
      account.principal.id !== expected.principalId ||
      account.session.authenticatedAt !== expected.authenticatedAt ||
      account.session.expiresAt !== expected.expiresAt
    )
      return undefined;
    const verified = this.captureVerifiedSession(account.session);
    const current = () => !signal.aborted && verified();
    if (!current()) return undefined;
    return { kind: expected.kind, principalId: expected.principalId, current };
  }

  /** Capture verified identity and transport; the returned witness re-reads the owner. */
  captureCurrentSession(request: Request): () => boolean {
    const captured = this.current(request);
    const cookie = request.headers.get('cookie');
    if (captured?.kind !== 'authenticated') return () => false;
    const continuationHeaders = [
      APPLICATION_SESSION_HEADER,
      APPLICATION_SESSION_PROOF_HEADER,
      APPLICATION_SESSION_NATIVE_HEADER,
      APPLICATION_SESSION_NATIVE_PROOF_HEADER,
    ].map((name) => [name, request.headers.get(name)] as const);
    const ownerCurrent = this.hasContinuation(request)
      ? this.continuation?.captureCurrentSession?.(request)
      : this.captureVerifiedSession(captured.session);
    return () => {
      const current = this.current(request);
      if (
        current?.kind !== 'authenticated' ||
        request.headers.get('cookie') !== cookie ||
        continuationHeaders.some(
          ([name, value]) => value !== request.headers.get(name),
        ) ||
        current.issuer !== captured.issuer ||
        current.principal.id !== captured.principal.id ||
        JSON.stringify(current.session) !== JSON.stringify(captured.session)
      )
        return false;
      return ownerCurrent?.() === true;
    };
  }

  /** The provider receives its original verified session, before continuation expiry clipping. */
  captureVerifiedSession(
    session: VerifiedAuthenticationSession,
  ): () => boolean {
    const standing = this.verifiedSessionStanding(session);
    return () => standing() === 'allowed';
  }

  /** `cannot-say` for a provider with no answer of its own on this Station. */
  verifiedSessionStanding(
    session: VerifiedAuthenticationSession,
  ): () => SessionStanding | 'cannot-say' {
    const captured = structuredClone(session);
    return () => {
      if (this.closing) return 'unknown';
      if (Date.parse(captured.expiresAt) <= this.now()) return 'ended';
      if (!this.provider.isVerifiedSessionCurrent) return 'cannot-say';
      try {
        return this.provider.isVerifiedSessionCurrent(captured)
          ? 'allowed'
          : 'ended';
      } catch {
        return 'unknown';
      }
    };
  }

  /**
   * Whether the session this request signed in with still stands, from what
   * this Station holds; no provider is called. `undefined` when the request
   * has no account session, or its provider cannot say locally: the account
   * response guard still asks that provider before each delivered chunk.
   */
  captureSessionStanding(
    request: Request,
  ): (() => SessionStanding) | undefined {
    const captured = this.current(request);
    if (captured?.kind !== 'authenticated' || !this.admissions.has(request))
      return undefined;
    // It holds the provider's own session, and both of the times it can end.
    if (this.hasContinuation(request))
      return this.continuation?.captureSessionStanding?.(request);
    // Only a provider that has no answer of its own here is left to the guard.
    // One that is busy right now is asked again.
    if (!this.provider.isVerifiedSessionCurrent) return undefined;
    const own = this.verifiedSessionStanding(captured.session);
    return () => {
      const standing = own();
      return standing === 'cannot-say' ? 'unknown' : standing;
    };
  }

  /** Historical request admission, used only to require a fresh check before response delivery. */
  admittedPrincipalSnapshot(request: Request): PrincipalRef | undefined {
    if (this.accountSetAside(request)) return undefined;
    const principal = this.admissions.get(request);
    return principal ? structuredClone(principal) : undefined;
  }

  /**
   * The address a request came from, as the request boundary established it.
   * Only bounds how many checks one address has in progress.
   */
  setCallerAddress(request: Request, address: string): void {
    this.callerAddresses.set(request, address);
  }

  /** Carry only a previously verified result through the runtime's bounded-body replacement. */
  transferRequest(source: Request, replacement: Request): void {
    if (source.url !== replacement.url || source.method !== replacement.method)
      throw new Error(
        'Account authority cannot move to a different request target.',
      );
    const address = this.callerAddresses.get(source);
    if (address) this.callerAddresses.set(replacement, address);
    const original = this.requests.get(source);
    if (original) {
      const transferred = structuredClone(original);
      if (
        transferred.directFingerprint &&
        (source.signal.aborted ||
          this.directFingerprint(source) !== transferred.directFingerprint ||
          this.directFingerprint(replacement) !== transferred.directFingerprint)
      )
        delete transferred.directFingerprint;
      this.requests.set(replacement, transferred);
    }
    const admitted = this.admissions.get(source);
    if (admitted) this.admissions.set(replacement, structuredClone(admitted));
    this.continuation?.transferRequest(source, replacement);
  }

  /** Reconcile separately verified people at the one account identity owner. */
  resolvePrincipal(
    request: Request,
    corroborating: readonly PrincipalRef[] = [],
  ): PrincipalRef | undefined {
    const account = this.current(request);
    if (!account || account.kind === 'absent') return undefined;
    if (account.kind !== 'authenticated')
      throw new PrincipalUnresolvedError(
        'Account authentication is no longer valid.',
      );
    if (
      corroborating.some((principal) => principal.id !== account.principal.id)
    )
      throw new PrincipalUnresolvedError(
        'Account authentication conflicts with the verified person.',
      );
    return account.principal;
  }

  async handle(request: Request, relativePath: string): Promise<Response> {
    if (this.closing)
      return Response.json(
        { error: { code: 'authentication_unavailable' } },
        { status: 503 },
      );
    if (this.hasNativeContinuation(request))
      return Response.json(
        { error: { code: 'authentication_operation_unsupported' } },
        { status: 404, headers: { 'Cache-Control': 'no-store' } },
      );
    if (
      !this.description.endpoints.some(
        (endpoint) =>
          endpoint.path === relativePath &&
          endpoint.methods.some((method) => method === request.method),
      )
    ) {
      return Response.json(
        { error: { code: 'authentication_operation_unsupported' } },
        { status: 404 },
      );
    }
    try {
      if (
        this.hasContinuation(request) &&
        this.description.endpoints.some(
          (endpoint) =>
            endpoint.path === relativePath && endpoint.operation === 'logout',
        )
      ) {
        if (!this.continuation)
          throw new Error('Application sessions are unavailable.');
        await this.continuation.revoke(request);
        return Response.json(
          { success: true },
          { headers: { 'Cache-Control': 'no-store' } },
        );
      }
      const signal = AbortSignal.any([
        request.signal,
        AbortSignal.timeout(10_000),
      ]);
      const bounded = new Request(request.url, {
        method: request.method,
        headers: request.headers,
        signal,
        ...(request.method === 'GET' || request.method === 'HEAD'
          ? {}
          : { body: request.body, duplex: 'half' as const }),
      });
      const response = await raceWithSignal(
        this.provider.handle(bounded),
        signal,
      );
      if (this.closing || signal.aborted)
        throw new Error('Authentication operation retired.');
      const headers = new Headers(response.headers);
      headers.set('Cache-Control', 'no-store');
      return new Response(response.body, { status: response.status, headers });
    } catch {
      logger.error('Deployment authentication operation is unavailable.');
      return Response.json(
        { error: { code: 'authentication_unavailable' } },
        { status: 503 },
      );
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    this.closePromise ??= Promise.resolve()
      .then(() => this.provider.close?.())
      .catch((error) => {
        this.closePromise = undefined;
        throw error;
      });
    await this.closePromise;
  }

  async authenticate(
    request: Request,
    purpose?: 'pairing',
  ): Promise<ResolvedDeploymentAuthentication> {
    if (this.accountSetAside(request)) return { kind: 'absent' };
    if (this.closing) return { kind: 'unavailable' };
    this.started = true;
    let result: ResolvedDeploymentAuthentication;
    const nativeContinuation = this.hasNativeContinuation(request);
    const browserContinuation = this.hasBrowserContinuation(request);
    const directFingerprint =
      !nativeContinuation &&
      !browserContinuation &&
      this.provider.sessionReferences?.verify &&
      this.provider.isVerifiedSessionCurrent &&
      this.presentedCookies(request).length === 1
        ? this.directFingerprint(request)
        : undefined;
    if (nativeContinuation || browserContinuation) {
      result =
        nativeContinuation && browserContinuation
          ? { kind: 'invalid', reason: 'conflicting-identity' }
          : nativeContinuation
            ? this.continuation?.authenticateNative
              ? await this.continuation.authenticateNative(request)
              : { kind: 'invalid', reason: 'invalid-credential' }
            : this.continuation
              ? await this.continuation.authenticate(request)
              : { kind: 'invalid', reason: 'invalid-credential' };
      if (this.presentedCookies(request).length) {
        const cookie = await this.resolve(request);
        if (cookie.kind !== 'authenticated') result = cookie;
        else if (
          result.kind === 'authenticated' &&
          cookie.principal.id !== result.principal.id
        )
          result = { kind: 'invalid', reason: 'conflicting-identity' };
      }
    } else {
      result = await this.resolve(request);
      // A valid session is a candidate for review. The pairing routes still
      // enforce required binding and recheck an approved account at exchange.
      if (
        purpose === 'pairing' &&
        result.kind === 'invalid' &&
        result.reason !== 'conflicting-identity' &&
        this.presentedCookies(request).length === 1
      )
        result = { kind: 'absent' };
    }
    if (this.closing) return { kind: 'unavailable' };
    // Project guards authenticate one Request again before each release.
    // Keep its original witness only across consecutive, identical verified
    // direct reads. A refusal or any change permanently ends that witness,
    // even if the original cookie and session later return.
    const previous = this.requests.get(request);
    if (
      directFingerprint &&
      result.kind === 'authenticated' &&
      previous?.directFingerprint === directFingerprint &&
      isDeepStrictEqual(previous.result, result)
    )
      return result;
    this.requests.set(request, {
      result: structuredClone(result),
      directFingerprint:
        result.kind === 'authenticated' ? directFingerprint : undefined,
    });
    if (result.kind === 'authenticated' && !this.admissions.has(request))
      this.admissions.set(request, structuredClone(result.principal));
    return result;
  }

  private async resolve(
    request: Request,
  ): Promise<ResolvedDeploymentAuthentication> {
    try {
      if (request.signal.aborted) return { kind: 'unavailable' };
      const presented = this.presentedCookies(request);
      if (!presented.length) return { kind: 'absent' };
      if (
        presented.length !== 1 ||
        !presented[0]!.split('=').slice(1).join('=').trim()
      )
        return { kind: 'invalid', reason: 'invalid-credential' };
      const verify = async (signal: AbortSignal) =>
        this.resolveResult(
          await this.provider.authenticate({
            url: request.url,
            method: request.method,
            headers: new Headers(request.headers),
            signal,
          }),
        );
      const checked = await this.checks.run<ResolvedDeploymentAuthentication>(
        presented[0]!.trim(),
        this.callerAddresses.get(request) ?? '<absent>',
        async (hold) => {
          const signal = AbortSignal.any([
            request.signal,
            AbortSignal.timeout(10_000),
          ]);
          if (signal.aborted) return { kind: 'unavailable' };
          const result = await raceWithSignal(hold(verify(signal)), signal);
          return request.signal.aborted ? { kind: 'unavailable' } : result;
        },
        // Remember a verified session for its own lifetime, under the person,
        // so someone returning after a break still has their own places. Each
        // person has their own share of what is remembered.
        (result) =>
          result.kind === 'authenticated'
            ? {
                principal: result.principal.id,
                expiresAt: Date.parse(result.session.expiresAt),
              }
            : undefined,
      );
      // No place came free: the session was not judged.
      return checked ?? { kind: 'unavailable' };
    } catch {
      // Provider exceptions may contain credentials or callback query values.
      logger.error(
        'Deployment authentication provider failed to resolve a request.',
      );
      return { kind: 'unavailable' };
    }
  }

  private resolveResult(result: unknown): ResolvedDeploymentAuthentication {
    const parsed = readDeploymentAuthenticationResult(result, this.now());
    if (parsed.kind === 'absent')
      return { kind: 'invalid', reason: 'invalid-credential' };
    if (parsed.kind !== 'authenticated') return parsed;
    const session = parsed.session;
    // Hash the unambiguous exact pair to keep PrincipalRef bounded without
    // exposing upstream identifiers. Display/contact changes do not merge people.
    return {
      kind: 'authenticated',
      issuer: this.description.issuer,
      principal: deploymentAccountPrincipal(
        this.description.issuer,
        session.subject,
        session.displayName,
      ),
      session,
    };
  }
}
