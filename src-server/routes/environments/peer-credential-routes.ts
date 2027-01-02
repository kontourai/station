import { type Context, Hono } from 'hono';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import {
  PeerCredentialChangedError,
  PeerCredentialMutationAuthorizationError,
  type PeerCredentialStore,
} from '../../services/peers/peer-credential-store.js';
import type { PeerEnrollmentService } from '../../services/peers/peer-enrollment-service.js';
import type { PeerMachineFactsService } from '../../services/peers/peer-machine-facts-service.js';
import type { PeerReadinessService } from '../../services/peers/peer-readiness-service.js';
import {
  errorMessage,
  getBody,
  param,
  peerCredentialUpsertSchema,
  validate,
} from '../schemas/schemas.js';
import type { PeerEnrollmentReview } from './peer-enrollment-review.js';

/**
 * Outbound peer-credential admin routes (archive#1123). Mounted at
 * `/api/environments/peers`. The runtime credential boundary keeps mutations
 * operator-only except for reviewed enrollment. Mutations require the request-principal
 * currentness predicate supplied at composition and recheck it under the
 * store's file-mutation lock. Metadata reads remain governed by global scope
 * authorization. Direct loopback and SSH callers must present a credential
 * too. No route here returns the raw credential. #2377 slice C2b deleted
 * the one leaf that did (`GET /:environmentId/credential`, read by the
 * station-control tools): the bearer is now read in-process, only by the
 * one remote seam runtime composition builds (`RemoteStationForwarder`).
 *
 * The manual `station environment peers add/list/remove` CLI remains
 * available. The `/enrollments` requests separately obtain a
 * one-way delegation grant from a receiver, then publish it directly to this
 * server's store without returning its credential. Receiver approval remains
 * independent; this enrollment does not implement mutual pairing or grant
 * Project execution consent.
 */
