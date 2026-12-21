/**
 * Host enrollment over the pinned local listener (#6019,
 * `docs/design/local-host-trust.md`): the one way the Station app or CLI on
 * this computer is issued a credential for this Station.
 *
 * Both routes are public in the route table because the caller has no
 * credential yet. What authorizes them is checked here and in
 * {@link HostEnrollmentRequests}: the request arrived on the pinned
 * listener, straight from this computer, carrying no credential of any
 * kind, and proves a nonce only the owner of the Station home could write.
 *
 * Nothing is counted before a proof holds. A request that names no request
 * file costs one file lookup and a request for no pending challenge one map
 * lookup, so a caller that cannot write to the home can neither be issued a
 * credential nor use up the limits and lock the owner out. The limits (five
 * reservations a minute, three pending) apply to proven requests.
 *
 * The `browser` and `api-docs` purposes issue no credential. Each mints a
 * single-use browser sign-in link, `browser` the one `station open` prints
 * and `api-docs` the one the tray's API docs launcher carries, into the same
 * slots the per-boot secret's `pairing/mint-ui-bootstrap` exchange uses, so
 * the browser redeems it on the ordinary `pairing/ui-bootstrap` route and
 * never holds a host-enrolled bearer. Each purpose has its own slot, so one
 * link never spends the other (#1259).
 */

import {
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
  PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH,
} from '@kontourai/station-contracts/environment-security';
import type { HostEnrollmentPurpose } from '@kontourai/station-shared/host-enrollment';
import type { Context } from 'hono';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import type {
  HostEnrollmentRefusal,
  HostEnrollmentRequests,
} from '../../security/host-enrollment-requests.js';
import { pinnedHostScopePin } from '../../security/pinned-host-scope.js';
import { classifyRuntimePeer } from '../../security/runtime-request-security.js';
import type { UiBootstrapCapabilities } from '../../security/ui-bootstrap-capabilities.js';
import {
  PINNED_LOCAL_HOST_PREVIEW,
  type PinnedHostListener,
} from '../../services/connections/pinned-host-listener.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import { identifyIngress } from '../../services/identity/identity-source.js';
import {
  DevicePairingError,
  type DevicePairingService,
} from '../../services/ssh/device-pairing-service.js';
import type { StationHttpApp } from '../bootstrap/station-http-app.js';

const MAX_BODY_BYTES = 2_048;

const REFUSAL_STATUS: Record<
  HostEnrollmentRefusal,
  400 | 403 | 409 | 410 | 429
> = {
  invalid_request: 400,
  enrollment_expired: 410,
  enrollment_refused: 403,
  enrollment_limited: 429,
  home_unsafe: 409,
};

export interface HostEnrollmentAuditRecord {
  readonly event:
    | 'station.host_enrollment.issued'
    | 'station.host_enrollment.refused';
  readonly purpose?: HostEnrollmentPurpose;
  readonly reason?: string;
  readonly deviceId?: string;
  readonly timestamp: number;
}

export interface HostEnrollmentRouteOptions {
  pairing: DevicePairingService;
  /** The runtime's pinned listener, absent until the runtime has one. */
  listener: () => PinnedHostListener | undefined;
  /**
   * Where the `browser` and `api-docs` purposes mint their sign-in links.
   * Without it both are refused.
   */
  uiBootstrap?: UiBootstrapCapabilities;
  audit?: (record: HostEnrollmentAuditRecord) => void;
  /** Told of every credential issued, so the person can be notified. */
  issued?: (event: {
    purpose: 'desktop' | 'cli';
    deviceId: string;
    deviceName: string;
  }) => void;
  now?: () => number;
}

