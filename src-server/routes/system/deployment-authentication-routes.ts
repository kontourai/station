import {
  ACCOUNT_AUTHENTICATION_FAILURE_HEADER,
  APPLICATION_SESSION_NATIVE_HEADER,
  APPLICATION_SESSION_NATIVE_PROOF_HEADER,
} from '@kontourai/station-contracts/application-session';
import { DEPLOYMENT_AUTHENTICATION_BASE_PATH } from '@kontourai/station-contracts/deployment-authentication';
import { AUTH_RATE_LIMITED_ERROR_CODE } from '@kontourai/station-contracts/http';
import { NATIVE_DEVICE_PROOF_HEADER } from '@kontourai/station-contracts/native-device-proof';
import type {
  ProjectInvitationPreview,
  ProjectMembershipScope,
} from '@kontourai/station-contracts/project-membership';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v3';
import { accountCheckNetworkKey } from '../../security/account-session-checks.js';
import { changesSignedInAccount } from '../../security/device-person.js';
import {
  attestedBrowserVisibleHost,
  attestedProxyPeerAddress,
  getDirectSocketAddress,
  getRuntimeNativeDeviceProofPrincipal,
  isRuntimeNativeDeviceProofCurrent,
  RuntimeAuthFailureLimiter,
} from '../../security/runtime-request-security.js';
import { readVerifiedNativeVirtualApplicationRequest } from '../../services/connections/virtual-application.js';
import { localAccountSignOutOrigin } from '../../services/identity/account-signout-origins.js';
import type { LoadedDeploymentAuthentication } from '../../services/identity/deployment-authentication-loader.js';
import { ProjectMembershipRefusal } from '../../services/projects/project-membership-store.js';

