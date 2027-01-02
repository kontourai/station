/**
 * Replacing the host identity key (#6019, `docs/design/local-host-trust.md`,
 * Lifecycle events: "Compromise or reset"), for the operator on this
 * computer: `station environment identity rotate`.
 *
 * - `GET /api/pairing/local-host/identity` previews a replacement: the pin
 *   that would be retired, and how many Station app records and pending
 *   connection requests it would end. It changes nothing.
 * - `POST /api/pairing/local-host/identity` replaces it. The body names the
 *   pin the caller previewed (`{"confirmPin": "<pin>"}`), so a replacement
 *   is approved for one identity and a preview taken before another change
 *   approves nothing.
 *
 * Only the operator credential may do either, and never on the pinned
 * listener itself, whose connections the replacement ends. The operator
 * credential lives in the home's `environment.json`, which agents are never
 * handed and a confined engine cannot read; a device credential, an agent's
 * Station Control token, the internal token and a browser session are all
 * refused. Station Control has no counterpart (`scripts/cli-mcp-parity.json`).
 *
 * The replacement runs in the listener's queue
 * (`PinnedHostListener.replaceIdentity`): the listener closes and its
 * connections end, the key is replaced (`host-identity-rotation.ts`),
 * pending requests are discarded, every record bound to another pin is
 * revoked, and the listener opens again under the new key. A failure is
 * reported with what did and did not happen; it never leaves the old
 * identity's records usable under a new key, because a host-enrolled
 * credential is honoured only under the pin it was issued for.
 *
 * When the new key cannot be written, the key, its certificate, its records
 * and its request files stay as they were, but the listener has already
 * restarted: its open connections ended, and a connection request a client
 * had reserved (an in-memory challenge) must be made again.
 */
import type { Context } from 'hono';
import {
  discardHostEnrollmentRequests,
  type HostIdentityReplacement,
  HostIdentityRotationError,
  type HostIdentityRotationPairing,
  hostEnrolledDevicesNotUnderPin,
  hostIdentityPinOnDisk,
  type ReplaceHostIdentityOptions,
  replaceHostIdentityKey,
  revokeHostEnrolledDevicesNotUnderPin,
} from '../../security/host-identity-rotation.js';
import { pinnedHostScopePin } from '../../security/pinned-host-scope.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import {
  PINNED_LOCAL_HOST_PREVIEW,
  PinnedHostIdentityChangedError,
  type PinnedHostListener,
} from '../../services/connections/pinned-host-listener.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import type { StationHttpApp } from '../bootstrap/station-http-app.js';

export const HOST_IDENTITY_ROTATION_PATH = '/api/pairing/local-host/identity';

const PIN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface HostIdentityRotationAuditRecord {
  readonly event: 'station.local_host.identity_replaced';
  readonly actor: 'operator-credential';
  readonly previousPin: string;
  /** Absent when the key could not be replaced. */
  readonly pin?: string;
  readonly revokedDevices: number;
  readonly unrevokedDevices: number;
  readonly discardedRequests: number;
  readonly failure?: string;
  readonly timestamp: number;
}

export interface HostIdentityRotationRouteOptions {
  homeDir: string;
  pairing: HostIdentityRotationPairing;
  listener: () => PinnedHostListener | undefined;
  /** Whether `credential` is this Station's operator credential. */
  verifyOperatorCredential: (credential: string) => boolean;
  audit?: (record: HostIdentityRotationAuditRecord) => void;
  now?: () => number;
  /** Test seam for the key replacement. */
  replace?: ReplaceHostIdentityOptions;
}

