import type {
  HomeTransferRoomIdentityObservation,
  HomeTransferRoomSealObservation,
} from '@kontourai/station-contracts/cloud-move';
import {
  PAIRING_SCOPE_HOME_TRANSFER,
  pairingScopeIncludes,
} from '@kontourai/station-contracts/environment-security';
import { type Handler, Hono } from 'hono';
import { createPersonalRuntimeRequestGuard } from '../../runtime/bootstrap/runtime-tenant-context.js';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { currentHomeTransferDevice } from '../../security/home-transfer-request.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import {
  REPLICA_BYTES,
  REPLICA_HTTP_BYTES,
  type ReplicaAction,
  replicaDigest,
} from '../../services/orchestration/project-task-room-replica.js';
import type { ProjectTaskRoomRuntime } from '../../services/orchestration/project-task-room-runtime.js';
import type { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';

async function readInput(
  request: Request,
  keys: string[],
): Promise<
  | { kind: 'input'; value: Record<string, string> }
  | { kind: 'invalid'; status: 400 | 413 }
> {
  const read = await readBoundedRequestBody(
    request,
    keys.includes('packet') ? REPLICA_HTTP_BYTES : 2048,
  );
  if (read.status !== 'ok')
    return { kind: 'invalid', status: read.status === 'too-large' ? 413 : 400 };
  try {
    const value: unknown = JSON.parse(read.body);
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== [...keys].sort().join(',')
    )
      return { kind: 'invalid', status: 400 };
    const input = value as Record<string, unknown>;
    if (
      !keys.every((key) => {
        const text = input[key];
        if (key === 'packet')
          return (
            typeof text === 'string' &&
            text.length > 0 &&
            Buffer.byteLength(text) <= REPLICA_BYTES
          );
        return (
          typeof text === 'string' &&
          text.length > 0 &&
          Buffer.byteLength(text) <= 256 &&
          !Array.from(text).some((character) => {
            const code = character.charCodeAt(0);
            return code < 32 || code === 127;
          })
        );
      })
    )
      return { kind: 'invalid', status: 400 };
    return { kind: 'input', value: input as Record<string, string> };
  } catch {
    return { kind: 'invalid', status: 400 };
  }
}