export function configureHostEnrollmentRoutes(
  app: StationHttpApp,
  options: HostEnrollmentRouteOptions,
): void {
  const now = options.now ?? Date.now;
  options.listener()?.bindEnvironment(() => options.pairing.environmentId());

  /** The request state, or the response that refuses this caller. */
  const admit = (c: Context): HostEnrollmentRequests | Response => {
    const listener = options.listener();
    const enrollment = listener?.enrollment();
    if (!listener || !enrollment) {
      return c.json(
        new FeaturePreviewDisabledError(
          PINNED_LOCAL_HOST_PREVIEW.id,
          PINNED_LOCAL_HOST_PREVIEW.label,
        ).refusal,
        404,
      );
    }
    const peer = (
      c.env as { incoming?: { socket?: { remoteAddress?: string } } }
    )?.incoming?.socket?.remoteAddress;
    if (
      pinnedHostScopePin() === undefined ||
      pinnedHostScopePin() !== listener.pin() ||
      classifyRuntimePeer(peer).peerClass !== 'loopback' ||
      identifyIngress(c) !== null
    ) {
      return c.json({ error: 'pinned_listener_required' }, 403);
    }
    // A caller that already holds a credential, or a browser carrying a
    // session, has no business here: enrollment is how a client with
    // nothing gets its first credential.
    if (
      c.req.header('authorization') !== undefined ||
      c.req.header('cookie') !== undefined ||
      c.req.header('origin') !== undefined
    ) {
      return c.json({ error: 'credential_not_allowed' }, 403);
    }
    if (new URL(c.req.url).search) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    return enrollment;
  };

  const readBody = async (
    request: Request,
  ): Promise<Record<string, unknown> | undefined> => {
    const result = await readBoundedRequestBody(request, MAX_BODY_BYTES);
    if (result.status !== 'ok') return undefined;
    try {
      const value: unknown = JSON.parse(result.body);
      return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  };

  const refuse = (
    c: Context,
    reason: HostEnrollmentRefusal,
    detail: {
      purpose?: HostEnrollmentPurpose;
      retryAfterSeconds?: number;
    } = {},
  ): Response => {
    options.audit?.({
      event: 'station.host_enrollment.refused',
      reason,
      ...(detail.purpose ? { purpose: detail.purpose } : {}),
      timestamp: now(),
    });
    return c.json(
      { error: reason },
      REFUSAL_STATUS[reason],
      detail.retryAfterSeconds === undefined
        ? undefined
        : { 'Retry-After': String(detail.retryAfterSeconds) },
    );
  };

  app.post(PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH, async (c) => {
    c.header('Cache-Control', 'no-store');
    const enrollment = admit(c);
    if (enrollment instanceof Response) return enrollment;
    const body = await readBody(c.req.raw);
    if (!body) return refuse(c, 'invalid_request');
    const reservation = enrollment.reserve({
      id: body.id,
      clientId: body.clientId,
      environmentId: body.environmentId,
      purpose: body.purpose,
      deviceKey: body.deviceKey,
      deviceName: body.deviceName,
      mac: body.mac,
    });
    if (reservation.kind === 'refused') {
      return refuse(c, reservation.reason, {
        retryAfterSeconds: reservation.retryAfterSeconds,
      });
    }
    return c.json(
      { challenge: reservation.challenge, expiresAt: reservation.expiresAt },
      200,
    );
  });

  app.post(
    `${PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH}/:id/complete`,
    async (c) => {
      c.header('Cache-Control', 'no-store');
      const enrollment = admit(c);
      if (enrollment instanceof Response) return enrollment;
      // The body is read first; from here to the decision nothing awaits.
      const body = await readBody(c.req.raw);
      const completion = enrollment.complete(c.req.param('id'), {
        mac: body?.mac,
        signature: body?.signature,
      });
      if (completion.kind === 'refused') {
        return refuse(c, completion.reason);
      }
      const { transcript } = completion;
      if (
        transcript.purpose === 'browser' ||
        transcript.purpose === 'api-docs'
      ) {
        if (!options.uiBootstrap) {
          return refuse(c, 'enrollment_refused', {
            purpose: transcript.purpose,
          });
        }
        // A fresh link replaces any unspent link for the same slot, as the
        // per-boot secret's mint does.
        const token = options.uiBootstrap.mint(
          transcript.purpose === 'browser' ? 'launcher' : 'api-docs',
        );
        options.audit?.({
          event: 'station.host_enrollment.issued',
          purpose: transcript.purpose,
          timestamp: now(),
        });
        return c.json(
          {
            environmentId: options.pairing.environmentId(),
            token,
            path: PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
          },
          200,
        );
      }
      const listener = options.listener();
      const port = listener?.port();
      if (!listener || port === undefined) {
        return refuse(c, 'enrollment_expired', {
          purpose: transcript.purpose,
        });
      }
      try {
        const { replacement: _replacement, ...result } =
          options.pairing.mintDeviceSession({
            endpoint: `https://127.0.0.1:${port}`,
            deviceName: transcript.deviceName,
            clientInstanceId: transcript.clientId,
            locality: 'home-possession',
            mintKind:
              transcript.purpose === 'desktop' ? 'desktop-host' : 'cli-host',
            hostEnrollment: {
              pin: transcript.pin,
              deviceKey: transcript.deviceKey,
            },
          });
        options.audit?.({
          event: 'station.host_enrollment.issued',
          purpose: transcript.purpose,
          deviceId: result.device.id,
          timestamp: now(),
        });
        try {
          options.issued?.({
            purpose: transcript.purpose,
            deviceId: result.device.id,
            deviceName: result.device.name,
          });
        } catch {
          // Telling the person is best effort; the credential is issued.
        }
        return c.json(result, 200);
      } catch (error) {
        const limited =
          error instanceof DevicePairingError &&
          (error.code === 'unattributed_credential_quota_reached' ||
            error.code === 'identity_credential_quota_reached');
        return refuse(
          c,
          limited ? 'enrollment_limited' : 'enrollment_refused',
          { purpose: transcript.purpose },
        );
      }
    },
  );
}