export function configureHostIdentityRotationRoutes(
  app: StationHttpApp,
  options: HostIdentityRotationRouteOptions,
): void {
  const now = options.now ?? Date.now;

  /** A refusal, or the listener this request may act on. */
  const admit = (
    c: Context,
  ): { refusal: Response } | { listener: PinnedHostListener; pin: string } => {
    c.header('Cache-Control', 'no-store');
    const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    // The credential itself decides, not a label stamped beside it.
    if (
      principal?.kind !== 'credential' ||
      !options.verifyOperatorCredential(principal.credential)
    ) {
      return {
        refusal: c.json({ error: 'approval_requires_operator' }, 403),
      };
    }
    if (pinnedHostScopePin() !== undefined) {
      return {
        refusal: c.json({ error: 'local_operator_channel_required' }, 409),
      };
    }
    const listener = options.listener();
    if (!listener?.previewEnabled()) {
      return {
        refusal: c.json(
          new FeaturePreviewDisabledError(
            PINNED_LOCAL_HOST_PREVIEW.id,
            PINNED_LOCAL_HOST_PREVIEW.label,
          ).refusal,
          404,
        ),
      };
    }
    const pin = listener.pin();
    if (pin === undefined) {
      return { refusal: c.json({ error: 'host_identity_absent' }, 409) };
    }
    return { listener, pin };
  };

  app.get(HOST_IDENTITY_ROTATION_PATH, (c) => {
    const admitted = admit(c);
    if ('refusal' in admitted) return admitted.refusal;
    return c.json({
      pin: admitted.pin,
      listening: admitted.listener.port() !== undefined,
      // Every host-enrolled record: all of them stop working.
      devicesToRevoke: hostEnrolledDevicesNotUnderPin(
        options.homeDir,
        options.pairing,
        undefined,
      ).length,
      pendingRequests: admitted.listener.enrollment()?.pendingCount ?? 0,
    });
  });

  app.post(HOST_IDENTITY_ROTATION_PATH, async (c) => {
    const admitted = admit(c);
    if ('refusal' in admitted) return admitted.refusal;
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      body = undefined;
    }
    const confirmPin =
      body && typeof body === 'object'
        ? (body as { confirmPin?: unknown }).confirmPin
        : undefined;
    if (typeof confirmPin !== 'string' || !PIN_PATTERN.test(confirmPin)) {
      return c.json({ error: 'confirmation_required' }, 400);
    }
    if (confirmPin !== admitted.pin) {
      // The preview was of another identity: it approves nothing.
      return c.json({ error: 'identity_changed', pin: admitted.pin }, 409);
    }

    let replacement: HostIdentityReplacement | undefined;
    let failure: string | undefined;
    let discardedRequests = 0;
    let revocation = { revoked: [] as string[], failed: [] as string[] };
    let changed = false;
    await admitted.listener
      .replaceIdentity(
        admitted.pin,
        () => hostIdentityPinOnDisk(options.homeDir),
        // Serialized with every other replacement and reconcile: nothing
        // here interleaves with another replacement.
        () => {
          try {
            replacement = replaceHostIdentityKey(options.homeDir, {
              now: () => new Date(now()),
              ...options.replace,
            });
          } catch (error) {
            // A new key without its certificate is still a new identity.
            if (!(error instanceof HostIdentityRotationError && error.pin))
              throw error;
            failure = error.reason;
            replacement = { previousPin: admitted.pin, pin: error.pin };
          }
          // Only once the old identity is gone: a failed write leaves the
          // request files for the old key, which may still take them.
          discardedRequests = discardHostEnrollmentRequests(options.homeDir);
          revocation = revokeHostEnrolledDevicesNotUnderPin(
            options.homeDir,
            options.pairing,
            replacement.pin,
          );
        },
      )
      .catch((error: unknown) => {
        if (error instanceof PinnedHostIdentityChangedError) changed = true;
        else
          failure =
            error instanceof HostIdentityRotationError
              ? error.reason
              : 'key-not-replaced';
      });

    if (changed) {
      // Another replacement, or another change, ran first: this approval was
      // for an identity the home no longer has, and nothing was done.
      return c.json(
        { error: 'identity_changed', pin: admitted.listener.pin() ?? null },
        409,
      );
    }
    const replaced = replacement !== undefined;
    const pin = replacement?.pin ?? admitted.pin;
    // Serving again, under the key this replacement wrote.
    const listening =
      admitted.listener.port() !== undefined && admitted.listener.pin() === pin;
    options.audit?.({
      event: 'station.local_host.identity_replaced',
      actor: 'operator-credential',
      previousPin: admitted.pin,
      ...(replaced ? { pin } : {}),
      revokedDevices: revocation.revoked.length,
      unrevokedDevices: revocation.failed.length,
      discardedRequests,
      ...(failure ? { failure } : {}),
      timestamp: now(),
    });
    const outcome = {
      previousPin: admitted.pin,
      pin,
      revokedDevices: revocation.revoked.length,
      discardedRequests,
      listening,
    };
    if (!replaced) {
      // The old identity is unchanged, and so are its records.
      return c.json({ error: 'identity_not_replaced', ...outcome }, 503);
    }
    if (failure || revocation.failed.length > 0 || !listening) {
      // The key changed; something after it did not finish. Records under
      // the old pin cannot authenticate either way, and running it again
      // finishes the revocation under a fresh key.
      return c.json(
        {
          error: 'identity_replacement_incomplete',
          ...outcome,
          unrevokedDevices: revocation.failed.length,
        },
        503,
      );
    }
    return c.json(outcome, 200);
  });
}