/** Narrow account endpoint owner. Loading this surface grants no personal-device API scope. */
export function createDeploymentAuthenticationRoutes(
  authentication?: LoadedDeploymentAuthentication,
  acceptInvitation?: (
    request: Request,
    token: string,
    environment: unknown,
  ) => Promise<ProjectMembershipScope>,
  previewInvitation?: (token: string) => Promise<ProjectInvitationPreview>,
  signOutBrowserOrigins: readonly string[] = [],
  /** Somebody signed in or out where this request came from. */
  signedInOrOut?: (request: Request) => void,
  dynamicRoutesEnabled?: () => boolean,
) {
  const app = new Hono();
  const attempts = new RuntimeAuthFailureLimiter({ maxFailures: 120 });
  // Live guests verify both sides of a protected read. Allow two such
  // operations per second on average, charged only after authentication.
  // Pending, failed and excess checks retain the smaller shared peer limit.
  const sessionReads = new RuntimeAuthFailureLimiter({ maxFailures: 240 });
  const sessionReservations = new WeakMap<
    Request,
    { peer: string; release(): void }
  >();
  const browserBodyLimit = bodyLimit({ maxSize: 32 * 1024 });
  const nativeAdmissions = new WeakMap<Request, string>();
  app.use('*', async (c, next) => {
    const request = c.req.raw;
    const nativeAttempt =
      request.method === 'POST' &&
      new URL(request.url).pathname ===
        `${DEPLOYMENT_AUTHENTICATION_BASE_PATH}/accept-invitation` &&
      request.headers.has(NATIVE_DEVICE_PROOF_HEADER);
    if (!nativeAttempt) return browserBodyLimit(c, next);
    const facts = readVerifiedNativeVirtualApplicationRequest(request);
    const principal = getRuntimeNativeDeviceProofPrincipal(request);
    if (
      !authentication ||
      !facts ||
      !principal ||
      !isRuntimeNativeDeviceProofCurrent(request) ||
      ['origin', 'cookie', 'cookie2', 'authorization'].some((header) =>
        request.headers.has(header),
      ) ||
      !request.headers.has(APPLICATION_SESSION_NATIVE_HEADER) ||
      !request.headers.has(APPLICATION_SESSION_NATIVE_PROOF_HEADER)
    )
      return c.json({ error: { code: 'native_account_request_invalid' } }, 403);
    const account = await authentication.service.authenticate(request);
    if (account.kind !== 'authenticated') {
      c.header(ACCOUNT_AUTHENTICATION_FAILURE_HEADER, 'account');
      return c.json(
        { error: { code: 'account_authentication_required' } },
        account.kind === 'unavailable' ? 503 : 401,
      );
    }
    if (
      readVerifiedNativeVirtualApplicationRequest(request) !== facts ||
      !isRuntimeNativeDeviceProofCurrent(request)
    )
      return c.json(
        { error: { code: 'native_device_proof_device_not_current' } },
        403,
      );
    nativeAdmissions.set(request, principal.deviceId);
    // Runtime native Device admission already buffered and authenticated these exact <=16KiB bytes.
    // Preserving this Request also preserves its private peer and Device/account provenance.
    await next();
    const current = await authentication.service.authenticate(request);
    if (
      current.kind !== 'authenticated' ||
      current.principal.id !== account.principal.id
    ) {
      c.header(ACCOUNT_AUTHENTICATION_FAILURE_HEADER, 'account');
      return c.json(
        { error: { code: 'account_authentication_required' } },
        current.kind === 'unavailable' ? 503 : 401,
      );
    }
    if (
      readVerifiedNativeVirtualApplicationRequest(request) !== facts ||
      !isRuntimeNativeDeviceProofCurrent(request)
    )
      return c.json(
        { error: { code: 'native_device_proof_device_not_current' } },
        403,
      );
    return c.res;
  });
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!authentication)
      return c.json({ error: { code: 'authentication_not_configured' } }, 501);
    const origin = c.req.header('Origin');
    const signOutOrigin = localAccountSignOutOrigin(
      c.req.raw,
      signOutBrowserOrigins,
    );
    const origins = [
      ...(authentication.allowedBrowserOrigins ?? [
        authentication.publicOrigin,
      ]),
      ...(signOutOrigin ? [signOutOrigin] : []),
    ];
    if (origin && !origins.includes(origin))
      return c.json({ error: { code: 'origin_forbidden' } }, 403);
    const nativeDeviceId = nativeAdmissions.get(c.req.raw);
    if (
      c.req.method === 'POST' &&
      !nativeDeviceId &&
      (!origin || !origins.includes(origin))
    )
      return c.json({ error: { code: 'origin_required' } }, 403);
    const peer = nativeDeviceId
      ? `native-device:${nativeDeviceId}`
      : accountCheckNetworkKey(
          attestedProxyPeerAddress({
            environment: c.env,
            header: (name) => c.req.header(name),
          }) ??
            getDirectSocketAddress(c.env) ??
            '<absent>',
        );
    const sessionRead =
      c.req.method === 'GET' &&
      c.req.path === `${DEPLOYMENT_AUTHENTICATION_BASE_PATH}/session`;
    // The page's own description is answered from memory and costs nothing, so
    // other people's failed sign-ins never keep someone from the sign-in page.
    // Everything else here, reads included, can reach the provider: it spends
    // the address's allowance (a session read, its own below).
    const description =
      c.req.method === 'GET' &&
      c.req.path === DEPLOYMENT_AUTHENTICATION_BASE_PATH;
    const charged = !sessionRead && !description;
    const retryAfter = attempts.retryAfterSeconds(peer);
    if (sessionRead && retryAfter !== undefined) {
      // A session that verifies is answered even over the address's limit. A
      // provider that cannot answer is 503, so the account page keeps retrying
      // rather than reading the limit as a refusal.
      const result = await authentication.service.authenticate(c.req.raw);
      if (result.kind === 'unavailable')
        return c.json({ error: { code: 'authentication_unavailable' } }, 503);
      if (result.kind !== 'authenticated') {
        c.header('Retry-After', String(retryAfter));
        return c.json({ error: { code: AUTH_RATE_LIMITED_ERROR_CODE } }, 429);
      }
    } else if (charged && retryAfter !== undefined) {
      c.header('Retry-After', String(retryAfter));
      return c.json({ error: { code: AUTH_RATE_LIMITED_ERROR_CODE } }, 429);
    }
    // Reserve before the asynchronous adapter so concurrent attempts are bounded.
    if (sessionRead) {
      sessionReservations.set(c.req.raw, {
        peer,
        release: attempts.reserveAttempt(peer),
      });
    } else if (charged) {
      attempts.recordFailure(peer);
    }
    await next();
  });
  app.get('/', (c) => {
    const provider = authentication!;
    const data = provider.service.describe();
    if (!('accountDirectory' in provider)) return c.json({ data });
    // An approved address can still be opened with the picker off. Provider
    // sign-in always requires the public origin for its callback.
    const pickerEnabled = dynamicRoutesEnabled?.() === true;
    if (!pickerEnabled && !data.externalLogins?.length) return c.json({ data });
    // Same-origin GETs usually have no Origin header. The Station UI proxy
    // attests the browser-facing authority. These hints only narrow the menu,
    // never admit a request or alter a provider's ceremony checks.
    const origin = c.req.header('Origin');
    const host =
      attestedBrowserVisibleHost({
        environment: c.env,
        header: (name) => c.req.header(name),
      }) ?? new URL(c.req.url).host;
    const alternate = provider.allowedBrowserOrigins?.some(
      (candidate) =>
        candidate !== provider.publicOrigin &&
        candidate.startsWith('https://') &&
        (origin ? origin === candidate : host === new URL(candidate).host),
    );
    if (!alternate) return c.json({ data });
    return c.json({
      data: {
        ...data,
        externalLogins: [],
        endpoints: data.endpoints.filter(
          ({ operation, path }) =>
            (!pickerEnabled || !operation.startsWith('passkey-')) &&
            !path.startsWith('/oidc/') &&
            operation !== 'callback',
        ),
      },
    });
  });
  app.get('/session', async (c) => {
    const result = await authentication!.service.authenticate(c.req.raw);
    if (result.kind !== 'authenticated')
      return c.json(
        {
          error: {
            code:
              result.kind === 'unavailable'
                ? 'authentication_unavailable'
                : 'authentication_required',
          },
        },
        result.kind === 'unavailable' ? 503 : 401,
      );
    // Live collaboration verifies the account around every protected read.
    // Charge a verified read to that person. Failed and pending checks still
    // consume the same peer allowance as before, including across accounts.
    const reservation = sessionReservations.get(c.req.raw);
    if (reservation) {
      const key = JSON.stringify([reservation.peer, result.principal.id]);
      const retryAfter = sessionReads.retryAfterSeconds(key);
      if (retryAfter !== undefined) {
        c.header('Retry-After', String(retryAfter));
        return c.json({ error: { code: AUTH_RATE_LIMITED_ERROR_CODE } }, 429);
      }
      sessionReads.recordFailure(key);
      reservation.release();
    }
    return c.json({
      data: {
        principal: result.principal,
        issuer: result.issuer,
        expiresAt: result.session.expiresAt,
        contacts: result.session.contacts,
        stationName: authentication!.stationName?.(),
      },
    });
  });
  const invitationOperation = async (
    c: Context,
    operation?: (
      token: string,
    ) => Promise<
      | ProjectInvitationPreview
      | { scope: ProjectMembershipScope; grantsDeviceAccess: false }
    >,
  ) => {
    if (!operation)
      return c.json({ error: { code: 'project_sharing_unavailable' } }, 501);
    try {
      const body = z
        .object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
        .strict()
        .parse(await c.req.json());
      return c.json({ data: await operation(body.token) });
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError)
        return c.json({ error: { code: 'invalid_invitation_request' } }, 400);
      if (error instanceof ProjectMembershipRefusal)
        return c.json(
          { error: { code: `project_access_${error.code}` } },
          error.code === 'unavailable'
            ? 503
            : error.code === 'forbidden'
              ? 403
              : 409,
        );
      return c.json({ error: { code: 'project_access_unavailable' } }, 503);
    }
  };
  app.post('/invitation-preview', (c) =>
    invitationOperation(c, previewInvitation),
  );
  app.post('/accept-invitation', (c) =>
    invitationOperation(
      c,
      acceptInvitation
        ? async (token) => ({
            scope: await acceptInvitation(c.req.raw, token, c.env),
            grantsDeviceAccess: false,
          })
        : undefined,
    ),
  );
  const forward = async (c: Context) => {
    // The mounted route path is stripped only at its fixed, Station-owned base.
    const path = new URL(c.req.url).pathname.slice(
      DEPLOYMENT_AUTHENTICATION_BASE_PATH.length,
    );
    const { service } = authentication!;
    const request = c.req.raw;
    const response = await service.handle(request, path);
    const { sessionCookies, endpoints } = service.describe();
    const signsOut = endpoints.some(
      (endpoint) => endpoint.path === path && endpoint.operation === 'logout',
    );
    if (
      (signsOut && response.ok) ||
      changesSignedInAccount(request, response, sessionCookies)
    )
      signedInOrOut?.(request);
    return response;
  };
  app.get('/*', forward);
  app.post('/*', forward);
  return app;
}
