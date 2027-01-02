/**
 * What the Station app on this computer needs beside enrollment (#6019,
 * `docs/design/local-host-trust.md`): nonces for device proofs, and the
 * cutover from the per-boot secret to host enrollment.
 *
 * - `POST /api/auth/device-proof/nonce` issues a single-use nonce to the
 *   enrolled `desktop-host` device asking, on the pinned listener only. The
 *   app signs it into the proof of a privileged request
 *   (`@kontourai/station-shared/host-device-proof`).
 * - `GET /api/pairing/local-host/cutover` says whether, and when, this home
 *   cut over: `{ cutOver, cutoverAt }`, the time `null` when unknown.
 * - `POST /api/pairing/local-host/cutover` takes the cutover
 *   (`security/local-host-cutover.ts`). Only the operator credential or the
 *   Station app with a device proof may, and only while the pinned listener
 *   is up, so the replacement exists before the old way is retired.
 * - `POST /api/pairing/devices/self/rotate` replaces the Station app's own
 *   credential with one it generated, on the pinned listener with a device
 *   proof. The old one keeps working until the new one is first used or
 *   five minutes pass. Retrying with the value already current changes
 *   nothing and answers the same.
 */
import { HOST_DEVICE_PROOF_NONCE_PATH } from '@kontourai/station-shared/host-device-proof';
import type { Context } from 'hono';
import { UNREADABLE_LOCAL_HOST_CUTOVER } from '../../security/local-host-cutover.js';
import { pinnedHostScopePin } from '../../security/pinned-host-scope.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  isCurrentDesktopOperator,
} from '../../security/runtime-request-security.js';
import {
  PINNED_LOCAL_HOST_PREVIEW,
  type PinnedHostListener,
} from '../../services/connections/pinned-host-listener.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import {
  DevicePairingError,
  type DevicePairingService,
} from '../../services/ssh/device-pairing-service.js';
import type { StationHttpApp } from '../bootstrap/station-http-app.js';

export const LOCAL_HOST_CUTOVER_PATH = '/api/pairing/local-host/cutover';
export const HOST_CREDENTIAL_ROTATION_PATH = '/api/pairing/devices/self/rotate';

export interface LocalHostCutoverAuditRecord {
  readonly event: 'station.local_host.cutover';
  readonly actor: 'operator-credential' | 'desktop-host';
  readonly cutoverAt: number;
  readonly revokedDevices: number;
  readonly deniedRequests: number;
  readonly timestamp: number;
}

export interface LocalHostAuthorityRouteOptions {
  pairing: DevicePairingService;
  listener: () => PinnedHostListener | undefined;
  /** Whether `credential` is this Station's operator credential. */
  verifyOperatorCredential: (credential: string) => boolean;
  audit?: (record: LocalHostCutoverAuditRecord) => void;
  now?: () => number;
}

function previewRefusal(c: Context): Response {
  return c.json(
    new FeaturePreviewDisabledError(
      PINNED_LOCAL_HOST_PREVIEW.id,
      PINNED_LOCAL_HOST_PREVIEW.label,
    ).refusal,
    404,
  );
}