export function createPeerCredentialRoutes(
  store: PeerCredentialStore,
  /**
   * archive#1123 review fix (MEDIUM, PR archive#1178): optional SSH-profile
   * lookup, mirroring the CLI's `warnIfSshProfileTakesPrecedence`.
   * `RemoteStationForwarder.resolve` tries SSH first and
   * only ever falls back to this store's `'peer'`-kind target resolution
   * (a different apiBase, a different connection) when no SSH profile
   * matches. When provided, a matching environmentId adds a non-blocking
   * `warning` to the 201 response rather than refusing the write
   * (SSH-then-peer precedence is a disclosed, deliberate ordering that may
   * change in slice 8).
   *
   * archive#1123 update: this credential is NOT unenforced in that
   * case anymore. The SSH-tunneled target also carries this same store entry
   * and attaches its `Authorization: Bearer` header to requests over the SSH
   * tunnel, so the credential's scope IS what governs access there (see
   * `runtime-http.ts`'s credential requirement). What SSH precedence
   * still means: connection routing (the `apiBase`/tunnel actually used)
   * always comes from the SSH profile, never from this credential's own
   * `apiBase` field — that field is simply ignored whenever an SSH profile
   * also matches. The warning below is retargeted to that narrower, still-
   * true nuance rather than retracted outright.
   */
  hasSshProfile?: (environmentId: string) => boolean,
  authorize?: (request: Request) => boolean,
  enrollments?: PeerEnrollmentService,
  /**
   * When provided, each listed peer carries `readiness`: how its public
   * handshake last answered (`online`/`recovering`/`unconfirmed`/
   * `unreachable`), probed without its credential. The list never waits on
   * a probe: a peer not yet probed has no `readiness`, and stale ones are
   * refreshed in the background for the next read.
   */
  readiness?: Pick<PeerReadinessService, 'snapshot'>,
  review?: PeerEnrollmentReview,
  /**
   * When provided, each listed peer carries `machine`: the stable facts that
   * peer last reported about its computer. Absent until it has answered, and
   * always for a peer too old to report them.
   */
  machineFacts?: Pick<PeerMachineFactsService, 'snapshot'>,
) {
  const app = new Hono();

  const mutationAuthorized = (request: Request): boolean => {
    try {
      const decision: unknown = authorize?.(request);
      if (decision === true) return true;
      void Promise.resolve(decision).catch(() => {});
      return false;
    } catch {
      return false;
    }
  };

  const previewEnabled = () =>
    review?.preview.select({ enabled: () => true, disabled: () => false }) ===
    true;
  const previewDisabled = (c: Context) =>
    c.json(
      new FeaturePreviewDisabledError(
        'owner-task-connections',
        'Local task connections',
      ).refusal,
      404,
    );
  const currentOperator = (request: Request) =>
    getRuntimeAuthenticatedRequestPrincipal(request)?.authority ===
      'operator-credential' && mutationAuthorized(request);

  const enrollmentAccess = (c: Context) => {
    c.header('Cache-Control', 'no-store');
    const request = c.req.raw;
    const forbidden = () => c.json({ success: false, error: 'Forbidden' }, 403);
    if (!mutationAuthorized(request)) return forbidden();
    if (!enrollments)
      return c.json({ success: false, error: 'Enrollment unavailable' }, 503);
    const principal = getRuntimeAuthenticatedRequestPrincipal(request);
    if (
      (!review && !principal) ||
      principal?.authority === 'operator-credential'
    )
      return {
        enrollments,
        ownerKey: undefined,
        authorize: () => mutationAuthorized(request),
      };
    if (!review) return forbidden();
    if (!previewEnabled()) return previewDisabled(c);
    const ownerKey = review.ownerKey(request);
    if (!ownerKey) return forbidden();
    return {
      enrollments,
      ownerKey,
      authorize: () =>
        mutationAuthorized(request) && review.ownerKey(request) === ownerKey,
    };
  };

  app.get('/enrollments', (c) => {
    const access = enrollmentAccess(c);
    if (access instanceof Response) return access;
    return c.json({
      success: true,
      data: { canEnroll: !access.ownerKey || review?.available(c) === true },
    });
  });

  const enrollmentError = (
    c: Context,
    error: unknown,
    status: 400 | 404 = 400,
  ) =>
    error instanceof PeerCredentialMutationAuthorizationError
      ? c.json({ success: false, error: 'Forbidden' }, 403)
      : c.json({ success: false, error: errorMessage(error) }, status);

  app.post('/enrollments', async (c) => {
    const access = enrollmentAccess(c);
    if (access instanceof Response) return access;
    const { enrollments, ownerKey, authorize } = access;
    const request = c.req.raw;
    const body = await readBoundedRequestBody(request, 2048);
    if (body.status !== 'ok')
      return c.json({ success: false, error: 'Invalid enrollment' }, 400);
    try {
      const parsed: unknown = JSON.parse(body.body);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('Invalid enrollment');
      const value = parsed as Record<string, unknown>;
      if (
        Object.keys(value).some(
          (key) => !['id', 'apiBase', 'environmentId', 'label'].includes(key),
        ) ||
        typeof value.id !== 'string' ||
        typeof value.apiBase !== 'string' ||
        typeof value.environmentId !== 'string' ||
        (value.label !== undefined && typeof value.label !== 'string')
      )
        throw new Error('Invalid enrollment');
      const input = {
        id: value.id,
        apiBase: value.apiBase,
        environmentId: value.environmentId,
        ...(typeof value.label === 'string' ? { label: value.label } : {}),
      };
      const data =
        ownerKey && review
          ? await review.start(c, input, ownerKey, authorize, enrollments)
          : await enrollments.start(input, authorize);
      return c.json({ success: true, data }, 201);
    } catch (error) {
      return enrollmentError(c, error);
    }
  });

  const enrollmentOperation = async (
    c: Context,
    operation: 'get' | 'complete' | 'cancel',
  ) => {
    const access = enrollmentAccess(c);
    if (access instanceof Response) return access;
    const { enrollments, ownerKey, authorize } = access;
    try {
      const id = param(c, 'id');
      const pending = ownerKey
        ? review?.pending(id, ownerKey, operation === 'cancel')
        : undefined;
      const data =
        pending ?? (await enrollments[operation](id, authorize, ownerKey));
      return c.json({ success: true, data });
    } catch (error) {
      return enrollmentError(c, error, operation === 'get' ? 404 : 400);
    }
  };

  app.get('/enrollments/:id', (c) => enrollmentOperation(c, 'get'));
  app.post('/enrollments/:id/complete', (c) =>
    enrollmentOperation(c, 'complete'),
  );
  app.delete('/enrollments/:id', (c) => enrollmentOperation(c, 'cancel'));

  app.get('/', (c) => {
    c.header('Cache-Control', 'no-store');
    const peers =
      currentOperator(c.req.raw) && previewEnabled()
        ? store.list(true)
        : store.list();
    const observed = readiness?.snapshot(peers);
    const machines = machineFacts?.snapshot(peers);
    return c.json({
      success: true,
      data: peers.map((peer, index) => {
        const known = observed?.[index];
        const machine = machines?.[index];
        return {
          ...peer,
          ...(known ? { readiness: known } : {}),
          ...(machine ? { machine } : {}),
        };
      }),
    });
  });

  app.post('/', validate(peerCredentialUpsertSchema), async (c) => {
    const request = c.req.raw;
    if (!mutationAuthorized(request)) {
      return c.json({ success: false, error: 'Forbidden' }, 403);
    }
    try {
      const body = getBody(c) as {
        environmentId: string;
        apiBase: string;
        credential: string;
        scope: string;
        label?: string;
      };
      const data = await store.upsert(body, () => mutationAuthorized(request));
      const warning = hasSshProfile?.(body.environmentId)
        ? `Environment '${body.environmentId}' already has a saved SSH profile. delegate_task connects via the SSH tunnel, not this credential's apiBase — but the credential IS attached to and scope-enforced on that SSH-tunneled connection (station#1123 slice 3). Only the apiBase you set here is ignored while the SSH profile exists.`
        : undefined;
      return c.json(
        { success: true, data, ...(warning ? { warning } : {}) },
        201,
      );
    } catch (error) {
      if (error instanceof PeerCredentialMutationAuthorizationError) {
        return c.json({ success: false, error: 'Forbidden' }, 403);
      }
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  const remove = async (c: Context, revision?: string) => {
    const request = c.req.raw;
    const authorizeRemoval = () =>
      revision === undefined
        ? mutationAuthorized(request)
        : currentOperator(request) && previewEnabled();
    if (revision !== undefined && !previewEnabled()) return previewDisabled(c);
    if (!authorizeRemoval())
      return c.json({ success: false, error: 'Forbidden' }, 403);
    try {
      const id = param(c, 'environmentId');
      const removed =
        revision === undefined
          ? await store.remove(id, authorizeRemoval)
          : await store.remove(id, authorizeRemoval, revision);
      return removed
        ? c.json({ success: true })
        : c.json({ success: false, error: 'Peer credential not found' }, 404);
    } catch (error) {
      if (error instanceof PeerCredentialMutationAuthorizationError) {
        return c.json({ success: false, error: 'Forbidden' }, 403);
      }
      if (error instanceof PeerCredentialChangedError)
        return c.json(
          { success: false, error: PeerCredentialChangedError.publicMessage },
          409,
        );
      throw error;
    }
  };
  // Use a distinct path so an older server can never ignore the condition
  // and remove a replacement through the unconditional operator route.
  app.delete('/:environmentId/revisions/:revision', (c) =>
    remove(c, param(c, 'revision')),
  );
  app.delete('/:environmentId', (c) => remove(c));

  return app;
}