/** Observation is independent of the explicitly approved, preview-only replica path. */
export function createHomeTransferRoomRoutes(options: {
  security: Pick<
    EnvironmentSecurityService,
    | 'identifyDevice'
    | 'getPublicHandshake'
    | 'verifyOperatorCredential'
    | 'devicePairing'
  >;
  preview?: FeaturePreviewSelector;
  roomRuntime?: Pick<ProjectTaskRoomRuntime, 'inspectTransferRoom'> &
    Partial<
      Pick<
        ProjectTaskRoomRuntime,
        'readTransferSourceSeal' | 'transferRoomReplica'
      >
    >;
  /**
   * Brings the chat of a Task up to date. The seal is for good: an answer that
   * the last stop cut off would stay out of the moved Task.
   */
  catchUp?(taskId: string): Promise<void>;
}) {
  const app = new Hono();
  const personal = createPersonalRuntimeRequestGuard();
  const { security, roomRuntime } = options;
  const inspect = roomRuntime?.inspectTransferRoom.bind(roomRuntime);
  const readSeal = roomRuntime?.readTransferSourceSeal?.bind(roomRuntime);
  const current = (request: Request, deviceId: string) =>
    personal(request) &&
    currentHomeTransferDevice(request, security)?.id === deviceId;
  app.post('/:taskId/identity', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!personal(c.req.raw)) return c.json({ kind: 'denied' }, 403);
    try {
      const device = currentHomeTransferDevice(c.req.raw, security);
      if (!device) return c.json({ kind: 'denied' }, 403);
      if (!inspect) return c.json({ kind: 'unavailable' }, 503);
      const parsed = await readInput(c.req.raw, ['channelId', 'nonce']);
      if (parsed.kind !== 'input')
        return c.json({ kind: 'invalid-request' }, parsed.status);
      const input = parsed.value;
      const environment = await security.getPublicHandshake();
      const inspected = await inspect({
        taskId: c.req.param('taskId'),
        request: c.req.raw,
      });
      if (!current(c.req.raw, device.id))
        return c.json({ kind: 'denied' }, 403);
      if (inspected.kind !== 'available')
        return c.json(
          inspected,
          inspected.kind === 'not-found'
            ? 404
            : inspected.kind === 'denied'
              ? 403
              : 503,
        );
      if (
        inspected.channelId !== input.channelId ||
        inspected.taskId !== c.req.param('taskId')
      )
        return c.json({ kind: 'conflict' }, 409);
      const result: HomeTransferRoomIdentityObservation = {
        schemaVersion: 'station.home-transfer-room-identity/v1',
        environmentId: environment.environmentId,
        pairedDeviceId: device.id,
        taskId: inspected.taskId,
        channelId: inspected.channelId,
        nonce: input.nonce,
        executionAuthorityTransferred: false,
        executionResumeAvailable: false,
      };
      return c.json(result);
    } catch {
      return c.json({ kind: 'unavailable' }, 503);
    }
  });
  app.post('/:taskId/seal-observation', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!personal(c.req.raw)) return c.json({ kind: 'denied' }, 403);
    try {
      const device = currentHomeTransferDevice(c.req.raw, security);
      if (!device) return c.json({ kind: 'denied' }, 403);
      if (!readSeal) return c.json({ kind: 'unavailable' }, 503);
      const parsed = await readInput(c.req.raw, [
        'channelId',
        'nonce',
        'operationId',
        'sourceHomeRef',
        'targetHomeRef',
      ]);
      if (parsed.kind !== 'input')
        return c.json({ kind: 'invalid-request' }, parsed.status);
      const input = parsed.value;
      if (input.sourceHomeRef === input.targetHomeRef)
        return c.json({ kind: 'invalid-request' }, 400);
      const environment = await security.getPublicHandshake();
      const observed = await readSeal({
        taskId: c.req.param('taskId'),
        request: c.req.raw,
        channelId: input.channelId,
        operationId: input.operationId,
        sourceHomeRef: input.sourceHomeRef,
        targetHomeRef: input.targetHomeRef,
      });
      if (!current(c.req.raw, device.id))
        return c.json({ kind: 'denied' }, 403);
      if (observed.kind !== 'sealed' && observed.kind !== 'unsealed')
        return c.json(
          observed,
          observed.kind === 'not-found'
            ? 404
            : observed.kind === 'denied'
              ? 403
              : observed.kind === 'conflict'
                ? 409
                : 503,
        );
      const common = {
        schemaVersion: 'station.home-transfer-room-seal/v1' as const,
        environmentId: environment.environmentId,
        pairedDeviceId: device.id,
        taskId: c.req.param('taskId'),
        channelId: input.channelId,
        nonce: input.nonce,
        executionAuthorityTransferred: false as const,
        executionResumeAvailable: false as const,
      };
      const result: HomeTransferRoomSealObservation =
        observed.kind === 'sealed'
          ? { ...common, kind: 'sealed', seal: observed.seal }
          : { ...common, kind: 'unsealed' };
      return c.json(result);
    } catch {
      return c.json({ kind: 'unavailable' }, 503);
    }
  });
  // Deliberately process-local. Restart, revocation, replacement or expiry
  // requires a fresh operator decision, even for a previously sealed room.
  const approvals = new Map<string, { binding: string; expires: number }>();
  const enabled = () =>
    options.preview?.select({ enabled: () => true, disabled: () => false }) ===
    true;
  const fields = ['channelId', 'operationId', 'sourceHomeRef', 'targetHomeRef'];
  const binding = (
    input: Record<string, string>,
    role: string,
    deviceId: string,
  ) => JSON.stringify([role, deviceId, ...fields.map((key) => input[key])]);
  app.post('/:taskId/replica-approval', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!enabled()) return c.json({ kind: 'not-found' }, 404);
    const request = c.req.raw;
    const principal = getRuntimeAuthenticatedRequestPrincipal(request);
    const operator = () =>
      personal(request) &&
      principal?.authority === 'operator-credential' &&
      security.verifyOperatorCredential(principal.credential);
    if (!operator()) return c.json({ kind: 'denied' }, 403);
    const parsed = await readInput(request, [...fields, 'role', 'deviceId']);
    if (parsed.kind !== 'input')
      return c.json({ kind: 'invalid-request' }, parsed.status);
    const input = parsed.value;
    if (
      !['source', 'target', 'activate', 'revoke'].includes(input.role) ||
      input.sourceHomeRef === input.targetHomeRef
    )
      return c.json({ kind: 'invalid-request' }, 400);
    if (!operator() || !enabled()) return c.json({ kind: 'denied' }, 403);
    const taskId = c.req.param('taskId');
    if (input.role === 'revoke') {
      approvals.delete(taskId);
      return c.json({ kind: 'revoked' });
    }
    if (
      !security.devicePairing
        .listDevices()
        .some(
          (d) =>
            d.id === input.deviceId &&
            d.revokedAt === null &&
            !d.suspended &&
            pairingScopeIncludes(d.scope, PAIRING_SCOPE_HOME_TRANSFER),
        )
    )
      return c.json({ kind: 'denied' }, 403);
    const now = performance.now();
    for (const [key, value] of approvals)
      if (value.expires <= now) approvals.delete(key);
    if (!approvals.has(taskId) && approvals.size >= 128)
      return c.json({ kind: 'unavailable' }, 503);
    approvals.set(taskId, {
      binding: binding(input, input.role, input.deviceId),
      expires: now + 300000,
    });
    return c.json({ kind: 'approved', expiresInSeconds: 300 });
  });
  const transfer =
    (action: ReplicaAction['action']): Handler =>
    async (c) => {
      c.header('Cache-Control', 'no-store');
      if (!enabled())
        return c.json(
          new FeaturePreviewDisabledError(
            'station-fleet-dashboard',
            'Station Fleet',
          ).refusal,
          404,
        );
      const request = c.req.raw;
      const taskId = c.req.param('taskId')!;
      const device = currentHomeTransferDevice(request, security);
      const approval = approvals.get(taskId);
      if (
        !personal(request) ||
        !device ||
        !approval ||
        approval.expires <= performance.now()
      )
        return c.json({ kind: 'denied' }, 403);
      const parsed = await readInput(request, [
        ...fields,
        'nonce',
        ...(action === 'import'
          ? ['packet', 'digest']
          : action === 'export' || action === 'reserve' || action === 'inspect'
            ? ['scopeDigest']
            : action === 'activate'
              ? ['packetDigest']
              : []),
      ]);
      if (parsed.kind !== 'input')
        return c.json({ kind: 'invalid-request' }, parsed.status);
      const input = parsed.value;
      const expected = binding(
        input,
        action === 'export' || action === 'inspect'
          ? 'source'
          : action === 'activate'
            ? 'activate'
            : 'target',
        device.id,
      );
      const approved = () =>
        current(request, device.id) &&
        enabled() &&
        approvals.get(taskId) === approval &&
        approval.binding === expected &&
        approval.expires > performance.now();
      if (!approved()) return c.json({ kind: 'denied' }, 403);
      if (action === 'activate' && !/^[a-f0-9]{64}$/.test(input.packetDigest))
        return c.json({ kind: 'invalid-request' }, 400);
      if (action === 'import' && replicaDigest(input.packet) !== input.digest)
        return c.json({ kind: 'conflict' }, 409);
      if (!roomRuntime?.transferRoomReplica)
        return c.json({ kind: 'unavailable' }, 503);
      try {
        const environment = await security.getPublicHandshake();
        if (action === 'inspect' || action === 'export')
          await options.catchUp?.(taskId);
        const replica: ReplicaAction =
          action === 'import'
            ? { action, packet: input.packet }
            : action === 'export' ||
                action === 'reserve' ||
                action === 'inspect'
              ? { action, scopeDigest: input.scopeDigest }
              : action === 'activate'
                ? { action, packetDigest: input.packetDigest }
                : { action };
        const result = await roomRuntime.transferRoomReplica({
          request,
          taskId,
          current: approved,
          controllerDeviceId: device.id,
          environmentId: environment.environmentId,
          replica,
          channelId: input.channelId,
          operationId: input.operationId,
          sourceHomeRef: input.sourceHomeRef,
          targetHomeRef: input.targetHomeRef,
        });
        if (!approved()) return c.json({ kind: 'denied' }, 403);
        if (result.kind === 'denied') return c.json(result, 403);
        if (result.kind === 'unavailable') return c.json(result, 503);
        return c.json({
          schemaVersion: 'station.task-room-replica-result/v1',
          taskId,
          nonce: input.nonce,
          environmentId: environment.environmentId,
          pairedDeviceId: device.id,
          channelId: input.channelId,
          operationId: input.operationId,
          sourceHomeRef: input.sourceHomeRef,
          targetHomeRef: input.targetHomeRef,
          ...result,
          ...(result.kind === 'exported'
            ? { digest: replicaDigest(result.packet) }
            : result.kind === 'imported'
              ? { digest: input.digest }
              : result.kind === 'activated'
                ? { digest: input.packetDigest }
                : {}),
        });
      } catch {
        return c.json({ kind: 'unavailable' }, 503);
      }
    };
  app.post('/:taskId/replica-check', transfer('check'));
  app.post('/:taskId/replica-inspect', transfer('inspect'));
  app.post('/:taskId/replica-reserve', transfer('reserve'));
  app.post('/:taskId/replica-export', transfer('export'));
  app.post('/:taskId/replica-import', transfer('import'));
  app.post('/:taskId/replica-activate', transfer('activate'));
  return app;
}