export function configureLocalHostAuthorityRoutes(
  app: StationHttpApp,
  options: LocalHostAuthorityRouteOptions,
): void {
  const now = options.now ?? Date.now;

  app.post(HOST_DEVICE_PROOF_NONCE_PATH, (c) => {
    c.header('Cache-Control', 'no-store');
    const listener = options.listener();
    const nonces = listener?.deviceProofNonces();
    if (!listener || !nonces) return previewRefusal(c);
    const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    const pin = pinnedHostScopePin();
    if (
      principal?.authority !== 'device-credential' ||
      principal.mintKind !== 'desktop-host' ||
      principal.deviceId === undefined ||
      pin === undefined ||
      pin !== listener.pin()
    ) {
      return c.json({ error: 'desktop_host_required' }, 403);
    }
    const issued = nonces.issue(principal.deviceId);
    if (!issued) {
      return c.json({ error: 'proof_nonce_limited' }, 429, {
        'Retry-After': '60',
      });
    }
    return c.json(issued, 200);
  });

  /** Who is taking a cutover, or undefined if this caller may not. */
  const cutoverActor = (
    request: Request,
  ): LocalHostCutoverAuditRecord['actor'] | undefined => {
    const principal = getRuntimeAuthenticatedRequestPrincipal(request);
    // The credential itself decides, not a label stamped beside it.
    if (
      principal?.kind === 'credential' &&
      options.verifyOperatorCredential(principal.credential)
    )
      return 'operator-credential';
    if (
      principal?.mintKind === 'desktop-host' &&
      isCurrentDesktopOperator(request, options.pairing)
    )
      return 'desktop-host';
    return undefined;
  };

  app.get(LOCAL_HOST_CUTOVER_PATH, (c) => {
    c.header('Cache-Control', 'no-store');
    // The pairing family's boundary already decided who may read this.
    if (!getRuntimeAuthenticatedRequestPrincipal(c.req.raw)) {
      return c.json({ error: 'approval_requires_operator' }, 403);
    }
    // An unreadable record counts as a cutover whose time is unknown: it is
    // reported as such, never as its internal sentinel.
    const at = options.pairing.legacyAccessRetiredAt();
    return c.json({
      cutOver: at !== undefined,
      cutoverAt:
        at === undefined || at === UNREADABLE_LOCAL_HOST_CUTOVER ? null : at,
    });
  });

  app.post(LOCAL_HOST_CUTOVER_PATH, (c) => {
    c.header('Cache-Control', 'no-store');
    const actor = cutoverActor(c.req.raw);
    if (!actor) {
      return c.json({ error: 'approval_requires_operator' }, 403);
    }
    // The replacement must be serving before the old way is retired.
    const listener = options.listener();
    if (!listener?.previewEnabled() || listener.port() === undefined) {
      return c.json(
        {
          error: 'pinned_local_host_required',
          previewId: PINNED_LOCAL_HOST_PREVIEW.id,
        },
        409,
      );
    }
    let result: ReturnType<DevicePairingService['retireLegacyAccess']>;
    try {
      result = options.pairing.retireLegacyAccess();
    } catch {
      return c.json({ error: 'cutover_unavailable' }, 503);
    }
    options.audit?.({
      event: 'station.local_host.cutover',
      actor,
      cutoverAt: result.cutoverAt,
      revokedDevices: result.revokedDeviceIds.length,
      deniedRequests: result.deniedRequestIds.length,
      timestamp: now(),
    });
    return c.json(
      {
        cutoverAt: result.cutoverAt,
        revokedDevices: result.revokedDeviceIds.length,
        deniedRequests: result.deniedRequestIds.length,
      },
      200,
    );
  });
  app.post(HOST_CREDENTIAL_ROTATION_PATH, async (c) => {
    c.header('Cache-Control', 'no-store');
    const listener = options.listener();
    const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    const pin = pinnedHostScopePin();
    if (
      !listener?.previewEnabled() ||
      pin === undefined ||
      pin !== listener.pin() ||
      principal?.authority !== 'device-credential' ||
      principal.mintKind !== 'desktop-host' ||
      !isCurrentDesktopOperator(c.req.raw, options.pairing)
    ) {
      return c.json({ error: 'desktop_host_required' }, 403);
    }
    let body: unknown;
    try {
      body = JSON.parse(await c.req.raw.text());
    } catch {
      return c.json({ error: 'invalid_request' }, 400);
    }
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).length !== 1 ||
      typeof (body as { credential?: unknown }).credential !== 'string'
    ) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    try {
      return c.json(
        options.pairing.rotateHostEnrolledCredential(
          principal.credential,
          (body as { credential: string }).credential,
        ),
        200,
      );
    } catch (error) {
      const code = error instanceof DevicePairingError ? error.code : undefined;
      if (code === 'rotation_pending' || code === 'credential_unavailable') {
        return c.json({ error: code }, 409);
      }
      if (code === 'invalid_request') {
        return c.json({ error: 'invalid_request' }, 400);
      }
      return c.json({ error: 'rotation_unavailable' }, 503);
    }
  });
}
